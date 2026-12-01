/** Session file-download links: capability tickets, mint and serve routes, and on-demand bundles. */

import { randomBytes } from 'node:crypto'
import { isAbsolute, posix, win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FileSystem } from '@deepseek-ai/dsh-fs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  BundleLimitError,
  DEFAULT_MAX_BUNDLE_DEPTH,
  DEFAULT_MAX_BUNDLE_ENTRIES,
  type DownloadBundleLimits,
  packDownloadBundle,
  resolveDownloadPlan,
  singleFileAsBundlePlan,
} from './file-download-bundle.ts'

/** Authenticated route that verifies a path and mints a download link. */
export const FILE_DOWNLOAD_LINK_PATH = '/api/file/download-link'

/** Authenticated fallback download route used when no `webServer` is mounted. */
export const FILE_DOWNLOAD_ROUTE_PATH = '/api/file/download'

/** Cookie-free external download prefix mounted on `webServer`. */
export const EXTERNAL_DOWNLOAD_PREFIX = '/downloads'

/** Default lifetime for a minted download link (10 minutes). */
export const DEFAULT_DOWNLOAD_LINK_TTL_MS = 10 * 60 * 1000

/** Default maximum number of active tickets held in memory. */
export const DEFAULT_MAX_DOWNLOAD_TICKETS = 1024

/** Default maximum file byte size served through a download link (256 MiB). */
export const DEFAULT_MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024

const MAX_DOWNLOAD_REQUEST_BODY_BYTES = 16 * 1024
const DOWNLOAD_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/u
const DOWNLOAD_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
} as const

/** One time-limited capability ticket authorizing download of one resolved file or bundle path. */
export interface FileDownloadTicket {
  readonly token: string
  readonly absolutePath: string
  readonly filename: string
  readonly mediaType: string
  /** Whether the download packs companion files or a directory into a ZIP archive on demand. */
  readonly bundled: boolean
  readonly expiresAt: number
}

/** Configuration options for {@link SessionFileDownloads}. */
export interface FileDownloadConfig {
  /** Lifetime of each minted download link in milliseconds. */
  readonly ttlMs?: number
  /** Maximum active tickets kept in memory before evicting expired or oldest entries. */
  readonly maxTickets?: number
  /** Maximum file or archive size in bytes admitted for download. */
  readonly maxDownloadBytes?: number
  /** Maximum regular files included in one on-demand ZIP bundle. */
  readonly maxBundleEntries?: number
  /** Maximum subdirectory depth traversed when bundling a directory. */
  readonly maxBundleDepth?: number
  /** Clock source for deterministic expiry checks. */
  readonly now?: () => number
}

/** Minimal structural surface of the optional host webServer service. */
interface DownloadWebServer {
  register(route: {
    readonly kind: 'prefix'
    readonly path: string
    readonly auth: 'anonymous'
    readonly resource: (request: Request) => Promise<Response>
  }): () => void
}

/** Bounded in-memory store for time-limited download capability tickets. */
export class FileDownloadTicketStore {
  private readonly tickets = new Map<string, FileDownloadTicket>()

  /**
   * @param ttlMs - Ticket lifetime in milliseconds.
   * @param maxTickets - Maximum simultaneous tickets retained.
   * @param now - Clock returning current epoch milliseconds.
   */
  constructor(
    private readonly ttlMs: number = DEFAULT_DOWNLOAD_LINK_TTL_MS,
    private readonly maxTickets: number = DEFAULT_MAX_DOWNLOAD_TICKETS,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Mint and store a new capability ticket for one verified file or bundle target.
   * @param entry - Verified target path, safe download filename, MIME type, and optional bundle flag.
   * @returns The created ticket including its opaque token and expiry timestamp.
   */
  mint(entry: Pick<FileDownloadTicket, 'absolutePath' | 'filename' | 'mediaType'> & { readonly bundled?: boolean }): FileDownloadTicket {
    const current = this.now()
    for (const [token, ticket] of this.tickets) {
      if (ticket.expiresAt <= current) this.tickets.delete(token)
    }
    while (this.tickets.size >= this.maxTickets) {
      const oldest = this.tickets.keys().next().value
      if (oldest === undefined) break
      this.tickets.delete(oldest)
    }
    const token = randomBytes(24).toString('base64url')
    const ticket: FileDownloadTicket = {
      token,
      absolutePath: entry.absolutePath,
      filename: entry.filename,
      mediaType: entry.mediaType,
      bundled: entry.bundled === true,
      expiresAt: current + this.ttlMs,
    }
    this.tickets.set(token, ticket)
    return ticket
  }

  /**
   * Look up a non-expired ticket by its exact token.
   * @param token - Candidate capability token from the request URL.
   * @returns The active ticket, or undefined when missing, malformed, or expired.
   */
  get(token: string): FileDownloadTicket | undefined {
    if (!DOWNLOAD_TOKEN_PATTERN.test(token)) return undefined
    const ticket = this.tickets.get(token)
    if (ticket === undefined) return undefined
    if (ticket.expiresAt <= this.now()) {
      this.tickets.delete(token)
      return undefined
    }
    return ticket
  }

  /** Remove all stored tickets so outstanding links stop working immediately. */
  clear(): void {
    this.tickets.clear()
  }
}

function isWindowsDownloadPath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/u.test(value) || value.startsWith('\\\\')
}

function isAbsoluteDownloadPath(value: string): boolean {
  return isAbsolute(value) || isWindowsDownloadPath(value)
}

function joinDownloadWorkspacePath(cwd: string, relative: string): string {
  return isWindowsDownloadPath(cwd) ? win32.resolve(cwd, relative) : posix.resolve(cwd, relative)
}

function downloadContentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/gu, '_').replace(/["\\;]/gu, '_')
  const fallback = ascii === '' || /^[._]+$/u.test(ascii) ? 'download' : ascii
  if (/^[\x20-\x7E]+$/u.test(filename) && !/["\\;]/u.test(filename)) {
    return `attachment; filename="${filename}"`
  }
  const encoded = encodeURIComponent(filename).replace(/['()*]/gu, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

function downloadJsonError(status: number, code: string, message: string): Response {
  return Response.json({ ok: false, code, message }, { status, headers: DOWNLOAD_SECURITY_HEADERS })
}

function downloadTextError(method: string, status: number, text: string): Response {
  return new Response(method === 'HEAD' ? null : text, { status, headers: DOWNLOAD_SECURITY_HEADERS })
}

function downloadFsErrorStatus(error: FsError): number {
  const statuses: Partial<Record<FsError['code'], number>> = {
    FS_NOT_FOUND: 404,
    FS_NOT_REGULAR_FILE: 403,
    FS_PERMISSION_DENIED: 403,
    FS_SANDBOX_DENIED: 403,
    FS_TOO_LARGE: 413,
    FS_ABORTED: 499,
  }
  return statuses[error.code] ?? 500
}

function tokenFromExternalDownloadPath(pathname: string): string | undefined {
  const marker = `${EXTERNAL_DOWNLOAD_PREFIX}/`
  const index = pathname.indexOf(marker)
  if (index < 0) return undefined
  const tail = pathname.slice(index + marker.length)
  const parts = tail.split('/')
  if (parts.length < 1 || parts.length > 2) return undefined
  const token = parts[0]
  return token !== undefined && DOWNLOAD_TOKEN_PATTERN.test(token) ? token : undefined
}

async function resolveDownloadSessionCwd(ctx: Context, sessionId: string, signal: AbortSignal): Promise<string | undefined> {
  const id = sessionId as SessionId
  const live = ctx.get('sessions')?.get(id)
  if (live?.header.cwd !== undefined && live.header.cwd !== '') return live.header.cwd
  const stored = await ctx.get('sessionPersistence')?.stat(id, { signal })
  if (stored?.header.cwd !== undefined && stored.header.cwd !== '') return stored.header.cwd
  return undefined
}

async function handleMintDownloadLink(
  ctx: Context,
  request: Request,
  store: FileDownloadTicketStore,
  limits: DownloadBundleLimits,
  isExternalMounted: () => boolean,
): Promise<Response> {
  let rawText: string
  try {
    rawText = await request.text()
  } catch {
    return downloadJsonError(400, 'invalid-body', 'Unable to read request body')
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_DOWNLOAD_REQUEST_BODY_BYTES) {
    return downloadJsonError(413, 'body-too-large', 'Request body exceeds size limit')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return downloadJsonError(400, 'invalid-json', 'Request body must be valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return downloadJsonError(400, 'invalid-body', 'Request body must be a JSON object')
  }
  const body = parsed as { readonly path?: unknown; readonly sessionId?: unknown }
  const requestedPath = typeof body.path === 'string' ? body.path.trim() : ''
  if (requestedPath.length === 0 || requestedPath.includes('\0')) {
    return downloadJsonError(400, 'invalid-path', 'A valid file path is required')
  }
  const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
    ? body.sessionId.trim()
    : undefined
  if (sessionId !== undefined) {
    const remoteAccess = ctx.get('remoteAccess')
    if (remoteAccess !== undefined && !remoteAccess.allows({ kind: 'session', id: sessionId as SessionId })) {
      return downloadJsonError(403, 'forbidden', 'Session access denied')
    }
  }
  let candidatePath = requestedPath
  if (!isAbsoluteDownloadPath(candidatePath)) {
    if (sessionId === undefined) {
      return downloadJsonError(400, 'absolute-path-required', 'Absolute path or sessionId is required')
    }
    const cwd = await resolveDownloadSessionCwd(ctx, sessionId, request.signal)
    if (cwd === undefined) {
      return downloadJsonError(400, 'workspace-unavailable', 'Session has no workspace directory for relative path')
    }
    candidatePath = joinDownloadWorkspacePath(cwd, candidatePath)
  }
  try {
    const target = await ctx.fs.resolve(candidatePath, { signal: request.signal })
    const plan = await resolveDownloadPlan(ctx.fs, target, limits, request.signal)
    if (plan.kind === 'not-found') return downloadJsonError(404, 'not-found', 'File not found')
    if (plan.kind === 'not-regular-file') return downloadJsonError(403, 'not-regular-file', 'Target is not a downloadable file or directory')

    const ticket = plan.kind === 'bundle'
      ? store.mint({
        absolutePath: ctx.fs.processPath(target),
        filename: plan.filename,
        mediaType: 'application/zip',
        bundled: true,
      })
      : store.mint({
        absolutePath: ctx.fs.processPath(target),
        filename: plan.filename,
        mediaType: plan.mediaType,
        bundled: false,
      })
    const url = isExternalMounted()
      ? `${EXTERNAL_DOWNLOAD_PREFIX.slice(1)}/${ticket.token}/${encodeURIComponent(ticket.filename)}`
      : `${FILE_DOWNLOAD_ROUTE_PATH.slice(1)}?token=${encodeURIComponent(ticket.token)}`
    return Response.json(
      plan.kind === 'bundle'
        ? { ok: true, url, filename: ticket.filename, expiresAt: ticket.expiresAt, bundled: true, fileCount: plan.entries.length }
        : { ok: true, url, filename: ticket.filename, expiresAt: ticket.expiresAt, bundled: false },
      { status: 200, headers: DOWNLOAD_SECURITY_HEADERS },
    )
  } catch (error: unknown) {
    if (error instanceof BundleLimitError) {
      return downloadJsonError(413, error.code, error.message)
    }
    if (!(error instanceof FsError)) throw error
    return downloadJsonError(downloadFsErrorStatus(error), error.code.toLowerCase(), error.message)
  }
}

async function serveTicketDownload(
  request: Request,
  token: string | undefined,
  store: FileDownloadTicketStore,
  fs: FileSystem,
  limits: DownloadBundleLimits,
): Promise<Response> {
  if (token === undefined) return downloadTextError(request.method, 404, 'download link not found')
  const ticket = store.get(token)
  if (ticket === undefined) return downloadTextError(request.method, 404, 'download link expired or invalid')
  try {
    const target = await fs.resolve(ticket.absolutePath, { signal: request.signal })
    const headers: Record<string, string> = {
      ...DOWNLOAD_SECURITY_HEADERS,
      'Content-Type': ticket.mediaType,
      'Content-Disposition': downloadContentDisposition(ticket.filename),
    }

    if (ticket.bundled) {
      const plan = await resolveDownloadPlan(fs, target, limits, request.signal)
      if (plan.kind === 'not-found') return downloadTextError(request.method, 404, 'not found')
      if (plan.kind === 'not-regular-file') return downloadTextError(request.method, 403, 'not downloadable')
      const bundlePlan = plan.kind === 'bundle' ? plan : singleFileAsBundlePlan(plan, limits.maxBytes)
      if (request.method === 'HEAD') {
        headers['Content-Length'] = String(bundlePlan.archiveBytes)
        return new Response(null, { status: 200, headers })
      }
      const zipBytes = await packDownloadBundle(fs, bundlePlan, limits.maxBytes, request.signal)
      headers['Content-Length'] = String(zipBytes.byteLength)
      return new Response(zipBytes.slice(), { status: 200, headers })
    }

    const info = await fs.stat(target, request.signal)
    if (info === undefined) return downloadTextError(request.method, 404, 'not found')
    if (info.type !== 'file') return downloadTextError(request.method, 403, 'not a regular file')
    if (info.size !== undefined && info.size > limits.maxBytes) {
      return downloadTextError(request.method, 413, 'file exceeds download byte limit')
    }
    if (request.method === 'HEAD') {
      if (info.size !== undefined) headers['Content-Length'] = String(info.size)
      return new Response(null, { status: 200, headers })
    }
    const bytes = await fs.readBytes(target, request.signal, limits.maxBytes)
    headers['Content-Length'] = String(bytes.byteLength)
    return new Response(bytes.slice(), { status: 200, headers })
  } catch (error: unknown) {
    if (error instanceof BundleLimitError) {
      return downloadTextError(request.method, 413, error.code)
    }
    if (!(error instanceof FsError)) throw error
    return downloadTextError(request.method, downloadFsErrorStatus(error), error.code)
  }
}

/**
 * File-download link plugin: mounts authenticated `POST /api/file/download-link`
 * and `GET|HEAD /api/file/download` on `connection.fetch`, plus the cookie-free
 * external `GET|HEAD /downloads/<token>/<filename>` prefix when `webServer` is present.
 * Multi-file GIS companion datasets and directories are packaged into ZIP archives on demand.
 */
export const SessionFileDownloads = {
  inject: ['connection', 'fs', 'attachments'],
  apply(ctx: Context, config: FileDownloadConfig = {}): void {
    const ttlMs = config.ttlMs ?? DEFAULT_DOWNLOAD_LINK_TTL_MS
    const maxTickets = config.maxTickets ?? DEFAULT_MAX_DOWNLOAD_TICKETS
    const maxDownloadBytes = config.maxDownloadBytes
      ?? Math.max(ctx.attachments.imageLimits.maxImageBytes, DEFAULT_MAX_DOWNLOAD_BYTES)
    const bundleLimits: DownloadBundleLimits = {
      maxBytes: maxDownloadBytes,
      maxEntries: config.maxBundleEntries ?? DEFAULT_MAX_BUNDLE_ENTRIES,
      maxDepth: config.maxBundleDepth ?? DEFAULT_MAX_BUNDLE_DEPTH,
    }
    const store = new FileDownloadTicketStore(ttlMs, maxTickets, config.now)
    ctx.effect(() => () => { store.clear() }, 'session-controller: file-download tickets')

    let externalMounted = false
    const injectOptional = Reflect.get(ctx, 'inject') as (
      this: Context,
      deps: readonly string[],
      callback: (child: Context) => void,
    ) => void
    injectOptional.call(ctx, ['webServer'], (webCtx) => {
      const webServer = Reflect.get(webCtx, 'webServer') as DownloadWebServer | undefined
      if (webServer === undefined) return
      webCtx.effect(() => {
        const dispose = webServer.register({
          kind: 'prefix',
          path: EXTERNAL_DOWNLOAD_PREFIX,
          auth: 'anonymous',
          resource: request => serveTicketDownload(
            request,
            tokenFromExternalDownloadPath(new URL(request.url).pathname),
            store,
            ctx.fs,
            bundleLimits,
          ),
        })
        externalMounted = true
        return () => {
          externalMounted = false
          dispose()
        }
      }, 'session-controller: /downloads')
    })

    ctx.effect(() => ctx.connection.fetch.register({
      path: FILE_DOWNLOAD_LINK_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: request => handleMintDownloadLink(ctx, request, store, bundleLimits, () => externalMounted),
    }), 'session-controller: /api/file/download-link')

    ctx.effect(() => ctx.connection.fetch.register({
      path: FILE_DOWNLOAD_ROUTE_PATH,
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: request => serveTicketDownload(
        request,
        new URL(request.url).searchParams.get('token') ?? undefined,
        store,
        ctx.fs,
        bundleLimits,
      ),
    }), 'session-controller: /api/file/download')
  },
}
