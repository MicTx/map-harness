/**
 * Recover interrupted cleanup moves from the committed SQLite rows.
 * A managed trash name binds the owner, original path and file contents
 * in the rename itself. Only the database supplies a restore destination.
 *
 * @module @map-harness/spatial-storage/cleanup-recovery
 */
import { createHash, hash, randomUUID } from 'node:crypto'
import { type BigIntStats, closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { CleanupPlanEntry } from './cleanup.ts'
import { StorageError } from './errors.ts'

const PREFIX = 'gc-v1.'
const STORE_ID = '.cleanup-id'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const VALID_ID = new RegExp(`^${UUID}$`)
const DIGEST = '[A-Za-z0-9_-]{43}'
const MANAGED = new RegExp(`^gc-v1[.](${UUID})[.](${DIGEST})[.](${DIGEST})[.](${DIGEST})$`)
const LEGACY = new RegExp(`^${UUID}-([A-Za-z0-9._-]{1,80})$`)

interface Owner {
  readonly kind: 'resource' | 'artifact' | 'staging'
  readonly id: string
  readonly path: string
  readonly sha256: string | null
  readonly bytes: number | null
}

function conflict(name: string): never {
  throw new StorageError('cleanup-recovery-required', `cannot establish a safe cleanup outcome for trash/${name}`)
}

function fingerprint(...values: string[]): string {
  return hash('sha256', JSON.stringify(values), 'base64url')
}

/** Install the local identity once under the writer lock. A backup includes neither trash nor this ID. */
function generation(root: string, db: DatabaseSync, create: boolean): string {
  const row = db.prepare('SELECT applied_at FROM migration_journal WHERE to_version = 1').get()
  if (typeof row?.applied_at !== 'string') throw new StorageError('cleanup-recovery-required', 'missing store creation record')
  const file = join(root, STORE_ID)
  const existing = lstatSync(file, { throwIfNoEntry: false })
  if (existing === undefined && create) {
    const id = randomUUID()
    const temporary = join(root, 'trash', `.identity-${id}`)
    writeFileSync(temporary, id, { flag: 'wx', mode: 0o600, flush: true })
    linkSync(temporary, file)
    syncCleanupDirectory(root)
    unlinkSync(temporary)
    return fingerprint(row.applied_at, id)
  }
  if (existing?.isFile() && existing.size === 36) {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const id = readFileSync(fd, 'utf8')
      if (VALID_ID.test(id)) return fingerprint(row.applied_at, id)
    } finally {
      closeSync(fd)
    }
  }
  throw new StorageError('cleanup-recovery-required', 'missing or invalid store cleanup identity')
}

/** Trash entries may have changed on disk. Stream them without following links. */
function fileDigest(path: string, flush = false): string {
  const file = lstatSync(path, { bigint: true })
  if (!file.isFile()) throw new StorageError('cleanup-recovery-required', 'cleanup requires regular file bytes')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.dev !== file.dev || opened.ino !== file.ino) {
      throw new StorageError('cleanup-recovery-required', 'cleanup file changed while opening')
    }
    if (flush && process.platform !== 'win32') fsyncSync(fd)
    const digest = createHash('sha256')
    const buffer = Buffer.allocUnsafe(64 * 1024)
    for (;;) {
      const length = readSync(fd, buffer, 0, buffer.length, null)
      if (length === 0) return digest.digest('hex')
      digest.update(buffer.subarray(0, length))
    }
  } finally {
    closeSync(fd)
  }
}

function ownerKey(entry: CleanupPlanEntry, nonce: string): string {
  if (entry.kind === 'orphan-file') return fingerprint('orphan', nonce)
  if (entry.kind === 'staging-row') return fingerprint('staging', entry.stagingId)
  return fingerprint(entry.targetKind, entry.targetId)
}

/**
 * Encode a move in one filesystem entry, without a separate journal file.
 * @param db - Store holding the cleanup lock.
 * @param entry - Rechecked file selected for removal.
 * @param root - Store root holding this database and its trash.
 * @returns A unique, store-relative destination under trash.
 */
export function cleanupDestination(db: DatabaseSync, entry: CleanupPlanEntry, root: string): string {
  const nonce = randomUUID()
  const source = join(root, entry.target)
  // An orphaned link is only unlinked. It must never be followed or restored.
  if (lstatSync(source).isSymbolicLink()) return `trash/${nonce}-link`
  const owner = ownerKey(entry, nonce)
  const path = fingerprint(entry.target)
  const check = fingerprint(generation(root, db, true), nonce, owner, path, fileDigest(source, true))
  return `trash/${PREFIX}${nonce}.${owner}.${path}.${check}`
}

/**
 * Flush an entry change on systems that expose directory file descriptors.
 * @param directory - Directory containing the changed filename.
 */
export function syncCleanupDirectory(directory: string): void {
  if (process.platform === 'win32') return
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/**
 * Check the database path at use time, including every parent directory.
 * @param root - Store root.
 * @param target - Store-relative path.
 * @returns Whether the path still names a removable file or link, is absent, or has changed kind.
 */
export function inspectCandidate(root: string, target: string): 'file' | 'gone' | 'changed' {
  const parts = target.split('/')
  if (parts.length < 2 || (parts[0] !== 'staging' && parts[0] !== 'files')
    || parts.some(part => !part || part === '.' || part === '..' || part.includes('\\'))) {
    throw new StorageError('invalid-plan', `cleanup path outside store file areas: ${target}`)
  }
  let parent = root
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part)
    const directory = lstatSync(parent, { throwIfNoEntry: false })
    if (directory === undefined) return 'gone'
    if (!directory.isDirectory()) return 'changed'
  }
  const file = lstatSync(join(root, target), { throwIfNoEntry: false })
  if (file === undefined) return 'gone'
  return file.isFile() || file.isSymbolicLink() ? 'file' : 'changed'
}

function owners(db: DatabaseSync): Owner[] {
  const records = db.prepare(`
    SELECT 'resource' AS kind, resource_id AS id, relative_path AS path, sha256, bytes FROM catalog_resources
    UNION ALL SELECT 'artifact', artifact_id, relative_path, sha256, bytes FROM artifacts
    UNION ALL SELECT 'staging', staging_id, relative_path, NULL, NULL FROM staging
  `).iterate()
  const result: Owner[] = []
  for (const { kind, id, path, sha256, bytes } of records) {
    if ((kind !== 'resource' && kind !== 'artifact' && kind !== 'staging')
      || typeof id !== 'string' || typeof path !== 'string'
      || (sha256 !== null && typeof sha256 !== 'string') || (bytes !== null && typeof bytes !== 'number')) {
      throw new StorageError('cleanup-recovery-required', 'invalid file ownership record in the store')
    }
    result.push({ kind, id, path, sha256, bytes })
  }
  return result
}

/** An interrupted link/unlink pair leaves two names for the same file. */
function restore(root: string, name: string, row: Owner): void {
  const state = inspectCandidate(root, row.path)
  if (state === 'changed') conflict(name)
  const original = join(root, row.path)
  const moved = join(root, 'trash', name)
  if (state === 'gone') {
    mkdirSync(dirname(original), { recursive: true, mode: 0o700 })
    if (inspectCandidate(root, row.path) !== 'gone') conflict(name)
    linkSync(moved, original)
  } else {
    const a = lstatSync(original, { bigint: true })
    const b = lstatSync(moved, { bigint: true })
    if (!a.isFile() || a.dev !== b.dev || a.ino !== b.ino) conflict(name)
  }
  syncCleanupDirectory(dirname(original))
  unlinkSync(moved)
  syncCleanupDirectory(dirname(moved))
}

function reconcile(root: string, db: DatabaseSync, names: string[]): ReadonlySet<string> | undefined {
  if (!names.length) return
  const entries = owners(db)
  const byOwner = new Map(entries.map(row => [fingerprint(row.kind, row.id), row]))
  const paths = new Set(entries.map(row => fingerprint(row.path)))
  const actions: Array<{ name: string; row: Owner | undefined; info: BigIntStats }> = []
  const restoring = new Set<string>()
  const identity = names.some(name => name.startsWith(PREFIX)) ? generation(root, db, false) : undefined
  for (const name of names) {
    const moved = join(root, 'trash', name)
    const info = lstatSync(moved, { bigint: true, throwIfNoEntry: false })
    if (info === undefined) continue
    let row: Owner | undefined
    if (name.startsWith(PREFIX)) {
      const match = MANAGED.exec(name)
      if (!match || !info.isFile() || identity === undefined) conflict(name)
      const [, nonce, key, path, check] = match
      row = byOwner.get(key!)
      if (row === undefined && paths.has(path!)) conflict(name)
      let digest: string
      try {
        digest = fileDigest(moved)
      } catch (cause) {
        // The original cleaner can still unlink after its SQL commit.
        if (row === undefined && (cause as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw cause
      }
      if (check !== fingerprint(identity, nonce!, key!, path!, digest)) conflict(name)
      if (row !== undefined) {
        if (fingerprint(row.path) !== path) conflict(name)
        if (row.kind !== 'staging' && (row.sha256 !== digest || row.bytes !== Number(info.size))) conflict(name)
      }
    } else {
      // Older releases kept only the last 80 sanitized characters. Never
      // infer a destination from that suffix alone or purge an unknown file.
      const legacy = LEGACY.exec(name)
      if (!legacy || !info.isFile()) continue
      const possible = entries.filter(item => item.kind !== 'staging' && item.bytes === Number(info.size)
        && item.path.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80) === legacy[1])
      if (possible.length === 0) continue
      const digest = fileDigest(moved)
      const matches = possible.filter(item => item.sha256 === digest)
      if (matches.length === 0) continue
      if (matches.length !== 1) conflict(name)
      row = matches[0]!
    }
    if (row) {
      if (restoring.has(row.path)) conflict(name)
      restoring.add(row.path)
    }
    actions.push({ name, row, info })
  }
  for (const { name, row, info } of actions) {
    // A different file may occupy the same trash path after the digest read.
    const current = lstatSync(join(root, 'trash', name), { bigint: true, throwIfNoEntry: false })
    if (!current && !row) continue
    if (!current?.isFile() || current.dev !== info.dev || current.ino !== info.ino
      || current.size !== info.size || current.ctimeNs !== info.ctimeNs || current.mtimeNs !== info.mtimeNs) conflict(name)
    if (row) restore(root, name, row)
    else {
      try {
        unlinkSync(join(root, 'trash', name))
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
      }
      syncCleanupDirectory(join(root, 'trash'))
    }
  }
  return restoring
}

/**
 * Recover rollback bytes or finish a committed removal after SQLite has
 * replayed its journal. Empty and unrelated trash require no write lock.
 * @param root - Store root containing this database.
 * @param db - Writable, version-checked SQLite handle.
 * @returns Paths restored in this pass, or undefined when there was no work.
 * @throws {StorageError} When recovery cannot safely establish ownership or finish.
 */
export function recoverCleanup(root: string, db: DatabaseSync): ReadonlySet<string> | undefined {
  const trash = join(root, 'trash')
  try {
    const directory = lstatSync(trash, { throwIfNoEntry: false })
    if (directory === undefined || directory.isFile()) return
    if (!directory.isDirectory()) throw new StorageError('cleanup-recovery-required', 'trash must be a store-local directory')
    const candidate = (name: string) => name.startsWith(PREFIX) || LEGACY.test(name)
    if (!readdirSync(trash).some(candidate)) return
    db.exec('BEGIN IMMEDIATE')
    try {
      return reconcile(root, db, readdirSync(trash).filter(candidate))
    } finally {
      db.exec('ROLLBACK')
    }
  } catch (cause) {
    if (cause instanceof StorageError && cause.code === 'cleanup-recovery-required') throw cause
    throw new StorageError('cleanup-recovery-required', 'failed to recover interrupted cleanup in this store', { cause })
  }
}
