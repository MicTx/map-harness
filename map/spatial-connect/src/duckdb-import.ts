/**
 * Bounded read-only external/fixture import via a session's isolated DuckDB
 * instance with immutable catalog publication (`spatial-catalog`).
 *
 * Credentials resolve strictly from memory for the active call and are scrubbed
 * from any failure message via {@link sanitizeDetail}; no secrets ever enter
 * disk state, logs, or catalog resource metadata.
 *
 * @module @map-harness/spatial-connect/duckdb-import
 */
import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, normalize, resolve } from 'node:path'
import { sanitizeDetail } from './contract.ts'
import { ConnectError } from './errors.ts'

/** Default row limit per read-only import when callers omit `maxRows`. */
export const DEFAULT_IMPORT_MAX_ROWS = 10_000

/** Hard upper row cap enforced on all read-only imports. */
export const MAX_IMPORT_ROWS = 50_000

/** Default serialized GeoJSON payload limit (16 MiB) when callers omit `maxBytes`. */
export const DEFAULT_IMPORT_MAX_BYTES = 16 * 1024 * 1024

/** Hard upper serialized GeoJSON byte limit (32 MiB) allowed for catalog publication. */
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024

/** Structural DuckDB handle slice consumed by read-only import without direct SDK coupling. */
export interface ConnectDuckDbHandle {
  /** Execute a query and return normalized plain-object rows. */
  all<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly (string | number | boolean | bigint | Uint8Array | null)[],
  ): Promise<readonly T[]>
  /** Execute a statement without returning rows. */
  run(sql: string, params?: readonly (string | number | boolean | bigint | Uint8Array | null)[]): Promise<void>
  /** Close the DuckDB handle after draining in-flight queries. */
  close(): Promise<void>
}

/** Structural per-session catalog slice consumed for opening DuckDB and publishing immutable resources. */
export interface ConnectCatalogSession {
  /** Lazily open this session's isolated DuckDB instance (`spatial.duckdb`). */
  openDuckDb(options?: { readonly readOnly?: boolean; readonly extensionDirectory?: string }): Promise<ConnectDuckDbHandle>
  /** Register an immutable GeoJSON resource version in this session's catalog. */
  register(input: {
    readonly name?: string
    readonly bytes: Uint8Array
    readonly sourceLabel: string
    readonly nativeCrs: string
    readonly enforceWgs84Range: boolean
    readonly authorization: string
    readonly sessionId: string
    readonly sourceCallSeq: number
  }): Promise<{
    readonly resource: {
      readonly ref: string
      readonly contentDigest: string
      readonly featureCount: number
      readonly byteCount: number
    }
  }>
  /** Return the deployment authorization domain. */
  deploymentDomain(): string
}

/** Structural process-wide catalog router resolved optionally from Cordis. */
export interface ConnectCatalogRouter {
  /** Return the session-scoped catalog view. */
  forSession(sessionId: string): ConnectCatalogSession
}

/** Source descriptor for {@link importReadOnlyWithDuckDb}. */
export type DuckDbImportSource =
  | {
    readonly kind: 'local-parquet'
    /** Local file path (must be a regular non-symlink file without `..` segments). */
    readonly path: string
    /** Optional coordinate column overrides for tabular Parquet rows. */
    readonly lonField?: string
    readonly latField?: string
    readonly whereClause?: string
  }
  | {
    readonly kind: 'local-geojson'
    /** Local file path (must be a regular non-symlink file without `..` segments). */
    readonly path: string
  }
  | {
    readonly kind: 'postgres'
    /** Configured PostGIS connection id resolved in memory from the service registry. */
    readonly connectionId: string
    /** Safe `schema.table` or `table` identifier (write statements rejected). */
    readonly table: string
    readonly lonField?: string
    readonly latField?: string
    readonly whereClause?: string
  }
  | {
    readonly kind: 's3'
    /** Configured S3-compatible connection id resolved in memory from the service registry. */
    readonly connectionId: string
    /** Safe object key within the declared bucket. */
    readonly objectKey: string
    readonly format: 'parquet' | 'geojson'
    readonly lonField?: string
    readonly latField?: string
    readonly whereClause?: string
  }

/** Request payload accepted by `SpatialConnectService.importReadOnly`. */
export interface DuckDbImportRequest {
  /** Owning session id receiving the immutable resource publication. */
  readonly sessionId: string
  /** Resource name recorded under the catalog (e.g. `imported-stations`). */
  readonly resourceName: string
  /** Read-only source descriptor. */
  readonly source: DuckDbImportSource
  /** Accepted `tool/call` sequence number anchoring catalog publication (defaults to 0). */
  readonly sourceCallSeq?: number
  /** Maximum admitted rows (clamped against {@link MAX_IMPORT_ROWS}). */
  readonly maxRows?: number
  /** Maximum admitted serialized GeoJSON bytes (clamped against {@link MAX_IMPORT_BYTES}). */
  readonly maxBytes?: number
}

/** Result returned after a read-only import is validated and published immutably. */
export interface DuckDbImportResult {
  /** Published immutable catalog ref (`res-…@vN`). */
  readonly resourceRef: string
  /** SHA-256 content digest of the published GeoJSON bytes. */
  readonly contentDigest: string
  /** Number of normalized GeoJSON features published. */
  readonly featureCount: number
  /** Byte length of the published GeoJSON payload. */
  readonly bytes: number
  /** Source kind that supplied the imported records. */
  readonly sourceKind: DuckDbImportSource['kind']
}

/** In-memory connection metadata shape used for DuckDB read-only imports. */
export interface ImportConnectionSpecView {
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly database?: string | undefined
  readonly user?: string | undefined
  readonly bucket?: string | undefined
}

/** In-memory connection secret provider supplied by the connect plugin or tests. */
export interface ImportConnectionSecretProvider {
  /** Resolve declared connection kind, endpoint metadata, and ephemeral secrets by id. */
  resolve(connectionId: string): {
    readonly kind: 'postgis' | 'object-storage' | 'cog'
    readonly spec: ImportConnectionSpecView
    readonly secrets: readonly string[]
    readonly envValues: Record<string, string | undefined>
  } | undefined
}

/** Optional injection hooks for unit tests running without a live Cordis container. */
export interface DuckDbImportOptions {
  /** Explicit session catalog override. */
  readonly catalogSession?: ConnectCatalogSession
  /** Explicit cancellation signal. */
  readonly signal?: AbortSignal
}

const WRITE_OR_DDL_PATTERN = /\b(?:insert|update|delete|drop|alter|create|replace|truncate|copy|attach|detach|pragma|set|call|grant|revoke|vacuum)\b|;/i
const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/
const SAFE_COLUMN_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const SAFE_OBJECT_KEY_PATTERN = /^[A-Za-z0-9._/-]+$/

function assertReadOnlyIdentifier(value: string, label: string): string {
  if (!SAFE_IDENTIFIER_PATTERN.test(value) || WRITE_OR_DDL_PATTERN.test(value)) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', `${label} "${value}" must be a safe read-only SQL identifier`)
  }
  return value
}

function assertReadOnlyColumn(value: string | undefined, fallback: string, label: string): string {
  const chosen = value ?? fallback
  if (!SAFE_COLUMN_PATTERN.test(chosen) || WRITE_OR_DDL_PATTERN.test(chosen)) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', `${label} "${chosen}" must be a safe column name`)
  }
  return chosen
}

function assertReadOnlyWhere(whereClause: string | undefined): string | undefined {
  if (whereClause === undefined || whereClause.trim().length === 0) return undefined
  const trimmed = whereClause.trim()
  if (WRITE_OR_DDL_PATTERN.test(trimmed) || trimmed.includes('--') || trimmed.includes('/*')) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause contains forbidden SQL keywords or comment tokens')
  }
  return trimmed
}

function assertSafeLocalFile(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'local import path must be a non-empty file path')
  }
  const normalized = normalize(rawPath)
  if (normalized.split(/[\\/]+/).includes('..')) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'local import path must not traverse parent directories')
  }
  const resolved = isAbsolute(normalized) ? normalized : resolve(normalized)
  let info
  try {
    info = lstatSync(resolved)
  } catch (error: unknown) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', `local import file cannot be stated: ${sanitizeDetail(error instanceof Error ? error.message : String(error), []).slice(0, 120)}`)
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'local import path must name a regular non-symlink file')
  }
  return resolved
}

function resolveLimit(value: number | undefined, fallback: number, max: number, label: string): number {
  const resolved = value ?? fallback
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > max) {
    throw new ConnectError('CONNECT_IMPORT_TOO_LARGE', `${label} must be an integer in [1, ${max}], got ${String(resolved)}`)
  }
  return resolved
}

function redactSecrets(text: string, secrets: readonly string[]): string {
  let cleaned = text
  for (const secret of secrets) {
    if (secret.length > 0) cleaned = cleaned.split(secret).join('[REDACTED]')
  }
  return sanitizeDetail(cleaned, secrets).slice(0, 180)
}

function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true
}

function rowToFeature(
  row: Record<string, unknown>,
  lonField: string,
  latField: string,
): { readonly type: 'Feature'; readonly geometry: Record<string, unknown> | null; readonly properties: Record<string, unknown> } {
  const properties: Record<string, unknown> = {}
  let geometry: Record<string, unknown> | null = null
  const rawGeo = row['geojson'] ?? row['geometry']
  if (typeof rawGeo === 'string') {
    try {
      const parsed = JSON.parse(rawGeo) as unknown
      if (typeof parsed === 'object' && parsed !== null && 'type' in parsed && 'coordinates' in parsed) {
        geometry = parsed as Record<string, unknown>
      }
    } catch {
      // Fall back to numeric coordinate columns when string column is non-JSON.
    }
  } else if (typeof rawGeo === 'object' && rawGeo !== null && 'type' in rawGeo && 'coordinates' in rawGeo) {
    geometry = rawGeo as Record<string, unknown>
  }

  if (geometry === null) {
    const lon = Number(row[lonField])
    const lat = Number(row[latField])
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      geometry = { type: 'Point', coordinates: [lon, lat] }
    }
  }

  for (const [key, value] of Object.entries(row)) {
    if (key === 'geojson' || key === 'geometry') continue
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      properties[key] = value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      properties[key] = value
    } else if (typeof value === 'bigint') {
      properties[key] = Number(value)
    }
  }

  return { type: 'Feature', geometry, properties }
}

function normalizeGeoJsonFeatures(
  parsed: unknown,
  maxRows: number,
): readonly { readonly type: 'Feature'; readonly geometry: unknown; readonly properties: Record<string, unknown> }[] {
  if (typeof parsed !== 'object' || parsed === null) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'local GeoJSON payload must be a JSON object')
  }
  const candidate = parsed as { readonly type?: unknown; readonly features?: unknown }
  if (candidate.type !== 'FeatureCollection' || !Array.isArray(candidate.features)) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'local GeoJSON payload must be a GeoJSON FeatureCollection')
  }
  if (candidate.features.length > maxRows) {
    throw new ConnectError('CONNECT_IMPORT_TOO_LARGE', `import rows (${candidate.features.length}) exceed limit ${maxRows}`)
  }
  if (candidate.features.length === 0) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'import produced zero GeoJSON features')
  }
  return candidate.features.map((feature, index) => {
    if (typeof feature !== 'object' || feature === null) {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', `GeoJSON feature ${index} is not an object`)
    }
    const item = feature as { readonly geometry?: unknown; readonly properties?: unknown }
    const properties = typeof item.properties === 'object' && item.properties !== null && !Array.isArray(item.properties)
      ? (item.properties as Record<string, unknown>)
      : {}
    return { type: 'Feature', geometry: item.geometry ?? null, properties }
  })
}

/**
 * Execute one bounded read-only external or local-fixture import through the
 * session's DuckDB instance and publish the resulting GeoJSON immutably into
 * the session's catalog store.
 * @param request - bounded import specification.
 * @param secretsProvider - in-memory credential/spec resolver for named connections.
 * @param catalogRouter - host catalog router (used when no explicit `catalogSession` override is passed).
 * @param options - optional test session override and abort signal.
 * @returns immutable catalog ref, sha256 digest, count, and byte size.
 */
export async function importReadOnlyWithDuckDb(
  request: DuckDbImportRequest,
  secretsProvider: ImportConnectionSecretProvider,
  catalogRouter: ConnectCatalogRouter | undefined,
  options: DuckDbImportOptions = {},
): Promise<DuckDbImportResult> {
  if (options.signal?.aborted === true) {
    throw new ConnectError('CONNECT_ABORTED', 'read-only import was aborted before starting')
  }
  if (typeof request.sessionId !== 'string' || request.sessionId.length === 0) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'sessionId is required for read-only import')
  }
  if (typeof request.resourceName !== 'string' || request.resourceName.length === 0) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'resourceName is required for catalog publication')
  }
  const maxRows = resolveLimit(request.maxRows, DEFAULT_IMPORT_MAX_ROWS, MAX_IMPORT_ROWS, 'maxRows')
  const maxBytes = resolveLimit(request.maxBytes, DEFAULT_IMPORT_MAX_BYTES, MAX_IMPORT_BYTES, 'maxBytes')

  const catalogSession = options.catalogSession ?? catalogRouter?.forSession(request.sessionId)
  if (catalogSession === undefined) {
    throw new ConnectError('CONNECT_CATALOG_UNAVAILABLE', 'spatialCatalog service is not mounted for read-only import')
  }

  const source = request.source
  let features: readonly { readonly type: 'Feature'; readonly geometry: unknown; readonly properties: Record<string, unknown> }[]
  let sourceLabel: string

  if (source.kind === 'local-geojson') {
    const filePath = assertSafeLocalFile(source.path)
    const rawStat = lstatSync(filePath)
    if (rawStat.size > maxBytes) {
      throw new ConnectError('CONNECT_IMPORT_TOO_LARGE', `local GeoJSON file (${rawStat.size} bytes) exceeds limit ${maxBytes}`)
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    features = normalizeGeoJsonFeatures(parsed, maxRows)
    sourceLabel = `connect:local-geojson:${request.resourceName}`
  } else {
    const lonField = assertReadOnlyColumn(source.lonField, 'lon', 'lonField')
    const latField = assertReadOnlyColumn(source.latField, 'lat', 'latField')
    const safeWhere = assertReadOnlyWhere(source.whereClause)
    const secretsToRedact: string[] = []
    let db: ConnectDuckDbHandle | undefined
    try {
      db = await catalogSession.openDuckDb({ readOnly: false })
      let rows: readonly Record<string, unknown>[]
      if (source.kind === 'local-parquet') {
        const filePath = assertSafeLocalFile(source.path)
        const sql = safeWhere === undefined
          ? 'SELECT * FROM read_parquet(?) LIMIT ?'
          : `SELECT * FROM read_parquet(?) WHERE (${safeWhere}) LIMIT ?`
        rows = await db.all(sql, [filePath, maxRows + 1])
        sourceLabel = `connect:local-parquet:${request.resourceName}`
      } else if (source.kind === 'postgres') {
        const resolved = secretsProvider.resolve(source.connectionId)
        if (resolved === undefined || resolved.kind !== 'postgis') {
          throw new ConnectError('CONNECT_UNKNOWN_CONNECTION', `unknown postgis connection "${source.connectionId}"`)
        }
        secretsToRedact.push(...resolved.secrets)
        const table = assertReadOnlyIdentifier(source.table, 'postgres table')
        const host = String(resolved.spec.host ?? '')
        const port = Number(resolved.spec.port ?? 5432)
        const database = String(resolved.spec.database ?? '')
        const user = String(resolved.spec.user ?? '')
        const password = resolved.envValues['password'] ?? ''
        const dsn = `dbname=${database} user=${user} password=${password} host=${host} port=${port}`
        secretsToRedact.push(dsn, password)
        const sql = safeWhere === undefined
          ? `SELECT * FROM postgres_scan(?, '', ?) LIMIT ?`
          : `SELECT * FROM postgres_scan(?, '', ?) WHERE (${safeWhere}) LIMIT ?`
        rows = await db.all(sql, [dsn, table, maxRows + 1])
        sourceLabel = `connect:postgres:${source.connectionId}:${table}`
      } else {
        const resolved = secretsProvider.resolve(source.connectionId)
        if (resolved === undefined || resolved.kind !== 'object-storage') {
          throw new ConnectError('CONNECT_UNKNOWN_CONNECTION', `unknown object-storage connection "${source.connectionId}"`)
        }
        secretsToRedact.push(...resolved.secrets)
        if (!SAFE_OBJECT_KEY_PATTERN.test(source.objectKey) || source.objectKey.includes('..')) {
          throw new ConnectError('CONNECT_IMPORT_REFUSED', 'objectKey contains unsafe path segments')
        }
        const bucket = String(resolved.spec.bucket ?? '')
        const s3Uri = `s3://${bucket}/${source.objectKey}`
        const reader = source.format === 'parquet' ? 'read_parquet' : 'read_json_auto'
        const sql = safeWhere === undefined
          ? `SELECT * FROM ${reader}(?) LIMIT ?`
          : `SELECT * FROM ${reader}(?) WHERE (${safeWhere}) LIMIT ?`
        rows = await db.all(sql, [s3Uri, maxRows + 1])
        sourceLabel = `connect:s3:${source.connectionId}:${bucket}`
      }
      if (isAborted(options.signal)) {
        throw new ConnectError('CONNECT_ABORTED', 'read-only import was aborted before publication')
      }
      if (rows.length > maxRows) {
        throw new ConnectError('CONNECT_IMPORT_TOO_LARGE', `import rows exceeded limit ${maxRows}`)
      }
      if (rows.length === 0) {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'import query returned zero rows')
      }
      features = rows.map(row => rowToFeature(row, lonField, latField))
    } catch (error: unknown) {
      if (error instanceof ConnectError) throw error
      const rawMessage = error instanceof Error ? error.message : String(error)
      throw new ConnectError('CONNECT_IMPORT_REFUSED', `DuckDB read-only import failed: ${redactSecrets(rawMessage, secretsToRedact)}`)
    } finally {
      if (db !== undefined) {
        await db.close().catch(() => {})
      }
    }
  }

  const payloadBytes = Buffer.from(JSON.stringify({ type: 'FeatureCollection', features }), 'utf8')
  if (payloadBytes.byteLength > maxBytes) {
    throw new ConnectError(
      'CONNECT_IMPORT_TOO_LARGE',
      `serialized GeoJSON payload (${payloadBytes.byteLength} bytes) exceeds limit ${maxBytes}`,
    )
  }

  const published = await catalogSession.register({
    name: request.resourceName,
    bytes: payloadBytes,
    sourceLabel,
    nativeCrs: 'EPSG:4326',
    enforceWgs84Range: true,
    authorization: catalogSession.deploymentDomain(),
    sessionId: request.sessionId,
    sourceCallSeq: request.sourceCallSeq ?? 0,
  })

  return {
    resourceRef: published.resource.ref,
    contentDigest: published.resource.contentDigest,
    featureCount: published.resource.featureCount,
    bytes: published.resource.byteCount,
    sourceKind: request.source.kind,
  }
}
