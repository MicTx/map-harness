/**
 * Optional DuckDB bridge for building distance-band spatial weight matrices
 * directly from coordinate rows stored in an isolated session DuckDB table,
 * keeping `@map-harness/spatial-statistics` free of native addon imports.
 *
 * @module @map-harness/spatial-statistics/duckdb-weights
 */
import type { Standardization, WeightSpec } from './contract.ts'
import { StatisticsError } from './errors.ts'
import { buildWeightMatrix, type LonLat, type WeightMatrix } from './weights.ts'

/** Minimal structural DuckDB query face compatible with `@map-harness/spatial-storage/duckdb`. */
export interface DuckDbWeightQueryClient {
  /** Execute a read query and return row objects carrying numeric `lon` and `lat` columns. */
  all<T extends Record<string, unknown> = Record<string, unknown>>(sql: string): Promise<readonly T[]>
}

const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u

/**
 * Load ordered `(lon, lat)` coordinates from a DuckDB table and build the exact
 * distance-band {@link WeightMatrix} using the spatial grid neighbor index.
 * @param client - structural DuckDB query client.
 * @param tableName - validated table name carrying numeric `i`, `lon`, `lat` columns.
 * @param spec - distance-band specification and weight standardization.
 * @returns built weight matrix with identical semantics to {@link buildWeightMatrix}.
 * @throws {StatisticsError} when `tableName` is unsafe or any row holds non-finite coordinates.
 */
export async function buildWeightMatrixFromDuckDb(
  client: DuckDbWeightQueryClient,
  tableName: string,
  spec: { weights: WeightSpec; standardization: Standardization },
): Promise<WeightMatrix> {
  if (!SAFE_IDENTIFIER.test(tableName)) {
    throw new StatisticsError('STATS_INVALID_INPUT', `unsafe DuckDB table identifier ${JSON.stringify(tableName)}`)
  }
  const rows = await client.all<{ lon?: unknown; lat?: unknown }>(
    `SELECT lon::DOUBLE AS lon, lat::DOUBLE AS lat FROM ${tableName} ORDER BY i`,
  )
  const coordinates: LonLat[] = rows.map((row, idx) => {
    const lon = typeof row.lon === 'number' ? row.lon : Number(row.lon)
    const lat = typeof row.lat === 'number' ? row.lat : Number(row.lat)
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
      throw new StatisticsError('STATS_INVALID_INPUT', `DuckDB row ${idx} carries non-finite coordinates`)
    }
    return [lon, lat] as const
  })
  return buildWeightMatrix(coordinates, spec)
}
