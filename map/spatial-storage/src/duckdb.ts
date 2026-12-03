/**
 * Per-session isolated DuckDB lifecycle over `<root>/sessions/<sessionId>/spatial.duckdb`:
 * validates session identities, enforces owner-only directory and file permissions
 * (`0700`/`0600`), disables network extension auto-install/auto-load so airgapped
 * runtimes stay strictly offline, optionally loads a pre-installed local `spatial`
 * extension, and drains in-flight queries on `close()`.
 *
 * @module @map-harness/spatial-storage/duckdb
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { blobValue, DuckDBInstance, type DuckDBAppender, type DuckDBValue } from '@duckdb/node-api'
import { StorageError } from './errors.ts'
import { assertValidSessionId, SESSIONS_DIR_NAME, sessionStoreRoot } from './sessions.ts'
import { DUCKDB_EXTENSION_DIR_ENV, DUCKDB_FILE_NAME } from './duckdb-constants.ts'

export { DUCKDB_EXTENSION_DIR_ENV, DUCKDB_FILE_NAME }

/** Parameter primitive accepted by DuckDB prepared/parameterized queries and appenders. */
export type DuckDbParamValue = string | number | boolean | bigint | Uint8Array | null

/** Structural DuckDB query interface consumable without coupling directly to `@duckdb/node-api`. */
export interface DuckDbQueryClient {
  /** Execute a query and return JSON-normalized row objects. */
  all<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly DuckDbParamValue[],
  ): Promise<readonly T[]>
  /** Execute a statement with optional positional parameters without returning rows. */
  run(sql: string, params?: readonly DuckDbParamValue[]): Promise<void>
}

/** Options for opening one session-isolated DuckDB handle. */
export interface OpenSessionDuckDbOptions {
  /** Explicit local directory holding pre-installed DuckDB extensions (checked before `MAP_DUCKDB_EXTENSION_DIR`). */
  readonly extensionDirectory?: string
  /** Open the existing database read-only when `true`. */
  readonly readOnly?: boolean
}

/** Managed handle for one session's isolated DuckDB database. */
export interface SessionDuckDbHandle extends DuckDbQueryClient {
  /** Validated session identity owning this database. */
  readonly sessionId: string
  /** Absolute path to the session's `spatial.duckdb` file. */
  readonly dbPath: string
  /** Whether the instance was opened read-only. */
  readonly readOnly: boolean
  /** Whether the local `spatial` extension loaded cleanly offline. */
  readonly hasSpatialExtension: boolean
  /** Stream-append positional rows into an existing table via DuckDB's native appender. */
  appendRows(table: string, rows: ReadonlyArray<readonly DuckDbParamValue[]>): Promise<void>
  /** Prevent new queries, await all in-flight operations, and close connection/instance synchronously. */
  close(): Promise<void>
}

function assertRegularNonSymlink(path: string, kind: 'file' | 'directory'): void {
  let info
  try {
    info = lstatSync(path)
  } catch (statError) {
    if ((statError as NodeJS.ErrnoException).code === 'ENOENT') return
    throw statError
  }
  if (info.isSymbolicLink() || (kind === 'file' ? !info.isFile() : !info.isDirectory())) {
    throw new StorageError('duckdb-unsafe-path', `refusing non-regular or symlinked DuckDB ${kind} path "${path}"`)
  }
}

function escapeSqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function findLocalSpatialExtension(dir: string, depth = 0): boolean {
  if (depth > 3) return false
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (_readError) {
    // Missing or unreadable extension directory is treated as absent extension.
    return false
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = join(dir, entry.name)
    if (entry.isFile() && entry.name === 'spatial.duckdb_extension') return true
    if (entry.isDirectory() && findLocalSpatialExtension(full, depth + 1)) return true
  }
  return false
}

function toDuckDbValues(params: readonly DuckDbParamValue[] | undefined): DuckDBValue[] | undefined {
  if (params === undefined || params.length === 0) return undefined
  return params.map(value => (value instanceof Uint8Array ? blobValue(value) : value))
}

function appendValue(appender: DuckDBAppender, value: DuckDbParamValue): void {
  if (value === null) {
    appender.appendNull()
  } else if (typeof value === 'boolean') {
    appender.appendBoolean(value)
  } else if (typeof value === 'bigint') {
    appender.appendBigInt(value)
  } else if (typeof value === 'number') {
    appender.appendDouble(value)
  } else if (typeof value === 'string') {
    appender.appendVarchar(value)
  } else {
    appender.appendBlob(value)
  }
}

/**
 * Open or create one conversation's isolated DuckDB database under
 * `<root>/sessions/<sessionId>/spatial.duckdb` with owner-only permissions
 * and strictly offline extension handling.
 * @param root - validated store root directory.
 * @param sessionId - single-segment conversation session identifier.
 * @param options - optional offline extension directory and read-only flag.
 * @returns managed session DuckDB handle with quiescent close.
 * @throws {StorageError} on invalid session ids, unsafe paths, or missing read-only databases.
 */
export async function openSessionDuckDb(
  root: string,
  sessionId: string,
  options: OpenSessionDuckDbOptions = {},
): Promise<SessionDuckDbHandle> {
  assertValidSessionId(sessionId)
  const sessionsDir = join(root, SESSIONS_DIR_NAME)
  const sessionDir = sessionStoreRoot(root, sessionId)
  assertRegularNonSymlink(sessionsDir, 'directory')
  assertRegularNonSymlink(sessionDir, 'directory')
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  assertRegularNonSymlink(sessionsDir, 'directory')
  assertRegularNonSymlink(sessionDir, 'directory')
  const dbPath = join(sessionDir, DUCKDB_FILE_NAME)
  const readOnly = options.readOnly === true
  assertRegularNonSymlink(dbPath, 'file')
  if (readOnly && !existsSync(dbPath)) {
    throw new StorageError('missing-session-store', `read-only DuckDB database does not exist for session "${sessionId}"`)
  }

  const instance = await DuckDBInstance.create(dbPath, readOnly ? { access_mode: 'READ_ONLY' } : undefined)
  let connection: Awaited<ReturnType<DuckDBInstance['connect']>> | undefined
  let closed = false
  let closing = false
  let closePromise: Promise<void> | null = null
  const inFlight = new Set<Promise<unknown>>()
  let hasSpatialExtension = false

  try {
    assertRegularNonSymlink(dbPath, 'file')
    if (!readOnly && existsSync(dbPath)) {
      chmodSync(dbPath, 0o600)
    }
    connection = await instance.connect()
    await connection.run('SET autoinstall_known_extensions = false; SET autoload_known_extensions = false;')
    const rawExtDir = options.extensionDirectory ?? process.env[DUCKDB_EXTENSION_DIR_ENV]
    if (typeof rawExtDir === 'string' && rawExtDir.length > 0 && existsSync(rawExtDir)) {
      const info = lstatSync(rawExtDir)
      if (!info.isSymbolicLink() && info.isDirectory() && findLocalSpatialExtension(rawExtDir)) {
        await connection.run(`SET extension_directory = ${escapeSqlLiteral(rawExtDir)};`)
        try {
          await connection.run('LOAD spatial;')
          hasSpatialExtension = true
        } catch (_spatialLoadError) {
          // Incompatible local spatial extension binary leaves core DuckDB + Parquet usable offline.
          hasSpatialExtension = false
        }
      }
    }
  } catch (setupError: unknown) {
    connection?.closeSync()
    instance.closeSync()
    throw setupError
  }

  const activeConnection = connection
  const track = <T>(work: () => Promise<T>): Promise<T> => {
    if (closing || closed) {
      return Promise.reject(new StorageError('duckdb-closed', `DuckDB handle for session "${sessionId}" is closed`))
    }
    const promise = work()
    inFlight.add(promise)
    promise.then(
      () => inFlight.delete(promise),
      () => inFlight.delete(promise),
    )
    return promise
  }

  return {
    sessionId,
    dbPath,
    readOnly,
    hasSpatialExtension,
    run: (sql, params) => track(async () => {
      await activeConnection.run(sql, toDuckDbValues(params))
    }),
    all: (sql, params) => track(async () => {
      const reader = await activeConnection.runAndReadAll(sql, toDuckDbValues(params))
      return reader.getRowObjectsJson() as Record<string, unknown>[] as never
    }),
    appendRows: (table, rows) => track(async () => {
      const appender = await activeConnection.createAppender(table)
      try {
        for (const row of rows) {
          for (const value of row) appendValue(appender, value)
          appender.endRow()
        }
        appender.flushSync()
      } finally {
        appender.closeSync()
      }
    }),
    close: async () => {
      if (closePromise !== null) return closePromise
      closing = true
      closePromise = (async () => {
        if (inFlight.size > 0) {
          await Promise.allSettled([...inFlight])
        }
        if (!closed) {
          closed = true
          activeConnection.closeSync()
          instance.closeSync()
        }
      })()
      return closePromise
    },
  }
}
