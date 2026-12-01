import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EXTERNALIZE_LAYER_DATA_BYTES,
  MAP_META_KIND,
  MAP_META_SCHEMA_VERSION,
  MAP_PROJECTION_STATE_VERSION,
  buildMapChangeMeta,
  decodeMapChangeMeta,
  initialMapProjectionState,
  mapChangeMetaSchema,
  validateMapChangeCandidate,
} from '../src/protocol.ts'
import { mapContainerProjectionDefinition } from '../src/projection.ts'
import { createLayerDataCache } from '../src/client/layer-data-cache.ts'
import { applyMapWireDelta, computeMapWireDelta, wireToState } from '../src/client/state.ts'

function callEvent(seq, callId, name) {
  return { seq, time: seq * 10, type: 'tool/call', data: { callId, name, arguments: {} } }
}

function resultEvent(seq, callId, meta, sourceSeq) {
  return {
    seq,
    time: seq * 10,
    type: 'tool/result',
    sourceEventSeqs: [sourceSeq],
    data: { message: { role: 'tool', toolCallId: callId, content: [{ type: 'text', text: '{}' }], isError: false }, meta },
  }
}

test('v9 externalized dataRef layers omit inline GeoJSON on projection wire while keeping v1-v8 replay intact', () => {
  assert.equal(MAP_META_SCHEMA_VERSION, 9)
  assert.equal(MAP_PROJECTION_STATE_VERSION, 22)
  assert.equal(EXTERNALIZE_LAYER_DATA_BYTES, 16 * 1024)

  // v1-v8 legacy records decode read-only without alteration.
  const v8Meta = {
    schemaVersion: 8,
    kind: MAP_META_KIND,
    sourceCallSeq: 0,
    targetRevision: 0,
    change: {
      op: 'add-layer',
      layer: {
        id: 'legacy',
        name: 'Legacy layer',
        sourceCrs: 'EPSG:4326',
        opacity: 1,
        visible: true,
        sourceCallSeq: 0,
        data: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [120, 30] }, properties: {} }] },
      },
    },
  }
  assert.equal(decodeMapChangeMeta(v8Meta).status, 'ok')

  // v9 externalized layer refuses schemaVersion < 9, admits on 9, and omits `data` on wire.
  const extLayer = {
    id: 'ext-layer',
    name: 'Externalized Layer',
    sourceCrs: 'EPSG:4326',
    opacity: 1,
    visible: true,
    sourceCallSeq: 10,
    resourceRef: 'res-ext@v1',
    displayDigest: 'a'.repeat(64),
    featureCount: 512,
    bbox: [116, 39, 117, 40],
    dataRef: {
      kind: 'catalog-artifact',
      ref: 'res-ext@v1',
      digest: 'a'.repeat(64),
      byteLength: 24 * 1024,
      mediaType: 'application/geo+json',
      bbox: [116, 39, 117, 40],
      featureCount: 512,
    },
  }
  assert.equal(mapChangeMetaSchema.safeParse({ ...v8Meta, change: { op: 'add-layer', layer: extLayer } }).success, false)

  const initial = initialMapProjectionState()
  assert.equal(validateMapChangeCandidate(initial, { op: 'add-layer', layer: extLayer }), 0)
  const meta = buildMapChangeMeta(10, 0, { op: 'add-layer', layer: extLayer })
  assert.equal(decodeMapChangeMeta(meta).status, 'ok')

  const afterCall = mapContainerProjectionDefinition.apply(initial, callEvent(10, 'c1', 'map_add_layer'))
  const settled = mapContainerProjectionDefinition.apply(afterCall, resultEvent(11, 'c1', meta, 10))
  assert.equal(settled.revision, 1)
  assert.equal(settled.layers[0]?.data, undefined)
  assert.equal(settled.layers[0]?.dataRef?.ref, 'res-ext@v1')

  const wire = mapContainerProjectionDefinition.wire.view(settled)
  assert.equal(wire.layers[0]?.data, undefined)
  assert.equal(wire.layers[0]?.featureCount, 512)
  assert.deepEqual(wire.layers[0]?.bbox, [116, 39, 117, 40])
  assert.equal(wire.layers[0]?.dataRef?.digest, 'a'.repeat(64))

  const container = wireToState(wire)
  assert.equal(container?.layers.get('ext-layer')?.data, undefined)
  assert.equal(container?.layers.get('ext-layer')?.dataRef?.ref, 'res-ext@v1')
})

test('computeMapWireDelta / applyMapWireDelta support STATE_DELTA sync and safe snapshot fallback', () => {
  const s0 = initialMapProjectionState()
  const w0 = mapContainerProjectionDefinition.wire.view(s0)
  const snap = computeMapWireDelta(undefined, w0)
  assert.equal(snap.kind, 'snapshot')
  const applied0 = applyMapWireDelta(undefined, snap)
  assert.equal(applied0?.sync?.mode, 'snapshot')

  const w1 = {
    ...w0,
    revision: 1,
    layers: [{
      id: 'layer-1',
      name: 'Layer 1',
      featureCount: 1,
      sourceCrs: 'EPSG:4326',
      visible: true,
      opacity: 1,
      data: { type: 'FeatureCollection', features: [] },
    }],
  }
  const delta = computeMapWireDelta(applied0, w1)
  assert.equal(delta.kind, 'delta')
  if (delta.kind === 'delta') {
    assert.equal(delta.baseRevision, 0)
    assert.equal(delta.revision, 1)
    assert.equal(delta.upsertLayers.length, 1)
  }
  const applied1 = applyMapWireDelta(applied0, delta)
  assert.equal(applied1?.sync?.mode, 'delta')
  assert.equal(applied1?.layers.length, 1)

  // Mismatched baseRevision falls back safely (never corrupts state).
  const stale = applyMapWireDelta({ ...w0, revision: 99 }, delta)
  assert.equal(stale, undefined)
})

test('createLayerDataCache deduplicates in-flight HTTP loads and caches by digest/ref in LRU order', async () => {
  let fetchCount = 0
  const featureCollection = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [120, 30] }, properties: { v: 1 } }],
  }
  const cache = createLayerDataCache({
    maxEntries: 2,
    fetchImpl: async url => {
      fetchCount += 1
      assert.match(String(url), /\/api\/map\/artifact\?session=s1&ref=res-big%40v1/)
      return new Response(JSON.stringify(featureCollection), { status: 200, headers: { 'content-type': 'application/geo+json' } })
    },
  })
  const refA = { kind: 'catalog-artifact', ref: 'res-big@v1', digest: 'd1', byteLength: 20_000, mediaType: 'application/geo+json' }
  const [a, b] = await Promise.all([cache.load('s1', refA), cache.load('s1', refA)])
  assert.equal(fetchCount, 1)
  assert.equal(a.features.length, 1)
  assert.equal(b, a)
  assert.equal(cache.getCached(refA), a)

  const errCache = createLayerDataCache({
    fetchImpl: async () => new Response('missing', { status: 404 }),
  })
  await assert.rejects(() => errCache.load('s1', refA), /404/)
})

test('createLayerDataCache isolates per-caller aborts and allows immediate retry after sole-caller abort', async () => {
  const featureCollection = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [120, 30] }, properties: { ok: true } }],
  }
  const ref = { kind: 'catalog-artifact', ref: 'res-race@v1', digest: 'race1', byteLength: 20_000, mediaType: 'application/geo+json' }

  // 1. Overlapping callers share one fetch: aborting caller 1 rejects only caller 1 while caller 2 resolves.
  let releaseFirst
  let fetchCalls = 0
  const sharedCache = createLayerDataCache({
    fetchImpl: async (_url, init) => {
      fetchCalls += 1
      await new Promise((resolve, reject) => {
        releaseFirst = () => {
          if (init?.signal?.aborted) reject(new DOMException('Aborted', 'AbortError'))
          else resolve()
        }
      })
      return new Response(JSON.stringify(featureCollection), { status: 200, headers: { 'content-type': 'application/geo+json' } })
    },
  })
  const c1 = new AbortController()
  const c2 = new AbortController()
  const p1 = sharedCache.load('s1', ref, c1.signal)
  const p2 = sharedCache.load('s1', ref, c2.signal)
  c1.abort()
  await assert.rejects(() => p1, { name: 'AbortError' })
  releaseFirst()
  const resolved2 = await p2
  assert.equal(fetchCalls, 1)
  assert.equal(resolved2.features.length, 1)

  // 2. Sole caller aborts synchronously and next statement retries immediately without inheriting the aborted flight.
  let retryCalls = 0
  const retryCache = createLayerDataCache({
    fetchImpl: async (_url, init) => {
      retryCalls += 1
      if (retryCalls === 1) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
        })
      }
      return new Response(JSON.stringify(featureCollection), { status: 200, headers: { 'content-type': 'application/geo+json' } })
    },
  })
  const sole = new AbortController()
  const abortedCall = retryCache.load('s1', ref, sole.signal)
  sole.abort()
  const retryCall = retryCache.load('s1', ref, new AbortController().signal)
  await assert.rejects(() => abortedCall, { name: 'AbortError' })
  const recovered = await retryCall
  assert.equal(retryCalls, 2)
  assert.equal(recovered.features.length, 1)
})
