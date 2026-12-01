/**
 * Host-half artifact download: the `GET /api/map/artifact` route that streams
 * one exact catalog version's bytes to the session's browser. The catalog's
 * session view is the authorization domain — `forSession(session)` reads only
 * that session's store, and the read itself re-runs authorization and
 * whole-content digest verification. The route adds only what the browser
 * needs: an exact-ref whitelist, a fixed refusal vocabulary with no storage
 * detail, and record-derived download headers.
 *
 * The route never lists, writes, or resolves loose references: it accepts one
 * `res-…@vN` / `art-…@vN` ref and nothing else.
 */
import type { Context } from '@deepseek-ai/cordis'
import { MAX_ARTIFACT_BYTES, parseCatalogRef, RESOURCE_MEDIA_TYPE } from '@map-harness/spatial-catalog'
import type { ArtifactMethod, SessionSpatialCatalog } from '@map-harness/spatial-catalog'
import type { DataExportFormat } from './data-export.ts'

/** Path of the artifact download route. */
export const MAP_ARTIFACT_ROUTE = '/api/map/artifact'

/** Maximum accepted session id length; the id is opaque, not a ref. */
const MAX_SESSION_ID_CHARS = 128

/** Maximum accepted ref length (the catalog grammar is far shorter). */
const MAX_REF_CHARS = 256

/** The fixed refusal vocabulary: stable codes, never storage detail. */
export type ArtifactRefusalCode = 'unknown-session' | 'unknown-ref' | 'unauthorized' | 'digest-mismatch'

/** The catalog face the route reads through (the process router, structurally narrowed). */
export interface ArtifactCatalog {
  /** Bind one session's own store view. */
  forSession(sessionId: string): Pick<SessionSpatialCatalog, 'readResourceBytes' | 'readArtifactBytes'>
  /** The authorization domain every host-owned read presents. */
  deploymentDomain(): string
}

/** The minimal host Connection fetch surface this module registers through. */
interface ConnectionFetchSurface {
  readonly fetch?: {
    register(route: {
      readonly path: string
      readonly methods: readonly ['GET']
      readonly requestBody: 'buffered' | 'streaming'
      readonly fetch: (request: Request) => Promise<Response>
    }): () => Promise<void>
  }
}

/** One refusal response with its fixed code. */
function refuse(code: ArtifactRefusalCode): Response {
  const status = code === 'unknown-session'
    ? 400
    : code === 'unknown-ref'
      ? 404
      : code === 'unauthorized'
        ? 403
        : 409
  return Response.json({ ok: false, code }, { status })
}

/** Map one thrown catalog failure onto the fixed refusal vocabulary; everything else fails closed. */
function refusalOf(error: unknown): ArtifactRefusalCode {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  if (code === 'GOVERNANCE_DENIED' || code === 'CATALOG_REVOKED') return 'unauthorized'
  if (code === 'CATALOG_DIGEST_MISMATCH') return 'digest-mismatch'
  return 'unknown-ref'
}

/** Whether one session id has the opaque shape the route accepts. */
function admissibleSession(session: string | null): session is string {
  return session !== null && session.length > 0 && session.length <= MAX_SESSION_ID_CHARS && /^[A-Za-z0-9._:-]+$/u.test(session)
}

/** One byte view whose backing buffer is an `ArrayBuffer` (the `Response` body type); copies only a shared-buffer view. */
function bodyOf(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buffer = bytes.buffer
  return buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes)
}

const EXPORT_DOWNLOADS = {
  geojson: { extension: '.geojson', mediaType: RESOURCE_MEDIA_TYPE },
  csv: { extension: '.csv', mediaType: 'text/csv' },
  kml: { extension: '.kml', mediaType: 'application/vnd.google-earth.kml+xml' },
  shapefile: { extension: '.zip', mediaType: 'application/zip' },
} satisfies Record<DataExportFormat, { extension: string; mediaType: string }>

const GENERIC_DOWNLOAD = { extension: '', mediaType: 'application/octet-stream' }

function formatOf(method: ArtifactMethod): DataExportFormat | undefined {
  switch (method.algorithm) {
    case 'data-export-geojson':
    case 'turf-buffer':
    case 'turf-union':
    case 'turf-difference':
    case 'uniform-kernel-density':
    case 'viz-grid-aggregate':
    case 'scale-scan':
    case 'stream-materialize': return 'geojson'
    case 'data-export-csv': return 'csv'
    case 'data-export-kml':
    case 'kml-2.2-export': return 'kml'
    case 'data-export-shapefile': return 'shapefile'
  }
  const { format } = method.parameters
  switch (format) {
    case 'geojson':
    case 'csv':
    case 'kml':
    case 'shapefile': return format
    default: return undefined
  }
}

function safeStem(layerId: number | string | undefined, fallback: string): string {
  if (typeof layerId !== 'string') return fallback
  const cleaned = layerId.toWellFormed().replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').trim()
  const stem = Array.from(cleaned).slice(0, 60).join('').replace(/^[. ]+|[. ]+$/g, '')
  if (stem === '' || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem)) return fallback
  return stem
}

function dispositionOf(filename: string, fallback: string): string {
  if (/^[\x20-\x7E]+$/.test(filename)) return `attachment; filename="${filename}"`
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

/** The verified bytes carry the filename and media type determined by the catalog record. */
function bytesResponse(bytes: Uint8Array, ref: string, download: typeof GENERIC_DOWNLOAD, layerId?: number | string): Response {
  const filename = `${safeStem(layerId, ref)}${download.extension}`
  return new Response(bodyOf(bytes), {
    status: 200,
    headers: {
      'content-type': download.mediaType,
      'content-length': String(bytes.byteLength),
      'content-disposition': dispositionOf(filename, `${ref}${download.extension}`),
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Serve one artifact download request: validate the parameter set, parse the
 * exact ref, read through the session's catalog view, and stream the bytes.
 * @param request - the incoming GET request.
 * @param catalog - the catalog router the read goes through.
 * @returns the download response or one fixed refusal.
 */
export async function serveArtifactRequest(request: Request, catalog: ArtifactCatalog): Promise<Response> {
  const url = new URL(request.url)
  // Parameter whitelist: the request names exactly one session and one ref.
  for (const key of url.searchParams.keys()) {
    if (key !== 'session' && key !== 'ref') return refuse('unknown-ref')
  }
  const session = url.searchParams.get('session')
  if (!admissibleSession(session) || url.searchParams.getAll('session').length !== 1) return refuse('unknown-session')
  const ref = url.searchParams.get('ref')
  if (ref === null || ref.length === 0 || ref.length > MAX_REF_CHARS || url.searchParams.getAll('ref').length !== 1) return refuse('unknown-ref')
  let kind: 'resource' | 'artifact'
  try {
    kind = parseCatalogRef(ref).kind
  } catch {
    // Unparseable or non-exact references (missing `@vN`) never reach the store.
    return refuse('unknown-ref')
  }
  const view = catalog.forSession(session)
  try {
    if (kind === 'resource') {
      const read = await view.readResourceBytes(ref, catalog.deploymentDomain(), MAX_ARTIFACT_BYTES)
      return bytesResponse(read.bytes, ref, read.resource.mediaType === RESOURCE_MEDIA_TYPE ? EXPORT_DOWNLOADS.geojson : GENERIC_DOWNLOAD)
    }
    const read = await view.readArtifactBytes(ref, catalog.deploymentDomain())
    const { method } = read.artifact
    const format = formatOf(method)
    return format === undefined
      ? bytesResponse(read.bytes, ref, GENERIC_DOWNLOAD)
      : bytesResponse(read.bytes, ref, EXPORT_DOWNLOADS[format], method.parameters.layer_id)
  } catch (error) {
    return refuse(refusalOf(error))
  }
}

/**
 * Register the `/api/map/artifact` download route when the host Connection is
 * present. The route validates the parameter set and ref grammar; the
 * catalog's session view owns authorization and digest verification.
 * @param ctx - host root context.
 * @param catalog - the spatial catalog router the read goes through.
 * @returns the async disposer, or `undefined` when no Connection is mounted.
 */
export function registerArtifactRoute(ctx: Context, catalog: ArtifactCatalog): (() => Promise<void>) | undefined {
  // Optional access: pure-Node hosts mount no Connection, and the plugin must
  // not require one — the absent service reads as `undefined`.
  const connection = ctx.get('connection', false) as ConnectionFetchSurface | undefined
  if (connection?.fetch === undefined) return undefined
  return connection.fetch.register({
    path: MAP_ARTIFACT_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => serveArtifactRequest(request, catalog),
  })
}
