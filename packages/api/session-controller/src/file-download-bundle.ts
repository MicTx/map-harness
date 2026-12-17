/**
 * On-demand companion discovery, recursive directory traversal, and deterministic
 * stored-method UTF-8 ZIP packaging for {@link SessionFileDownloads}.
 */

import { posix, win32 } from 'node:path'
import { crc32 } from 'node:zlib'
import type { FileSystem, FsTarget } from '@deepseek-ai/dsh-fs'
import mime from 'mime-types'

/** Default maximum number of regular files packaged into one on-demand ZIP archive. */
export const DEFAULT_MAX_BUNDLE_ENTRIES = 2048

/** Default maximum subdirectory nesting depth traversed when bundling a directory. */
export const DEFAULT_MAX_BUNDLE_DEPTH = 16

const MAX_ZIP32_ENTRIES = 0xFFFF
const MAX_ZIP32_BYTES = 0xFFFFFFFF
const ZIP_UTF8_FLAG = 0x0800
const ZIP_LOCAL_HEADER_BYTES = 30
const ZIP_CENTRAL_HEADER_BYTES = 46
const ZIP_EOCD_BYTES = 22
const ZIP_ATTR_REGULAR_FILE = 0x81A40000
const ZIP_ATTR_DIRECTORY = 0x41ED0010

/** Bounds enforced when resolving and packing a multi-file or directory download bundle. */
export interface DownloadBundleLimits {
  /** Maximum total output archive byte size. */
  readonly maxBytes: number
  /** Maximum regular files included in one archive. */
  readonly maxEntries: number
  /** Maximum directory nesting depth traversed below the root directory. */
  readonly maxDepth: number
}

/** One verified regular file scheduled for inclusion in an on-demand ZIP archive. */
export interface BundleFileEntry {
  /** POSIX-style relative path stored inside the ZIP archive. */
  readonly archivePath: string
  /** Resolved filesystem target to read on demand during GET. */
  readonly target: FsTarget
  /** Expected byte length observed during metadata planning. */
  readonly size: number
}

/** Input entry passed to {@link buildStoredZip}. */
export interface StoredZipEntry {
  /** UTF-8 POSIX relative path inside the archive (trailing `/` for directories). */
  readonly name: string
  /** Raw entry bytes (empty for directory entries). */
  readonly data: Uint8Array
  /** Whether the entry represents a directory record. */
  readonly isDirectory?: boolean
}

/** Metadata plan produced before reading any file content. */
export type ResolvedDownloadPlan =
  | {
    readonly kind: 'file'
    readonly target: FsTarget
    readonly filename: string
    readonly mediaType: string
    readonly size: number | undefined
  }
  | {
    readonly kind: 'bundle'
    readonly bundleKind: 'directory' | 'companions'
    readonly filename: string
    readonly rootDirectoryEntry?: string
    readonly entries: readonly BundleFileEntry[]
    readonly archiveBytes: number
  }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'not-regular-file' }

/** Stable rejection reason codes when a bundle exceeds configured limits. */
export type BundleLimitErrorCode = 'bundle-too-large' | 'bundle-too-many-entries' | 'bundle-too-deep'

/** Typed limit error raised when a bundle cannot be admitted within configured bounds. */
export class BundleLimitError extends Error {
  /** Machine-readable limit rejection code. */
  readonly code: BundleLimitErrorCode

  /**
   * @param code - Machine-readable limit rejection code.
   * @param message - Human-readable diagnostic describing which bound was exceeded.
   */
  constructor(code: BundleLimitErrorCode, message: string) {
    super(message)
    this.name = 'BundleLimitError'
    this.code = code
  }
}

interface CompanionRule {
  readonly primaryExtensions: readonly string[]
  readonly stemExtensions: readonly string[]
  readonly filenameSuffixes: readonly string[]
}

const COMPANION_RULES: readonly CompanionRule[] = [
  {
    primaryExtensions: ['.shp'],
    stemExtensions: [
      '.shx', '.dbf', '.prj', '.cpg', '.sbn', '.sbx', '.fbn', '.fbx',
      '.ain', '.aih', '.ixs', '.mxs', '.atx', '.qix', '.fix', '.qpj',
      '.qml', '.sld', '.lyr', '.lyrx', '.xml', '.aux.xml', '.dbf.xml',
    ],
    filenameSuffixes: ['.xml', '.iso.xml', '.ea.iso.xml', '.aux.xml'],
  },
  {
    primaryExtensions: ['.tif', '.tiff', '.geotiff'],
    stemExtensions: [
      '.tfw', '.tifw', '.tiffw', '.tfwx', '.wld', '.prj', '.tab',
      '.aux', '.aux.xml', '.ovr', '.rrd', '.msk', '.xml', '.imd',
      '.rpb', '.rpc', '.stx', '.clr', '.hdr', '.qml', '.sld', '.enp',
      '.vat.dbf', '.vat.cpg',
    ],
    filenameSuffixes: [
      '.aux.xml', '.ovr', '.rrd', '.msk', '.xml', '.wld', '.enp',
      '.vat.dbf', '.vat.cpg', '.tfw',
    ],
  },
  {
    primaryExtensions: ['.img'],
    stemExtensions: [
      '.ige', '.rrd', '.rde', '.aux', '.aux.xml', '.ovr', '.prj',
      '.xml', '.vat.dbf', '.vat.cpg', '.qml', '.sld',
    ],
    filenameSuffixes: ['.aux.xml', '.ovr', '.rrd', '.xml', '.vat.dbf', '.vat.cpg'],
  },
  {
    primaryExtensions: ['.tab'],
    stemExtensions: ['.dat', '.id', '.map', '.ind', '.aid', '.prj', '.xml'],
    filenameSuffixes: ['.xml'],
  },
  {
    primaryExtensions: ['.mif', '.mid'],
    stemExtensions: ['.mif', '.mid', '.prj', '.xml'],
    filenameSuffixes: ['.xml'],
  },
  {
    primaryExtensions: ['.bil', '.bip', '.bsq', '.flt', '.asc'],
    stemExtensions: [
      '.hdr', '.prj', '.stx', '.blw', '.bpw', '.bqw', '.wld', '.clr',
      '.aux', '.aux.xml', '.ovr', '.xml',
    ],
    filenameSuffixes: ['.aux.xml', '.ovr', '.xml'],
  },
  {
    primaryExtensions: ['.jp2', '.ecw', '.sid'],
    stemExtensions: [
      '.j2w', '.eww', '.sdw', '.wld', '.aux', '.aux.xml', '.ovr',
      '.prj', '.xml', '.ers',
    ],
    filenameSuffixes: ['.aux.xml', '.ovr', '.xml'],
  },
  {
    primaryExtensions: ['.gpkg'],
    stemExtensions: [],
    filenameSuffixes: ['-wal', '-shm'],
  },
]

function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/u.test(value) || value.startsWith('\\\\')
}

function parentPathOf(processPath: string): string | undefined {
  const parent = isWindowsPath(processPath) ? win32.dirname(processPath) : posix.dirname(processPath)
  return parent === processPath ? undefined : parent
}

function joinChildPath(dirPath: string, name: string): string {
  return isWindowsPath(dirPath) ? win32.join(dirPath, name) : posix.join(dirPath, name)
}

function basenameOf(displayPath: string): string {
  const trimmed = displayPath.replace(/[/\\]+$/u, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(cut + 1)
}

/**
 * Derive a safe single-segment filename suitable for HTTP `Content-Disposition` and URLs.
 * @param displayPath - File or directory path in POSIX or Windows syntax.
 * @returns Sanitized basename, or `'download'` when no safe name characters remain.
 */
export function safeDownloadFilename(displayPath: string): string {
  const raw = basenameOf(displayPath)
  const cleaned = raw.toWellFormed().replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').trim()
  const bounded = Array.from(cleaned).slice(0, 120).join('').replace(/^[. ]+|[. ]+$/gu, '')
  if (bounded === '' || bounded === '.' || bounded === '..') return 'download'
  return bounded
}

function sanitizeZipSegment(raw: string): string {
  const cleaned = raw.toWellFormed().replace(/[/\\\0\p{Cc}]/gu, '_').trim()
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return 'item'
  return cleaned
}

function zipFilenameOf(baseName: string): string {
  const safe = safeDownloadFilename(baseName)
  return safe.toLowerCase().endsWith('.zip') ? safe : `${safe}.zip`
}

function matchCompanionRule(fileName: string): { readonly rule: CompanionRule; readonly stem: string } | undefined {
  const lower = fileName.toLowerCase()
  for (const rule of COMPANION_RULES) {
    for (const ext of rule.primaryExtensions) {
      if (lower.endsWith(ext) && fileName.length > ext.length) {
        return { rule, stem: fileName.slice(0, -ext.length) }
      }
    }
  }
  return undefined
}

function isMatchingCompanion(
  siblingName: string,
  primaryFileName: string,
  stem: string,
  rule: CompanionRule,
): boolean {
  const siblingLower = siblingName.toLowerCase()
  const stemLower = stem.toLowerCase()
  const primaryLower = primaryFileName.toLowerCase()
  for (const ext of rule.stemExtensions) {
    if (siblingLower === `${stemLower}${ext}`) return true
  }
  for (const suffix of rule.filenameSuffixes) {
    if (siblingLower === `${primaryLower}${suffix}`) return true
  }
  return false
}

function compareLex(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}

function zipEntryOverheadBytes(archivePath: string): number {
  const nameBytes = Buffer.byteLength(archivePath, 'utf8')
  return ZIP_LOCAL_HEADER_BYTES + ZIP_CENTRAL_HEADER_BYTES + nameBytes * 2
}

/**
 * Compute the exact byte size of a stored-method ZIP archive before reading file payloads.
 * @param entries - Planned regular file entries with archive paths and expected sizes.
 * @param directoryEntry - Optional single directory entry path for empty-directory archives.
 * @returns Total ZIP archive size in bytes.
 */
export function estimateStoredZipBytes(
  entries: readonly Pick<BundleFileEntry, 'archivePath' | 'size'>[],
  directoryEntry?: string,
): number {
  let total = ZIP_EOCD_BYTES
  if (directoryEntry !== undefined) {
    total += zipEntryOverheadBytes(directoryEntry)
  }
  for (const entry of entries) {
    total += zipEntryOverheadBytes(entry.archivePath) + entry.size
  }
  return total
}

function writeDosEpoch(buffer: Buffer, offset: number): void {
  buffer.writeUInt16LE(0, offset)
  buffer.writeUInt16LE(0x21, offset + 2)
}

/**
 * Assemble a deterministic stored-method ZIP archive with UTF-8 filename flags (`0x0800`).
 * @param entries - Ordered file and optional directory records to pack.
 * @returns Complete ZIP archive bytes.
 * @throws BundleLimitError when entry count or total archive size exceeds ZIP32 limits.
 */
export function buildStoredZip(entries: readonly StoredZipEntry[]): Uint8Array {
  if (entries.length > MAX_ZIP32_ENTRIES) {
    throw new BundleLimitError('bundle-too-many-entries', 'Archive exceeds ZIP32 entry limit')
  }
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const payload = Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength)
    const nameBuffer = Buffer.from(entry.name, 'utf8')
    const checksum = payload.byteLength === 0 ? 0 : crc32(payload) >>> 0
    const nextOffset = offset + ZIP_LOCAL_HEADER_BYTES + nameBuffer.byteLength + payload.byteLength
    if (nextOffset > MAX_ZIP32_BYTES) {
      throw new BundleLimitError('bundle-too-large', 'Archive exceeds ZIP32 byte limit')
    }
    const local = Buffer.alloc(ZIP_LOCAL_HEADER_BYTES)
    local.writeUInt32LE(0x04034B50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(ZIP_UTF8_FLAG, 6)
    local.writeUInt16LE(0, 8)
    writeDosEpoch(local, 10)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(payload.byteLength, 18)
    local.writeUInt32LE(payload.byteLength, 22)
    local.writeUInt16LE(nameBuffer.byteLength, 26)
    locals.push(local, nameBuffer, payload)

    const central = Buffer.alloc(ZIP_CENTRAL_HEADER_BYTES)
    central.writeUInt32LE(0x02014B50, 0)
    central.writeUInt16LE(0x0314, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(ZIP_UTF8_FLAG, 8)
    central.writeUInt16LE(0, 10)
    writeDosEpoch(central, 12)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(payload.byteLength, 20)
    central.writeUInt32LE(payload.byteLength, 24)
    central.writeUInt16LE(nameBuffer.byteLength, 28)
    central.writeUInt32LE(entry.isDirectory === true ? ZIP_ATTR_DIRECTORY : ZIP_ATTR_REGULAR_FILE, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuffer)
    offset = nextOffset
  }
  const directory = Buffer.concat(centrals)
  if (offset + directory.byteLength + ZIP_EOCD_BYTES > MAX_ZIP32_BYTES) {
    throw new BundleLimitError('bundle-too-large', 'Archive exceeds ZIP32 byte limit')
  }
  const end = Buffer.alloc(ZIP_EOCD_BYTES)
  end.writeUInt32LE(0x06054B50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.byteLength, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

async function resolveDirectoryBundle(
  fs: FileSystem,
  rootTarget: FsTarget,
  limits: DownloadBundleLimits,
  signal: AbortSignal | undefined,
): Promise<Extract<ResolvedDownloadPlan, { kind: 'bundle' }>> {
  const rootName = safeDownloadFilename(rootTarget.displayPath)
  const rootPrefix = sanitizeZipSegment(rootName)
  const effectiveMaxEntries = Math.min(limits.maxEntries, MAX_ZIP32_ENTRIES)
  const effectiveMaxBytes = Math.min(limits.maxBytes, MAX_ZIP32_BYTES)
  const entries: BundleFileEntry[] = []
  let runningBytes = ZIP_EOCD_BYTES

  const walk = async (dirTarget: FsTarget, dirProcessPath: string, prefix: string, depth: number): Promise<void> => {
    if (depth > limits.maxDepth) {
      throw new BundleLimitError('bundle-too-deep', `Directory depth exceeds limit (${limits.maxDepth})`)
    }
    const children = await fs.listDir(dirTarget, signal)
    for (const child of children) {
      const childPath = joinChildPath(dirProcessPath, child.name)
      const pathInfo = await fs.lstat(childPath, undefined, signal)
      if (pathInfo === undefined || pathInfo.type === 'symlink' || pathInfo.type === 'other') continue
      if (!fs.contains(rootTarget, child.target)) continue
      const segment = sanitizeZipSegment(child.name)
      const archivePath = `${prefix}/${segment}`
      if (pathInfo.type === 'directory') {
        await walk(child.target, childPath, archivePath, depth + 1)
        continue
      }
      if (entries.length + 1 > effectiveMaxEntries) {
        throw new BundleLimitError('bundle-too-many-entries', `Bundle exceeds entry limit (${limits.maxEntries})`)
      }
      const size = child.size ?? pathInfo.size ?? (await fs.stat(child.target, signal))?.size ?? 0
      runningBytes += zipEntryOverheadBytes(archivePath) + size
      if (runningBytes > effectiveMaxBytes) {
        throw new BundleLimitError('bundle-too-large', 'Bundle exceeds download byte limit')
      }
      entries.push({ archivePath, target: child.target, size })
    }
  }

  await walk(rootTarget, fs.processPath(rootTarget), rootPrefix, 0)
  entries.sort((a, b) => compareLex(a.archivePath, b.archivePath))

  const rootDirectoryEntry = entries.length === 0 ? `${rootPrefix}/` : undefined
  const archiveBytes = estimateStoredZipBytes(entries, rootDirectoryEntry)
  if (archiveBytes > effectiveMaxBytes) {
    throw new BundleLimitError('bundle-too-large', 'Bundle exceeds download byte limit')
  }
  return {
    kind: 'bundle',
    bundleKind: 'directory',
    filename: zipFilenameOf(rootName),
    ...(rootDirectoryEntry === undefined ? {} : { rootDirectoryEntry }),
    entries,
    archiveBytes,
  }
}

async function resolveCompanionBundle(
  fs: FileSystem,
  primaryTarget: FsTarget,
  primarySize: number,
  primaryFileName: string,
  stem: string,
  rule: CompanionRule,
  limits: DownloadBundleLimits,
  signal: AbortSignal | undefined,
): Promise<Extract<ResolvedDownloadPlan, { kind: 'bundle' }> | undefined> {
  const processTargetPath = fs.processPath(primaryTarget)
  const parentPath = parentPathOf(processTargetPath)
  if (parentPath === undefined) return undefined
  const parentTarget = await fs.resolve(parentPath, signal === undefined ? undefined : { signal })
  const siblings = await fs.listDir(parentTarget, signal)
  const effectiveMaxEntries = Math.min(limits.maxEntries, MAX_ZIP32_ENTRIES)
  const effectiveMaxBytes = Math.min(limits.maxBytes, MAX_ZIP32_BYTES)

  const primaryArchivePath = sanitizeZipSegment(primaryFileName)
  const entries: BundleFileEntry[] = [
    { archivePath: primaryArchivePath, target: primaryTarget, size: primarySize },
  ]
  const seenKeys = new Set<string>([String(primaryTarget.targetKey)])
  let runningBytes = ZIP_EOCD_BYTES + zipEntryOverheadBytes(primaryArchivePath) + primarySize

  for (const sibling of siblings) {
    if (seenKeys.has(String(sibling.target.targetKey))) continue
    if (!isMatchingCompanion(sibling.name, primaryFileName, stem, rule)) continue
    const siblingPath = joinChildPath(parentPath, sibling.name)
    const pathInfo = await fs.lstat(siblingPath, undefined, signal)
    if (pathInfo === undefined || pathInfo.type !== 'file') continue
    if (entries.length + 1 > effectiveMaxEntries) {
      throw new BundleLimitError('bundle-too-many-entries', `Bundle exceeds entry limit (${limits.maxEntries})`)
    }
    const size = sibling.size ?? pathInfo.size ?? (await fs.stat(sibling.target, signal))?.size ?? 0
    const archivePath = sanitizeZipSegment(sibling.name)
    runningBytes += zipEntryOverheadBytes(archivePath) + size
    if (runningBytes > effectiveMaxBytes) {
      throw new BundleLimitError('bundle-too-large', 'Bundle exceeds download byte limit')
    }
    seenKeys.add(String(sibling.target.targetKey))
    entries.push({ archivePath, target: sibling.target, size })
  }

  if (entries.length <= 1) return undefined
  entries.sort((a, b) => compareLex(a.archivePath, b.archivePath))
  const archiveBytes = estimateStoredZipBytes(entries)
  if (archiveBytes > effectiveMaxBytes) {
    throw new BundleLimitError('bundle-too-large', 'Bundle exceeds download byte limit')
  }
  return {
    kind: 'bundle',
    bundleKind: 'companions',
    filename: zipFilenameOf(stem),
    entries,
    archiveBytes,
  }
}

/**
 * Inspect metadata for one resolved filesystem target and produce either a single-file
 * or on-demand ZIP bundle plan without reading any file contents.
 * @param fs - Active execution-world filesystem service.
 * @param target - Resolved file or directory target.
 * @param limits - Entry count, depth, and total byte caps for bundle downloads.
 * @param signal - Optional cancellation signal.
 * @returns Single-file plan, ZIP bundle plan, or typed absence/rejection status.
 * @throws BundleLimitError when a file or bundle exceeds configured caps.
 */
export async function resolveDownloadPlan(
  fs: FileSystem,
  target: FsTarget,
  limits: DownloadBundleLimits,
  signal?: AbortSignal,
): Promise<ResolvedDownloadPlan> {
  const info = await fs.stat(target, signal)
  if (info === undefined) return { kind: 'not-found' }
  if (info.type === 'directory') {
    return resolveDirectoryBundle(fs, target, limits, signal)
  }
  if (info.type !== 'file') return { kind: 'not-regular-file' }
  if (info.size !== undefined && info.size > limits.maxBytes) {
    throw new BundleLimitError('bundle-too-large', 'File exceeds download byte limit')
  }

  const rawFileName = basenameOf(target.displayPath)
  const matched = matchCompanionRule(rawFileName)
  if (matched !== undefined) {
    const bundle = await resolveCompanionBundle(
      fs,
      target,
      info.size ?? 0,
      rawFileName,
      matched.stem,
      matched.rule,
      limits,
      signal,
    )
    if (bundle !== undefined) return bundle
  }

  const filename = safeDownloadFilename(target.displayPath)
  const mediaType = mime.lookup(target.displayPath) || 'application/octet-stream'
  return { kind: 'file', target, filename, mediaType, size: info.size }
}

/**
 * Wrap a single file plan as a one-entry ZIP bundle plan when a previously minted
 * companion bundle lost its siblings before the on-demand GET arrived.
 * @param plan - Verified single-file download plan.
 * @param maxBytes - Maximum total ZIP byte size.
 * @returns Equivalent one-entry bundle plan.
 * @throws BundleLimitError when the wrapped archive exceeds `maxBytes`.
 */
export function singleFileAsBundlePlan(
  plan: Extract<ResolvedDownloadPlan, { kind: 'file' }>,
  maxBytes: number,
): Extract<ResolvedDownloadPlan, { kind: 'bundle' }> {
  const archivePath = sanitizeZipSegment(plan.filename)
  const entries: BundleFileEntry[] = [{ archivePath, target: plan.target, size: plan.size ?? 0 }]
  const archiveBytes = estimateStoredZipBytes(entries)
  if (archiveBytes > Math.min(maxBytes, MAX_ZIP32_BYTES)) {
    throw new BundleLimitError('bundle-too-large', 'Bundle exceeds download byte limit')
  }
  return {
    kind: 'bundle',
    bundleKind: 'companions',
    filename: zipFilenameOf(plan.filename),
    entries,
    archiveBytes,
  }
}

/**
 * Read every entry in a resolved bundle plan on demand and pack a stored-method UTF-8 ZIP.
 * Enforces the cumulative archive byte limit against actual bytes read.
 * @param fs - Active execution-world filesystem service.
 * @param plan - Resolved bundle plan from {@link resolveDownloadPlan}.
 * @param maxBytes - Inclusive cap on total output archive bytes.
 * @param signal - Optional cancellation signal.
 * @returns Complete ZIP archive bytes.
 * @throws BundleLimitError when actual read bytes exceed `maxBytes`.
 */
export async function packDownloadBundle(
  fs: FileSystem,
  plan: Extract<ResolvedDownloadPlan, { kind: 'bundle' }>,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const effectiveMaxBytes = Math.min(maxBytes, MAX_ZIP32_BYTES)
  if (plan.entries.length === 0 && plan.rootDirectoryEntry !== undefined) {
    const dirBytes = estimateStoredZipBytes([], plan.rootDirectoryEntry)
    if (dirBytes > effectiveMaxBytes) {
      throw new BundleLimitError('bundle-too-large', 'Bundle exceeds download byte limit')
    }
    return buildStoredZip([{ name: plan.rootDirectoryEntry, data: new Uint8Array(0), isDirectory: true }])
  }

  let fixedOverhead = ZIP_EOCD_BYTES
  for (const entry of plan.entries) {
    fixedOverhead += zipEntryOverheadBytes(entry.archivePath)
  }
  if (fixedOverhead > effectiveMaxBytes) {
    throw new BundleLimitError('bundle-too-large', 'Bundle exceeds download byte limit')
  }

  let payloadBudget = effectiveMaxBytes - fixedOverhead
  const zipEntries: StoredZipEntry[] = []
  for (const entry of plan.entries) {
    const data = await fs.readBytes(entry.target, signal, payloadBudget)
    payloadBudget -= data.byteLength
    if (payloadBudget < 0) {
      throw new BundleLimitError('bundle-too-large', 'Bundle exceeds download byte limit')
    }
    zipEntries.push({ name: entry.archivePath, data })
  }
  return buildStoredZip(zipEntries)
}
