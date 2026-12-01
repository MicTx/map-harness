/**
 * Pure constants for per-session DuckDB storage layout so non-native callers
 * can reference the filename and environment override without loading
 * `@duckdb/node-api`.
 * @module @map-harness/spatial-storage/duckdb-constants
 */

/** Relative filename of the per-session DuckDB database inside `<root>/sessions/<sessionId>/`. */
export const DUCKDB_FILE_NAME = 'spatial.duckdb'

/** Optional environment variable pointing to a pre-installed local DuckDB extension directory. */
export const DUCKDB_EXTENSION_DIR_ENV = 'MAP_DUCKDB_EXTENSION_DIR'
