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
  readonly ssl?: 'disable' | 'prefer' | 'require' | undefined
  readonly bucket?: string | undefined
  readonly endpoint?: string | undefined
  readonly region?: string | undefined
  readonly addressing?: 'path' | 'virtual-hosted' | undefined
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
const WHERE_KEYWORDS = new Set(['AND', 'OR', 'NOT', 'IS', 'NULL', 'IN', 'LIKE', 'ILIKE', 'BETWEEN', 'TRUE', 'FALSE'])
const WHERE_FORBIDDEN_WORDS = new Set([
  'SELECT', 'UNION', 'INTERSECT', 'EXCEPT', 'FROM', 'WHERE', 'JOIN', 'HAVING', 'GROUP', 'ORDER', 'LIMIT', 'OFFSET',
  'INTO', 'VALUES', 'SET', 'EXISTS', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'CAST', 'AS', 'ALL', 'ANY', 'SOME',
  'INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE', 'REPLACE', 'TRUNCATE', 'COPY', 'ATTACH', 'DETACH',
  'PRAGMA', 'CALL', 'GRANT', 'REVOKE', 'VACUUM',
])

type WhereToken =
  | { readonly kind: 'lparen' }
  | { readonly kind: 'rparen' }
  | { readonly kind: 'comma' }
  | { readonly kind: 'op'; readonly value: '=' | '!=' | '<>' | '<' | '<=' | '>' | '>=' }
  | { readonly kind: 'number'; readonly value: string }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'word'; readonly value: string; readonly upper: string }

function tokenizeWhere(input: string): WhereToken[] {
  const tokens: WhereToken[] = []
  let i = 0
  while (i < input.length) {
    const ch = input[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === '-' && input[i + 1] === '-') {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause must not contain SQL comments')
    }
    if (ch === '/' && input[i + 1] === '*') {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause must not contain SQL comments')
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' })
      i += 1
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' })
      i += 1
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma' })
      i += 1
      continue
    }
    const two = input.slice(i, i + 2)
    if (two === '!=' || two === '<>' || two === '<=' || two === '>=') {
      tokens.push({ kind: 'op', value: two })
      i += 2
      continue
    }
    if (ch === '=' || ch === '<' || ch === '>') {
      tokens.push({ kind: 'op', value: ch })
      i += 1
      continue
    }
    if (ch === "'") {
      let j = i + 1
      let decoded = ''
      let closed = false
      while (j < input.length) {
        const c = input[j]!
        if (c === "'") {
          if (input[j + 1] === "'") {
            decoded += "'"
            j += 2
            continue
          }
          closed = true
          j += 1
          break
        }
        decoded += c
        j += 1
      }
      if (!closed) {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause contains an unterminated string literal')
      }
      tokens.push({ kind: 'string', value: `'${decoded.replaceAll("'", "''")}'` })
      i = j
      continue
    }
    if (/^-?\d/.test(input.slice(i))) {
      const numMatch = /^-?\d+(?:\.\d+)?/.exec(input.slice(i))
      if (numMatch === null) {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause contains an invalid numeric literal')
      }
      const nextChar = input[i + numMatch[0].length]
      if (nextChar !== undefined && /[A-Za-z_.]/.test(nextChar)) {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause contains a malformed numeric literal')
      }
      tokens.push({ kind: 'number', value: numMatch[0] })
      i += numMatch[0].length
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const wordMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(input.slice(i))
      if (wordMatch === null) {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause contains an invalid identifier')
      }
      const word = wordMatch[0]
      const upper = word.toUpperCase()
      if (WHERE_FORBIDDEN_WORDS.has(upper)) {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', `whereClause contains forbidden SQL keyword "${word}"`)
      }
      tokens.push({ kind: 'word', value: word, upper })
      i += word.length
      continue
    }
    throw new ConnectError('CONNECT_IMPORT_REFUSED', `whereClause contains unsupported character "${ch}"`)
  }
  if (tokens.length > 256) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause exceeds maximum predicate complexity')
  }
  return tokens
}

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
  const tokens = tokenizeWhere(whereClause)
  if (tokens.length === 0) return undefined
  let cursor = 0
  const peek = (): WhereToken | undefined => tokens[cursor]
  const consume = (): WhereToken => {
    const token = tokens[cursor]
    if (token === undefined) {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause ended unexpectedly')
    }
    cursor += 1
    return token
  }
  const parseLiteral = (): string => {
    const token = consume()
    if (token.kind === 'number' || token.kind === 'string') return token.value
    if (token.kind === 'word' && (token.upper === 'TRUE' || token.upper === 'FALSE')) return token.upper
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause expected a literal value')
  }
  const parseStringLiteral = (): string => {
    const token = consume()
    if (token.kind === 'string') return token.value
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause expected a string literal')
  }
  const parsePredicate = (): string => {
    const ident = consume()
    if (ident.kind !== 'word' || WHERE_KEYWORDS.has(ident.upper) || !SAFE_COLUMN_PATTERN.test(ident.value)) {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause predicates must start with a column identifier')
    }
    if (peek()?.kind === 'lparen') {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause must not invoke functions')
    }
    const quotedCol = `"${ident.value}"`
    const next = peek()
    if (next === undefined) {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause predicate is incomplete')
    }
    if (next.kind === 'op') {
      consume()
      return `${quotedCol} ${next.value} ${parseLiteral()}`
    }
    if (next.kind === 'word' && next.upper === 'IS') {
      consume()
      let negated = false
      const maybeNot = peek()
      if (maybeNot?.kind === 'word' && maybeNot.upper === 'NOT') {
        consume()
        negated = true
      }
      const nullTok = consume()
      if (nullTok.kind !== 'word' || nullTok.upper !== 'NULL') {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause IS predicate must end with NULL')
      }
      return negated ? `${quotedCol} IS NOT NULL` : `${quotedCol} IS NULL`
    }
    let negated = false
    if (next.kind === 'word' && next.upper === 'NOT') {
      consume()
      negated = true
    }
    const kw = consume()
    if (kw.kind !== 'word') {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause expected a comparison operator')
    }
    if (kw.upper === 'IN') {
      if (consume().kind !== 'lparen') {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause IN requires a parenthesized literal list')
      }
      const values: string[] = [parseLiteral()]
      while (peek()?.kind === 'comma') {
        consume()
        values.push(parseLiteral())
        if (values.length > 64) {
          throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause IN list exceeds 64 literals')
        }
      }
      if (consume().kind !== 'rparen') {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause IN list must close with ")"')
      }
      return `${quotedCol}${negated ? ' NOT' : ''} IN (${values.join(', ')})`
    }
    if (kw.upper === 'LIKE' || kw.upper === 'ILIKE') {
      return `${quotedCol}${negated ? ' NOT' : ''} ${kw.upper} ${parseStringLiteral()}`
    }
    if (kw.upper === 'BETWEEN') {
      const low = parseLiteral()
      const andTok = consume()
      if (andTok.kind !== 'word' || andTok.upper !== 'AND') {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause BETWEEN requires AND')
      }
      const high = parseLiteral()
      return `${quotedCol}${negated ? ' NOT' : ''} BETWEEN ${low} AND ${high}`
    }
    throw new ConnectError('CONNECT_IMPORT_REFUSED', `whereClause contains unsupported operator "${kw.value}"`)
  }
  const parsePrimary = (depth: number): string => {
    if (depth > 16) {
      throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause nesting exceeds maximum depth')
    }
    const next = peek()
    if (next?.kind === 'lparen') {
      consume()
      const inner = parseOr(depth + 1)
      if (consume().kind !== 'rparen') {
        throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause has an unmatched "("')
      }
      return `(${inner})`
    }
    return parsePredicate()
  }
  const parseNot = (depth: number): string => {
    const next = peek()
    if (next?.kind === 'word' && next.upper === 'NOT') {
      consume()
      return `(NOT ${parseNot(depth + 1)})`
    }
    return parsePrimary(depth)
  }
  const parseAnd = (depth: number): string => {
    const parts = [parseNot(depth)]
    while (peek()?.kind === 'word' && (peek() as { upper: string }).upper === 'AND') {
      consume()
      parts.push(parseNot(depth))
    }
    return parts.length === 1 ? parts[0]! : `(${parts.join(' AND ')})`
  }
  const parseOr = (depth: number): string => {
    const parts = [parseAnd(depth)]
    while (peek()?.kind === 'word' && (peek() as { upper: string }).upper === 'OR') {
      consume()
      parts.push(parseAnd(depth))
    }
    return parts.length === 1 ? parts[0]! : `(${parts.join(' OR ')})`
  }
  const rendered = parseOr(0)
  if (cursor < tokens.length) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'whereClause contains trailing unexpected tokens')
  }
  return rendered
}

function assertSafeLocalFile(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'local import path must be a non-empty file path')
  }
  if (rawPath.includes('\0') || rawPath.split(/[\\/]+/).includes('..')) {
    throw new ConnectError('CONNECT_IMPORT_REFUSED', 'local import path must not traverse parent directories')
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

function parseOptionalJsonGeometry(rawGeo: string): Record<string, unknown> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawGeo)
  } catch (_nonJsonGeometry) {
    return null
  }
  if (typeof parsed === 'object' && parsed !== null && 'type' in parsed && 'coordinates' in parsed) {
    return parsed as Record<string, unknown>
  }
  return null
}

function parseFiniteCoordinate(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length === 0) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function sqlStringLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function libpqValue(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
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
    geometry = parseOptionalJsonGeometry(rawGeo)
  } else if (typeof rawGeo === 'object' && rawGeo !== null && 'type' in rawGeo && 'coordinates' in rawGeo) {
    geometry = rawGeo as Record<string, unknown>
  }

  if (geometry === null) {
    const lon = parseFiniteCoordinate(row[lonField])
    const lat = parseFiniteCoordinate(row[latField])
    if (lon !== null && lat !== null) {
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
): readonly { readonly type: 'Feature'; readonly id?: string | number; readonly geometry: unknown; readonly properties: Record<string, unknown> }[] {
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
    const item = feature as { readonly id?: unknown; readonly geometry?: unknown; readonly properties?: unknown }
    const properties = typeof item.properties === 'object' && item.properties !== null && !Array.isArray(item.properties)
      ? (item.properties as Record<string, unknown>)
      : {}
    const id = typeof item.id === 'string' || (typeof item.id === 'number' && Number.isFinite(item.id))
      ? item.id
      : undefined
    return id === undefined
      ? { type: 'Feature', geometry: item.geometry ?? null, properties }
      : { type: 'Feature', id, geometry: item.geometry ?? null, properties }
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
  let features: readonly { readonly type: 'Feature'; readonly id?: string | number; readonly geometry: unknown; readonly properties: Record<string, unknown> }[]
  let sourceLabel: string

  if (source.kind === 'local-geojson') {
    const filePath = assertSafeLocalFile(source.path)
    const rawStat = lstatSync(filePath)
    if (rawStat.size > maxBytes) {
      throw new ConnectError('CONNECT_IMPORT_TOO_LARGE', `local GeoJSON file (${rawStat.size} bytes) exceeds limit ${maxBytes}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new ConnectError('CONNECT_IMPORT_REFUSED', `local GeoJSON file is not valid JSON: ${sanitizeDetail(detail, []).slice(0, 120)}`)
    }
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
        const dotAt = table.indexOf('.')
        const pgSchema = dotAt === -1 ? 'public' : table.slice(0, dotAt)
        const pgTable = dotAt === -1 ? table : table.slice(dotAt + 1)
        const host = String(resolved.spec.host ?? '')
        const port = Number(resolved.spec.port ?? 5432)
        const database = String(resolved.spec.database ?? '')
        const user = String(resolved.spec.user ?? '')
        const password = resolved.envValues['password'] ?? ''
        const sslMode = resolved.spec.ssl ?? 'prefer'
        const dsn = `dbname=${libpqValue(database)} user=${libpqValue(user)} password=${libpqValue(password)} host=${libpqValue(host)} port=${String(port)} sslmode=${libpqValue(sslMode)}`
        secretsToRedact.push(dsn, password)
        const sql = safeWhere === undefined
          ? 'SELECT * FROM postgres_scan(?, ?, ?) LIMIT ?'
          : `SELECT * FROM postgres_scan(?, ?, ?) WHERE (${safeWhere}) LIMIT ?`
        rows = await db.all(sql, [dsn, pgSchema, pgTable, maxRows + 1])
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
        const accessKeyId = resolved.envValues['accessKeyId']
        const secretAccessKey = resolved.envValues['secretAccessKey']
        const sessionToken = resolved.envValues['sessionToken']
        if (typeof accessKeyId !== 'string' || accessKeyId.length === 0 || typeof secretAccessKey !== 'string' || secretAccessKey.length === 0) {
          throw new ConnectError('CONNECT_CREDENTIAL_MISSING', `object-storage connection "${source.connectionId}" lacks resolved credentials`)
        }
        secretsToRedact.push(accessKeyId, secretAccessKey)
        if (typeof sessionToken === 'string' && sessionToken.length > 0) secretsToRedact.push(sessionToken)
        const settings: string[] = [
          `SET s3_access_key_id = ${sqlStringLiteral(accessKeyId)};`,
          `SET s3_secret_access_key = ${sqlStringLiteral(secretAccessKey)};`,
        ]
        if (typeof sessionToken === 'string' && sessionToken.length > 0) {
          settings.push(`SET s3_session_token = ${sqlStringLiteral(sessionToken)};`)
        }
        if (typeof resolved.spec.region === 'string' && resolved.spec.region.length > 0) {
          settings.push(`SET s3_region = ${sqlStringLiteral(resolved.spec.region)};`)
        }
        if (typeof resolved.spec.endpoint === 'string' && resolved.spec.endpoint.length > 0) {
          const endpointUrl = new URL(resolved.spec.endpoint)
          settings.push(`SET s3_endpoint = ${sqlStringLiteral(endpointUrl.host)};`)
          settings.push(`SET s3_use_ssl = ${endpointUrl.protocol === 'https:' ? 'true' : 'false'};`)
        }
        if (resolved.spec.addressing === 'path' || resolved.spec.addressing === 'virtual-hosted') {
          settings.push(`SET s3_url_style = ${sqlStringLiteral(resolved.spec.addressing === 'virtual-hosted' ? 'vhost' : 'path')};`)
        }
        for (const stmt of settings) {
          await db.run(stmt)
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
        try {
          await db.close()
        } catch (_closeError) {
          // Best-effort DuckDB handle close during import teardown.
        }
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
