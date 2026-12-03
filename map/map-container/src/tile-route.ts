/**
 * Host-half dynamic Mapbox Vector Tile v2.1 route:
 * `GET /api/map/tiles?session=<id>&layer=<layerId>&z=<z>&x=<x>&y=<y>` (also
 * accepting `/api/map/tiles/<session>/<layer>/<z>/<x>/<y>.mvt`).
 *
 * Reads only the session's accepted `mapContainer` projection layer (hydrating
 * externalized `dataRef` bytes through the session-scoped `spatialCatalog`),
 * encodes MVT v2.1 bytes via `@map-harness/spatial-catalog`, and serves them
 * through a bounded per-cache-key LRU with `ETag` / `304` / `204` support.
 *
 * @module @map-harness/map-container/tile-route
 */
import type { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { SessionId, type SessionId as SessionIdType } from '@deepseek-ai/dsh-session/types'
import {
  assertValidTileCoords,
  encodeGeoJsonToMvt,
  MAX_ARTIFACT_BYTES,
  parseCatalogRef,
  type EncodedMvtTile,
  type MvtInputCollection,
} from '@map-harness/spatial-catalog'
import type { ArtifactCatalog } from './artifact-route.ts'

/** Canonical HTTP route path for session-scoped MVT vector tiles. */
export const MAP_TILES_ROUTE = '/api/map/tiles'

/** Default maximum cached encoded tiles held in memory. */
export const DEFAULT_TILE_CACHE_MAX_ENTRIES = 256

/** Default maximum cached MVT byte total (16 MiB). */
export const DEFAULT_TILE_CACHE_MAX_BYTES = 16 * 1024 * 1024

const MAX_ID_CHARS = 128
const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]+$/u

/** Fixed machine-readable refusal codes returned by `/api/map/tiles`. */
export type TileRefusalCode = 'unknown-session' | 'unknown-layer' | 'invalid-tile' | 'unauthorized'

/** Parsed Slippy Map tile request parameters. */
export interface ParsedTileRequest {
  readonly sessionId: string
  readonly layerId: string
  readonly z: number
  readonly x: number
  readonly y: number
}

/** Layer record slice required to serve MVT tiles for one session. */
export interface TileLayerSource {
  readonly id: string
  readonly data?: unknown
  readonly dataRef?: { readonly ref: string; readonly digest: string }
  readonly displayDigest?: string
  readonly resourceRef?: string
  readonly artifactRef?: string
}

/** Host dependencies injected into {@link serveTileRequest}. */
export interface TileRouteHost {
  /** Resolve the requested layer from the session's accepted projection state. */
  readLayer(sessionId: string, layerId: string, signal: AbortSignal): Promise<TileLayerSource | null>
  /** Optional session catalog used when the layer payload is externalized as `dataRef`. */
  readonly catalog?: ArtifactCatalog | undefined
}

/** Bounded LRU cache storing encoded MVT tiles. */
export interface TileRouteCache {
  get(key: string): EncodedMvtTile | undefined
  set(key: string, tile: EncodedMvtTile): void
  stats(): { readonly entries: number; readonly bytes: number; readonly hits: number; readonly misses: number }
}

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

interface SessionProjectionController {
  projections(
    input: { readonly sessionId: SessionIdType },
    signal?: AbortSignal,
  ): Promise<{ readonly kind: string; readonly values?: { readonly mapContainer?: unknown } } | null>
}

function refuseTile(code: TileRefusalCode): Response {
  const status = code === 'unknown-session' || code === 'invalid-tile'
    ? 400
    : code === 'unauthorized'
      ? 403
      : 404
  return Response.json({ ok: false, code }, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

function parseStrictInt(raw: string | null): number | null {
  if (raw === null || !/^\d{1,2}$/u.test(raw)) return null
  return Number(raw)
}

function parseTileCoordInt(raw: string | null): number | null {
  if (raw === null || !/^\d{1,8}$/u.test(raw)) return null
  return Number(raw)
}

function admissibleSessionId(value: string | null): value is string {
  return value !== null && value.length > 0 && value.length <= MAX_ID_CHARS && SESSION_ID_PATTERN.test(value)
}

function admissibleLayerId(value: string | null): value is string {
  return value !== null
    && value.length > 0
    && value.length <= MAX_ID_CHARS
    && value.trim().length > 0
    && !value.includes('..')
    && !value.includes('/')
    && !value.includes('\\')
    && !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
}

/**
 * Parse and validate an `/api/map/tiles` URL in query or `.mvt` path form.
 * @param url - parsed request URL.
 * @returns validated tile coordinates or a structured refusal code.
 */
export function parseTileRequestUrl(url: URL): { readonly ok: true; readonly value: ParsedTileRequest } | { readonly ok: false; readonly code: TileRefusalCode } {
  let sessionId: string | null = null
  let layerId: string | null = null
  let zRaw: string | null = null
  let xRaw: string | null = null
  let yRaw: string | null = null

  if (url.pathname === MAP_TILES_ROUTE) {
    for (const key of url.searchParams.keys()) {
      if (key !== 'session' && key !== 'layer' && key !== 'z' && key !== 'x' && key !== 'y') {
        return { ok: false, code: 'invalid-tile' }
      }
    }
    if (
      url.searchParams.getAll('session').length !== 1
      || url.searchParams.getAll('layer').length !== 1
      || url.searchParams.getAll('z').length !== 1
      || url.searchParams.getAll('x').length !== 1
      || url.searchParams.getAll('y').length !== 1
    ) {
      return {
        ok: false,
        code: !admissibleSessionId(url.searchParams.get('session')) ? 'unknown-session' : 'invalid-tile',
      }
    }
    sessionId = url.searchParams.get('session')
    layerId = url.searchParams.get('layer')
    zRaw = url.searchParams.get('z')
    xRaw = url.searchParams.get('x')
    yRaw = url.searchParams.get('y')
  } else if (url.pathname.startsWith(`${MAP_TILES_ROUTE}/`)) {
    if (url.search !== '') return { ok: false, code: 'invalid-tile' }
    const suffix = url.pathname.slice(MAP_TILES_ROUTE.length + 1)
    const parts = suffix.split('/')
    if (parts.length !== 5 || !parts[4]!.endsWith('.mvt')) return { ok: false, code: 'invalid-tile' }
    try {
      sessionId = decodeURIComponent(parts[0]!)
      layerId = decodeURIComponent(parts[1]!)
      zRaw = parts[2]!
      xRaw = parts[3]!
      yRaw = parts[4]!.slice(0, -4)
    } catch {
      return { ok: false, code: 'invalid-tile' }
    }
  } else {
    return { ok: false, code: 'invalid-tile' }
  }

  if (!admissibleSessionId(sessionId)) return { ok: false, code: 'unknown-session' }
  if (!admissibleLayerId(layerId)) return { ok: false, code: 'unknown-layer' }

  const z = parseStrictInt(zRaw)
  const x = parseTileCoordInt(xRaw)
  const y = parseTileCoordInt(yRaw)
  if (z === null || x === null || y === null) return { ok: false, code: 'invalid-tile' }
  try {
    assertValidTileCoords(z, x, y)
  } catch {
    return { ok: false, code: 'invalid-tile' }
  }
  return { ok: true, value: { sessionId, layerId, z, x, y } }
}

/**
 * Create a bounded LRU tile cache for encoded MVT buffers.
 * @param maxEntries - maximum entries before oldest eviction.
 * @param maxBytes - maximum summed byte budget before eviction.
 * @returns {@link TileRouteCache} instance.
 */
export function createTileRouteCache(
  maxEntries = DEFAULT_TILE_CACHE_MAX_ENTRIES,
  maxBytes = DEFAULT_TILE_CACHE_MAX_BYTES,
): TileRouteCache {
  const map = new Map<string, EncodedMvtTile>()
  let totalBytes = 0
  let hits = 0
  let misses = 0

  return {
    get(key) {
      const existing = map.get(key)
      if (existing === undefined) {
        misses += 1
        return undefined
      }
      map.delete(key)
      map.set(key, existing)
      hits += 1
      return existing
    },
    set(key, tile) {
      if (tile.bytes.byteLength > maxBytes) return
      const previous = map.get(key)
      if (previous !== undefined) {
        map.delete(key)
        totalBytes -= previous.bytes.byteLength
      }
      map.set(key, tile)
      totalBytes += tile.bytes.byteLength
      while ((map.size > maxEntries || totalBytes > maxBytes) && map.size > 0) {
        const oldestKey = map.keys().next().value
        if (oldestKey === undefined) break
        const evicted = map.get(oldestKey)
        map.delete(oldestKey)
        if (evicted !== undefined) totalBytes -= evicted.bytes.byteLength
      }
    },
    stats() {
      return { entries: map.size, bytes: totalBytes, hits, misses }
    },
  }
}

function isFeatureCollection(value: unknown): value is MvtInputCollection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as { readonly type?: unknown; readonly features?: unknown }
  return record.type === 'FeatureCollection' && Array.isArray(record.features)
}

const EMPTY_LAYER_DATA_DIGEST = createHash('sha256').update('null').digest('hex').slice(0, 16)
const inlineLayerDigestCache = new WeakMap<object, string>()

function digestOfLayer(layer: TileLayerSource): string {
  if (typeof layer.displayDigest === 'string' && layer.displayDigest.length > 0) return layer.displayDigest
  if (typeof layer.dataRef?.digest === 'string' && layer.dataRef.digest.length > 0) return layer.dataRef.digest
  const data = layer.data
  if (data === undefined || data === null) return EMPTY_LAYER_DATA_DIGEST
  if (typeof data === 'object') {
    const cached = inlineLayerDigestCache.get(data)
    if (cached !== undefined) return cached
    const computed = createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16)
    inlineLayerDigestCache.set(data, computed)
    return computed
  }
  return createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16)
}

function responseBodyOf(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes)
}

function refusalFromError(error: unknown): TileRefusalCode {
  const code = typeof error === 'object' && error !== null ? (error as { readonly code?: unknown }).code : undefined
  if (code === 'GOVERNANCE_DENIED' || code === 'CATALOG_REVOKED') return 'unauthorized'
  return 'unknown-layer'
}

/**
 * Serve one HTTP `GET /api/map/tiles` request.
 * @param request - incoming HTTP GET request.
 * @param host - layer/catalog reader for the session.
 * @param cache - optional shared bounded tile cache.
 * @returns MVT binary response (`200`), `304`, `204`, or fixed JSON refusal (`400`/`403`/`404`).
 */
export async function serveTileRequest(
  request: Request,
  host: TileRouteHost,
  cache?: TileRouteCache,
): Promise<Response> {
  const parsed = parseTileRequestUrl(new URL(request.url))
  if (!parsed.ok) return refuseTile(parsed.code)
  const { sessionId, layerId, z, x, y } = parsed.value

  let layer: TileLayerSource | null
  try {
    layer = await host.readLayer(sessionId, layerId, request.signal)
  } catch (error) {
    return refuseTile(refusalFromError(error))
  }
  if (layer === null) return refuseTile('unknown-layer')

  const layerDigest = digestOfLayer(layer)
  const cacheKey = `${sessionId}:${layerId}:${layerDigest}:${z}:${x}:${y}`
  let encoded = cache?.get(cacheKey)

  if (encoded === undefined) {
    let collection: MvtInputCollection | undefined
    if (isFeatureCollection(layer.data)) {
      collection = layer.data
    } else if (layer.dataRef !== undefined || layer.resourceRef !== undefined || layer.artifactRef !== undefined) {
      if (host.catalog === undefined) return refuseTile('unknown-layer')
      const ref = layer.dataRef?.ref ?? layer.artifactRef ?? layer.resourceRef
      if (typeof ref !== 'string') return refuseTile('unknown-layer')
      try {
        const refKind = parseCatalogRef(ref).kind
        const view = host.catalog.forSession(sessionId)
        const bytes = refKind === 'artifact'
          ? (await view.readArtifactBytes(ref, host.catalog.deploymentDomain())).bytes
          : (await view.readResourceBytes(ref, host.catalog.deploymentDomain(), MAX_ARTIFACT_BYTES)).bytes
        const rawJson: unknown = JSON.parse(new TextDecoder().decode(bytes))
        if (!isFeatureCollection(rawJson)) return refuseTile('unknown-layer')
        collection = rawJson
      } catch (error) {
        return refuseTile(refusalFromError(error))
      }
    }
    if (collection === undefined) return refuseTile('unknown-layer')
    try {
      encoded = encodeGeoJsonToMvt(collection, { z, x, y, layerName: layerId })
    } catch (_encodeError) {
      // Malformed geometry or MVT encoding refusals return 400 invalid-tile rather than 500.
      return refuseTile('invalid-tile')
    }
    cache?.set(cacheKey, encoded)
  }

  const baseHeaders = {
    'etag': encoded.etag,
    'cache-control': 'private, max-age=60',
    'x-content-type-options': 'nosniff',
    'x-map-tile-engine': encoded.engine,
    'x-map-tile-features': String(encoded.featureCount),
  }

  if (request.headers.get('if-none-match') === encoded.etag) {
    return new Response(null, { status: 304, headers: baseHeaders })
  }
  if (encoded.empty) {
    return new Response(null, { status: 204, headers: baseHeaders })
  }
  return new Response(responseBodyOf(encoded.bytes), {
    status: 200,
    headers: {
      ...baseHeaders,
      'content-type': 'application/vnd.mapbox-vector-tile',
      'content-length': String(encoded.bytes.byteLength),
    },
  })
}

async function readProjectionLayer(
  controller: SessionProjectionController,
  sessionId: string,
  layerId: string,
  signal: AbortSignal,
): Promise<TileLayerSource | null> {
  const projection = await controller.projections({ sessionId: SessionId(sessionId) }, signal)
  if (projection === null || projection.kind !== 'sequenced') return null
  const value = projection.values?.mapContainer
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const layers = (value as { readonly layers?: unknown }).layers
  if (!Array.isArray(layers)) return null
  for (const item of layers) {
    if (typeof item === 'object' && item !== null && !Array.isArray(item) && (item as { readonly id?: unknown }).id === layerId) {
      return item as TileLayerSource
    }
  }
  return null
}

/**
 * Register `GET /api/map/tiles` on the host Connection when both Connection and
 * `sessionController` are mounted.
 * @param ctx - host root context.
 * @param cache - optional shared bounded tile cache.
 * @returns async disposer, or `undefined` when required host services are absent.
 */
export function registerTileRoute(
  ctx: Context,
  cache: TileRouteCache = createTileRouteCache(),
): (() => Promise<void>) | undefined {
  const connection = ctx.get('connection', false) as ConnectionFetchSurface | undefined
  const controller = ctx.get('sessionController', false) as SessionProjectionController | undefined
  if (connection?.fetch === undefined || controller === undefined) return undefined
  const host: TileRouteHost = {
    readLayer: (sessionId, layerId, signal) => readProjectionLayer(controller, sessionId, layerId, signal),
    get catalog() {
      return ctx.get('spatialCatalog', false) as ArtifactCatalog | undefined
    },
  }
  return connection.fetch.register({
    path: MAP_TILES_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => serveTileRequest(request, host, cache),
  })
}
