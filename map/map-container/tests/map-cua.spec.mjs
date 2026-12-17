/**
 * Map CUA projection fixtures: the nested `tool/ptc-dispatch-start` /
 * `tool/ptc-dispatch` pair a `cua` call produces for its map tools folds into
 * the same map container projection as a native or PTC map call. Screenshot
 * observations, pointer actions, and error outcomes must pair under the
 * `<cua call>:cua:<n>` sub-call ids without leaking the outer `cua` call.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mapContainerProjectionDefinition } from '../src/projection.ts'
import { buildMapObservationMeta, observationCompositionOf } from '../src/observation-protocol.ts'

const state0 = mapContainerProjectionDefinition.init()

const cuaCall = (seq, callId = 'call-cua-1', time = 1_000 + seq) => ({
  type: 'tool/call',
  seq,
  time,
  data: { turn: 1, step: 1, callId, name: 'cua', arguments: JSON.stringify({ method: 'click', params: {} }) },
})

const cuaResult = (seq, callId = 'call-cua-1', time = 1_000 + seq) => ({
  type: 'tool/result',
  seq,
  time,
  data: {
    turn: 1,
    step: 1,
    message: {
      role: 'user',
      content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'ok' }] }],
      source: { kind: 'tool', callId },
    },
  },
})

const start = (seq, subCallId, name, args = {}, time = 1_000 + seq, root = 'call-cua-1') => ({
  type: 'tool/ptc-dispatch-start',
  seq,
  time,
  data: { rootCallId: root, parentCallId: root, subCallId, name, arguments: args },
})

const settle = (seq, subCallId, name, { isError = false, meta, args = {}, time = 1_000 + seq, root = 'call-cua-1' } = {}) => ({
  type: 'tool/ptc-dispatch',
  seq,
  time,
  data: {
    rootCallId: root,
    parentCallId: root,
    subCallId,
    name,
    arguments: args,
    isError,
    content: [{ type: 'text', text: isError ? 'Error' : 'ok' }],
    ...(meta === undefined ? {} : { meta }),
  },
})

const turnStart = (seq, time = 1_000 + seq) => ({ type: 'turn/start', seq, time, data: { turn: 1 } })
const turnEnd = (seq, time = 1_000 + seq) => ({ type: 'turn/end', seq, time, data: { turn: 1, reason: { kind: 'completed' } } })

const camera = {
  center: [116.4, 39.9], extent: [116.3, 39.8, 116.5, 40.0], wkid: 4326,
  scale: 50_000, zoom: 12, rotation: 0, mode: 'map', padding: [0, 0, 0, 0],
}
const georeference = { kind: 'affine-2d', coefficients: [0.0001, 0, 116.3, 0, -0.0001, 40.0], wkid: 4326, maxResidualCssPx: 0 }

function observationRecord(id, callId, requestSeq, mapRevision) {
  return {
    observationId: id,
    callId,
    requestSeq,
    mapRevision,
    viewId: 'view-1',
    generation: 1,
    cameraEpoch: 0,
    gestureEpoch: 0,
    attachment: {
      attachmentId: `sha256:${createHash('sha256').update(id).digest('hex')}`,
      mediaType: 'image/png',
      bytes: 100,
      width: 800,
      height: 600,
      sha256: createHash('sha256').update(id).digest('hex'),
    },
    capturedAt: '2026-11-10T00:00:00.000Z',
    imageSize: { width: 800, height: 600 },
    mapContentRect: { x: 0, y: 0, width: 800, height: 600 },
    cssViewSize: { width: 800, height: 600 },
    camera,
    georeference,
    sources: [{ id: 'esri-world-imagery', kind: 'basemap', version: 'current', attribution: 'Esri', policy: 'approved' }],
    basemap: null,
    includedOverlays: ['attribution'],
    limitations: [],
    composition: observationCompositionOf([]),
  }
}

const hit = {
  layerId: 'parks', layerName: 'Parks', featureId: 'f-1', title: 'PARK-1',
  fields: [{ name: 'name', value: 'PARK-1' }], omitted: 0,
}

function clickReceipt(callId, sourceCallSeq, observationId, targetRevision) {
  return {
    callId,
    sourceCallSeq,
    turnStartSeq: 0,
    controlEpoch: 0,
    observationId,
    targetRevision,
    expiresAtMs: 30_000,
    action: 'click',
    viewId: 'view-1',
    view: null,
    hits: [hit],
  }
}

function replay(events) {
  let state = mapContainerProjectionDefinition.init()
  for (const event of events) state = mapContainerProjectionDefinition.apply(state, event)
  return state
}

test('a cua screenshot then click folds observation evidence and the click receipt under one cua call', () => {
  const obs = observationRecord('obs-cua-1', 'call-cua-1:cua:1', 2, 0)
  const events = [
    turnStart(0),
    cuaCall(1),
    start(2, 'call-cua-1:cua:1', 'map_observe', { timeout_ms: 5_000 }),
    settle(3, 'call-cua-1:cua:1', 'map_observe', { meta: buildMapObservationMeta(obs) }),
    start(4, 'call-cua-1:cua:2', 'map_use', { action: 'click', observation_id: 'obs-cua-1', x_px: 100, y_px: 120 }),
    settle(5, 'call-cua-1:cua:2', 'map_use', {
      meta: { kind: 'map-use', schemaVersion: 1, record: clickReceipt('call-cua-1:cua:2', 4, 'obs-cua-1', 0) },
    }),
    cuaResult(6),
    turnEnd(7),
  ]
  const state = replay(events)
  assert.equal(state.observationRequest, null)
  assert.equal(state.latestObservation?.observationId, 'obs-cua-1')
  assert.equal(state.latestObservation?.callId, 'call-cua-1:cua:1')
  assert.equal(state.interaction.request, null)
  assert.equal(state.interaction.usedObservationId, 'obs-cua-1')
  assert.equal(state.interaction.actions, 1)
  assert.equal(state.interaction.observations, 1)
  assert.equal(state.interaction.lastResult?.action, 'click')
  assert.deepEqual(state.interaction.lastResult?.hits, [hit])
  assert.equal(state.revision, 0)
  assert.deepEqual(state.pendingCalls, [])
})

test('a cua pan dispatch settles a candidate revision and the next cua screenshot sees it', () => {
  const obs = observationRecord('obs-cua-2', 'call-cua-1:cua:1', 2, 0)
  const view = { center: [116.41, 39.91], zoom: 12, wkid: 4326, scale: 50_000, rotation: 0 }
  const panReceipt = {
    callId: 'call-cua-1:cua:2',
    sourceCallSeq: 5,
    turnStartSeq: 0,
    controlEpoch: 0,
    observationId: 'obs-cua-2',
    targetRevision: 0,
    expiresAtMs: 30_000,
    action: 'pan',
    viewId: 'view-1',
    view,
    hits: [],
  }
  const nextObs = observationRecord('obs-cua-3', 'call-cua-1:cua:3', 7, 1)
  const state = replay([
    turnStart(0),
    cuaCall(1),
    start(2, 'call-cua-1:cua:1', 'map_observe', {}),
    settle(3, 'call-cua-1:cua:1', 'map_observe', { meta: buildMapObservationMeta(obs) }),
    start(5, 'call-cua-1:cua:2', 'map_use', { action: 'pan', observation_id: 'obs-cua-2', dx_px: 10, dy_px: 10 }),
    settle(6, 'call-cua-1:cua:2', 'map_use', {
      meta: { kind: 'map-use', schemaVersion: 1, record: panReceipt },
    }),
    start(7, 'call-cua-1:cua:3', 'map_observe', {}),
    settle(8, 'call-cua-1:cua:3', 'map_observe', { meta: buildMapObservationMeta(nextObs) }),
    cuaResult(9),
    turnEnd(10),
  ])
  assert.equal(state.revision, 1)
  assert.deepEqual(state.view, view)
  assert.equal(state.interaction.actions, 1)
  assert.equal(state.interaction.usedObservationId, 'obs-cua-2')
  assert.equal(state.latestObservation?.observationId, 'obs-cua-3')
  assert.equal(state.latestObservation?.mapRevision, 1)
  assert.deepEqual(state.pendingCalls, [])
})

test('a failed cua screenshot clears its observation request without recording evidence', () => {
  const state = replay([
    turnStart(0),
    cuaCall(1),
    start(2, 'call-cua-1:cua:1', 'map_observe', {}),
    settle(3, 'call-cua-1:cua:1', 'map_observe', { isError: true }),
    cuaResult(4),
    turnEnd(5),
  ])
  assert.equal(state.observationRequest, null)
  assert.equal(state.observationHistory.length, 0)
  assert.equal(state.latestObservation, null)
})

test('a failed cua pointer dispatch clears its pending call and request without a receipt', () => {
  const obs = observationRecord('obs-cua-4', 'call-cua-1:cua:1', 2, 0)
  const state = replay([
    turnStart(0),
    cuaCall(1),
    start(2, 'call-cua-1:cua:1', 'map_observe', {}),
    settle(3, 'call-cua-1:cua:1', 'map_observe', { meta: buildMapObservationMeta(obs) }),
    start(4, 'call-cua-1:cua:2', 'map_use', { action: 'click', observation_id: 'obs-cua-4', x_px: 10, y_px: 10 }),
    settle(5, 'call-cua-1:cua:2', 'map_use', { isError: true }),
    cuaResult(6),
    turnEnd(7),
  ])
  assert.equal(state.interaction.request, null)
  assert.equal(state.interaction.lastResult, null)
  assert.equal(state.interaction.usedObservationId, null)
  assert.deepEqual(state.pendingCalls, [])
})

test('the outer cua call never enters the map pending calls or revision state', () => {
  const state = replay([turnStart(0), cuaCall(1), cuaResult(2), turnEnd(3)])
  assert.deepEqual(state.pendingCalls, [])
  assert.equal(state.revision, 0)
  assert.equal(state.interaction.actions, 0)
  assert.equal(state.interaction.observations, 0)
})
