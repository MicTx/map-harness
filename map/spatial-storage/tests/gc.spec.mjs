/** Published-version GC: reader pins, release markers, collection under the cleanup protocol. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StorageError } from '../src/errors.ts'
import {
  acquireReaderPin,
  collectGarbage,
  isReleased,
  releaseReaderPin,
  releaseVersion,
} from '../src/gc.ts'
import { acquireLease } from '../src/leases.ts'
import { executeCleanup, planCleanup, registerStaging, releaseStaging } from '../src/cleanup.ts'
import { protectorsOf } from '../src/refs.ts'
import { openStoreDatabase, storeDbPath } from '../src/schema.ts'
import { freshStore, seedPublishedArtifact, seedPublishedResource } from './support.mjs'

function freshRoot(name) {
  const root = mkdtempSync(join(tmpdir(), `spatial-gc-${name}-`))
  const db = freshStore(root)
  return { root, db, dispose: () => { db.close(); rmSync(root, { recursive: true, force: true }) } }
}

function planEntryOf(plan, targetId) {
  return plan.entries.find(entry => entry.kind === 'published-version' && entry.targetId === targetId)
}

/** A plan made while the object is eligible, plus a separate session touching the same store. */
function cleanupFixture(t, kind) {
  const store = freshRoot('interleave')
  const { root, db } = store
  const other = openStoreDatabase(storeDbPath(root))
  t.after(() => {
    other.close()
    store.dispose()
  })
  const table = { staging: 'staging', resource: 'catalog_resources', artifact: 'artifacts' }[kind]
  const target = { kind, id: 'item' }
  let relativePath
  if (kind === 'staging') {
    relativePath = 'staging/ready.tmp'
    target.id = registerStaging(db, { relativePath })
    writeFileSync(join(root, relativePath), 'original')
    releaseStaging(db, target.id)
  } else {
    const seed = kind === 'resource' ? seedPublishedResource : seedPublishedArtifact
    relativePath = seed(root, db, target.id, 'original').relativePath
    releaseVersion(db, target)
  }
  const file = join(root, relativePath)
  const plan = planCleanup(root, db)
  assert.equal(plan.entries.length, 1)
  assert.equal(plan.entries[0].decision, 'delete')
  const lease = acquireLease(db, { scope: 'cleanup', owner: 'cleaner', ttlMs: 60_000 })
  const sweep = () => executeCleanup(root, db, plan, lease)[0]
  function checkIntact() {
    assert.equal(db.isTransaction, false)
    assert.equal(readFileSync(file, 'utf8'), 'original')
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 1)
    if (kind !== 'staging') assert.equal(isReleased(db, target), true)
    assert.deepEqual(readdirSync(join(root, 'trash')), [])
  }
  function checkRetry() {
    assert.equal(sweep().action, 'deleted')
    assert.equal(existsSync(file), false)
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0)
    if (kind !== 'staging') assert.equal(isReleased(db, target), false)
    assert.deepEqual(readdirSync(join(root, 'trash')), [])
  }
  return { root, db, other, table, target, file, sweep, checkIntact, checkRetry }
}

for (const kind of ['staging', 'resource', 'artifact']) {
  test(`cleanup respects concurrent protection for ${kind} entries`, t => {
    const { other, target, sweep, checkIntact, checkRetry } = cleanupFixture(t, kind)
    other.exec('BEGIN IMMEDIATE')
    if (kind === 'staging') other.prepare("UPDATE staging SET state = 'active' WHERE staging_id = ?").run(target.id)
    else acquireReaderPin(other, target, 'reader')
    assert.equal(sweep().action, 'kept')
    other.exec('COMMIT')
    assert.equal(sweep().reason, kind === 'staging' ? 'active-write' : 'pinned')
    checkIntact()
    if (kind === 'staging') releaseStaging(other, target.id)
    else releaseReaderPin(other, target, 'reader')
    checkRetry()
  })

  test(`a live SQLite read prevents partial ${kind} removal`, t => {
    const { other, table, sweep, checkIntact, checkRetry } = cleanupFixture(t, kind)
    other.exec('BEGIN')
    other.prepare(`SELECT * FROM ${table}`).all()
    assert.equal(sweep().action, 'kept')
    checkIntact()
    other.exec('COMMIT')
    checkRetry()
  })

  test(`a rejected ${kind} deletion preserves the file and its rows for retry`, t => {
    const { db, table, sweep, checkIntact, checkRetry } = cleanupFixture(t, kind)
    const lastTable = kind === 'staging' ? table : 'released_versions'
    db.exec(`CREATE TEMP TRIGGER reject_delete BEFORE DELETE ON ${lastTable}
      BEGIN SELECT RAISE(ABORT, 'fixture rejects deletion'); END`)
    assert.throws(sweep, error => error instanceof StorageError && error.code === 'cleanup-failed'
      && error.cause?.message.includes('fixture rejects deletion'))
    checkIntact()
    db.exec('DROP TRIGGER reject_delete')
    checkRetry()
  })
}

test("cleanup leaves the caller's transaction and its files untouched", t => {
  const { db, sweep, checkIntact, checkRetry } = cleanupFixture(t, 'artifact')
  db.exec('BEGIN IMMEDIATE')
  assert.equal(sweep().action, 'kept')
  assert.equal(db.isTransaction, true)
  db.exec('ROLLBACK')
  checkIntact()
  checkRetry()
})

test('a deferred constraint failure at commit restores the original file and release marker', t => {
  const { db, sweep, checkIntact, checkRetry } = cleanupFixture(t, 'resource')
  db.exec(`CREATE TEMP TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TEMP TABLE dependent (id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TEMP TRIGGER reject_commit AFTER DELETE ON released_versions
    BEGIN INSERT INTO dependent VALUES (1); END`)
  assert.throws(sweep, error => error instanceof StorageError && error.code === 'cleanup-failed'
    && error.cause?.message.includes('FOREIGN KEY'))
  checkIntact()
  db.exec('DROP TRIGGER reject_commit')
  checkRetry()
})

test('a failed rollback asks for recovery and preserves the original file', t => {
  const { db, sweep, file, checkIntact } = cleanupFixture(t, 'staging')
  db.exec("CREATE TEMP TRIGGER reject_delete BEFORE DELETE ON staging BEGIN SELECT RAISE(ABORT, 'reject'); END")
  const exec = db.exec.bind(db)
  db.exec = sql => {
    if (sql === 'ROLLBACK') throw new Error('rollback unavailable')
    return exec(sql)
  }
  assert.throws(sweep, error => error instanceof StorageError && error.code === 'cleanup-recovery-required'
    && error.cause.message === 'rollback unavailable')
  assert.equal(readFileSync(file, 'utf8'), 'original')
  exec('ROLLBACK')
  checkIntact()
})

test('a competing exclusive lock prevents a sweep before any mutation', t => {
  const { other, sweep, checkIntact, checkRetry } = cleanupFixture(t, 'staging')
  other.exec('BEGIN EXCLUSIVE')
  assert.throws(sweep, error => error instanceof StorageError && error.code === 'cleanup-failed'
    && error.cause.errcode === 5)
  other.exec('ROLLBACK')
  checkIntact()
  checkRetry()
})

test('a replacement file is never overwritten when the original cannot return from trash', t => {
  const { db, root, file, sweep } = cleanupFixture(t, 'resource')
  const exec = db.exec.bind(db)
  db.exec = sql => {
    if (sql === 'COMMIT') {
      writeFileSync(file, 'replacement', { flag: 'wx' })
      throw new Error('commit interrupted')
    }
    return exec(sql)
  }
  assert.throws(sweep, error => error instanceof StorageError && error.code === 'cleanup-recovery-required')
  assert.equal(db.isTransaction, false)
  assert.equal(readFileSync(file, 'utf8'), 'replacement')
  const trash = join(root, 'trash')
  const entries = readdirSync(trash)
  assert.equal(entries.length, 1)
  assert.equal(readFileSync(join(trash, entries[0]), 'utf8'), 'original')
})

test('a trash error after commit leaves the retired version unavailable and the file recoverable', t => {
  const { db, file, root, sweep, target } = cleanupFixture(t, 'artifact')
  const trash = join(root, 'trash')
  const parked = join(trash, 'parked')
  const exec = db.exec.bind(db)
  db.exec = sql => {
    const result = exec(sql)
    if (sql === 'COMMIT') {
      const [name] = readdirSync(trash)
      renameSync(join(trash, name), parked)
      mkdirSync(join(trash, name))
    }
    return result
  }
  assert.throws(sweep, error => error instanceof StorageError && error.code === 'cleanup-trash-pending')
  assert.equal(existsSync(file), false)
  assert.equal(readFileSync(parked, 'utf8'), 'original')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM artifacts').get().n, 0)
  assert.equal(isReleased(db, target), false)
})

test('an unusable trash directory leaves the version and marker available for retry', t => {
  const { root, sweep, checkIntact, checkRetry } = cleanupFixture(t, 'artifact')
  const trash = join(root, 'trash')
  rmSync(trash, { recursive: true })
  writeFileSync(trash, 'occupied')
  assert.throws(sweep, error => error instanceof StorageError && error.code === 'cleanup-failed')
  assert.equal(readFileSync(trash, 'utf8'), 'occupied')
  rmSync(trash)
  mkdirSync(trash)
  checkIntact()
  checkRetry()
})

test('an old cleanup plan cannot remove a directory created in place of a file', t => {
  const { file, sweep, db } = cleanupFixture(t, 'resource')
  rmSync(file)
  mkdirSync(file)
  writeFileSync(join(file, 'new-file'), 'new contents')
  assert.equal(sweep().action, 'kept')
  assert.equal(readFileSync(join(file, 'new-file'), 'utf8'), 'new contents')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_resources').get().n, 1)
})

for (const operation of ['pin', 'release']) {
  test(`a ${operation} racing with collection cannot leave a record for a missing version`, t => {
    const { db, other, sweep, target } = cleanupFixture(t, 'resource')
    const prepare = other.prepare.bind(other)
    let collected = false
    other.prepare = sql => {
      if (!collected && sql.startsWith('INSERT')) {
        assert.equal(sweep().action, 'deleted')
        collected = true
      }
      return prepare(sql)
    }
    const write = operation === 'pin'
      ? () => acquireReaderPin(other, target, 'late-reader')
      : () => releaseVersion(other, target)
    assert.throws(write, error => error instanceof StorageError && error.code === 'unknown-target')
    assert.equal(collected, true)
    assert.equal(isReleased(db, target), false)
    assert.deepEqual(protectorsOf(db, target), [])
  })
}

test('reader pins are idempotent per owner and refuse unknown targets', () => {
  const store = freshRoot('pins')
  try {
    seedPublishedResource(store.root, store.db, 'res-1', 'bytes')
    const first = acquireReaderPin(store.db, { kind: 'resource', id: 'res-1' }, 'session-a')
    const again = acquireReaderPin(store.db, { kind: 'resource', id: 'res-1' }, 'session-a')
    assert.equal(again.pinId, first.pinId, 're-acquire returns the existing pin')
    const other = acquireReaderPin(store.db, { kind: 'resource', id: 'res-1' }, 'session-b')
    assert.notEqual(other.pinId, first.pinId)
    assert.deepEqual(protectorsOf(store.db, { kind: 'resource', id: 'res-1' }).map(entry => entry.kind),
      ['reader-pin', 'reader-pin'])
    releaseReaderPin(store.db, { kind: 'resource', id: 'res-1' }, 'session-a')
    assert.throws(
      () => releaseReaderPin(store.db, { kind: 'resource', id: 'res-1' }, 'session-a'),
      error => error instanceof StorageError && error.code === 'unknown-reader-pin',
    )
    assert.throws(
      () => acquireReaderPin(store.db, { kind: 'resource', id: 'res-missing' }, 'session-a'),
      error => error instanceof StorageError && error.code === 'unknown-target',
    )
    assert.throws(
      () => releaseVersion(store.db, { kind: 'stream', id: 'nope' }),
      error => error instanceof StorageError && error.code === 'unsupported-gc-target',
    )
  } finally {
    store.dispose()
  }
})

test('release is idempotent and refuses unknown rows; reads keep working until collection', () => {
  const store = freshRoot('release')
  try {
    seedPublishedResource(store.root, store.db, 'res-1', 'bytes')
    assert.equal(isReleased(store.db, { kind: 'resource', id: 'res-1' }), false)
    releaseVersion(store.db, { kind: 'resource', id: 'res-1' })
    releaseVersion(store.db, { kind: 'resource', id: 'res-1' })
    assert.equal(isReleased(store.db, { kind: 'resource', id: 'res-1' }), true)
    assert.equal(existsSync(join(store.root, 'files/shared/res-1.blob')), true, 'release is a lifecycle fact, not a deletion')
    assert.throws(
      () => releaseVersion(store.db, { kind: 'resource', id: 'res-missing' }),
      error => error instanceof StorageError && error.code === 'unknown-target',
    )
  } finally {
    store.dispose()
  }
})

test('collection reclaims a released unprotected version: bytes, row, and marker go; reads report missing', () => {
  const store = freshRoot('collect')
  try {
    const seeded = seedPublishedResource(store.root, store.db, 'res-1', 'bytes')
    const artifactSeed = seedPublishedArtifact(store.root, store.db, 'art-1', 'derived')
    releaseVersion(store.db, { kind: 'resource', id: 'res-1' })
    releaseVersion(store.db, { kind: 'artifact', id: 'art-1' })

    const plan = planCleanup(store.root, store.db)
    const resourceEntry = planEntryOf(plan, 'res-1')
    const artifactEntry = planEntryOf(plan, 'art-1')
    assert.equal(resourceEntry?.decision, 'delete')
    assert.equal(artifactEntry?.decision, 'delete')

    const run = collectGarbage(store.root, store.db, 'collector', 60_000)
    assert.equal(run.results.find(entry => entry.target === seeded.relativePath)?.action, 'deleted')
    assert.equal(run.results.find(entry => entry.target === artifactSeed.relativePath)?.action, 'deleted')
    assert.equal(existsSync(join(store.root, seeded.relativePath)), false, 'bytes leave the files/ tree')
    assert.equal(store.db.prepare('SELECT 1 FROM catalog_resources WHERE resource_id = ?').get('res-1'), undefined)
    assert.equal(store.db.prepare('SELECT 1 FROM artifacts WHERE artifact_id = ?').get('art-1'), undefined)
    assert.equal(isReleased(store.db, { kind: 'resource', id: 'res-1' }), false, 'the marker retires with the version')
  } finally {
    store.dispose()
  }
})

test('a reader pin protects a released version at plan and execution time', () => {
  const store = freshRoot('pin-protects')
  try {
    const seeded = seedPublishedResource(store.root, store.db, 'res-1', 'bytes')
    releaseVersion(store.db, { kind: 'resource', id: 'res-1' })
    acquireReaderPin(store.db, { kind: 'resource', id: 'res-1' }, 'reader-1')

    const plan = planCleanup(store.root, store.db)
    assert.equal(planEntryOf(plan, 'res-1')?.decision, 'keep')
    assert.equal(planEntryOf(plan, 'res-1')?.reason, 'pinned')

    // Pin arriving between plan and execute: the re-check keeps the version.
    const pinned = collectGarbage(store.root, store.db, 'collector', 60_000)
    assert.equal(pinned.results.find(entry => entry.target === seeded.relativePath)?.action, 'kept')
    assert.equal(existsSync(join(store.root, seeded.relativePath)), true)

    releaseReaderPin(store.db, { kind: 'resource', id: 'res-1' }, 'reader-1')
    const repinned = collectGarbage(store.root, store.db, 'collector', 60_000)
    assert.equal(repinned.results.find(entry => entry.target === seeded.relativePath)?.action, 'deleted')
  } finally {
    store.dispose()
  }
})

test('unreleased versions never become candidates, however unreferenced they are', () => {
  const store = freshRoot('unreleased')
  try {
    seedPublishedResource(store.root, store.db, 'res-live', 'bytes')
    const plan = planCleanup(store.root, store.db)
    assert.equal(planEntryOf(plan, 'res-live'), undefined)
    const run = collectGarbage(store.root, store.db, 'collector', 60_000)
    assert.equal(run.results.find(entry => entry.target === 'files/shared/res-live.blob'), undefined)
    assert.equal(existsSync(join(store.root, 'files/shared/res-live.blob')), true)
  } finally {
    store.dispose()
  }
})

test('session reference edges protect a released version from collection', () => {
  const store = freshRoot('refs-protect')
  try {
    seedPublishedResource(store.root, store.db, 'res-1', 'bytes')
    releaseVersion(store.db, { kind: 'resource', id: 'res-1' })
    store.db.prepare(
      'INSERT INTO export_refs (session_id, export_id, target_kind, target_id) VALUES (?, ?, ?, ?)',
    ).run('sess-1', 'exp-1', 'resource', 'res-1')
    const run = collectGarbage(store.root, store.db, 'collector', 60_000)
    assert.equal(run.results.find(entry => entry.target === 'files/shared/res-1.blob')?.action, 'kept')
    assert.equal(existsSync(join(store.root, 'files/shared/res-1.blob')), true)
  } finally {
    store.dispose()
  }
})

test('a concurrent collector surfaces the lease-held refusal; backup and restore keep the lifecycle resolvable', async t => {
  const store = freshRoot('concurrent')
  try {
    seedPublishedResource(store.root, store.db, 'res-1', 'bytes')
    releaseVersion(store.db, { kind: 'resource', id: 'res-1' })
    const lease = acquireLease(store.db, { scope: 'cleanup', owner: 'other-collector', ttlMs: 60_000 })
    assert.throws(
      () => collectGarbage(store.root, store.db, 'collector', 60_000),
      error => error instanceof StorageError && error.code === 'lease-held',
    )
    releaseLeaseForTest(store.db, lease.leaseId)

    // The marker rides the store db: a backup restored at a new location
    // keeps the lifecycle fact, and relative paths keep the bytes resolvable.
    const { createBackup, restoreBackup } = await import('../src/backup.ts')
    const bundle = createBackup(store.root, store.db, { sessions: [] })
    const targetRoot = mkdtempSync(join(tmpdir(), 'spatial-gc-restored-'))
    t.after(() => rmSync(targetRoot, { recursive: true, force: true }))
    restoreBackup(bundle.bundlePath, targetRoot, {})
    const restored = openStoreDatabase(storeDbPath(targetRoot))
    try {
      assert.equal(isReleased(restored, { kind: 'resource', id: 'res-1' }), true, 'the marker survives the move')
      const run = collectGarbage(targetRoot, restored, 'collector', 60_000)
      assert.equal(run.results.find(entry => entry.target === 'files/shared/res-1.blob')?.action, 'deleted')
    } finally {
      restored.close()
    }
  } finally {
    store.dispose()
  }
})

/** Release the lease directly; the test owns the id it acquired. */
function releaseLeaseForTest(db, leaseId) {
  db.prepare('DELETE FROM leases WHERE lease_id = ?').run(leaseId)
}
