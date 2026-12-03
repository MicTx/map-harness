import test from 'node:test'
import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DUCKDB_FILE_NAME, StorageError } from '../src/index.ts'
import { openSessionDuckDb } from '../src/duckdb.ts'

function tempRoot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'map-duckdb-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('openSessionDuckDb creates owner-only isolated databases, runs offline SQL + Parquet, and enforces close quiescence', async t => {
  const root = tempRoot(t)
  const dbA = await openSessionDuckDb(root, 'sess-alpha')
  const dbB = await openSessionDuckDb(root, 'sess-beta')
  try {
    assert.equal(dbA.dbPath, join(root, 'sessions', 'sess-alpha', DUCKDB_FILE_NAME))
    assert.equal(dbA.hasSpatialExtension, false, 'offline load without local spatial extension stays false')
    assert.equal(lstatSync(join(root, 'sessions', 'sess-alpha')).mode & 0o777, 0o700)
    assert.equal(lstatSync(dbA.dbPath).mode & 0o777, 0o600)

    await dbA.run('CREATE TABLE pts (id INTEGER, lon DOUBLE, lat DOUBLE, tag VARCHAR)')
    await dbA.appendRows('pts', [
      [1, 120.1, 30.2, 'a'],
      [2, 120.2, 30.3, 'b'],
    ])
    const rowsA = await dbA.all('SELECT id, tag FROM pts ORDER BY id')
    assert.deepEqual(rowsA, [{ id: 1, tag: 'a' }, { id: 2, tag: 'b' }])

    // Separate session database has no visibility of sess-alpha tables.
    await assert.rejects(() => dbB.all('SELECT * FROM pts'), /does not exist|pts/i)

    // Built-in Parquet COPY + read_parquet works offline without external extensions.
    const parquetPath = join(root, 'sample.parquet')
    await dbA.run(`COPY pts TO '${parquetPath.replaceAll("'", "''")}' (FORMAT PARQUET, COMPRESSION ZSTD)`)
    const parquetRows = await dbB.all(`SELECT COUNT(*)::INTEGER AS cnt FROM read_parquet('${parquetPath.replaceAll("'", "''")}') WHERE lon > 120.15`)
    assert.deepEqual(parquetRows, [{ cnt: 1 }])

    // Close quiescence: in-flight query finishes cleanly and post-close operations reject deterministically.
    const pending = dbA.all('SELECT COUNT(*)::INTEGER AS total FROM pts')
    await Promise.all([pending, dbA.close()])
    await assert.rejects(() => dbA.all('SELECT 1'), err => err.code === 'duckdb-closed')
    await dbA.close() // idempotent
  } finally {
    await dbA.close().catch(() => {})
    await dbB.close().catch(() => {})
  }
})

test('openSessionDuckDb rejects invalid session ids, missing readOnly databases, and symlinks', async t => {
  const root = tempRoot(t)
  await assert.rejects(() => openSessionDuckDb(root, '../escape'), err => err.code === 'invalid-session-id')
  await assert.rejects(() => openSessionDuckDb(root, 'missing', { readOnly: true }), err => err.code === 'missing-session-store')

  const sessionDir = join(root, 'sessions', 'sym-sess')
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  symlinkSync('/tmp/does-not-exist.duckdb', join(sessionDir, DUCKDB_FILE_NAME))
  await assert.rejects(() => openSessionDuckDb(root, 'sym-sess'), err => err instanceof StorageError && err.code === 'duckdb-unsafe-path')

  const realTargetDir = join(root, 'real-session-dir')
  mkdirSync(realTargetDir, { recursive: true, mode: 0o700 })
  symlinkSync(realTargetDir, join(root, 'sessions', 'sym-dir'))
  await assert.rejects(() => openSessionDuckDb(root, 'sym-dir'), err => err instanceof StorageError && err.code === 'duckdb-unsafe-path')

  const rootWithSymlinkSessions = tempRoot(t)
  symlinkSync(realTargetDir, join(rootWithSymlinkSessions, 'sessions'))
  await assert.rejects(() => openSessionDuckDb(rootWithSymlinkSessions, 'any-sess'), err => err instanceof StorageError && err.code === 'duckdb-unsafe-path')
})
