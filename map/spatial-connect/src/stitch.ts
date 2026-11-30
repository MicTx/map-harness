/**
 * Vendor-agnostic auto-pagination and adaptive 2x2 quadtree spatial tiling
 * engine for online POI search. Runs full retrieval without artificial
 * result-count or page-count caps, deduplicates across pages and tile
 * boundaries, retries transient failures, and defaults to fail-closed unless
 * the caller explicitly opts into partial coverage reporting.
 *
 * @module @map-harness/spatial-connect/stitch
 */

/** Geographic bounding box `[west, south, east, north]` in degrees. */
export type StitchBbox = readonly [number, number, number, number]

/** Completeness classification for one stitched spatial retrieval. */
export type StitchCoverage = 'complete' | 'partial' | 'empty'

/** One page or tile fetch that failed after all retries were exhausted. */
export interface StitchFailedTile {
  /** Tile bounding box, omitted for administrative-region queries. */
  readonly bbox?: StitchBbox
  /** Zero-based vendor row offset where the failure occurred. */
  readonly offset: number
  /** Quadtree subdivision depth (0 for the root query). */
  readonly depth: number
  /** Machine-readable error code when available. */
  readonly code: string
  /** Credential-free failure summary. */
  readonly reason: string
}

/** Observable retrieval statistics emitted alongside stitched features. */
export interface StitchStats {
  /** Whether every requested tile and page completed without truncation. */
  readonly coverage: StitchCoverage
  /** Total vendor HTTP pages requested across probes and leaf pagination. */
  readonly pagesFetched: number
  /** Total leaf tiles (or region streams) collected. */
  readonly tilesFetched: number
  /** Duplicate items dropped across pages and tile boundaries. */
  readonly deduplicatedCount: number
  /** True when a provider pagination ceiling prevented exhaustive retrieval. */
  readonly truncated: boolean
  /** Exact failed tiles/offsets when `allowPartial` preserves collected items. */
  readonly failedTiles: readonly StitchFailedTile[]
}

/** One decoded vendor page consumed by {@link stitchPagedSpatial}. */
export interface StitchPage<T> {
  /** Decoded items returned by this page (may already be intra-page deduplicated). */
  readonly items: readonly T[]
  /** Raw vendor row count returned by this page; advances pagination offset. */
  readonly consumed: number
  /** Provider-declared total rows for this tile or region query. */
  readonly total: number
  /** Whether the provider indicates more rows exist past this page. */
  readonly hasMore: boolean
  /** Next zero-based row offset, or null when no further page exists. */
  readonly nextOffset: number | null
}

/** Parameters passed to the caller's single-page fetcher. */
export interface StitchPageQuery {
  /** Active tile bbox, omitted for administrative-region queries. */
  readonly bbox?: StitchBbox
  /** Zero-based row offset. */
  readonly offset: number
  /** Requested page size. */
  readonly limit: number
  /** Current quadtree subdivision depth. */
  readonly depth: number
  /** Zero-based retry attempt for this page request. */
  readonly attempt: number
}

/** Configuration and hooks for {@link stitchPagedSpatial}. */
export interface StitchOptions<T> {
  /** Optional geographic bbox; when present, dense cells subdivide 2x2. */
  readonly bbox?: StitchBbox
  /** Page size passed to each vendor request. */
  readonly pageSize: number
  /** Declared-total threshold above which a bbox cell subdivides into 2x2 tiles. */
  readonly splitThreshold: number
  /** Minimum cell span in degrees below which subdivision stops. */
  readonly minCellSpanDeg: number
  /** Maximum quadtree subdivision depth (0 disables splitting). */
  readonly maxTileDepth: number
  /** Maximum offset accepted by the provider before splitting or truncating. */
  readonly maxOffset: number
  /** Maximum retry attempts after the initial try for retriable errors. */
  readonly maxRetries: number
  /** Base retry backoff delay in milliseconds (scaled linearly by attempt). */
  readonly retryDelayMs: number
  /** When false, any exhausted failure aborts the whole stitch; when true, partial data is returned. */
  readonly allowPartial: boolean
  /** Stable deduplication key for one item across pages and tiles. */
  readonly identityOf: (item: T) => string
  /** Optional classifier identifying errors eligible for retry. */
  readonly isRetriableError?: (error: unknown) => boolean
  /** Optional classifier identifying cancellation/disposal errors that must never be retried or swallowed. */
  readonly isAbortError?: (error: unknown) => boolean
  /** Optional hook invoked before accepting each unique item (for example byte/coordinate guards). */
  readonly onBeforeItem?: (item: T) => void
  /** Caller cancellation signal checked between requests and during backoff waits. */
  readonly signal?: AbortSignal
  /** Single-page vendor fetcher. */
  readonly fetchPage: (query: StitchPageQuery) => Promise<StitchPage<T>>
}

/** Aggregated output returned by {@link stitchPagedSpatial}. */
export interface StitchResult<T> {
  /** Deduplicated items across all fetched pages and tiles, in deterministic traversal order. */
  readonly items: readonly T[]
  /** Best known total count (never less than `items.length`). */
  readonly total: number
  /** Retrieval statistics and coverage report. */
  readonly stats: StitchStats
  /** Honest limitations added when truncation or partial failures occur. */
  readonly limitations: readonly string[]
}

/**
 * Split one geographic bounding box into four equal quadrants (SW, SE, NW, NE).
 * @param bbox - parent `[west, south, east, north]` extent.
 * @returns four child bounding boxes covering the parent extent.
 */
export function splitBboxQuad(bbox: StitchBbox): readonly [StitchBbox, StitchBbox, StitchBbox, StitchBbox] {
  const [west, south, east, north] = bbox
  const midLon = west + (east - west) / 2
  const midLat = south + (north - south) / 2
  return [
    [west, south, midLon, midLat],
    [midLon, south, east, midLat],
    [west, midLat, midLon, north],
    [midLon, midLat, east, north],
  ]
}

/** Round a coordinate value to 1e-6 degrees (~0.11 m) for stable deduplication. */
function roundCoord(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

/** Recursively round nested GeoJSON coordinate arrays. */
function roundCoordinates(value: unknown): unknown {
  if (typeof value === 'number') return roundCoord(value)
  if (Array.isArray(value)) return value.map(roundCoordinates)
  return value
}

/** Canonicalize a plain JSON value with sorted object keys. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

/**
 * Derive a deterministic deduplication identity for a GeoJSON feature across
 * pages, adjacent tiles, and cross-query merges. Uses provider + `poi_id` when
 * present; otherwise falls back to rounded Point coordinates + normalized
 * POI name/address, or canonical geometry + properties for non-POI features.
 * @param feature - GeoJSON feature with geometry and properties.
 * @returns stable identity string.
 */
export function poiFeatureIdentity(feature: {
  readonly geometry: { readonly type: string; readonly coordinates?: unknown } | null
  readonly properties: Readonly<Record<string, unknown>> | null
}): string {
  const props = feature.properties ?? {}
  const poiId = typeof props.poi_id === 'string' ? props.poi_id.trim() : ''
  if (poiId.length > 0) {
    const provider = typeof props.provider === 'string' ? props.provider.trim().toLowerCase() : ''
    return `poi:${provider}:${poiId}`
  }
  const geometry = feature.geometry
  if (geometry !== null && geometry.type === 'Point' && Array.isArray(geometry.coordinates)
    && geometry.coordinates.length >= 2
    && typeof geometry.coordinates[0] === 'number'
    && typeof geometry.coordinates[1] === 'number') {
    const lon = roundCoord(geometry.coordinates[0])
    const lat = roundCoord(geometry.coordinates[1])
    const name = typeof props.name === 'string' ? props.name.trim() : ''
    const address = typeof props.address === 'string' ? props.address.trim() : ''
    if (name.length > 0 || address.length > 0) {
      return `pt:${String(lon)},${String(lat)}|${name}|${address}`
    }
    return `pt:${String(lon)},${String(lat)}|${canonicalJson(props)}`
  }
  const geomKey = geometry === null ? 'null' : `${geometry.type}:${canonicalJson(roundCoordinates(geometry.coordinates))}`
  return `feat:${geomKey}|${canonicalJson(props)}`
}

/** Wait for `delayMs` while honoring caller cancellation without leaking timers. */
function abortableDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) {
    signal?.throwIfAborted()
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Extract a machine-readable error code when present. */
function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code
  }
  return 'SEARCH_UNAVAILABLE'
}

/** Extract a single-line reason summary without multi-line stacks. */
function errorReasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split('\n')[0] ?? 'unknown failure'
}

/**
 * Retrieve and stitch all pages (and adaptive 2x2 quadtree tiles when a bbox
 * exceeds the single-query threshold or hits a pagination ceiling) into one
 * deduplicated collection.
 * @param options - tiling thresholds, retry settings, deduplicator, and page fetcher.
 * @returns deduplicated items, coverage statistics, and honest limitations.
 */
export async function stitchPagedSpatial<T>(options: StitchOptions<T>): Promise<StitchResult<T>> {
  const items: T[] = []
  const seen = new Set<string>()
  const failedTiles: StitchFailedTile[] = []
  const limitationSet = new Set<string>()
  let pagesFetched = 0
  let tilesFetched = 0
  let deduplicatedCount = 0
  let truncated = false
  let rootDeclaredTotal = 0

  const addItems = (pageItems: readonly T[]): void => {
    for (const item of pageItems) {
      const id = options.identityOf(item)
      if (seen.has(id)) {
        deduplicatedCount += 1
        continue
      }
      options.onBeforeItem?.(item)
      seen.add(id)
      items.push(item)
    }
  }

  const fetchWithRetry = async (bbox: StitchBbox | undefined, offset: number, depth: number): Promise<StitchPage<T>> => {
    let lastError: unknown
    for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
      options.signal?.throwIfAborted()
      try {
        return await options.fetchPage({
          ...(bbox === undefined ? {} : { bbox }),
          offset,
          limit: options.pageSize,
          depth,
          attempt,
        })
      } catch (error) {
        lastError = error
        if (options.signal?.aborted || options.isAbortError?.(error)) throw error
        const retriable = options.isRetriableError?.(error) ?? false
        if (!retriable || attempt >= options.maxRetries) throw error
        await abortableDelay(options.retryDelayMs * (attempt + 1), options.signal)
      }
    }
    throw lastError
  }

  const canSplit = (bbox: StitchBbox | undefined, depth: number): bbox is StitchBbox => {
    if (bbox === undefined) return false
    if (depth >= options.maxTileDepth) return false
    const span = Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1])
    return span > options.minCellSpanDeg
  }

  const queue: Array<{ readonly bbox?: StitchBbox; readonly depth: number }> = [
    options.bbox === undefined ? { depth: 0 } : { bbox: options.bbox, depth: 0 },
  ]

  while (queue.length > 0) {
    options.signal?.throwIfAborted()
    const current = queue.shift()!
    const { bbox, depth } = current

    let probe: StitchPage<T>
    try {
      probe = await fetchWithRetry(bbox, 0, depth)
    } catch (error) {
      if (options.signal?.aborted || options.isAbortError?.(error) || !options.allowPartial) throw error
      failedTiles.push({
        ...(bbox === undefined ? {} : { bbox }),
        offset: 0,
        depth,
        code: errorCodeOf(error),
        reason: errorReasonOf(error),
      })
      continue
    }
    pagesFetched += 1
    if (depth === 0) rootDeclaredTotal = probe.total

    const splittable = canSplit(bbox, depth)
    if (splittable && (probe.total > options.splitThreshold || probe.total > options.maxOffset)) {
      for (const child of splitBboxQuad(bbox)) {
        queue.push({ bbox: child, depth: depth + 1 })
      }
      continue
    }

    if (probe.consumed === 0 && probe.total > 0) {
      if (splittable) {
        for (const child of splitBboxQuad(bbox)) {
          queue.push({ bbox: child, depth: depth + 1 })
        }
        continue
      }
      tilesFetched += 1
      truncated = true
      limitationSet.add(
        bbox === undefined
          ? 'Region pagination stopped before the provider declared total; pass an explicit bbox to enable adaptive spatial tiling.'
          : 'A dense tile stopped returning rows at the minimum subdivision size or maximum depth; results in that cell may be incomplete.',
      )
      continue
    }

    tilesFetched += 1
    deduplicatedCount += Math.max(0, probe.consumed - probe.items.length)
    addItems(probe.items)

    let hasMore = probe.hasMore
    let nextOffset = probe.nextOffset
    let tileTotal = probe.total

    while (hasMore && nextOffset !== null && nextOffset < tileTotal) {
      options.signal?.throwIfAborted()
      if (nextOffset > options.maxOffset) {
        if (splittable) {
          for (const child of splitBboxQuad(bbox)) {
            queue.push({ bbox: child, depth: depth + 1 })
          }
          break
        }
        truncated = true
        limitationSet.add(
          bbox === undefined
            ? `Region search reached the provider pagination offset ceiling (${String(options.maxOffset)}); pass an explicit bbox to enable adaptive spatial tiling.`
            : `A dense tile reached the provider pagination offset ceiling (${String(options.maxOffset)}) at the minimum subdivision size or maximum depth.`,
        )
        break
      }

      let page: StitchPage<T>
      try {
        page = await fetchWithRetry(bbox, nextOffset, depth)
      } catch (error) {
        if (options.signal?.aborted || options.isAbortError?.(error) || !options.allowPartial) throw error
        failedTiles.push({
          ...(bbox === undefined ? {} : { bbox }),
          offset: nextOffset,
          depth,
          code: errorCodeOf(error),
          reason: errorReasonOf(error),
        })
        break
      }
      pagesFetched += 1

      if (page.consumed === 0 && nextOffset < page.total) {
        if (splittable) {
          for (const child of splitBboxQuad(bbox)) {
            queue.push({ bbox: child, depth: depth + 1 })
          }
          break
        }
        truncated = true
        limitationSet.add(
          bbox === undefined
            ? 'Region pagination stopped advancing before the provider declared total; pass an explicit bbox to enable adaptive spatial tiling.'
            : 'A dense tile stopped advancing before its declared total at the minimum subdivision size or maximum depth.',
        )
        break
      }

      deduplicatedCount += Math.max(0, page.consumed - page.items.length)
      addItems(page.items)
      tileTotal = Math.max(tileTotal, page.total)
      hasMore = page.hasMore
      nextOffset = page.nextOffset
    }
  }

  if (failedTiles.length > 0) {
    limitationSet.add(
      `Partial retrieval preserved because allow_partial=true: ${String(failedTiles.length)} tile/page request(s) failed after retries; inspect failed_tiles and merge recovered regions with catalog_merge.`,
    )
  }

  const coverage: StitchCoverage = (failedTiles.length > 0 || truncated)
    ? 'partial'
    : items.length === 0
      ? 'empty'
      : 'complete'

  return {
    items,
    total: Math.max(items.length, rootDeclaredTotal),
    stats: {
      coverage,
      pagesFetched,
      tilesFetched,
      deduplicatedCount,
      truncated,
      failedTiles,
    },
    limitations: [...limitationSet],
  }
}
