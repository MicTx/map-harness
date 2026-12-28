/**
 * Backup bundles and layered restore. One bundle covers the store's own
 * state (database snapshot plus resource/artifact bytes) and explicitly
 * listed Session log copies; its manifest records the manifest version, the
 * store schema version, an optional authorization digest, and every entry's
 * sha256 and byte count. Publication is staging-verify-rename: the bundle
 * directory only appears after every staged entry re-verifies, so a partial
 * bundle never becomes one.
 *
 * Restore verifies the manifest, authorization, and all digests before
 * writing anything, then restores layer by layer — resource/artifact files,
 * the database, session logs — and reports each layer's outcome. Existing
 * bytes at the target are never overwritten: identical entries report
 * `kept-identical`, differing ones report `conflict-kept-existing`. Session
 * copies land under `<targetRoot>/sessions/` for the operator to place into
 * the upstream session store; this package never writes released session
 * generations itself. The projection cache is never backed up or restored
 * (derived data; it rebuilds from the session log), and external job state
 * is reported as not covered.
 *
 * @module @map-harness/spatial-storage/backup
 */
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, posix, resolve as resolvePath, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sha256Bytes, sha256File } from './checksum.ts'
import { StorageError } from './errors.ts'
import { SPATIAL_STORE_SCHEMA_VERSION, storeDbPath, storeSchemaVersion, withReadOnlyStore } from './schema.ts'
import { assertValidSessionId } from './sessions.ts'

/** The manifest layout version this build writes and accepts. */
export const BACKUP_MANIFEST_VERSION = 1

/** The manifest kind marker every bundle carries. */
export const BACKUP_MANIFEST_KIND = 'map-spatial-backup'

/** One bundle entry kind. */
export type BackupEntryKind = 'store-db' | 'resource' | 'artifact' | 'session-log'

/** One manifest entry: a bundled file with its verified identity. */
export interface BackupManifestEntry {
  readonly kind: BackupEntryKind
  /** Bundle-relative POSIX path under `data/`. */
  readonly path: string
  /** The store-relative source path, for resource/artifact entries. */
  readonly sourcePath: string | undefined
  /** The owning id: resource/artifact id or session id (`store` for the db). */
  readonly sourceId: string
  readonly sha256: string
  readonly bytes: number
}

/** The parsed manifest of one bundle. */
export interface BackupManifest {
  readonly manifestVersion: typeof BACKUP_MANIFEST_VERSION
  readonly kind: typeof BACKUP_MANIFEST_KIND
  readonly createdAt: string
  /** The store schema version the snapshot was taken at. */
  readonly storeSchemaVersion: number
  /** sha256 of the authorization token, when the bundle is authorization-gated. */
  readonly authorizationDigest: string | undefined
  readonly entries: readonly BackupManifestEntry[]
}

/** One session log to copy into a bundle. */
export interface BackupSessionInput {
  readonly sessionId: string
  /** Absolute path of the session's JSONL log file (copied verbatim). */
  readonly logPath: string
}

/** The result of creating one bundle. */
export interface BackupResult {
  /** Absolute path of the published bundle directory. */
  readonly bundlePath: string
  readonly manifest: BackupManifest
}

/** Per-entry verification status. */
export type BackupEntryStatus = 'ok' | 'digest-mismatch' | 'missing'

/** The outcome of verifying one bundle. */
export interface BackupVerification {
  readonly bundlePath: string
  /** The parsed manifest, when it read and validated structurally. */
  readonly manifest: BackupManifest | undefined
  readonly authorizationOk: boolean | undefined
  readonly entries: ReadonlyArray<BackupManifestEntry & { status: BackupEntryStatus }>
}

/** Layer statuses restore reports per restored entry. */
export type RestoredEntryStatus = 'restored' | 'kept-identical' | 'conflict-kept-existing'

/** One restored (or deliberately untouched) entry in the restore report. */
export interface RestoredEntry {
  readonly kind: BackupEntryKind
  readonly sourceId: string
  readonly status: RestoredEntryStatus
  /** Target-root-relative POSIX path written or inspected. */
  readonly targetPath: string
}

/** The database layer's outcome in the restore report. */
export interface RestoreDatabaseLayer {
  readonly status: 'restored' | 'kept-identical' | 'conflict-kept-existing'
  /** The schema version read from the restored store file, when openable. */
  readonly storeSchemaVersion: number | undefined
}

/** The full per-layer restore report. */
export interface RestoreReport {
  readonly bundlePath: string
  readonly targetRoot: string
  readonly files: readonly RestoredEntry[]
  readonly database: RestoreDatabaseLayer
  /** Session log copies, each restored or kept without overwriting. */
  readonly sessions: readonly RestoredEntry[]
  /** Always `discarded-derived`: the cache rebuilds from the session log. */
  readonly projectionCache: { readonly status: 'discarded-derived'; readonly detail: string }
  /** Always `not-covered-external`: job owners verify their own state. */
  readonly externalJobs: { readonly status: 'not-covered-external'; readonly detail: string }
}

/** The entry kinds a manifest may carry. */
const MANIFEST_ENTRY_KINDS: ReadonlySet<string> = new Set(['store-db', 'resource', 'artifact', 'session-log'])

/** Validate a manifest-relative POSIX path so it cannot escape its expected prefix. */
function assertSafeRelativePath(value: unknown, expectedPrefix: string, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new StorageError('invalid-manifest', `bundle manifest entry carries an empty or non-string ${label}`)
  }
  if (value.includes('\0')) {
    throw new StorageError('invalid-manifest', `bundle manifest entry carries a NUL byte in ${label}`)
  }
  if (value.includes('\\') || value.startsWith('/') || value.endsWith('/')) {
    throw new StorageError('invalid-manifest', `bundle manifest entry carries an unsafe ${label}: "${value}"`)
  }
  const segments = value.split('/')
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) {
    throw new StorageError('invalid-manifest', `bundle manifest entry carries traversal in ${label}: "${value}"`)
  }
  if (!value.startsWith(expectedPrefix)) {
    throw new StorageError('invalid-manifest', `bundle manifest entry ${label} "${value}" must reside under "${expectedPrefix}"`)
  }
  const resolved = resolvePath('/safe-root', value)
  const expectedBase = `${resolvePath('/safe-root', expectedPrefix)}${sep}`
  if (!resolved.startsWith(expectedBase)) {
    throw new StorageError('invalid-manifest', `bundle manifest entry ${label} "${value}" escapes "${expectedPrefix}"`)
  }
  return value
}

/** Verify a path via `lstatSync`, returning its stats or `undefined` on `ENOENT`. */
function statRegularNonSymlink(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Split a POSIX relative directory into validated segments. */
function splitSafeRelativeDir(relativeDir: string, errorCode: 'restore-conflict' | 'invalid-manifest'): readonly string[] {
  if (relativeDir === '' || relativeDir === '.') return []
  if (relativeDir.includes('\0') || relativeDir.includes('\\')) {
    throw new StorageError(errorCode, `unsafe relative directory "${relativeDir}"`)
  }
  const segments = relativeDir.split('/').filter(segment => segment.length > 0 && segment !== '.')
  if (segments.some(segment => segment === '..')) {
    throw new StorageError(errorCode, `relative directory traversal "${relativeDir}"`)
  }
  return segments
}

/**
 * Walk `rootDir` and any existing segments of `relativeDir` via `lstatSync`.
 * Refuses symlinks or non-directories with `errorCode`, returns `undefined` if
 * `rootDir` or an intermediate segment is missing, and verifies `realpathSync`
 * confinement under `rootDir` when all segments exist.
 */
function checkExistingDirChain(
  rootDir: string,
  relativeDir: string,
  errorCode: 'restore-conflict' | 'invalid-manifest',
): string | undefined {
  const resolvedRoot = resolvePath(rootDir)
  const rootStats = statRegularNonSymlink(resolvedRoot)
  if (rootStats === undefined) return undefined
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    throw new StorageError(errorCode, `refusing non-directory or symlink root path "${resolvedRoot}"`)
  }
  const realRoot = realpathSync(resolvedRoot)
  const realRootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
  let current = resolvedRoot
  for (const segment of splitSafeRelativeDir(relativeDir, errorCode)) {
    current = join(current, segment)
    const segStats = statRegularNonSymlink(current)
    if (segStats === undefined) return undefined
    if (segStats.isSymbolicLink() || !segStats.isDirectory()) {
      throw new StorageError(errorCode, `refusing non-directory or symlink directory segment "${current}"`)
    }
  }
  const realCurrent = realpathSync(current)
  if (realCurrent !== realRoot && !realCurrent.startsWith(realRootPrefix)) {
    throw new StorageError(errorCode, `resolved directory "${current}" escapes root "${resolvedRoot}"`)
  }
  return current
}

/**
 * Ensure `rootDir` and every segment of `relativeDir` exist as real
 * non-symlink directories (creating missing segments with `0o700`), and verify
 * `realpathSync` confinement under `rootDir`.
 */
function ensureSafeDirChain(
  rootDir: string,
  relativeDir: string,
  errorCode: 'restore-conflict' | 'invalid-manifest',
): string {
  const resolvedRoot = resolvePath(rootDir)
  const rootStats = statRegularNonSymlink(resolvedRoot)
  if (rootStats !== undefined) {
    if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
      throw new StorageError(errorCode, `refusing non-directory or symlink root path "${resolvedRoot}"`)
    }
  } else {
    try {
      mkdirSync(resolvedRoot, { recursive: true, mode: 0o700 })
    } catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new StorageError(errorCode, `refusing existing non-directory or symlink root path "${resolvedRoot}"`)
      }
      throw mkdirError
    }
    const createdRootStats = statRegularNonSymlink(resolvedRoot)
    if (createdRootStats === undefined || createdRootStats.isSymbolicLink() || !createdRootStats.isDirectory()) {
      throw new StorageError(errorCode, `refusing non-directory or symlink root path "${resolvedRoot}"`)
    }
  }
  const realRoot = realpathSync(resolvedRoot)
  const realRootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
  let current = resolvedRoot
  for (const segment of splitSafeRelativeDir(relativeDir, errorCode)) {
    current = join(current, segment)
    const segStats = statRegularNonSymlink(current)
    if (segStats !== undefined) {
      if (segStats.isSymbolicLink() || !segStats.isDirectory()) {
        throw new StorageError(errorCode, `refusing non-directory or symlink directory segment "${current}"`)
      }
    } else {
      try {
        mkdirSync(current, { recursive: true, mode: 0o700 })
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new StorageError(errorCode, `refusing existing non-directory or symlink directory segment "${current}"`)
        }
        throw mkdirError
      }
      const createdSegStats = statRegularNonSymlink(current)
      if (createdSegStats === undefined || createdSegStats.isSymbolicLink() || !createdSegStats.isDirectory()) {
        throw new StorageError(errorCode, `refusing non-directory or symlink directory segment "${current}"`)
      }
    }
  }
  const realCurrent = realpathSync(current)
  if (realCurrent !== realRoot && !realCurrent.startsWith(realRootPrefix)) {
    throw new StorageError(errorCode, `resolved directory "${current}" escapes root "${resolvedRoot}"`)
  }
  return current
}

/** Resolve a bundle source file through a symlink-free directory chain, or `undefined` when missing. */
function resolveBundleSourceFile(bundlePath: string, entryPath: string): string | undefined {
  const dir = checkExistingDirChain(bundlePath, posix.dirname(entryPath), 'invalid-manifest')
  if (dir === undefined) return undefined
  const absolute = join(dir, posix.basename(entryPath))
  const stats = statRegularNonSymlink(absolute)
  if (stats === undefined || stats.isSymbolicLink() || !stats.isFile()) return undefined
  return absolute
}

/** Parse and structurally validate one bundle's manifest. */
function readManifest(bundlePath: string): BackupManifest {
  if (bundlePath.includes('\0')) {
    throw new StorageError('invalid-manifest', 'bundle path carries a NUL byte')
  }
  const resolvedBundle = resolvePath(bundlePath)
  const bundleStats = statRegularNonSymlink(resolvedBundle)
  if (bundleStats === undefined || bundleStats.isSymbolicLink() || !bundleStats.isDirectory()) {
    throw new StorageError('invalid-manifest', `bundle at "${bundlePath}" is not a readable non-symlink directory`)
  }
  const manifestPath = join(resolvedBundle, 'manifest.json')
  const manifestStats = statRegularNonSymlink(manifestPath)
  if (manifestStats === undefined || manifestStats.isSymbolicLink() || !manifestStats.isFile()) {
    throw new StorageError('invalid-manifest', `bundle at "${bundlePath}" has no readable regular manifest.json`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new StorageError('invalid-manifest', `bundle manifest at "${manifestPath}" is not valid JSON: ${String(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StorageError('invalid-manifest', `bundle manifest at "${manifestPath}" is not an object`)
  }
  const record = parsed as Partial<BackupManifest>
  if (record.manifestVersion !== BACKUP_MANIFEST_VERSION || record.kind !== BACKUP_MANIFEST_KIND || !Array.isArray(record.entries)) {
    throw new StorageError(
      'invalid-manifest',
      `bundle manifest at "${manifestPath}" carries unsupported identity (version ${String(record.manifestVersion)}, kind ${String(record.kind)})`,
    )
  }
  for (const entry of record.entries) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new StorageError('invalid-manifest', `bundle manifest at "${manifestPath}" carries a non-object entry`)
    }
    const candidate = entry as Partial<BackupManifestEntry>
    if (
      typeof candidate.kind !== 'string' || !MANIFEST_ENTRY_KINDS.has(candidate.kind)
      || typeof candidate.sha256 !== 'string' || candidate.sha256.length !== 64
      || typeof candidate.sourceId !== 'string' || candidate.sourceId.length === 0 || candidate.sourceId.includes('\0')
      || typeof candidate.bytes !== 'number' || !Number.isSafeInteger(candidate.bytes) || candidate.bytes < 0
    ) {
      throw new StorageError('invalid-manifest', `bundle manifest at "${manifestPath}" carries a malformed entry: ${JSON.stringify(entry).slice(0, 120)}`)
    }
    assertSafeRelativePath(candidate.path, 'data/', 'path')
    if (candidate.kind === 'store-db') {
      if (candidate.path !== 'data/store.db' || candidate.sourcePath !== undefined) {
        throw new StorageError('invalid-manifest', `bundle manifest at "${manifestPath}" carries an invalid store-db entry`)
      }
    } else if (candidate.kind === 'session-log') {
      if (candidate.sourcePath !== undefined) {
        throw new StorageError('invalid-manifest', `bundle manifest at "${manifestPath}" session-log entry must not set sourcePath`)
      }
      try {
        assertValidSessionId(candidate.sourceId)
      } catch (sessionError) {
        throw new StorageError(
          'invalid-manifest',
          `bundle manifest at "${manifestPath}" carries an invalid session-log sourceId: ${sessionError instanceof Error ? sessionError.message : String(sessionError)}`,
        )
      }
      if (candidate.path !== `data/sessions/${candidate.sourceId}.jsonl`) {
        throw new StorageError('invalid-manifest', `bundle manifest at "${manifestPath}" session-log path mismatch`)
      }
    } else {
      assertSafeRelativePath(candidate.sourcePath, 'files/', 'sourcePath')
    }
  }
  return record as BackupManifest
}

/** Compute the authorization digest stored in manifests. */
function authorizationDigest(token: string): string {
  return sha256Bytes(Buffer.from(token, 'utf8'))
}

/**
 * Copy one file into the staging bundle and return its manifest entry. The
 * bundle-relative path mirrors the store-relative source path 1:1, so a
 * restore writes each byte back at its recorded store-relative location.
 */
function stageEntry(
  stagingDataDir: string,
  kind: BackupEntryKind,
  dataRelativePath: string,
  sourceId: string,
  absoluteSource: string,
  sourcePath: string | undefined,
): BackupManifestEntry {
  const sourceStats = statRegularNonSymlink(absoluteSource)
  if (sourceStats === undefined) {
    throw new StorageError('missing-file', `backup source "${absoluteSource}" does not exist`)
  }
  if (sourceStats.isSymbolicLink() || !sourceStats.isFile()) {
    throw new StorageError('invalid-manifest', `backup source "${absoluteSource}" must be a regular non-symlink file`)
  }
  const targetDir = ensureSafeDirChain(stagingDataDir, posix.dirname(dataRelativePath), 'invalid-manifest')
  const target = join(targetDir, posix.basename(dataRelativePath))
  copyFileSync(absoluteSource, target)
  chmodSync(target, 0o600)
  const bytes = readFileSync(target)
  return {
    kind,
    path: `data/${dataRelativePath}`,
    sourcePath,
    sourceId,
    sha256: sha256Bytes(bytes),
    bytes: bytes.length,
  }
}

/**
 * Create one backup bundle under `<root>/backups/`. The bundle appears only
 * after every staged entry re-verifies against its manifest digest; a
 * failure anywhere removes the staging directory and leaves no bundle.
 * @param root - the store root.
 * @param db - the open store handle (catalog/artifact rows enumerate the
 *   file entries).
 * @param options - `sessions` lists the session logs to copy verbatim;
 *   `authorization` gates verify/restore on a token when provided.
 * @returns the published bundle path and manifest.
 * @throws {StorageError} `missing-file` when a catalog/artifact row's file
 *   or a listed session log is gone; the staging directory is removed.
 */
export function createBackup(
  root: string,
  db: DatabaseSync,
  options: { sessions?: readonly BackupSessionInput[]; authorization?: string } = {},
): BackupResult {
  const bundleId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
  const backupsDir = ensureSafeDirChain(root, 'backups', 'invalid-manifest')
  const stagingPath = join(backupsDir, `.staging-${bundleId}`)
  const finalPath = join(backupsDir, bundleId)
  const stagingDataDir = ensureSafeDirChain(stagingPath, 'data', 'invalid-manifest')
  try {
    const entries: BackupManifestEntry[] = []
    // The snapshot comes from its own read-only connection so the copy is
    // independent of any transaction state on the caller's handle.
    const snapshotPath = join(stagingDataDir, 'store.db')
    const rootDbPath = storeDbPath(root)
    const rootDbStats = statRegularNonSymlink(rootDbPath)
    if (rootDbStats !== undefined && (rootDbStats.isSymbolicLink() || !rootDbStats.isFile())) {
      throw new StorageError('invalid-manifest', `backup source "${rootDbPath}" must be a regular non-symlink file`)
    }
    // VACUUM INTO accepts an empty target; creating it first keeps the copy owner-only.
    closeSync(openSync(snapshotPath, 'wx', 0o600))
    const snapshotDb = new DatabaseSync(rootDbPath, { readOnly: true })
    try {
      snapshotDb.exec(`VACUUM INTO '${snapshotPath.replace(/'/g, "''")}'`)
    } finally {
      snapshotDb.close()
    }
    const snapshotBytes = readFileSync(snapshotPath)
    entries.push({
      kind: 'store-db',
      path: 'data/store.db',
      sourcePath: undefined,
      sourceId: 'store',
      sha256: sha256Bytes(snapshotBytes),
      bytes: snapshotBytes.length,
    })
    for (const row of db.prepare('SELECT resource_id AS id, relative_path AS relativePath FROM catalog_resources ORDER BY resource_id')
      .all() as Array<{ id: string; relativePath: string }>) {
      assertSafeRelativePath(row.relativePath, 'files/', 'relativePath')
      const sourceDir = checkExistingDirChain(root, posix.dirname(row.relativePath), 'invalid-manifest')
      if (sourceDir === undefined) {
        throw new StorageError('missing-file', `backup source "${join(root, row.relativePath)}" does not exist`)
      }
      const absoluteSource = join(sourceDir, posix.basename(row.relativePath))
      entries.push(stageEntry(stagingDataDir, 'resource', row.relativePath, row.id, absoluteSource, row.relativePath))
    }
    for (const row of db.prepare('SELECT artifact_id AS id, relative_path AS relativePath FROM artifacts ORDER BY artifact_id')
      .all() as Array<{ id: string; relativePath: string }>) {
      assertSafeRelativePath(row.relativePath, 'files/', 'relativePath')
      const sourceDir = checkExistingDirChain(root, posix.dirname(row.relativePath), 'invalid-manifest')
      if (sourceDir === undefined) {
        throw new StorageError('missing-file', `backup source "${join(root, row.relativePath)}" does not exist`)
      }
      const absoluteSource = join(sourceDir, posix.basename(row.relativePath))
      entries.push(stageEntry(stagingDataDir, 'artifact', row.relativePath, row.id, absoluteSource, row.relativePath))
    }
    for (const session of options.sessions ?? []) {
      assertValidSessionId(session.sessionId)
      entries.push(stageEntry(
        stagingDataDir,
        'session-log',
        `sessions/${session.sessionId}.jsonl`,
        session.sessionId,
        session.logPath,
        undefined,
      ))
    }
    // Self-verify before publish: a bundle's bytes must match its own
    // manifest, or the bundle directory never appears.
    for (const entry of entries) {
      const stagedFile = resolveBundleSourceFile(stagingPath, entry.path)
      if (stagedFile === undefined || sha256Bytes(readFileSync(stagedFile)) !== entry.sha256) {
        throw new StorageError('digest-mismatch', `staged entry ${entry.path} does not match its own manifest digest`)
      }
    }
    const manifest: BackupManifest = {
      manifestVersion: BACKUP_MANIFEST_VERSION,
      kind: BACKUP_MANIFEST_KIND,
      createdAt: new Date().toISOString(),
      storeSchemaVersion: SPATIAL_STORE_SCHEMA_VERSION,
      authorizationDigest: options.authorization === undefined ? undefined : authorizationDigest(options.authorization),
      entries,
    }
    writeFileSync(join(stagingPath, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
    renameSync(stagingPath, finalPath)
    return { bundlePath: finalPath, manifest }
  } catch (error) {
    // Only staging directories carry the `.staging-` prefix; published
    // bundles are never removed on this path.
    if (basename(stagingPath).startsWith('.staging-')) {
      rmSync(stagingPath, { recursive: true, force: true })
    }
    throw error
  }
}

/**
 * Verify one bundle without restoring: manifest structure, authorization,
 * and every entry's on-disk digest.
 * @param bundlePath - the published bundle directory.
 * @param options - `authorization` must match the manifest digest when the
 *   bundle carries one.
 * @returns the per-entry verification.
 * @throws {StorageError} `invalid-manifest` when the manifest is missing,
 *   unparsable, or of an unsupported version/kind; `authorization-mismatch`
 *   when the token does not match.
 */
export function verifyBackup(bundlePath: string, options: { authorization?: string } = {}): BackupVerification {
  const manifest = readManifest(bundlePath)
  let authorizationOk: boolean | undefined
  if (manifest.authorizationDigest !== undefined) {
    if (options.authorization === undefined || authorizationDigest(options.authorization) !== manifest.authorizationDigest) {
      throw new StorageError('authorization-mismatch', `bundle "${bundlePath}" requires the authorization token recorded in its manifest`)
    }
    authorizationOk = true
  }
  const entries = manifest.entries.map(entry => {
    const absolute = resolveBundleSourceFile(bundlePath, entry.path)
    if (absolute === undefined) return { ...entry, status: 'missing' as const }
    return { ...entry, status: sha256File(absolute) === entry.sha256 ? ('ok' as const) : ('digest-mismatch' as const) }
  })
  return { bundlePath, manifest, authorizationOk, entries }
}

/** Resolve the target-root-relative POSIX path for one manifest entry. */
function targetRelativePathOf(entry: BackupManifestEntry): string {
  if (entry.kind === 'store-db') return 'store.db'
  if (entry.kind === 'session-log') return `sessions/${entry.sourceId}.jsonl`
  return entry.sourcePath ?? ''
}

/**
 * Restore one verified bundle into a target store root. Verification runs
 * first — any digest mismatch or authorization failure refuses the whole
 * restore — then each layer writes without overwriting existing bytes.
 * @param bundlePath - the published bundle directory.
 * @param targetRoot - the store root to restore into (created when missing).
 * @param options - `authorization` when the bundle is gated.
 * @returns the per-layer report.
 * @throws {StorageError} `invalid-manifest`, `authorization-mismatch`,
 *   `digest-mismatch` or `restore-conflict` on failed preflight. A destination
 *   version check can report `pending-rollback` after copying files. Recover
 *   the destination with a writable open before retrying the restore.
 */
export function restoreBackup(
  bundlePath: string,
  targetRoot: string,
  options: { authorization?: string } = {},
): RestoreReport {
  const verification = verifyBackup(bundlePath, options)
  const manifest = verification.manifest
  if (manifest === undefined) {
    throw new StorageError('invalid-manifest', `bundle "${bundlePath}" has no readable manifest; refusing to restore`)
  }
  const bad = verification.entries.filter(entry => entry.status !== 'ok')
  if (bad.length > 0) {
    const named = bad.map(entry => `${entry.path} (${entry.status})`).join(', ')
    throw new StorageError('digest-mismatch', `bundle "${bundlePath}" failed verification for ${bad.length} entries: ${named}`)
  }

  // Pre-flight target directory chain and leaf conflict checks so an upfront
  // symlink or non-directory conflict aborts before creating any directories
  // or writing any layer.
  const targetRootStats = statRegularNonSymlink(resolvePath(targetRoot))
  if (targetRootStats !== undefined) {
    if (targetRootStats.isSymbolicLink() || !targetRootStats.isDirectory()) {
      throw new StorageError('restore-conflict', `refusing to restore into non-directory or symlink target root "${targetRoot}"`)
    }
    for (const entry of manifest.entries) {
      const targetRelative = targetRelativePathOf(entry)
      const existingDir = checkExistingDirChain(targetRoot, posix.dirname(targetRelative), 'restore-conflict')
      if (existingDir !== undefined) {
        const existingTarget = join(existingDir, posix.basename(targetRelative))
        const existingStats = statRegularNonSymlink(existingTarget)
        if (existingStats !== undefined && (existingStats.isSymbolicLink() || !existingStats.isFile())) {
          throw new StorageError('restore-conflict', `refusing to restore over non-regular or symlink path "${existingTarget}"`)
        }
      }
    }
  }
  const safeTargetRoot = ensureSafeDirChain(targetRoot, '.', 'restore-conflict')

  const files: RestoredEntry[] = []
  const sessions: RestoredEntry[] = []
  let database: RestoreDatabaseLayer = { status: 'kept-identical', storeSchemaVersion: undefined }

  // Layer order: bytes first, then the database, then sessions — so a
  // partially restored target never holds catalog rows whose files are
  // missing, and session copies never race the database they belong to.
  const dbEntry = manifest.entries.find(entry => entry.kind === 'store-db')
  for (const entry of manifest.entries) {
    if (entry.kind === 'store-db') continue
    const targetRelative = targetRelativePathOf(entry)
    const status = restoreEntryFile(bundlePath, entry.path, safeTargetRoot, targetRelative)
    const record: RestoredEntry = { kind: entry.kind, sourceId: entry.sourceId, status, targetPath: targetRelative }
    if (entry.kind === 'session-log') sessions.push(record)
    else files.push(record)
  }
  if (dbEntry !== undefined) {
    const verifiedTargetRoot = ensureSafeDirChain(safeTargetRoot, '.', 'restore-conflict')
    const sourceDb = resolveBundleSourceFile(bundlePath, dbEntry.path)
    if (sourceDb === undefined) {
      throw new StorageError('invalid-manifest', `bundle "${bundlePath}" lost verified database entry "${dbEntry.path}"`)
    }
    const targetDb = storeDbPath(verifiedTargetRoot)
    const dbStats = statRegularNonSymlink(targetDb)
    if (dbStats !== undefined) {
      if (dbStats.isSymbolicLink() || !dbStats.isFile()) {
        throw new StorageError('restore-conflict', `refusing to restore store database over non-regular or symlink path "${targetDb}"`)
      }
      database = {
        status: sha256File(targetDb) === dbEntry.sha256 ? 'kept-identical' : 'conflict-kept-existing',
        storeSchemaVersion: storeSchemaVersionOf(targetDb),
      }
    } else {
      copyFileSync(sourceDb, targetDb)
      chmodSync(targetDb, 0o600)
      database = { status: 'restored', storeSchemaVersion: storeSchemaVersionOf(targetDb) }
    }
  }
  return {
    bundlePath,
    targetRoot,
    files,
    database,
    sessions,
    projectionCache: {
      status: 'discarded-derived',
      detail: 'projection cache is derived data; it rebuilds from the restored session logs',
    },
    externalJobs: {
      status: 'not-covered-external',
      detail: 'external job state is owned by its provider; verify separately',
    },
  }
}

/** Copy one file into place with never-overwrite semantics and symlink-safe intermediate directories. */
function restoreEntryFile(
  bundlePath: string,
  entryPath: string,
  targetRoot: string,
  targetRelative: string,
): RestoredEntryStatus {
  const source = resolveBundleSourceFile(bundlePath, entryPath)
  if (source === undefined) {
    throw new StorageError('invalid-manifest', `bundle "${bundlePath}" lost verified entry "${entryPath}"`)
  }
  const targetDir = ensureSafeDirChain(targetRoot, posix.dirname(targetRelative), 'restore-conflict')
  const target = join(targetDir, posix.basename(targetRelative))
  const targetStats = statRegularNonSymlink(target)
  if (targetStats !== undefined) {
    if (targetStats.isSymbolicLink() || !targetStats.isFile()) {
      throw new StorageError('restore-conflict', `refusing to restore over non-regular or symlink path "${target}"`)
    }
    return sha256File(target) === sha256File(source) ? 'kept-identical' : 'conflict-kept-existing'
  }
  copyFileSync(source, target)
  chmodSync(target, 0o600)
  return 'restored'
}

/** Read the schema version of a restored store file, reporting a future one. */
function storeSchemaVersionOf(dbPath: string): number | undefined {
  try {
    return withReadOnlyStore(dbPath, SPATIAL_STORE_SCHEMA_VERSION, storeSchemaVersion)
  } catch (error) {
    // A restored database newer than this build stays on disk and is
    // reported as unreadable here; opening it would breach the
    // no-downgrade contract.
    if (error instanceof StorageError && error.code === 'future-schema-version') return undefined
    throw error
  }
}
