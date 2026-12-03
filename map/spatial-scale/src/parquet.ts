/**
 * Native DuckDB GeoParquet chunk writer and query reader extending
 * `@map-harness/spatial-scale`'s immutable versioned store while preserving
 * read-only compatibility with legacy `.ndjson` chunk versions.
 *
 * @module @map-harness/spatial-scale/parquet
 */
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openSessionDuckDb, type OpenSessionDuckDbOptions, type SessionDuckDbHandle } from '@map-harness/spatial-storage/duckdb'
import {
  manifestDigestOf,
  SCALE_METHOD_VERSION,
  scaleRefOf,
  validateScaleRead,
  renderScaleIssues,
  type ScaleAggregate,
  type ScaleBudgets,
  type ScaleChunkEntry,
  type ScaleReadRequest,
  type ScaleResourceManifest,
} from './contract.ts'
import {
  bboxIntersects,
  bboxOfRows,
  chunkFileName,
  chunkFormatOf,
  digestDir,
  firstPosition,
  manifestBboxOf,
  openScaleStore,
  readManifestAt,
  readVerifiedChunk,
  round6,
  rowOf,
  schemaOf,
  timeRangeOf,
  tileBboxOf,
  validateScaleIngestInput,
  ScaleStoreError,
  type ScaleAdmissionGate,
  type ScaleIngestInput,
  type ScaleIngestResult,
  type ScaleObjectStore,
  type ScaleQueryResult,
  type ScaleRangeResult,
  type ScaleReadResult,
  type ScaleSampleRow,
  type ScaleStoreOptions,
  type ScaleTileResult,
  type StoredScaleRow,
} from './store.ts'

/** Options accepted by {@link openGeoParquetScaleStore}. */
export interface GeoParquetScaleStoreOptions extends ScaleStoreOptions {
  /** Optional DuckDB session opener override for testing. */
  readonly openDuckDb?: typeof openSessionDuckDb
}

/** Scale store handle augmented with native DuckDB GeoParquet ingest and async SQL read pushdown. */
export interface GeoParquetScaleObjectStore extends ScaleObjectStore {
  /** Ingest one immutable feature version as ZSTD-compressed Parquet row-group chunks. */
  ingestParquet(input: ScaleIngestInput): Promise<ScaleIngestResult>
  /** Read a committed `.parquet` or legacy `.ndjson` scale version under explicit budgets. */
  readAsync(ref: string, read: ScaleReadRequest, authorization: string, budgets: ScaleBudgets): Promise<ScaleReadResult>
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function sqlParquetList(paths: readonly string[]): string {
  return `[${paths.map(sqlLiteral).join(', ')}]`
}

function rowBbox(row: StoredScaleRow): [number | null, number | null, number | null, number | null] {
  const bbox = bboxOfRows([row])
  if (bbox === null) return [null, null, null, null]
  return [bbox[0], bbox[1], bbox[2], bbox[3]]
}

function toSampleRow(row: Record<string, unknown>): ScaleSampleRow {
  const index = typeof row.i === 'number' && Number.isFinite(row.i) ? row.i : Number(row.i ?? 0)
  const lon = typeof row.lon === 'number' && Number.isFinite(row.lon) ? round6(row.lon) : null
  const lat = typeof row.lat === 'number' && Number.isFinite(row.lat) ? round6(row.lat) : null
  const value = typeof row.value === 'number' && Number.isFinite(row.value) ? round6(row.value) : null
  return { index, lon, lat, value }
}

function sqlOperator(op: string): string {
  switch (op) {
    case '>': return '>'
    case '>=': return '>='
    case '<': return '<'
    case '<=': return '<='
    case '==': return '='
    case '!=': return '!='
    default: throw new ScaleStoreError('SCALE_INVALID_INPUT', `op "${op}" is not a scale comparison`)
  }
}

function valueExpressionForField(field: string): string {
  if (field === 'value') return 'value'
  if (!/^[A-Za-z0-9_.-]{1,128}$/u.test(field)) {
    throw new ScaleStoreError('SCALE_INVALID_INPUT', `field "${field}" carries unsupported characters`)
  }
  const path = `$.${field}`
  return `CASE WHEN json_type(properties_json, ${sqlLiteral(path)}) IN ('UBIGINT', 'BIGINT', 'DOUBLE', 'HUGEINT', 'FLOAT', 'INTEGER', 'SMALLINT', 'TINYINT') THEN TRY_CAST(json_extract(properties_json, ${sqlLiteral(path)}) AS DOUBLE) ELSE NULL END`
}

function enforceParquetAdmissionGate(
  gate: ScaleAdmissionGate | undefined,
  proposal: { readonly scanRows?: number; readonly displayBytes?: number },
): void {
  if (gate === undefined) return
  const decision = gate.checkScaleBudget(proposal)
  if (decision.status === 'refused') {
    throw new ScaleStoreError(
      'SCALE_TOO_LARGE',
      `operation refused by runtime perf budget (${decision.code}: ${decision.projected} > ${decision.limit})`,
    )
  }
}

async function readParquetRange(
  storeRoot: string,
  dir: string,
  manifest: ScaleResourceManifest,
  read: { fromChunk: number; chunks: number },
  budgets: ScaleBudgets,
  duckOptions: OpenSessionDuckDbOptions,
  openDuckDb: typeof openSessionDuckDb,
): Promise<ScaleRangeResult> {
  const last = Math.min(read.fromChunk + read.chunks, manifest.chunks.length)
  const window = manifest.chunks.slice(read.fromChunk, last)
  if (window.length === 0) {
    throw new ScaleStoreError('SCALE_INVALID_INPUT', `chunk window [${read.fromChunk}, ${last}) is outside the version's ${manifest.chunks.length} chunks`)
  }
  const windowBytes = window.reduce((total, chunk) => total + chunk.bytes, 0)
  const windowRows = window.reduce((total, chunk) => total + chunk.rows, 0)
  if (windowBytes > budgets.maxBytesPerRead) {
    throw new ScaleStoreError('SCALE_TOO_LARGE', `range window carries ${windowBytes} bytes, over the ${budgets.maxBytesPerRead}-byte read budget`)
  }
  if (windowRows > budgets.maxRowsPerRead) {
    throw new ScaleStoreError('SCALE_TOO_LARGE', `range window carries ${windowRows} rows, over the ${budgets.maxRowsPerRead}-row read budget`)
  }
  const chunkPaths: string[] = []
  let bytesScanned = 0
  for (const entry of window) {
    const verified = readVerifiedChunk(dir, entry)
    bytesScanned += verified.byteLength
    chunkPaths.push(join(dir, 'chunks', chunkFileName(entry.index, 'geoparquet')))
  }
  const staged = mkdtempSync(join(storeRoot, 'staging', 'read-'))
  let db: SessionDuckDbHandle | undefined
  try {
    db = await openDuckDb(staged, 'read', duckOptions)
    const sampleRows = await db.all(
      `SELECT i, lon, lat, value FROM read_parquet(${sqlParquetList(chunkPaths)}) ORDER BY i LIMIT ${budgets.maxRowsPerRead}`,
    )
    const nextChunk = read.fromChunk + window.length
    return {
      kind: 'range',
      chunks: window,
      rowsScanned: windowRows,
      bytesScanned,
      sample: sampleRows.map(toSampleRow),
      nextChunk,
      exhausted: nextChunk >= manifest.chunks.length,
    }
  } finally {
    await db?.close()
    rmSync(staged, { recursive: true, force: true })
  }
}

async function readParquetTile(
  storeRoot: string,
  dir: string,
  manifest: ScaleResourceManifest,
  read: { z: number; x: number; y: number },
  budgets: ScaleBudgets,
  duckOptions: OpenSessionDuckDbOptions,
  openDuckDb: typeof openSessionDuckDb,
): Promise<ScaleTileResult> {
  const manifestBbox = manifestBboxOf(manifest)
  if (manifestBbox === null) {
    throw new ScaleStoreError('SCALE_INVALID_INPUT', 'the version carries no griddable coordinates')
  }
  const cells = 2 ** read.z
  if (read.x >= cells || read.y >= cells) {
    throw new ScaleStoreError('SCALE_INVALID_INPUT', `tile ${read.z}/${read.x}/${read.y} is outside the ${cells}×${cells} extent grid`)
  }
  const tileBbox = tileBboxOf(manifestBbox, read.z, read.x, read.y)
  const survivors = manifest.chunks.filter(chunk => chunk.bbox === null || bboxIntersects(chunk.bbox, tileBbox))
  const chunkPaths: string[] = []
  let rowsScanned = 0
  for (const entry of survivors) {
    readVerifiedChunk(dir, entry)
    rowsScanned += entry.rows
    chunkPaths.push(join(dir, 'chunks', chunkFileName(entry.index, 'geoparquet')))
  }
  let matches = 0
  let sample: ScaleSampleRow[] = []
  if (chunkPaths.length > 0) {
    const staged = mkdtempSync(join(storeRoot, 'staging', 'read-'))
    let db: SessionDuckDbHandle | undefined
    try {
      db = await openDuckDb(staged, 'read', duckOptions)
      const predicate = `lon IS NOT NULL AND lat IS NOT NULL AND lon >= ${tileBbox[0]} AND lon <= ${tileBbox[2]} AND lat >= ${tileBbox[1]} AND lat <= ${tileBbox[3]}`
      const source = `read_parquet(${sqlParquetList(chunkPaths)})`
      const countRows = await db.all<{ matches: number }>(`SELECT COUNT(*)::INTEGER AS matches FROM ${source} WHERE ${predicate}`)
      matches = Number(countRows[0]?.matches ?? 0)
      const rows = await db.all(`SELECT i, lon, lat, value FROM ${source} WHERE ${predicate} ORDER BY i LIMIT ${budgets.maxRowsPerRead}`)
      sample = rows.map(toSampleRow)
    } finally {
      await db?.close()
      rmSync(staged, { recursive: true, force: true })
    }
  }
  return {
    kind: 'tile',
    z: read.z,
    x: read.x,
    y: read.y,
    bbox: tileBbox.map(value => round6(value)) as [number, number, number, number],
    chunksRead: survivors.length,
    chunksPruned: manifest.chunks.length - survivors.length,
    rowsScanned,
    matches,
    sample,
    truncated: matches > budgets.maxRowsPerRead,
  }
}

async function scanParquetQuery(
  storeRoot: string,
  dir: string,
  manifest: ScaleResourceManifest,
  read: { field: string; op: string; value: number },
  budgets: ScaleBudgets,
  duckOptions: OpenSessionDuckDbOptions,
  openDuckDb: typeof openSessionDuckDb,
): Promise<ScaleQueryResult> {
  const chunkPaths: string[] = []
  let rowsScanned = 0
  for (const entry of manifest.chunks) {
    readVerifiedChunk(dir, entry)
    rowsScanned += entry.rows
    chunkPaths.push(join(dir, 'chunks', chunkFileName(entry.index, 'geoparquet')))
  }
  if (!Number.isFinite(read.value)) {
    throw new ScaleStoreError('SCALE_INVALID_INPUT', 'query value must be finite')
  }
  const valueExpr = valueExpressionForField(read.field)
  const operator = sqlOperator(read.op)
  if (chunkPaths.length === 0) {
    return {
      kind: 'query',
      field: read.field,
      op: read.op,
      value: read.value,
      chunksRead: 0,
      rowsScanned: 0,
      matches: 0,
      aggregate: { count: 0, sum: 0, min: 0, max: 0 },
      sample: [],
      truncated: false,
    }
  }
  const staged = mkdtempSync(join(storeRoot, 'staging', 'read-'))
  let db: SessionDuckDbHandle | undefined
  try {
    db = await openDuckDb(staged, 'read', duckOptions)
    const source = `read_parquet(${sqlParquetList(chunkPaths)})`
    const predicate = `${valueExpr} IS NOT NULL AND isfinite(${valueExpr}) AND ${valueExpr} ${operator} ${read.value}`
    const aggRows = await db.all<{ count: number; sum: number | null; min: number | null; max: number | null }>(
      `SELECT COUNT(*)::INTEGER AS count, SUM(${valueExpr})::DOUBLE AS sum, MIN(${valueExpr})::DOUBLE AS min, MAX(${valueExpr})::DOUBLE AS max FROM ${source} WHERE ${predicate}`,
    )
    const aggRow = aggRows[0]
    const count = Number(aggRow?.count ?? 0)
    const aggregate: ScaleAggregate = count === 0
      ? { count: 0, sum: 0, min: 0, max: 0 }
      : {
          count,
          sum: Number(aggRow?.sum ?? 0),
          min: Number(aggRow?.min ?? 0),
          max: Number(aggRow?.max ?? 0),
        }
    const sampleRows = count === 0
      ? []
      : await db.all(
          `SELECT i, lon, lat, (${valueExpr})::DOUBLE AS value FROM ${source} WHERE ${predicate} ORDER BY i LIMIT ${budgets.scanSampleRows}`,
        )
    return {
      kind: 'query',
      field: read.field,
      op: read.op,
      value: read.value,
      chunksRead: manifest.chunks.length,
      rowsScanned,
      matches: count,
      aggregate,
      sample: sampleRows.map(toSampleRow),
      truncated: count > budgets.scanSampleRows,
    }
  } finally {
    await db?.close()
    rmSync(staged, { recursive: true, force: true })
  }
}

/**
 * Open one scale store with native DuckDB GeoParquet ingest and SQL-pushdown
 * read support alongside synchronous legacy `.ndjson` operations.
 * @param root - the scale store root directory (created when absent).
 * @param duckDbOptions - optional offline DuckDB extension directory configuration.
 * @param storeOptions - optional runtime admission gate and DuckDB session opener override.
 * @returns the GeoParquet-capable scale object store handle.
 */
export function openGeoParquetScaleStore(
  root: string,
  duckDbOptions: OpenSessionDuckDbOptions = {},
  storeOptions: GeoParquetScaleStoreOptions = {},
): GeoParquetScaleObjectStore {
  const base = openScaleStore(root, storeOptions)
  const openDuckDb = storeOptions.openDuckDb ?? openSessionDuckDb

  const ingestParquet = async (input: ScaleIngestInput): Promise<ScaleIngestResult> => {
    validateScaleIngestInput(input)
    enforceParquetAdmissionGate(storeOptions.admissionGate, { scanRows: input.features.length })
    const rows = input.features.map((feature, index) => rowOf(feature, index))
    const schema = schemaOf(rows)
    const timeRange = timeRangeOf(rows, input.timeField)

    const contentHash = createHash('sha256').update('geoparquet@1\n')
    for (const row of rows) {
      contentHash.update(JSON.stringify(row))
      contentHash.update('\n')
    }
    const contentDigest = contentHash.digest('hex')
    const versionDir = join(root, 'versions', input.resourceId, digestDir(contentDigest))
    const existingManifest = readManifestAt(versionDir)
    if (existingManifest !== null) {
      if (existingManifest.contentDigest !== contentDigest) {
        throw new ScaleStoreError('SCALE_CONFLICT', `version directory "${digestDir(contentDigest)}" carries a different content digest`)
      }
      return {
        ref: scaleRefOf(input.resourceId, contentDigest),
        contentDigest,
        manifestDigest: manifestDigestOf(existingManifest),
        manifest: existingManifest,
        deduplicated: true,
      }
    }

    const staged = mkdtempSync(join(root, 'staging', 'ingest-'))
    try {
      const chunks: ScaleChunkEntry[] = []
      let totalBytes = 0
      const db = await openDuckDb(staged, 'ingest', duckDbOptions)
      try {
        await db.run(
          'CREATE TABLE scale_chunk (i INTEGER, lon DOUBLE, lat DOUBLE, minx DOUBLE, miny DOUBLE, maxx DOUBLE, maxy DOUBLE, value DOUBLE, geometry_json VARCHAR, properties_json VARCHAR)',
        )
        for (let start = 0; start < rows.length; start += input.chunkRows) {
          const slice = rows.slice(start, start + input.chunkRows)
          await db.run('DELETE FROM scale_chunk')
          await db.appendRows('scale_chunk', slice.map(row => {
            const [lon, lat] = firstPosition(row.g as { coordinates?: unknown } | null)
            const [minx, miny, maxx, maxy] = rowBbox(row)
            const rawValue = row.p.value
            const numericValue = typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : null
            return [
              row.i,
              lon,
              lat,
              minx,
              miny,
              maxx,
              maxy,
              numericValue,
              JSON.stringify(row.g),
              JSON.stringify(row.p),
            ]
          }))
          const fileName = chunkFileName(chunks.length, 'geoparquet')
          const stagedFile = join(staged, fileName)
          await db.run(`COPY scale_chunk TO ${sqlLiteral(stagedFile)} (FORMAT PARQUET, COMPRESSION ZSTD)`)
          chmodSync(stagedFile, 0o600)
          const bytes = readFileSync(stagedFile)
          chunks.push({
            index: chunks.length,
            rows: slice.length,
            bytes: bytes.byteLength,
            digest: createHash('sha256').update(bytes).digest('hex'),
            bbox: bboxOfRows(slice),
            format: 'geoparquet',
          })
          totalBytes += bytes.byteLength
        }
      } finally {
        await db.close()
      }

      const manifest: ScaleResourceManifest = {
        methodVersion: SCALE_METHOD_VERSION,
        resourceId: input.resourceId,
        sourceRef: input.sourceRef,
        sourceDigest: input.sourceDigest,
        contentDigest,
        nativeCrs: input.nativeCrs,
        schema,
        timeRange,
        authorization: input.authorization,
        chunkRows: input.chunkRows,
        chunks,
        totalBytes,
        ingestedAt: new Date().toISOString(),
      }

      mkdirSync(join(versionDir, 'chunks'), { recursive: true, mode: 0o700 })
      for (const chunk of chunks) {
        const fileName = chunkFileName(chunk.index, 'geoparquet')
        renameSync(join(staged, fileName), join(versionDir, 'chunks', fileName))
      }
      const stagedManifest = join(staged, 'manifest.json')
      writeFileSync(stagedManifest, JSON.stringify(manifest), { mode: 0o600 })
      renameSync(stagedManifest, join(versionDir, 'manifest.json'))
      return {
        ref: scaleRefOf(input.resourceId, contentDigest),
        contentDigest,
        manifestDigest: manifestDigestOf(manifest),
        manifest,
        deduplicated: false,
      }
    } finally {
      rmSync(staged, { recursive: true, force: true })
    }
  }

  const readAsync = async (
    ref: string,
    read: ScaleReadRequest,
    authorization: string,
    budgets: ScaleBudgets,
  ): Promise<ScaleReadResult> => {
    const issues = validateScaleRead(read)
    if (issues.length > 0) {
      throw new ScaleStoreError('SCALE_INVALID_INPUT', `read rejected: ${renderScaleIssues(issues)}`)
    }
    const { manifest, dir } = base.readVersion(ref, authorization)
    const hasParquet = manifest.chunks.some(chunk => chunkFormatOf(chunk) === 'geoparquet')
    if (!hasParquet) {
      return base.read(ref, read, authorization, budgets)
    }
    if (storeOptions.admissionGate !== undefined) {
      const plannedRows = read.kind === 'range'
        ? manifest.chunks.slice(read.fromChunk, read.fromChunk + read.chunks).reduce((sum, chunk) => sum + chunk.rows, 0)
        : read.kind === 'query'
          ? manifest.schema.featureCount
          : Math.min(budgets.maxRowsPerRead, manifest.schema.featureCount)
      enforceParquetAdmissionGate(storeOptions.admissionGate, { scanRows: plannedRows, displayBytes: budgets.maxBytesPerRead })
    }
    if (read.kind === 'range') return readParquetRange(root, dir, manifest, read, budgets, duckDbOptions, openDuckDb)
    if (read.kind === 'tile') return readParquetTile(root, dir, manifest, read, budgets, duckDbOptions, openDuckDb)
    return scanParquetQuery(root, dir, manifest, read, budgets, duckDbOptions, openDuckDb)
  }

  return {
    ...base,
    ingestParquet,
    readAsync,
  }
}
