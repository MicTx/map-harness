/**
 * Browser-side bounded GeoJSON hydration cache for externalized `dataRef`
 * layers (`GET /api/map/artifact?session=...&ref=...`). Deduplicates in-flight
 * downloads and retains entries in LRU order keyed by `digest` + `ref`.
 *
 * @module @map-harness/map-container/client/layer-data-cache
 */
import type { GeoJsonFeatureCollection, MapLayerDataRef } from '../registry.ts'

/** Options configuring {@link createLayerDataCache}. */
export interface LayerDataCacheOptions {
  readonly maxEntries?: number
  readonly maxBytes?: number
  readonly routeBase?: string
  readonly fetchImpl?: typeof fetch
}

/** Browser-side GeoJSON hydration cache handle. */
export interface LayerDataCache {
  /** Return synchronously cached FeatureCollection when present. */
  getCached(dataRef: Pick<MapLayerDataRef, 'ref' | 'digest'>): GeoJsonFeatureCollection | undefined
  /** Fetch and cache an externalized catalog GeoJSON FeatureCollection over HTTP. */
  load(sessionId: string, dataRef: Pick<MapLayerDataRef, 'ref' | 'digest' | 'byteLength'>, signal?: AbortSignal): Promise<GeoJsonFeatureCollection>
  /** Clear all cached entries or one digest key. */
  clear(digest?: string): void
  /** Return current cache telemetry counters. */
  stats(): { readonly entries: number; readonly bytes: number; readonly hits: number; readonly misses: number }
}

function cacheKeyOf(dataRef: Pick<MapLayerDataRef, 'ref' | 'digest'>): string {
  return `${dataRef.ref}:${dataRef.digest}`
}

function isFeatureCollection(value: unknown): value is GeoJsonFeatureCollection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as { type?: unknown; features?: unknown }
  return record.type === 'FeatureCollection' && Array.isArray(record.features)
}

/**
 * Create a bounded LRU GeoJSON cache with in-flight request deduplication.
 * @param options - optional cache caps and custom `fetch` implementation.
 * @returns a {@link LayerDataCache} instance.
 */
export function createLayerDataCache(options: LayerDataCacheOptions = {}): LayerDataCache {
  const maxEntries = options.maxEntries ?? 32
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024
  const routeBase = options.routeBase ?? '/api/map/artifact'
  const entries = new Map<string, { readonly data: GeoJsonFeatureCollection; readonly bytes: number }>()
  interface InFlightEntry {
    readonly promise: Promise<GeoJsonFeatureCollection>
    readonly controller: AbortController
    waiters: number
  }
  const inFlight = new Map<string, InFlightEntry>()
  let totalBytes = 0
  let hits = 0
  let misses = 0

  const abortReasonOf = (signal: AbortSignal): unknown =>
    signal.reason ?? new DOMException('Aborted', 'AbortError')

  const evictIfNeeded = (): void => {
    while ((entries.size > maxEntries || totalBytes > maxBytes) && entries.size > 0) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      const removed = entries.get(oldest)
      entries.delete(oldest)
      if (removed !== undefined) totalBytes -= removed.bytes
    }
  }

  return {
    getCached(dataRef) {
      const key = cacheKeyOf(dataRef)
      const hit = entries.get(key)
      if (hit === undefined) return undefined
      entries.delete(key)
      entries.set(key, hit)
      hits += 1
      return hit.data
    },
    load(sessionId, dataRef, signal) {
      if (signal?.aborted) return Promise.reject(abortReasonOf(signal))
      const cached = this.getCached(dataRef)
      if (cached !== undefined) return Promise.resolve(cached)
      const key = cacheKeyOf(dataRef)
      const flightKey = `${sessionId}:${key}`
      let entry = inFlight.get(flightKey)
      if (entry === undefined) {
        misses += 1
        const fetchFn = options.fetchImpl ?? globalThis.fetch
        const params = new URLSearchParams({ session: sessionId, ref: dataRef.ref })
        const controller = new AbortController()
        let created!: InFlightEntry
        const promise = (async () => {
          const response = await fetchFn(`${routeBase}?${params.toString()}`, {
            method: 'GET',
            credentials: 'same-origin',
            headers: { accept: 'application/geo+json, application/json' },
            signal: controller.signal,
          })
          if (!response.ok) {
            throw new Error(`externalized layer artifact fetch failed (${response.status})`)
          }
          const parsed: unknown = await response.json()
          if (!isFeatureCollection(parsed)) {
            throw new Error('externalized layer artifact is not a valid GeoJSON FeatureCollection')
          }
          if (inFlight.get(flightKey) === created) {
            const measuredBytes = dataRef.byteLength > 0 ? dataRef.byteLength : JSON.stringify(parsed).length
            entries.set(key, { data: parsed, bytes: measuredBytes })
            totalBytes += measuredBytes
            evictIfNeeded()
          }
          return parsed
        })().finally(() => {
          if (inFlight.get(flightKey) === created) inFlight.delete(flightKey)
        })
        created = { promise, controller, waiters: 0 }
        // Prevent unhandled rejection when all callers abort and detach first.
        created.promise.catch(() => {})
        inFlight.set(flightKey, created)
        entry = created
      }
      const activeEntry = entry
      activeEntry.waiters += 1
      if (signal === undefined) {
        return activeEntry.promise.finally(() => {
          activeEntry.waiters = Math.max(0, activeEntry.waiters - 1)
        })
      }
      return new Promise<GeoJsonFeatureCollection>((resolve, reject) => {
        let settled = false
        const onAbort = (): void => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          activeEntry.waiters = Math.max(0, activeEntry.waiters - 1)
          if (activeEntry.waiters === 0 && inFlight.get(flightKey) === activeEntry) {
            inFlight.delete(flightKey)
            activeEntry.controller.abort(abortReasonOf(signal))
          }
          reject(abortReasonOf(signal))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        activeEntry.promise.then(
          value => {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', onAbort)
            activeEntry.waiters = Math.max(0, activeEntry.waiters - 1)
            resolve(value)
          },
          error => {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', onAbort)
            activeEntry.waiters = Math.max(0, activeEntry.waiters - 1)
            reject(error)
          },
        )
      })
    },
    clear(digest) {
      if (digest === undefined) {
        entries.clear()
        for (const entry of inFlight.values()) entry.controller.abort()
        inFlight.clear()
        totalBytes = 0
        return
      }
      for (const [key, entry] of entries.entries()) {
        if (key.endsWith(`:${digest}`)) {
          entries.delete(key)
          totalBytes -= entry.bytes
        }
      }
      for (const [flightKey, entry] of inFlight.entries()) {
        if (flightKey.endsWith(`:${digest}`)) {
          inFlight.delete(flightKey)
          entry.controller.abort()
        }
      }
    },
    stats() {
      return { entries: entries.size, bytes: totalBytes, hits, misses }
    },
  }
}

/** Process-wide browser LRU cache shared by mounted map tabs. */
export const sharedLayerDataCache: LayerDataCache = createLayerDataCache()
