/**
 * Store verification and recovery diagnostics: the read-only sweep that says,
 * per catalog/artifact entry, whether the recorded bytes are actually there,
 * intact, and readable — `ok`, `missing-file`, `digest-mismatch`,
 * `permission-denied`, or `not-regular-file` — plus the store-level status
 * that indicates whether the database could be inspected.
 * The sweep never mutates: recovery decisions consume its report.
 *
 * @module @map-harness/spatial-storage/recovery
 */
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { sha256File } from './checksum.ts'
import { StorageError } from './errors.ts'
import { SPATIAL_STORE_SCHEMA_VERSION, storeDbPath, storeSchemaVersion, withReadOnlyStore } from './schema.ts'

/** Per-entry verification status. */
export type StoreEntryStatus =
  | 'ok'
  | 'missing-file'
  | 'digest-mismatch'
  | 'permission-denied'
  | 'not-regular-file'

/** Only an `ok` store has per-entry verification results. */
export type StoreStatus = 'ok' | 'unavailable-future-version' | 'pending-rollback' | 'unreadable'

/** One verified store entry. */
export interface StoreEntryReport {
  readonly kind: 'resource' | 'artifact'
  readonly id: string
  readonly state: string
  /** Store-relative POSIX path of the recorded bytes. */
  readonly relativePath: string
  readonly status: StoreEntryStatus
}

/** The full verification report for one store root. */
export interface StoreVerification {
  readonly root: string
  readonly store: StoreStatus
  /** The recorded schema version when the entire scan completed. */
  readonly storeSchemaVersion: number | null
  readonly entries: readonly StoreEntryReport[]
  readonly summary: { readonly ok: number; readonly unavailable: number }
}

/** A concurrent cleanup can move the file between inspection and the digest read. */
function verifyEntryFile(root: string, relativePath: string, expectedSha256: string): StoreEntryStatus {
  const absolute = join(root, relativePath)
  try {
    if (!lstatSync(absolute).isFile()) return 'not-regular-file'
    return sha256File(absolute) === expectedSha256 ? 'ok' : 'digest-mismatch'
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return 'missing-file'
    if (isPermissionError(error)) return 'permission-denied'
    throw error
  }
}

/** EACCES/EPERM mean a mode or ownership change, not a corrupt store. */
function isPermissionError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && (error.code === 'EACCES' || error.code === 'EPERM')
}

/**
 * Check each resource and artifact in a read-only store. A newer schema or
 * pending SQLite rollback discards partial results, including the version.
 * Retry `pending-rollback` after a writable open completes recovery.
 * @param root - the store root.
 * @param options - `supportedSchemaVersion` overrides the open ceiling for
 *   fixtures; the production default is the build's own schema version.
 * @returns the layered verification report.
 */
export function verifyStore(
  root: string,
  options: { supportedSchemaVersion?: number } = {},
): StoreVerification {
  const supported = options.supportedSchemaVersion ?? SPATIAL_STORE_SCHEMA_VERSION
  try {
    return withReadOnlyStore(storeDbPath(root), supported, db => {
      const version = storeSchemaVersion(db)
      const entries: StoreEntryReport[] = []
      for (const row of db.prepare(
        'SELECT resource_id AS id, state, relative_path AS relativePath, sha256 FROM catalog_resources ORDER BY resource_id',
      ).all() as Array<{ id: string; state: string; relativePath: string; sha256: string }>) {
        entries.push({
          kind: 'resource',
          id: row.id,
          state: row.state,
          relativePath: row.relativePath,
          status: verifyEntryFile(root, row.relativePath, row.sha256),
        })
      }
      for (const row of db.prepare(
        'SELECT artifact_id AS id, state, relative_path AS relativePath, sha256 FROM artifacts ORDER BY artifact_id',
      ).all() as Array<{ id: string; state: string; relativePath: string; sha256: string }>) {
        entries.push({
          kind: 'artifact',
          id: row.id,
          state: row.state,
          relativePath: row.relativePath,
          status: verifyEntryFile(root, row.relativePath, row.sha256),
        })
      }
      const ok = entries.filter(entry => entry.status === 'ok').length
      return {
        root,
        store: 'ok',
        storeSchemaVersion: version,
        entries,
        summary: { ok, unavailable: entries.length - ok },
      }
    })
  } catch (error) {
    let store: StoreStatus
    if (error instanceof StorageError && error.code === 'future-schema-version') {
      store = 'unavailable-future-version'
    } else if (error instanceof StorageError && error.code === 'pending-rollback') {
      store = 'pending-rollback'
    } else if (isPermissionError(error)) {
      store = 'unreadable'
    } else {
      throw error
    }
    return { root, store, storeSchemaVersion: null, entries: [], summary: { ok: 0, unavailable: 0 } }
  }
}
