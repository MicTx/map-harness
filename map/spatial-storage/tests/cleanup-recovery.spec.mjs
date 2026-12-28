/** Exercise cleanup across SQLite rollback, committed deletion and interrupted file recovery. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs, { existsSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { StatementSync } from 'node:sqlite'
import { test } from 'node:test'
import { createBackup, restoreBackup } from '../src/backup.ts'
import { executeCleanup, planCleanup, registerStaging, releaseStaging } from '../src/cleanup.ts'
import { acquireLease } from '../src/leases.ts'
import { StorageError } from '../src/errors.ts'
import { isReleased, releaseVersion } from '../src/gc.ts'
import { dryRunStoreMigration, migrateStore } from '../src/migrate.ts'
import { verifyStore } from '../src/recovery.ts'
import { openStoreDatabase, storeDbPath } from '../src/schema.ts'
import { freshStore, seedPublishedArtifact, seedPublishedResource, trackedTmpDir } from './support.mjs'

const bytes = '原始字节\0✓'

function fixture(t, kind = 'resource') {
  const dir = trackedTmpDir('store-cleanup-recovery')
  t.after(() => dir.dispose())
  const root = dir.path
  const dbPath = storeDbPath(root)
  const trash = join(root, 'trash')
  const target = { kind, id: 'version' }
  const db = freshStore(root)
  let relativePath
  try {
    if (kind === 'staging') {
      relativePath = 'staging/暂存.tmp'
      target.id = registerStaging(db, { relativePath, ownerSessionId: 'test' })
      writeFileSync(join(root, relativePath), bytes)
      releaseStaging(db, target.id)
    } else {
      const seed = kind === 'resource' ? seedPublishedResource : seedPublishedArtifact
      relativePath = seed(root, db, target.id, bytes, { relativePath: 'files/示例/a.b/地点.geojson' }).relativePath
      releaseVersion(db, target)
    }
  } finally {
    db.close()
  }
  return { root, dbPath, trash, target, relativePath, file: join(root, relativePath) }
}

const moduleUrl = name => JSON.stringify(new URL(`../src/${name}.ts`, import.meta.url).href)

function expectKilled(script, ...args) {
  const child = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script, ...args], {
    encoding: 'utf8', timeout: 30_000,
  })
  assert.equal(child.signal, 'SIGKILL', child.error?.message ?? child.stderr)
}

function interrupt(f, when) {
  expectKilled(`
    import { existsSync } from 'node:fs'
    import { openStoreDatabase, storeDbPath } from ${moduleUrl('schema')}
    import { acquireLease } from ${moduleUrl('leases')}
    import { planCleanup, executeCleanup } from ${moduleUrl('cleanup')}
    const [root, file, when] = process.argv.slice(1)
    const db = openStoreDatabase(storeDbPath(root))
    const lease = acquireLease(db, { scope: 'cleanup', owner: 'interrupted', ttlMs: 60000 })
    // Force dirty pages onto disk before COMMIT so the next open needs SQLite rollback.
    if (when === 'before-with-spill') db.exec('PRAGMA cache_size = 1; PRAGMA cache_spill = 1')
    const exec = db.exec.bind(db)
    db.exec = sql => {
      if (sql !== 'COMMIT' || existsSync(file)) return exec(sql)
      if (when === 'after') exec(sql)
      process.kill(process.pid, 'SIGKILL')
    }
    executeCleanup(root, db, planCleanup(root, db), lease)
  `, f.root, f.file, when)
  assert.equal(existsSync(f.file), false)
  const entries = readdirSync(f.trash)
  assert.equal(entries.length, 1)
  const moved = join(f.trash, entries[0])
  assert.equal(readFileSync(moved, 'utf8'), bytes)
  return moved
}

function assertState(f, present) {
  const db = openStoreDatabase(f.dbPath)
  try {
    assert.equal(db.isTransaction, false)
    const table = { staging: 'staging', resource: 'catalog_resources', artifact: 'artifacts' }[f.target.kind]
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, Number(present))
    if (f.target.kind !== 'staging') assert.equal(isReleased(db, f.target), present)
    if (present) assert.equal(readFileSync(f.file, 'utf8'), bytes)
    else assert.equal(existsSync(f.file), false)
    assert.deepEqual(readdirSync(f.trash), [])
  } finally {
    db.close()
  }
}

for (const kind of ['resource', 'artifact', 'staging']) {
  test(`writable open restores ${kind} bytes after process death before commit`, t => {
    const f = fixture(t, kind)
    interrupt(f, 'before')
    assertState(f, true)
    assertState(f, true)
    if (kind !== 'staging') assert.deepEqual(verifyStore(f.root).summary, { ok: 1, unavailable: 0 })
  })

  test(`writable open finishes ${kind} deletion after process death after commit`, t => {
    const f = fixture(t, kind)
    interrupt(f, 'after')
    assertState(f, false)
    assertState(f, false)
  })
}

function interruptWithJournal(f) {
  const moved = interrupt(f, 'before-with-spill')
  const journal = `${f.dbPath}-journal`
  const databaseBytes = readFileSync(f.dbPath)
  const journalBytes = readFileSync(journal)
  return () => {
    assert.deepEqual(readFileSync(f.dbPath), databaseBytes)
    assert.deepEqual(readFileSync(journal), journalBytes)
    assert.equal(readFileSync(moved, 'utf8'), bytes)
    assert.equal(existsSync(f.file), false)
    assertState(f, true)
    assert.equal(existsSync(journal), false)
    assert.deepEqual(verifyStore(f.root).summary, { ok: 1, unavailable: 0 })
    assert.deepEqual(dryRunStoreMigration(f.dbPath).pending, [])
  }
}

/** Start the other process only after the real statement has released its read lock. */
function interruptAfterRead(t, f, method, sql) {
  const original = StatementSync.prototype[method]
  let verifyRecovery
  const stub = t.mock.method(StatementSync.prototype, method, function (...args) {
    const result = original.apply(this, args)
    if (this.sourceSQL.includes(sql)) {
      stub.mock.restore()
      verifyRecovery = interruptWithJournal(f)
    }
    return result
  })
  return () => {
    assert.ok(verifyRecovery, 'the reader reached the interruption point')
    verifyRecovery()
  }
}

function assertPendingReport(report, root) {
  assert.deepEqual(report, {
    root,
    store: 'pending-rollback',
    storeSchemaVersion: null,
    entries: [],
    summary: { ok: 0, unavailable: 0 },
  })
}

function pendingRollback(error) {
  return error instanceof StorageError && error.code === 'pending-rollback' && error.cause?.errcode === 776
}

test('read-only checks report pending rollback and leave both the journal and trash for writable recovery', t => {
  const f = fixture(t)
  const verifyRecovery = interruptWithJournal(f)
  assertPendingReport(verifyStore(f.root), f.root)
  assert.throws(() => dryRunStoreMigration(f.dbPath), pendingRollback)
  verifyRecovery()
})

test('a crash between catalog queries discards partial results and lets the next store verify', t => {
  const f = fixture(t)
  const neighbor = fixture(t)
  const verifyRecovery = interruptAfterRead(t, f, 'all', 'FROM catalog_resources')
  const [interrupted, healthy] = [f, neighbor].map(store => verifyStore(store.root))
  assertPendingReport(interrupted, f.root)
  assert.equal(healthy.store, 'ok')
  assert.deepEqual(healthy.summary, { ok: 1, unavailable: 0 })
  verifyRecovery()
})

test('a crash between the schema check and the migration preview preserves the rollback cause', t => {
  const f = fixture(t)
  const verifyRecovery = interruptAfterRead(t, f, 'get', 'PRAGMA user_version')
  assert.throws(() => dryRunStoreMigration(f.dbPath), pendingRollback)
  verifyRecovery()
})

test('a crash during the destination version check preserves newly restored bytes across recovery and retry', t => {
  const f = fixture(t, 'staging')
  const db = openStoreDatabase(f.dbPath)
  const content = 'backup-only bytes'
  let restored
  let bundle
  try {
    const row = seedPublishedResource(f.root, db, 'backup', content)
    restored = join(f.root, row.relativePath)
    bundle = createBackup(f.root, db)
  } finally {
    db.close()
  }
  rmSync(restored)
  assert.equal(existsSync(restored), false)
  const verifyRecovery = interruptAfterRead(t, f, 'get', 'PRAGMA user_version')
  assert.throws(() => restoreBackup(bundle.bundlePath, f.root), pendingRollback)
  assert.equal(readFileSync(restored, 'utf8'), content)
  verifyRecovery()
  assert.equal(readFileSync(restored, 'utf8'), content)
  const retry = restoreBackup(bundle.bundlePath, f.root)
  assert.deepEqual(retry.files.map(file => file.status), ['kept-identical'])
  assert.equal(retry.database.status, 'conflict-kept-existing')
  assert.equal(readFileSync(restored, 'utf8'), content)
})

test('a file moved after inspection but before hashing does not interrupt the rest of the sweep', t => {
  const f = fixture(t, 'artifact')
  const neighbor = fixture(t)
  const db = openStoreDatabase(f.dbPath)
  try {
    seedPublishedResource(f.root, db, 'healthy', 'intact')
  } finally {
    db.close()
  }

  const lstat = fs.lstatSync
  let moved
  const stub = t.mock.method(fs, 'lstatSync', (file, ...args) => {
    const stats = lstat(file, ...args)
    if (file === f.file && !moved) moved = interrupt(f, 'before')
    return stats
  })
  syncBuiltinESMExports()
  try {
    const [affected, healthy] = [f, neighbor].map(store => verifyStore(store.root))
    assert.equal(affected.store, 'ok')
    assert.deepEqual(affected.entries.map(entry => [entry.id, entry.status]), [
      ['healthy', 'ok'],
      [f.target.id, 'missing-file'],
    ])
    assert.deepEqual(affected.summary, { ok: 1, unavailable: 1 })
    assert.equal(healthy.store, 'ok')
    assert.deepEqual(healthy.summary, { ok: 1, unavailable: 0 })
  } finally {
    stub.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(existsSync(f.file), false)
  assert.equal(readFileSync(moved, 'utf8'), bytes)
  assertState(f, true)
  assert.deepEqual(verifyStore(f.root).summary, { ok: 2, unavailable: 0 })
})

test('read-only checks can inspect committed rows while a live writer owns the journal', t => {
  const f = fixture(t)
  const db = openStoreDatabase(f.dbPath)
  try {
    db.exec('BEGIN IMMEDIATE')
    db.exec('DELETE FROM catalog_resources')
    assert.equal(existsSync(`${f.dbPath}-journal`), true)
    const report = verifyStore(f.root)
    assert.equal(report.store, 'ok')
    assert.deepEqual(report.summary, { ok: 1, unavailable: 0 })
    assert.deepEqual(dryRunStoreMigration(f.dbPath).pending, [])
    assert.equal(db.isTransaction, true)
  } finally {
    db.close()
  }
})

test('recovery survives a second process death between relinking and removing the trash name', t => {
  const f = fixture(t)
  const moved = interrupt(f, 'before')
  expectKilled(`
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    import { openStoreDatabase } from ${moduleUrl('schema')}
    const link = fs.linkSync
    fs.linkSync = (from, to) => {
      link(from, to)
      if (to === process.argv[2]) process.kill(process.pid, 'SIGKILL')
    }
    syncBuiltinESMExports()
    openStoreDatabase(process.argv[1]).close()
  `, f.dbPath, f.file)
  assert.equal(readFileSync(f.file, 'utf8'), bytes)
  assert.equal(readFileSync(moved, 'utf8'), bytes)
  assertState(f, true)
  assertState(f, true)
})

test('an existing connection recovers before a stale plan can retire the missing row', t => {
  const f = fixture(t)
  const db = openStoreDatabase(f.dbPath)
  try {
    const prior = planCleanup(f.root, db)
    interrupt(f, 'before')
    const lease = db.prepare("SELECT lease_id AS leaseId FROM leases WHERE scope = 'cleanup'").get()
    const result = executeCleanup(f.root, db, prior, lease)
    assert.deepEqual(result, [{ kind: 'published-version', target: f.relativePath, action: 'kept', reason: 'recovered' }])
    assert.equal(readFileSync(f.file, 'utf8'), bytes)
    assert.equal(isReleased(db, f.target), true)
    assert.deepEqual(readdirSync(f.trash), [])
  } finally {
    db.close()
  }
})

test('an absent parent is recreated inside the checked file area', t => {
  const f = fixture(t)
  interrupt(f, 'before')
  rmSync(dirname(f.file), { recursive: true })
  assertState(f, true)
})

test('a writable open with a refused migration target leaves recovery to a compatible opener', t => {
  const f = fixture(t)
  const moved = interrupt(f, 'before')
  assert.throws(() => migrateStore(f.root, { targetVersion: 1 }), error => error.code === 'future-schema-version')
  assert.equal(existsSync(f.file), false)
  assert.equal(readFileSync(moved, 'utf8'), bytes)
  assertState(f, true)
})

test('a race with the original post-commit unlink also succeeds on both connections', t => {
  const f = fixture(t)
  const db = openStoreDatabase(f.dbPath)
  try {
    const lease = acquireLease(db, { scope: 'cleanup', owner: 'cleaner', ttlMs: 60_000 })
    const exec = db.exec.bind(db)
    let reopened = false
    db.exec = sql => {
      const result = exec(sql)
      if (sql === 'COMMIT') {
        assertState(f, false)
        reopened = true
      }
      return result
    }
    const results = executeCleanup(f.root, db, planCleanup(f.root, db), lease)
    assert.equal(reopened, true)
    assert.equal(results[0].action, 'deleted')
  } finally {
    db.close()
  }
})

test('the identity is store-local and a missing identity cannot be replaced during recovery', t => {
  const f = fixture(t)
  const id = join(f.root, '.cleanup-id')
  assert.equal(existsSync(id), false)
  const moved = interrupt(f, 'before')
  const saved = readFileSync(id)
  rmSync(id)
  assert.throws(() => openStoreDatabase(f.dbPath).close(), error => error.code === 'cleanup-recovery-required')
  assert.equal(existsSync(id), false)
  assert.equal(existsSync(f.file), false)
  assert.equal(readFileSync(moved, 'utf8'), bytes)
  writeFileSync(id, saved, { flag: 'wx', mode: 0o600 })
  assertState(f, true)
})

test('two stores created in the same millisecond cannot consume each other’s trash', t => {
  const a = fixture(t)
  const b = fixture(t)
  for (const f of [a, b]) {
    const db = openStoreDatabase(f.dbPath)
    try {
      db.exec("UPDATE migration_journal SET applied_at = '2026-01-01T00:00:00.000Z' WHERE to_version = 1")
      if (f === b) {
        const lease = acquireLease(db, { scope: 'cleanup', owner: 'other', ttlMs: 60_000 })
        assert.equal(executeCleanup(f.root, db, planCleanup(f.root, db), lease)[0].action, 'deleted')
      }
    } finally {
      db.close()
    }
  }
  const moved = interrupt(a, 'before')
  const foreign = join(b.trash, readdirSync(a.trash)[0])
  renameSync(moved, foreign)
  assert.throws(() => openStoreDatabase(b.dbPath).close(), error => error instanceof StorageError && error.code === 'cleanup-recovery-required')
  assert.equal(readFileSync(foreign, 'utf8'), bytes)
  assert.equal(existsSync(b.file), false)
  renameSync(foreign, moved)
  assertState(a, true)
  assertState(b, false)
})

for (const operation of ['openSync', 'unlinkSync']) {
  test(`the original cleaner can finish a committed unlink just before recovery calls ${operation}`, t => {
    const f = fixture(t)
    const moved = interrupt(f, 'after')
    let raced = false
    const original = fs[operation]
    const stub = t.mock.method(fs, operation, (file, ...params) => {
      if (file === moved && !raced) {
        raced = true
        rmSync(moved)
      }
      return original(file, ...params)
    })
    syncBuiltinESMExports()
    try {
      assertState(f, false)
      assert.equal(raced, true)
    } finally {
      stub.mock.restore()
      syncBuiltinESMExports()
    }
  })
}

test('a replacement survives the interrupted cleanup and a later retry can restore the original', t => {
  const f = fixture(t)
  const moved = interrupt(f, 'before')
  writeFileSync(f.file, 'replacement', { flag: 'wx' })
  assert.throws(() => openStoreDatabase(f.dbPath).close(), error => error instanceof StorageError && error.code === 'cleanup-recovery-required')
  assert.equal(readFileSync(f.file, 'utf8'), 'replacement')
  assert.equal(readFileSync(moved, 'utf8'), bytes)
  rmSync(f.file)
  assertState(f, true)
})

test('damaged trash bytes are retained on both sides of commit', t => {
  for (const when of ['before', 'after']) {
    const f = fixture(t)
    const moved = interrupt(f, when)
    writeFileSync(moved, 'invalid')
    assert.throws(() => openStoreDatabase(f.dbPath).close(), error => error instanceof StorageError && error.code === 'cleanup-recovery-required')
    assert.equal(existsSync(f.file), false)
    assert.equal(readFileSync(moved, 'utf8'), 'invalid')
  }
})

test('replacement during verification cannot substitute unchecked bytes for the file being restored', t => {
  const f = fixture(t)
  const moved = interrupt(f, 'before')
  const parked = join(f.trash, 'original')
  let swapped = false
  const original = fs.closeSync
  const read = fs.openSync
  let payload
  const open = t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = read(file, ...args)
    if (file === moved) payload = fd
    return fd
  })
  const close = t.mock.method(fs, 'closeSync', fd => {
    original(fd)
    if (fd === payload && !swapped) {
      swapped = true
      renameSync(moved, parked)
      writeFileSync(moved, 'replacement', { flag: 'wx' })
    }
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => openStoreDatabase(f.dbPath).close(), error => error.code === 'cleanup-recovery-required')
    assert.equal(swapped, true)
    assert.equal(existsSync(f.file), false)
    assert.equal(readFileSync(parked, 'utf8'), bytes)
    assert.equal(readFileSync(moved, 'utf8'), 'replacement')
  } finally {
    open.mock.restore()
    close.mock.restore()
    syncBuiltinESMExports()
  }
})

test('a replaced parent cannot redirect recovery out of the store', t => {
  const f = fixture(t)
  const moved = interrupt(f, 'before')
  const outside = trackedTmpDir('store-recovery-neighbor')
  t.after(() => outside.dispose())
  rmSync(dirname(f.file), { recursive: true })
  symlinkSync(outside.path, dirname(f.file), 'dir')
  assert.throws(() => openStoreDatabase(f.dbPath).close(), error => error instanceof StorageError && error.code === 'cleanup-recovery-required')
  assert.deepEqual(readdirSync(outside.path), [])
  assert.equal(readFileSync(moved, 'utf8'), bytes)
})

test('a new claimant of the same path keeps both copies pending verification', t => {
  const f = fixture(t)
  const live = openStoreDatabase(f.dbPath)
  let moved
  try {
    moved = interrupt(f, 'after')
    seedPublishedResource(f.root, live, 'replacement', 'new bytes', { relativePath: f.relativePath })
  } finally {
    live.close()
  }
  assert.throws(() => openStoreDatabase(f.dbPath).close(), error => error.code === 'cleanup-recovery-required')
  assert.equal(readFileSync(moved, 'utf8'), bytes)
  assert.equal(readFileSync(f.file, 'utf8'), 'new bytes')
})

test('recovery refuses link-shaped payloads without reading or moving their targets', t => {
  const f = fixture(t)
  const moved = interrupt(f, 'before')
  const neighbor = join(f.root, 'neighbor')
  renameSync(moved, neighbor)
  symlinkSync(neighbor, moved)
  assert.throws(() => openStoreDatabase(f.dbPath).close(), error => error.code === 'cleanup-recovery-required')
  assert.equal(readFileSync(neighbor, 'utf8'), bytes)
  assert.equal(existsSync(f.file), false)
})

function legacyPath(f) {
  return join(f.trash, `${randomUUID()}-${f.relativePath.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80)}`)
}

test('read-only checks leave a verifiable legacy move for the next writable open', t => {
  const f = fixture(t)
  const old = legacyPath(f)
  renameSync(f.file, old)
  const other = join(f.trash, 'other.bin')
  writeFileSync(other, 'unrelated')
  assert.equal(verifyStore(f.root).entries[0].status, 'missing-file')
  assert.deepEqual(dryRunStoreMigration(f.dbPath).pending, [])
  assert.equal(existsSync(f.file), false)
  assert.equal(readFileSync(old, 'utf8'), bytes)
  migrateStore(f.root)
  assert.equal(readFileSync(f.file, 'utf8'), bytes)
  assert.deepEqual(readdirSync(f.trash), ['other.bin'])
})

test('two legacy paths with the same flattened name and digest require a decision', t => {
  const f = fixture(t)
  const db = openStoreDatabase(f.dbPath)
  const second = f.relativePath.replace('地点', '位置')
  try {
    db.exec('UPDATE catalog_resources SET logical_id = resource_id')
    seedPublishedResource(f.root, db, 'second', bytes, { relativePath: second })
    releaseVersion(db, { kind: 'resource', id: 'second' })
  } finally {
    db.close()
  }
  const old = legacyPath(f)
  renameSync(f.file, old)
  rmSync(join(f.root, second))
  assert.throws(() => openStoreDatabase(f.dbPath).close(), error => error.code === 'cleanup-recovery-required')
  assert.equal(readFileSync(old, 'utf8'), bytes)
  assert.equal(existsSync(f.file), false)
  assert.equal(existsSync(join(f.root, second)), false)
})

test('a legacy staging name alone does not authorize a restore or purge', t => {
  const f = fixture(t, 'staging')
  const old = legacyPath(f)
  renameSync(f.file, old)
  openStoreDatabase(f.dbPath).close()
  assert.equal(existsSync(f.file), false)
  assert.equal(readFileSync(old, 'utf8'), bytes)
})
