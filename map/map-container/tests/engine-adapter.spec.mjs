import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brandString } from '../../../packages/util/brand/src/index.ts'
import {
  DEFAULT_MAP_ENGINE_ID,
  HEADLESS_VECTOR_ENGINE_ID,
  createArcgisEngineAdapter,
  createMapEngineRegistry,
  createVectorTileHeadlessAdapter,
  describeHeadlessLayers,
} from '../src/client/engine/index.ts'
import { mountMapOccurrence } from '../src/client/occurrence-lifecycle.ts'

function sampleState(revision = 2) {
  const layer = {
    id: 'stations',
    name: 'Stations',
    visible: true,
    opacity: 0.9,
    displayDigest: `digest-v${revision}`,
    data: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'st-1',
          geometry: { type: 'Point', coordinates: [116.4, 39.9] },
          properties: { name: 'Center' },
        },
        {
          type: 'Feature',
          id: 'st-2',
          geometry: { type: 'Point', coordinates: [116.5, 40.0] },
          properties: { name: 'East' },
        },
      ],
    },
  }
  return {
    interaction: {},
    layers: new Map([['stations', layer]]),
    view: { center: [116.45, 39.95], zoom: 11, wkid: 4326, rotation: 15 },
    mode: 'map',
    basemap: null,
    imageryDisplay: {},
    aoi: null,
    revision,
    operations: [],
    observationRequest: null,
    latestObservation: null,
    visualProposals: [],
    observationHistory: [],
    comparisons: [],
  }
}

test('createMapEngineRegistry resolves default arcgis-core engine, lists engines, and throws on unknown id', async () => {
  const headless = createVectorTileHeadlessAdapter()
  const registry = createMapEngineRegistry([
    [DEFAULT_MAP_ENGINE_ID, () => headless],
  ])
  assert.equal(registry.has(DEFAULT_MAP_ENGINE_ID), true)
  assert.deepEqual(registry.list(), [DEFAULT_MAP_ENGINE_ID])
  const resolvedDefault = await registry.resolve()()
  assert.equal(resolvedDefault.id, HEADLESS_VECTOR_ENGINE_ID)
  assert.throws(() => registry.resolve('missing-engine'), /Unknown map engine/)
  assert.equal(registry.unregister(DEFAULT_MAP_ENGINE_ID), true)
  assert.equal(registry.has(DEFAULT_MAP_ENGINE_ID), false)
})

test('createArcgisEngineAdapter preserves default id and delegates createOccurrence without eager SDK load', () => {
  const calls = []
  const fakeOccurrence = {
    mount() {},
    refresh() {},
    focusLayer() {},
    focusFeature() {},
    setTimeFrame() {},
    setHighlight() {},
    dismissInspection() {},
    captureView: async () => ({ dataUrl: '', viewport: null }),
    runMapUse: async () => {},
    stopMapUse() {},
    startAnnotationDrawing: async () => 'no-view',
    startAnnotationEditing: async () => 'no-view',
    cancelAnnotationDrawing: () => false,
    annotationDrawingState: () => ({ status: 'idle', kind: null, lastError: null }),
    mapControlState: () => ({ rotation: 0, scaleLabel: null, zoom: 2 }),
    zoomBy: () => 'applied',
    resetBearing: () => 'applied',
    sourceFailure: () => null,
    retrySource: () => false,
    getRenderReceipt: () => ({}),
    getPersistedRenderReceipt: () => null,
    getGestureMetrics: () => ({}),
    submitGestureObservation: () => 'emitted',
    dispose() {},
  }
  const adapter = createArcgisEngineAdapter((getState, sessionId, key, options) => {
    calls.push({ state: getState(), sessionId, key, options })
    return fakeOccurrence
  })
  assert.equal(adapter.id, 'arcgis-core')
  assert.equal(adapter.capabilities.supports3D, true)
  assert.equal(adapter.capabilities.headless, false)
  const sid = brandString('sess-arcgis')
  const occ = adapter.createOccurrence(() => sampleState(1), sid, 'tab-1', undefined)
  assert.equal(occ, fakeOccurrence)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, sid)
  assert.equal(calls[0].key, 'tab-1')
})

test('createVectorTileHeadlessAdapter & describeHeadlessLayers cover mount, refresh, viewport controls, capture, and dispose', async () => {
  const viewports = []
  const adapter = createVectorTileHeadlessAdapter({
    onViewport: snap => viewports.push(snap),
  })
  assert.equal(adapter.id, 'vector-tile-headless')
  assert.equal(adapter.capabilities.headless, true)
  assert.equal(adapter.capabilities.supportsVectorTiles, true)
  assert.equal(adapter.capabilities.supports3D, false)

  let current = sampleState(3)
  const sid = brandString('sess-headless')
  const occ = adapter.createOccurrence(() => current, sid, 'pane-a')
  assert.equal(occ.getRenderReceipt().status, 'unavailable')
  assert.equal(occ.getRenderReceipt().reason, 'not-mounted')
  assert.equal(occ.zoomBy(1), 'no-view')

  const attrs = new Map()
  const holder = {
    setAttribute(k, v) {
      attrs.set(k, v)
    },
  }
  occ.mount(holder)
  assert.equal(attrs.get('data-map-engine'), 'vector-tile-headless')
  assert.equal(attrs.get('data-session-id'), 'sess-headless')

  const receipt = occ.getRenderReceipt()
  assert.equal(receipt.status, 'rendered')
  assert.equal(receipt.revision, 3)
  assert.equal(receipt.renderedRevision, 3)
  assert.deepEqual(receipt.layerVersions, [{ id: 'stations', token: 'digest-v3' }])

  const descriptors = describeHeadlessLayers(current, sid)
  assert.equal(descriptors.length, 1)
  assert.equal(descriptors[0].featureCount, 2)
  assert.deepEqual(descriptors[0].bbox, [116.4, 39.9, 116.5, 40.0])
  assert.equal(
    descriptors[0].tileTemplate,
    '/api/map/tiles?session=sess-headless&layer=stations&z={z}&x={x}&y={y}',
  )

  occ.focusLayer('stations')
  assert.equal(viewports.length, 1)
  assert.ok(Math.abs(viewports[0].center[0] - 116.45) < 1e-6)
  assert.equal(occ.zoomBy(2), 'applied')
  assert.equal(occ.mapControlState().zoom, 13)
  assert.equal(occ.resetBearing(), 'applied')
  assert.equal(occ.mapControlState().rotation, 0)

  const cap = await occ.captureView()
  assert.match(cap.dataUrl, /^data:image\/png;base64,/)
  assert.equal(cap.viewport, null)

  current = undefined
  occ.refresh(undefined)
  assert.equal(occ.getRenderReceipt().status, 'unavailable')
  assert.equal(occ.getRenderReceipt().reason, 'no-projection')

  occ.dispose()
  assert.equal(occ.getRenderReceipt().status, 'unavailable')
  assert.equal(occ.getRenderReceipt().reason, 'disposed')
})

test('mountMapOccurrence defaults to lazy arcgis-core loader, bypasses load for vector-tile-headless, and cancels cleanly', async () => {
  const sid = brandString('sess-lifecycle')
  let loadCalls = 0
  let mountedCount = 0
  let readyOccurrence = null
  const disposeHeadless = mountMapOccurrence({
    sessionId: sid,
    occurrenceKey: 'tab-h',
    engine: HEADLESS_VECTOR_ENGINE_ID,
    holder: { setAttribute() {} },
    getState: () => sampleState(1),
    load: async () => {
      loadCalls += 1
      throw new Error('must not load arcgis chunk for headless adapter')
    },
    onReady: occ => {
      mountedCount += 1
      readyOccurrence = occ
    },
    onError: () => {
      assert.fail('headless mount should not fail')
    },
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(loadCalls, 0)
  assert.equal(mountedCount, 1)
  assert.equal(readyOccurrence.getRenderReceipt().status, 'rendered')
  disposeHeadless()
  assert.equal(readyOccurrence.getRenderReceipt().reason, 'disposed')

  let defaultMounted = 0
  let resolveChunk
  const disposeCancelled = mountMapOccurrence({
    sessionId: sid,
    occurrenceKey: 'tab-a',
    holder: { setAttribute() {} },
    getState: () => sampleState(1),
    load: () => new Promise(resolve => {
      loadCalls += 1
      resolveChunk = resolve
    }),
    onReady: () => {
      defaultMounted += 1
    },
    onError: () => {},
  })
  assert.equal(loadCalls, 1)
  disposeCancelled()
  resolveChunk({
    createMapOccurrence: () => assert.fail('cancelled mount must not construct occurrence'),
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(defaultMounted, 0)
})
