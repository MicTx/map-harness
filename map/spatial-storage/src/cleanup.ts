/**
 * Staging lifecycle and safe cleanup. Writers register a staging row before
 * creating bytes under `staging/`, and release the row when done; promotion
 * into `files/` plus its catalog row is the publisher's transaction. Cleanup
 * is two-phase: a read-only dry-run plan (every candidate with a keep/delete
 * decision and its reason), then an execution that re-checks each candidate —
 * pins added or writes reactivated between plan and execute make that entry
 * skip — while holding the `cleanup` lease. Cleanup holds a SQLite lock
 * from the ownership check through the move to trash and commit.
 *
 * @module @map-harness/spatial-storage/cleanup
 */
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { cleanupDestination, inspectCandidate, recoverCleanup, syncCleanupDirectory } from './cleanup-recovery.ts'
import { StorageError } from './errors.ts'
import { isTargetProtected } from './refs.ts'

/** The lease scope exclusive to cleanup executions. */
export const CLEANUP_LEASE_SCOPE = 'cleanup'

/** One staging row as the registry and plans see it. */
export interface StagingRow {
  readonly stagingId: string
  /** Store-relative POSIX path of the staged bytes. */
  readonly relativePath: string
  readonly state: 'active' | 'released'
  readonly ownerSessionId: string | undefined
}

/** One planned candidate and its decision. */
export type CleanupPlanEntry =
  | {
    readonly kind: 'staging-row'
    /** Store-relative POSIX path of the staged bytes. */
    readonly target: string
    readonly stagingId: string
    readonly decision: 'delete' | 'keep'
    /** Why the plan decided this way; the executor reports late changes too. */
    readonly reason: string
  }
  | {
    readonly kind: 'orphan-file'
    /** Store-relative POSIX path of the orphaned bytes. */
    readonly target: string
    readonly stagingId: undefined
    readonly decision: 'delete' | 'keep'
    readonly reason: string
  }
  | {
    readonly kind: 'published-version'
    /** Store-relative POSIX path of the published bytes. */
    readonly target: string
    readonly targetKind: 'resource' | 'artifact'
    readonly targetId: string
    readonly decision: 'delete' | 'keep'
    readonly reason: string
  }

/** The dry-run plan: complete candidate list, no mutation performed. */
export interface CleanupPlan {
  readonly planId: string
  readonly storeSchemaVersion: number
  readonly createdAt: string
  readonly entries: readonly CleanupPlanEntry[]
}

/** The execution outcome for one candidate. */
export interface CleanupResultEntry {
  readonly kind: CleanupPlanEntry['kind']
  readonly target: string
  readonly action: 'deleted' | 'kept'
  readonly reason: string
}

/**
 * Register a staging entry before creating its bytes. The row is the
 * ownership claim: cleanup only collects staging paths whose row says
 * `released`.
 * @param db - the open store handle.
 * @param entry - the store-relative POSIX path (under `staging/`) and the
 *   owning session, when the staging belongs to one.
 * @returns the staging row id.
 */
export function registerStaging(db: DatabaseSync, entry: { relativePath: string; ownerSessionId?: string }): string {
  const stagingId = randomUUID()
  db.prepare('INSERT INTO staging (staging_id, relative_path, state, owner_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(stagingId, entry.relativePath, 'active', entry.ownerSessionId ?? null, new Date().toISOString(), new Date().toISOString())
  return stagingId
}

/**
 * Mark a staging entry released: the writer finished and the bytes are
 * either promoted or discardable.
 * @param db - the open store handle.
 * @param stagingId - the row to release.
 */
export function releaseStaging(db: DatabaseSync, stagingId: string): void {
  db.prepare('UPDATE staging SET state = ?, updated_at = ? WHERE staging_id = ?')
    .run('released', new Date().toISOString(), stagingId)
}

/**
 * List every staging row (read-only).
 * @param db - the open store handle.
 * @returns the rows in creation order.
 */
export function listStaging(db: DatabaseSync): readonly StagingRow[] {
  const rows = db.prepare(
    'SELECT staging_id AS stagingId, relative_path AS relativePath, state, owner_session_id AS ownerSessionId FROM staging ORDER BY created_at, staging_id',
  ).all() as Array<{ stagingId: string; relativePath: string; state: string; ownerSessionId: string | null }>
  return rows.map(row => ({
    stagingId: row.stagingId,
    relativePath: row.relativePath,
    state: row.state === 'active' ? 'active' : 'released',
    ownerSessionId: row.ownerSessionId ?? undefined,
  }))
}

/** Whether a backup pin currently holds one staging row. */
function stagingPinned(db: DatabaseSync, stagingId: string): boolean {
  return db.prepare('SELECT 1 FROM backup_pins WHERE target_kind = ? AND target_id = ?')
    .get('staging', stagingId) !== undefined
}

/** Whether a store-relative path is claimed by a published catalog/artifact row. */
function pathIsPublished(db: DatabaseSync, relativePath: string): boolean {
  for (const table of ['catalog_resources', 'artifacts']) {
    if (db.prepare(`SELECT 1 FROM ${table} WHERE relative_path = ?`).get(relativePath) !== undefined) return true
  }
  return false
}

/** Whether a store-relative path is claimed by any staging row. */
function pathIsStaged(db: DatabaseSync, relativePath: string): boolean {
  return db.prepare('SELECT 1 FROM staging WHERE relative_path = ?').get(relativePath) !== undefined
}

/**
 * List on-disk entries under one store directory as store-relative POSIX
 * paths. Link-shaped entries are listed but never descended into: the walk
 * `lstat`s every entry, so a symlinked directory cannot widen the scan.
 */
function listDirEntries(root: string, dir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(join(root, dir))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const found: string[] = []
  for (const name of names.sort()) {
    const relativePath = `${dir}/${name}`
    const stats = lstatSync(join(root, relativePath), { throwIfNoEntry: false })
    // A publisher can promote the file between readdir and lstat.
    if (stats === undefined) continue
    if (stats.isSymbolicLink()) {
      found.push(relativePath)
      continue
    }
    if (stats.isDirectory()) {
      found.push(...listDirEntries(root, relativePath))
      continue
    }
    found.push(relativePath)
  }
  return found
}

/**
 * Build the read-only cleanup plan for one store: every staging row and every
 * on-disk orphan under `staging/` or `files/`, with its keep/delete decision.
 * Published paths (catalog/artifact rows) are never candidates.
 * @param root - the store root.
 * @param db - the open store handle.
 * @returns the plan; executing it later re-checks every decision.
 */
export function planCleanup(root: string, db: DatabaseSync): CleanupPlan {
  const entries: CleanupPlanEntry[] = []
  for (const row of listStaging(db)) {
    if (row.state === 'active') {
      entries.push({ kind: 'staging-row', target: row.relativePath, stagingId: row.stagingId, decision: 'keep', reason: 'active-write' })
      continue
    }
    if (stagingPinned(db, row.stagingId)) {
      entries.push({ kind: 'staging-row', target: row.relativePath, stagingId: row.stagingId, decision: 'keep', reason: 'pinned' })
      continue
    }
    entries.push({ kind: 'staging-row', target: row.relativePath, stagingId: row.stagingId, decision: 'delete', reason: 'released-unprotected' })
  }
  for (const dir of ['staging', 'files']) {
    for (const relativePath of listDirEntries(root, dir)) {
      if (pathIsStaged(db, relativePath) || pathIsPublished(db, relativePath)) continue
      entries.push({ kind: 'orphan-file', target: relativePath, stagingId: undefined, decision: 'delete', reason: 'orphan' })
    }
  }
  entries.push(...releasedVersionCandidates(db))
  return {
    planId: randomUUID(),
    storeSchemaVersion: Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version),
    createdAt: new Date().toISOString(),
    entries,
  }
}

/**
 * Plan the released published versions: a candidate only when a release
 * marker exists and no protector edge — map/report/export/job refs, backup
 * pins, and reader pins — resolves for it. Unreleased versions are never
 * candidates, however unreferenced they are.
 */
function releasedVersionCandidates(db: DatabaseSync): Extract<CleanupPlanEntry, { kind: 'published-version' }>[] {
  const entries: Extract<CleanupPlanEntry, { kind: 'published-version' }>[] = []
  const markers = db.prepare(
    'SELECT target_kind AS targetKind, target_id AS targetId FROM released_versions ORDER BY target_kind, target_id',
  ).all() as Array<{ targetKind: 'resource' | 'artifact'; targetId: string }>
  for (const marker of markers) {
    const table = marker.targetKind === 'resource' ? 'catalog_resources' : 'artifacts'
    const idColumn = marker.targetKind === 'resource' ? 'resource_id' : 'artifact_id'
    const row = db.prepare(`SELECT relative_path AS relativePath FROM ${table} WHERE ${idColumn} = ?`)
      .get(marker.targetId) as { relativePath: string } | undefined
    if (row === undefined) continue
    const target = { kind: marker.targetKind, id: marker.targetId }
    if (isTargetProtected(db, target)) {
      entries.push({ kind: 'published-version', target: row.relativePath, targetKind: marker.targetKind, targetId: marker.targetId, decision: 'keep', reason: 'pinned' })
      continue
    }
    entries.push({ kind: 'published-version', target: row.relativePath, targetKind: marker.targetKind, targetId: marker.targetId, decision: 'delete', reason: 'released-unprotected' })
  }
  return entries
}

/**
 * Recheck the live cleanup lease and each candidate under a SQLite lock.
 * A busy store or a newly protected entry stays in place. Each removal
 * commits separately. A surviving handle recovers interrupted moves before
 * applying a stale plan and keeps the files restored during this pass.
 * @param root - Store root.
 * @param db - Open store handle.
 * @param plan - Read-only plan from {@link planCleanup}.
 * @param lease - The cleaner's live lease.
 * @returns Outcomes in plan order.
 * @throws {StorageError} `no-lease` for an expired, unknown or unrelated lease,
 *   `cleanup-failed` after rollback, `cleanup-recovery-required` if recovery
 *   is uncertain, or `cleanup-trash-pending` after commit if unlink fails.
 */
export function executeCleanup(
  root: string,
  db: DatabaseSync,
  plan: CleanupPlan,
  lease: { leaseId: string },
): readonly CleanupResultEntry[] {
  requireCleanupLease(db, lease.leaseId)
  const restored = db.isTransaction ? undefined : recoverCleanup(root, db)
  return plan.entries.map((entry) => {
    if (entry.decision === 'keep') return kept(entry, entry.reason)
    if (restored?.has(entry.target)) return kept(entry, 'recovered')
    return executeRemoval(root, db, entry, lease.leaseId)
  })
}

function requireCleanupLease(db: DatabaseSync, leaseId: string): void {
  let live: boolean
  try {
    live = db.prepare('SELECT 1 FROM leases WHERE lease_id = ? AND scope = ? AND expires_at_ms > ?')
      .get(leaseId, CLEANUP_LEASE_SCOPE, Date.now()) !== undefined
  } catch (cause) {
    throw new StorageError('cleanup-failed', 'could not verify the cleanup lease', { cause })
  }
  if (!live) {
    throw new StorageError('no-lease', `cleanup requires a live "${CLEANUP_LEASE_SCOPE}" lease, got ${leaseId}`)
  }
}

function kept(entry: CleanupPlanEntry, reason: string): CleanupResultEntry {
  return { kind: entry.kind, target: entry.target, action: 'kept', reason }
}

/** Return a reason to roll back if the planned row no longer owns this path. */
function retirePublished(db: DatabaseSync, entry: Extract<CleanupPlanEntry, { kind: 'published-version' }>): string | undefined {
  const marker = db.prepare('SELECT 1 FROM released_versions WHERE target_kind = ? AND target_id = ?')
    .get(entry.targetKind, entry.targetId)
  if (marker === undefined) return 'unreleased-since-plan'
  if (isTargetProtected(db, { kind: entry.targetKind, id: entry.targetId })) return 'pinned'
  const table = entry.targetKind === 'resource' ? 'catalog_resources' : 'artifacts'
  const idColumn = entry.targetKind === 'resource' ? 'resource_id' : 'artifact_id'
  const removed = db.prepare(`DELETE FROM ${table} WHERE ${idColumn} = ? AND relative_path = ?`)
    .run(entry.targetId, entry.target)
  if (Number(removed.changes) !== 1) return 'claimed-since-plan'
  const retired = db.prepare('DELETE FROM released_versions WHERE target_kind = ? AND target_id = ?')
    .run(entry.targetKind, entry.targetId)
  if (Number(retired.changes) !== 1) return 'unreleased-since-plan'
  return undefined
}

function retireStaging(db: DatabaseSync, entry: Extract<CleanupPlanEntry, { kind: 'staging-row' }>): string | undefined {
  const row = db.prepare('SELECT state, relative_path FROM staging WHERE staging_id = ?').get(entry.stagingId)
  if (row === undefined) return 'already-gone'
  if (row.relative_path !== entry.target) return 'claimed-since-plan'
  if (row.state !== 'released') return 'active-write'
  if (stagingPinned(db, entry.stagingId)) return 'pinned'
  const removed = db.prepare('DELETE FROM staging WHERE staging_id = ?').run(entry.stagingId)
  if (Number(removed.changes) !== 1) return 'claimed-since-plan'
  return undefined
}

/** SQLite's primary result code when another connection blocks the requested lock. */
const SQLITE_BUSY = 5

function executeRemoval(root: string, db: DatabaseSync, entry: CleanupPlanEntry, leaseId: string): CleanupResultEntry {
  if (db.isTransaction) return kept(entry, 'active-write')
  const orphan = entry.kind === 'orphan-file'
  try {
    // Row deletions need an exclusive lock to commit in rollback-journal mode.
    // Acquire it before moving bytes so an open reader cannot strand a live row.
    db.exec(orphan ? 'BEGIN IMMEDIATE' : 'BEGIN EXCLUSIVE')
  } catch (cause) {
    if (cause instanceof Error && 'errcode' in cause && cause.errcode === SQLITE_BUSY) {
      return kept(entry, orphan ? 'active-write' : 'database-busy')
    }
    throw new StorageError('cleanup-failed', `could not reserve ${entry.target} for cleanup`, { cause })
  }
  const source = join(root, entry.target)
  let trash: string | undefined
  try {
    requireCleanupLease(db, leaseId)
    const state = inspectCandidate(root, entry.target)
    if (state === 'changed' || (!orphan && state === 'file' && lstatSync(source).isSymbolicLink())) return kept(entry, 'path-changed')
    if (orphan && state === 'gone') return kept(entry, 'already-gone')
    let reason: string | undefined
    if (entry.kind === 'published-version') reason = retirePublished(db, entry)
    if (entry.kind === 'staging-row') reason = retireStaging(db, entry)
    if (reason !== undefined) return kept(entry, reason)
    if (pathIsStaged(db, entry.target) || pathIsPublished(db, entry.target)) return kept(entry, 'claimed-since-plan')
    if (state === 'file') {
      const dir = join(root, 'trash')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (!lstatSync(dir).isDirectory()) throw new StorageError('invalid-plan', 'cleanup requires a store-local trash directory')
      const destination = cleanupDestination(db, entry, root)
      renameSync(source, join(root, destination))
      trash = destination
      syncCleanupDirectory(dir)
      syncCleanupDirectory(dirname(source))
    }
    db.exec('COMMIT')
  } catch (cause) {
    if (trash !== undefined) restoreBeforeRollback(db, root, entry.target, trash, cause)
    if (cause instanceof StorageError) throw cause
    throw new StorageError('cleanup-failed', `could not clean up ${entry.target}`, { cause })
  } finally {
    if (db.isTransaction) rollbackRemoval(db, entry.target)
  }
  if (trash !== undefined) {
    try {
      unlinkSync(join(root, trash))
    } catch (cause) {
      // Another writable open can finish this committed move first.
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new StorageError('cleanup-trash-pending', `cleanup committed for ${entry.target}, removal of ${trash} is pending`, { cause })
      }
    }
  }
  const reason = orphan ? 'orphan' : 'released-unprotected'
  return { kind: entry.kind, target: entry.target, action: 'deleted', reason: trash === undefined ? 'already-gone' : reason }
}

function rollbackRemoval(db: DatabaseSync, target: string): void {
  try {
    db.exec('ROLLBACK')
  } catch (cause) {
    throw new StorageError('cleanup-recovery-required', `discard the store handle and recheck ${target} after rollback failed`, { cause })
  }
}

/** A failed commit may already have released the lock. Never overwrite a replacement file. */
function restoreBeforeRollback(db: DatabaseSync, root: string, target: string, trash: string, failure: unknown): void {
  const detail = `check ${target} and ${trash} before retrying cleanup`
  try {
    if (db.isTransaction && inspectCandidate(root, target) === 'gone') {
      renameSync(join(root, trash), join(root, target))
      return
    }
  } catch (cause) {
    throw new StorageError('cleanup-recovery-required', detail, { cause: new AggregateError([failure, cause]) })
  }
  throw new StorageError('cleanup-recovery-required', detail, { cause: failure })
}
