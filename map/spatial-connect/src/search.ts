/** Tianditu REST retrieval with bounded transport, per-request keyring reporting, and full auto-stitching. */
import {
  SearchError, resolveSearchRequest,
  type SearchFeature, type SearchKeyOutcome, type SpatialSearchPoiRequest,
  type SpatialSearchRequest, type SpatialSearchResult,
  type SpatialSearchService, type SpatialSearchSpec,
} from './search-contract.ts'
import { poiFeatureIdentity, stitchPagedSpatial, type StitchPage } from './stitch.ts'
export { SearchError, resolveSearchConfig, resolveSearchRequest } from './search-contract.ts'
export type { SearchKeyOutcome, SpatialSearchConfig, SpatialSearchSpec, SpatialSearchService, SpatialSearchResult, SpatialSearchRequest, SpatialSearchPoiRequest, SearchFeature } from './search-contract.ts'

/** Maximum offset accepted by Tianditu v2/search before splitting or truncating. */
const TIANDITU_MAX_OFFSET = 10000

/** Reject malformed vendor objects without echoing response text. */
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new SearchError('SEARCH_RESPONSE_INVALID', 'expected a vendor object')
  return value as Record<string, unknown>
}

function number(value: unknown): number {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) throw new SearchError('SEARCH_RESPONSE_INVALID', 'missing numeric vendor field')
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new SearchError('SEARCH_RESPONSE_INVALID', 'non-finite vendor number')
  return parsed
}

function coordinate(value: unknown): [number, number] {
  const parts = typeof value === 'string' ? value.split(',') : value
  if (!Array.isArray(parts) || parts.length !== 2) throw new SearchError('SEARCH_RESPONSE_INVALID', 'missing lon,lat pair')
  const lon = number(parts[0]), lat = number(parts[1])
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) throw new SearchError('SEARCH_RESPONSE_INVALID', 'vendor coordinate outside the geographic domain')
  return [lon, lat]
}

function assertNever(_value: never): never {
  throw new SearchError('SEARCH_INVALID_INPUT', 'unsupported spatial search request')
}

function totalOf(value: unknown): number {
  const total = number(value)
  if (!Number.isSafeInteger(total) || total < 0) throw new SearchError('SEARCH_RESPONSE_INVALID', 'invalid vendor result count')
  return total
}

function vendorStatus(body: Record<string, unknown>): void {
  const status = body.status
  const code = body.returncode ?? body.code ?? (typeof status === 'object' && status !== null ? object(status).infocode : status)
  if (code === undefined) return
  if (typeof code !== 'string' && typeof code !== 'number') {
    throw new SearchError('SEARCH_UNAVAILABLE', 'the spatial data provider refused the request')
  }
  const codeText = String(code)
  if (['0', '100', '200', '1000', '10000'].includes(codeText)) return
  const category = ['401', '403', '1003', '1004', '1005', '1006', '1008', '301012', '308011'].includes(codeText)
    ? 'SEARCH_AUTH_DENIED' : codeText === '429' ? 'SEARCH_RATE_LIMITED' : 'SEARCH_UNAVAILABLE'
  throw new SearchError(category, 'the spatial data provider refused the request')
}

/** Read and decode at most the configured number of bytes, including streamed bodies. */
async function readJson(response: Response, maxBytes: number): Promise<unknown> {
  if (response.body === null) throw new SearchError('SEARCH_RESPONSE_INVALID', 'empty vendor response body')
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body.cancel()
    throw new SearchError('SEARCH_TOO_LARGE', 'vendor response exceeds the configured byte limit')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel()
        throw new SearchError('SEARCH_TOO_LARGE', 'vendor response exceeds the configured byte limit')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (error) {
    void error
    throw new SearchError('SEARCH_RESPONSE_INVALID', 'vendor response is not valid JSON')
  }
}

function requestUrl(spec: SpatialSearchSpec, request: SpatialSearchRequest): URL {
  let path: string
  let body: Record<string, string | number>
  switch (request.kind) {
    case 'geocode': path = '/geocoder'; body = { keyWord: request.query }; break
    case 'reverse': path = '/geocoder'; body = { lon: request.point[0], lat: request.point[1], ver: 1 }; break
    case 'district':
      path = '/administrative'
      body = { searchWord: request.query, searchType: /^\d+$/.test(request.query) ? '2' : '1', needSubInfo: 'false', needAll: 'false', needPolygon: String(request.boundary), needPre: 'true' }
      break
    case 'search':
      path = '/v2/search'
      body = { keyWord: request.query, queryType: request.bbox === undefined ? 4 : 2, start: request.offset, count: request.limit, level: request.level, show: '2' }
      if (request.bbox !== undefined) body.mapBound = request.bbox.join(',')
      if (request.region !== undefined) body.specify = request.region
      break
    case 'footprints': throw new SearchError('SEARCH_INVALID_INPUT', 'footprints are served by the spatialFootprints service, not spatial search')
    default: return assertNever(request)
  }
  const url = new URL(path, spec.baseUrl)
  url.searchParams.set('tk', spec.apiKey)
  url.searchParams.set(request.kind === 'geocode' ? 'ds' : 'postStr', JSON.stringify(body))
  if (request.kind === 'reverse') url.searchParams.set('type', 'geocode')
  if (request.kind === 'search') url.searchParams.set('type', 'query')
  return url
}

/** Shared baseline limitations for Tianditu results. */
const BASE_LIMITATIONS = [
  'Coordinates use the provider\'s CGCS2000 geographic convention (EPSG:4490).',
  'Provider records are observations, not independently verified ground truth.',
] as const

/** Decode one Tianditu POI search page into features and vendor pagination progress. */
function decodeSearchPage(
  raw: unknown,
  request: SpatialSearchPoiRequest,
  spec: SpatialSearchSpec,
  options: { readonly allowStallAndCeiling: boolean },
): StitchPage<SearchFeature> {
  const body = object(raw)
  vendorStatus(body)
  const clean = (value: unknown, fallback = ''): string => typeof value === 'string'
    ? value.replaceAll(spec.apiKey, '[redacted]').slice(0, 1024) : fallback
  const total = totalOf(body.count)
  const rows = body.pois === undefined && total === 0 ? [] : body.pois
  if (!Array.isArray(rows)) throw new SearchError('SEARCH_RESPONSE_INVALID', 'provider returned suggestions or an unsupported result instead of POIs')
  if (rows.length > request.limit) throw new SearchError('SEARCH_TOO_LARGE', 'vendor returned more rows than requested')
  const consumed = rows.length
  if (consumed > 0 && request.offset + consumed > total) throw new SearchError('SEARCH_RESPONSE_INVALID', 'vendor page exceeds its declared total')
  const features: SearchFeature[] = []
  const seen = new Set<string>()
  let coordinateCount = 0
  for (const value of rows) {
    const row = object(value)
    const coords = coordinate(row.lonlat)
    if (typeof row.name !== 'string' || !row.name.trim()) throw new SearchError('SEARCH_RESPONSE_INVALID', 'POI name is missing')
    const rawPoiId = typeof row.hotPointID === 'string' && row.hotPointID.trim()
      ? row.hotPointID.trim()
      : typeof row.id === 'string' && row.id.trim()
        ? row.id.trim()
        : ''
    const poiId = rawPoiId ? clean(rawPoiId) : ''
    const properties: Record<string, string> = {
      provider: 'tianditu',
      name: clean(row.name),
      address: clean(row.address),
      geometry_role: 'poi',
      ...(poiId ? { poi_id: poiId } : {}),
    }
    const feature: SearchFeature = { type: 'Feature', geometry: { type: 'Point', coordinates: coords }, properties }
    const identity = poiFeatureIdentity(feature)
    if (seen.has(identity)) continue
    seen.add(identity)
    coordinateCount += 1
    if (coordinateCount > spec.maxCoordinates) throw new SearchError('SEARCH_TOO_LARGE', 'result exceeds the configured coordinate limit')
    features.push(feature)
  }
  if (consumed === 0 && request.offset < total && !options.allowStallAndCeiling) {
    throw new SearchError('SEARCH_RESPONSE_INVALID', 'provider pagination made no progress')
  }
  const next = request.offset + consumed
  const hasMore = consumed > 0 && next < total
  if (hasMore && next > TIANDITU_MAX_OFFSET && !options.allowStallAndCeiling) {
    throw new SearchError('SEARCH_TOO_LARGE', 'search pagination exceeds the supported offset; narrow the area')
  }
  return { items: features, consumed, total, hasMore, nextOffset: hasMore ? next : null }
}

function decodeResult(raw: unknown, request: SpatialSearchRequest, spec: SpatialSearchSpec): SpatialSearchResult {
  if (request.kind === 'search') {
    const page = decodeSearchPage(raw, request, spec, { allowStallAndCeiling: false })
    return {
      provider: 'tianditu',
      nativeCrs: 'EPSG:4490',
      request,
      retrievedAt: new Date().toISOString(),
      data: { type: 'FeatureCollection', features: page.items },
      total: page.total,
      hasMore: page.hasMore,
      nextOffset: page.nextOffset,
      limitations: [...BASE_LIMITATIONS],
    }
  }
  const body = object(raw)
  vendorStatus(body)
  const clean = (value: unknown, fallback = ''): string => typeof value === 'string'
    ? value.replaceAll(spec.apiKey, '[redacted]').slice(0, 1024) : fallback
  const features: SearchFeature[] = []
  let total = 0
  let coordinateCount = 0
  const limits: string[] = [...BASE_LIMITATIONS]
  const addPoint = (coordinates: [number, number], properties: Record<string, string>): void => {
    coordinateCount++
    if (coordinateCount > spec.maxCoordinates) throw new SearchError('SEARCH_TOO_LARGE', 'result exceeds the configured coordinate limit')
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties: { provider: 'tianditu', ...properties } })
  }
  switch (request.kind) {
    case 'geocode': {
      const location = object(body.location)
      addPoint(coordinate([location.lon, location.lat]), { name: request.query, geometry_role: 'geocode-candidate' })
      total = 1
      limits.push('A geocoder supplies one candidate; it does not establish that the place name is unique. Use an area-bound search to inspect alternatives.')
      break
    }
    case 'reverse': {
      const result = object(body.result)
      if (typeof result.formatted_address !== 'string') throw new SearchError('SEARCH_RESPONSE_INVALID', 'reverse geocoder omitted its address')
      addPoint(request.point, { name: clean(result.formatted_address), geometry_role: 'reverse-geocode-input' })
      total = 1
      break
    }
    case 'district': {
      if (!Array.isArray(body.data)) throw new SearchError('SEARCH_RESPONSE_INVALID', 'district response omitted its data array')
      if (body.data.length > 20) throw new SearchError('SEARCH_TOO_LARGE', 'district query is ambiguous; narrow the place name')
      total = body.data.length
      for (const value of body.data) {
        const row = object(value)
        if (typeof row.name !== 'string' || !row.name.trim()) throw new SearchError('SEARCH_RESPONSE_INVALID', 'district name is missing')
        const properties = { provider: 'tianditu', name: clean(row.name), code: clean(row.cityCode) }
        if (!request.boundary) {
          addPoint(coordinate(row.lonlat), { ...properties, geometry_role: 'district-center' })
          continue
        }
        if (typeof row.points !== 'string' || !row.points.trim()) throw new SearchError('SEARCH_RESPONSE_INVALID', 'district boundary coordinates are unavailable; a bounding box is not a boundary')
        const parts = row.points.split(';').filter(part => part.trim())
        if (coordinateCount + parts.length > spec.maxCoordinates) throw new SearchError('SEARCH_TOO_LARGE', 'district boundaries exceed the configured coordinate limit')
        const ring = parts.map(coordinate)
        if (new Set(ring.map(point => point.join(','))).size < 3) throw new SearchError('SEARCH_RESPONSE_INVALID', 'district boundary has fewer than three distinct vertices')
        const first = ring[0]
        const last = ring.at(-1)
        if (first === undefined || last === undefined) throw new SearchError('SEARCH_RESPONSE_INVALID', 'empty district boundary')
        if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first])
        coordinateCount += ring.length
        if (coordinateCount > spec.maxCoordinates) throw new SearchError('SEARCH_TOO_LARGE', 'closed district boundaries exceed the configured coordinate limit')
        features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { ...properties, geometry_role: 'administrative-boundary' } })
      }
      break
    }
    case 'footprints': throw new SearchError('SEARCH_INVALID_INPUT', 'footprints are served by the spatialFootprints service, not spatial search')
    default: return assertNever(request)
  }
  return { provider: 'tianditu', nativeCrs: 'EPSG:4490', request, retrievedAt: new Date().toISOString(), data: { type: 'FeatureCollection', features }, total, hasMore: false, nextOffset: null, limitations: limits }
}

/** Map a SearchError to its keyring health outcome, or undefined when the key is not at fault. */
function keyOutcomeForError(error: unknown): SearchKeyOutcome | undefined {
  if (!(error instanceof SearchError)) return undefined
  if (error.code === 'SEARCH_RATE_LIMITED') return 'rate-limited'
  if (error.code === 'SEARCH_AUTH_DENIED') return 'permission-denied'
  if (error.code === 'SEARCH_UNAVAILABLE' || error.code === 'SEARCH_TIMEOUT') return 'unavailable'
  return undefined
}

/** Whether a failed request should be retried (including switching to a healthier key slot). */
function isRetriableSearchError(error: unknown): boolean {
  if (!(error instanceof SearchError)) return false
  return error.code === 'SEARCH_RATE_LIMITED'
    || error.code === 'SEARCH_TIMEOUT'
    || error.code === 'SEARCH_UNAVAILABLE'
    || error.code === 'SEARCH_AUTH_DENIED'
}

/** Whether an error represents cancellation or disposal and must never be retried or swallowed. */
function isAbortSearchError(error: unknown): boolean {
  if (error instanceof SearchError) return error.code === 'SEARCH_CANCELLED' || error.code === 'SEARCH_DISPOSED'
  return error instanceof Error && error.name === 'AbortError'
}

/** Report a classified outcome to the key pool without masking the primary operation outcome. */
async function reportKeyOutcome(spec: SpatialSearchSpec, outcome: SearchKeyOutcome): Promise<void> {
  if (spec.reportOutcome === undefined) return
  try {
    await spec.reportOutcome(outcome)
  } catch (error) {
    // Keyring health reporting is best-effort telemetry; a persistence hiccup must not corrupt retrieval results.
    void error
  }
}

/**
 * Create one bounded provider; the owner must await close during teardown.
 * @param spec - resolved settings, or an async resolver that returns the current settings per request attempt.
 * @returns a service whose requests never accept arbitrary URLs or credential values.
 */
export function createSpatialSearch(
  spec: SpatialSearchSpec | undefined | (() => Promise<SpatialSearchSpec | undefined>),
): SpatialSearchService {
  const shutdown = new AbortController()
  const active = new Set<Promise<SpatialSearchResult>>()
  const pending = new Set<Promise<SpatialSearchResult>>()
  let closed = false

  const resolveSpec = async (): Promise<SpatialSearchSpec | undefined> => typeof spec === 'function' ? await spec() : spec

  async function fetchRaw(config: SpatialSearchSpec, request: SpatialSearchRequest, signal?: AbortSignal): Promise<unknown> {
    const deadline = AbortSignal.timeout(config.timeoutMs)
    const combined = AbortSignal.any([shutdown.signal, deadline, ...(signal === undefined ? [] : [signal])])
    try {
      combined.throwIfAborted()
      const response = await fetch(requestUrl(config, request), { signal: combined, redirect: 'error', headers: { Accept: 'application/json' } })
      if (!response.ok) {
        await response.body?.cancel()
        throw new SearchError(response.status === 401 || response.status === 403 ? 'SEARCH_AUTH_DENIED' : response.status === 429 ? 'SEARCH_RATE_LIMITED' : 'SEARCH_UNAVAILABLE', `provider HTTP status ${response.status}`)
      }
      const raw = await readJson(response, config.maxResponseBytes)
      combined.throwIfAborted()
      return raw
    } catch (error) {
      if (signal?.aborted || shutdown.signal.aborted) throw new SearchError('SEARCH_CANCELLED', 'search was cancelled')
      if (deadline.aborted) throw new SearchError('SEARCH_TIMEOUT', 'search deadline expired')
      if (error instanceof SearchError) throw error
      throw new SearchError('SEARCH_UNAVAILABLE', 'spatial search transport failed; no result was published')
    }
  }

  async function executeSingle(config: SpatialSearchSpec, request: SpatialSearchRequest, signal?: AbortSignal): Promise<SpatialSearchResult> {
    try {
      const raw = await fetchRaw(config, request, signal)
      const decoded = decodeResult(raw, request, config)
      await reportKeyOutcome(config, 'success')
      return decoded
    } catch (error) {
      const outcome = keyOutcomeForError(error)
      if (outcome !== undefined) await reportKeyOutcome(config, outcome)
      throw error
    }
  }

  async function executeStitched(initialConfig: SpatialSearchSpec, request: SpatialSearchPoiRequest, signal?: AbortSignal): Promise<SpatialSearchResult> {
    let firstAttemptConfig: SpatialSearchSpec | undefined = initialConfig
    const nextConfig = async (): Promise<SpatialSearchSpec> => {
      if (firstAttemptConfig !== undefined) {
        const reused = firstAttemptConfig
        firstAttemptConfig = undefined
        return reused
      }
      const resolved = await resolveSpec()
      if (closed || shutdown.signal.aborted) throw new SearchError('SEARCH_DISPOSED', 'spatial search is closed')
      if (resolved === undefined) throw new SearchError('SEARCH_NOT_CONFIGURED', 'declare the Tianditu search credential in the spatial-connect configuration')
      return resolved
    }

    const combinedSignal = signal === undefined ? shutdown.signal : AbortSignal.any([shutdown.signal, signal])
    try {
      const stitched = await stitchPagedSpatial<SearchFeature>({
        ...(request.bbox === undefined ? {} : { bbox: request.bbox }),
        pageSize: request.limit,
        splitThreshold: initialConfig.splitThreshold,
        minCellSpanDeg: initialConfig.minCellSpanDeg,
        maxTileDepth: initialConfig.maxTileDepth,
        maxOffset: TIANDITU_MAX_OFFSET,
        maxRetries: initialConfig.maxRetries,
        retryDelayMs: initialConfig.retryDelayMs,
        allowPartial: request.allow_partial,
        identityOf: poiFeatureIdentity,
        isRetriableError: isRetriableSearchError,
        isAbortError: isAbortSearchError,
        signal: combinedSignal,
        fetchPage: async query => {
          const config = await nextConfig()
          const pageRequest: SpatialSearchPoiRequest = {
            kind: 'search',
            query: request.query,
            ...(query.bbox === undefined ? (request.region === undefined ? {} : { region: request.region }) : { bbox: [query.bbox[0], query.bbox[1], query.bbox[2], query.bbox[3]] }),
            limit: query.limit,
            offset: query.offset,
            level: request.level,
            stitch: false,
            allow_partial: false,
          }
          try {
            const raw = await fetchRaw(config, pageRequest, signal)
            const decoded = decodeSearchPage(raw, pageRequest, config, { allowStallAndCeiling: true })
            await reportKeyOutcome(config, 'success')
            return decoded
          } catch (error) {
            const outcome = keyOutcomeForError(error)
            if (outcome !== undefined) await reportKeyOutcome(config, outcome)
            throw error
          }
        },
      })
      return {
        provider: 'tianditu',
        nativeCrs: 'EPSG:4490',
        request,
        retrievedAt: new Date().toISOString(),
        data: { type: 'FeatureCollection', features: stitched.items },
        total: stitched.total,
        hasMore: false,
        nextOffset: null,
        limitations: [...BASE_LIMITATIONS, ...stitched.limitations],
        stitch: stitched.stats,
      }
    } catch (error) {
      if (signal?.aborted || shutdown.signal.aborted) throw new SearchError('SEARCH_CANCELLED', 'search was cancelled')
      throw error
    }
  }

  return {
    async search(input, signal) {
      const workPromise = (async (): Promise<SpatialSearchResult> => {
        if (closed) throw new SearchError('SEARCH_DISPOSED', 'spatial search is closed')
        const config = await resolveSpec()
        if (closed || shutdown.signal.aborted) throw new SearchError('SEARCH_DISPOSED', 'spatial search is closed')
        if (config === undefined) throw new SearchError('SEARCH_NOT_CONFIGURED', 'declare the Tianditu search credential in the spatial-connect configuration')
        const request = resolveSearchRequest(input)
        if (active.size >= config.maxConcurrent) throw new SearchError('SEARCH_RATE_LIMITED', 'spatial search concurrency limit reached')
        const work = request.kind === 'search' && request.stitch
          ? executeStitched(config, request, signal)
          : executeSingle(config, request, signal)
        active.add(work)
        try { return await work } finally { active.delete(work) }
      })()
      pending.add(workPromise)
      try {
        return await workPromise
      } finally {
        pending.delete(workPromise)
      }
    },
    async close() {
      closed = true
      shutdown.abort()
      while (pending.size > 0 || active.size > 0) {
        await Promise.allSettled([...pending, ...active])
      }
    },
  }
}
