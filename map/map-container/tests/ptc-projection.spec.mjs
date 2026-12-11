/**
 * PTC projection fixtures: `tool/ptc-dispatch-start` and `tool/ptc-dispatch`
 * folding and replay in `mapContainer` and `applyMapInteractionEvent`, covering
 * all map mutation, observation, interaction, annotation, markup, comparison,
 * and change-marking tools plus pairing, stale-revision, and error refusals.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { snapshotJsonValue } from '../../../packages/util/values/lib/index.js'
import { parseBasemapSelection } from '../../layers/src/basemap.ts'
import { mapContainerProjectionDefinition } from '../src/projection.ts'
import { applyMapInteractionEvent } from '../src/interaction-projection.ts'
import { initialMapInteractionState } from '../src/interaction-protocol.ts'
import {
  buildMapChangeMeta,
  initialMapProjectionState,
  mapProjectionStateSchema,
} from '../src/protocol.ts'
import { buildMapObservationMeta, observationCompositionOf } from '../src/observation-protocol.ts'
import { buildVisualProposalMeta } from '../src/visual-proposal-protocol.ts'
import {
  buildVisualChangeMeta,
  buildVisualComparisonMeta,
  compareObservationEvidence,
} from '../src/comparison-protocol.ts'
import { AGENT_ANNOTATION_META_KIND, AGENT_ANNOTATION_SCHEMA_VERSION } from '../src/agent-annotation.ts'
import { waybackDescriptor } from '../src/wayback.ts'
import { layerPayload, mapRig, pointCollection } from './map-rig.mjs'

const state0 = mapContainerProjectionDefinition.init()

const ptcStart = (seq, subCallId, name, args = {}, time = 1_000 + seq) => ({
  type: 'tool/ptc-dispatch-start',
  seq,
  time,
  data: {
    rootCallId: 'root-ptc-1',
    parentCallId: 'root-ptc-1',
    subCallId,
    name,
    arguments: args,
  },
})

const ptcEnd = (seq, subCallId, name, { isError = false, meta, args = {} } = {}, time = 1_000 + seq) => ({
  type: 'tool/ptc-dispatch',
  seq,
  time,
  data: {
    rootCallId: 'root-ptc-1',
    parentCallId: 'root-ptc-1',
    subCallId,
    name,
    arguments: args,
    isError,
    content: [{ type: 'text', text: isError ? 'Error' : 'ok' }],
    ...(meta === undefined ? {} : { meta }),
  },
})

const turnStart = (seq, turn = 1, time = 1_000 + seq) => ({
  type: 'turn/start',
  seq,
  time,
  data: { turn },
})

const turnEnd = (seq, turn = 1, time = 1_000 + seq) => ({
  type: 'turn/end',
  seq,
  time,
  data: { turn, reason: { kind: 'completed' } },
})

const sha = value => createHash('sha256').update(value).digest('hex')

const attachmentOf = value => ({
  attachmentId: `att-${value}`,
  mediaType: 'image/png',
  bytes: 100,
  width: 800,
  height: 600,
  sha256: sha(value),
})

const camera = {
  center: [116.4, 39.9],
  extent: [116.3, 39.8, 116.5, 40.0],
  wkid: 4326,
  scale: 50_000,
  zoom: 12,
  rotation: 0,
  mode: 'map',
  padding: [0, 0, 0, 0],
}

const georeference = {
  kind: 'affine-2d',
  coefficients: [0.0001, 0, 116.3, 0, -0.0001, 40.0],
  wkid: 4326,
  maxResidualCssPx: 0,
}

const composition = observationCompositionOf([])

function releaseSelection(releaseId, publishedAt) {
  const descriptor = waybackDescriptor({
    releaseId,
    itemId: `${releaseId}`.padEnd(32, '0'),
    title: `World Imagery (Wayback ${publishedAt.slice(0, 10)})`,
    publishedAt,
    layerIdentifier: `WB_${releaseId}_R01`,
    acquiredAt: null,
  })
  const parsed = parseBasemapSelection({ schemaVersion: 1, basemap: descriptor, labels: null })
  assert.equal(parsed.ok, true)
  return parsed.value
}

const beforeSelection = releaseSelection('10', '2014-02-20T00:00:00.000Z')
const afterSelection = releaseSelection('32246', '2026-01-26T00:00:00.000Z')

function observationRecord(id, callId, requestSeq, mapRevision, basemap = null) {
  return {
    observationId: id,
    callId,
    requestSeq,
    mapRevision,
    viewId: 'view-1',
    generation: 1,
    cameraEpoch: 0,
    gestureEpoch: 0,
    attachment: attachmentOf(id),
    capturedAt: '2026-11-10T00:00:00.000Z',
    imageSize: { width: 800, height: 600 },
    mapContentRect: { x: 0, y: 0, width: 800, height: 600 },
    cssViewSize: { width: 800, height: 600 },
    camera,
    georeference,
    sources: basemap === null
      ? [{ id: 'esri-world-imagery', kind: 'basemap', version: 'current', attribution: 'Esri', policy: 'approved' }]
      : [{
          id: basemap.basemap.id,
          kind: 'basemap',
          version: basemap.basemap.release.version,
          attribution: basemap.basemap.attribution,
          policy: 'approved',
        }],
    basemap,
    includedOverlays: ['attribution'],
    limitations: [],
    composition,
  }
}

function replay(events) {
  let state = mapContainerProjectionDefinition.init()
  for (const event of events) state = mapContainerProjectionDefinition.apply(state, event)
  return state
}

test('PTC folds map_add_layer, map_draw, and map_set_view and replays identically', () => {
  const addMeta = buildMapChangeMeta(1, 0, { op: 'add-layer', layer: layerPayload('parks', pointCollection(), 1) })
  const drawMeta = buildMapChangeMeta(3, 1, { op: 'add-layer', layer: layerPayload('sketch', pointCollection([116.5, 39.8]), 3) })
  const viewMeta = buildMapChangeMeta(5, 2, { op: 'set-view', view: { center: [116.5, 39.8], zoom: 13, wkid: 4326 } })
  const events = [
    turnStart(0, 1),
    ptcStart(1, 'root-ptc-1:ptc:1', 'map_add_layer', { id: 'parks' }),
    ptcEnd(2, 'root-ptc-1:ptc:1', 'map_add_layer', { meta: addMeta }),
    ptcStart(3, 'root-ptc-1:ptc:2', 'map_draw', { geometry: { type: 'Point', coordinates: [116.5, 39.8] } }),
    ptcEnd(4, 'root-ptc-1:ptc:2', 'map_draw', { meta: drawMeta }),
    ptcStart(5, 'root-ptc-1:ptc:3', 'map_set_view', { center: [116.5, 39.8], zoom: 13 }),
    ptcEnd(6, 'root-ptc-1:ptc:3', 'map_set_view', { meta: viewMeta }),
    turnEnd(7, 1),
  ]
  const state = replay(events)
  assert.equal(state.revision, 3)
  assert.equal(state.lastCallId, 'root-ptc-1:ptc:3')
  assert.deepEqual(state.pendingCalls, [])
  assert.deepEqual(state.layers.map(layer => [layer.id, layer.sourceCallSeq]), [['parks', 1], ['sketch', 3]])
  assert.deepEqual(state.view, { center: [116.5, 39.8], zoom: 13, wkid: 4326 })
  assert.notEqual(snapshotJsonValue(state), undefined)
  assert.deepEqual(replay(events), state)
  assert.equal(mapProjectionStateSchema.safeParse(state).success, true)
})

test('PTC map_observe parses both object and JSON-string timeout_ms and settles observation evidence', () => {
  const objStart = ptcStart(1, 'root-ptc-1:ptc:1', 'map_observe', { timeout_ms: 5_000 }, 2_000)
  let state = mapContainerProjectionDefinition.apply(state0, turnStart(0, 1, 1_000))
  state = mapContainerProjectionDefinition.apply(state, objStart)
  assert.deepEqual(state.observationRequest, {
    callId: 'root-ptc-1:ptc:1',
    requestSeq: 1,
    revision: 0,
    expiresAtMs: 7_000,
  })
  assert.equal(state.interaction.observations, 1)

  const strStart = ptcStart(2, 'root-ptc-1:ptc:2', 'map_observe', JSON.stringify({ timeout_ms: 9_000 }), 3_000)
  state = mapContainerProjectionDefinition.apply(state, strStart)
  assert.deepEqual(state.observationRequest, {
    callId: 'root-ptc-1:ptc:2',
    requestSeq: 2,
    revision: 0,
    expiresAtMs: 12_000,
  })

  const obs = observationRecord('obs-ptc-1', 'root-ptc-1:ptc:2', 2, 0)
  state = mapContainerProjectionDefinition.apply(state, ptcEnd(3, 'root-ptc-1:ptc:2', 'map_observe', {
    meta: buildMapObservationMeta(obs),
  }, 3_500))
  assert.equal(state.observationRequest, null)
  assert.equal(state.latestObservation?.observationId, 'obs-ptc-1')
  assert.equal(state.observationHistory.length, 1)
  assert.equal(state.interaction.observedAt, 3_500)

  // Error outcome clears observationRequest without recording evidence.
  state = mapContainerProjectionDefinition.apply(state, ptcStart(4, 'root-ptc-1:ptc:3', 'map_observe', { timeout_ms: 1_500 }, 4_000))
  assert.equal(state.observationRequest?.callId, 'root-ptc-1:ptc:3')
  state = mapContainerProjectionDefinition.apply(state, ptcEnd(5, 'root-ptc-1:ptc:3', 'map_observe', { isError: true }, 4_500))
  assert.equal(state.observationRequest, null)
  assert.equal(state.observationHistory.length, 1)
})

test('PTC map_use serializes object arguments, updates interaction state, and settles pan and finish', () => {
  const closed = applyMapInteractionEvent(
    initialMapInteractionState(),
    ptcStart(0, 'root-ptc-1:ptc:0', 'map_use', { action: 'pan', observation_id: 'obs-1', dx_px: 10, dy_px: 0 }),
  )
  assert.equal(closed.open, false)
  assert.equal(closed.actions, 0)
  assert.equal(closed.request, null)

  const obs = observationRecord('obs-use-1', 'root-ptc-1:ptc:1', 1, 0)
  const panArgs = { action: 'pan', observation_id: 'obs-use-1', dx_px: 12, dy_px: -8 }
  const panView = { center: [116.41, 39.91], zoom: 12, wkid: 4326, scale: 50_000, rotation: 0 }
  const panReceipt = {
    callId: 'root-ptc-1:ptc:2',
    sourceCallSeq: 3,
    turnStartSeq: 0,
    controlEpoch: 0,
    observationId: 'obs-use-1',
    targetRevision: 0,
    expiresAtMs: 30_000,
    action: 'pan',
    viewId: 'view-1',
    view: panView,
    hits: [],
  }
  const finishReceipt = {
    callId: 'root-ptc-1:ptc:3',
    sourceCallSeq: 5,
    turnStartSeq: 0,
    controlEpoch: 0,
    observationId: '',
    targetRevision: 1,
    expiresAtMs: 30_000,
    action: 'finish',
    viewId: '',
    view: null,
    hits: [],
  }

  let state = mapContainerProjectionDefinition.apply(state0, turnStart(0, 1, 1_000))
  state = mapContainerProjectionDefinition.apply(state, ptcStart(1, 'root-ptc-1:ptc:1', 'map_observe', {}, 1_100))
  state = mapContainerProjectionDefinition.apply(state, ptcEnd(2, 'root-ptc-1:ptc:1', 'map_observe', { meta: buildMapObservationMeta(obs) }, 1_200))
  state = mapContainerProjectionDefinition.apply(state, ptcStart(3, 'root-ptc-1:ptc:2', 'map_use', panArgs, 1_500))

  assert.equal(state.interaction.actions, 1)
  assert.equal(state.interaction.request?.callId, 'root-ptc-1:ptc:2')
  assert.equal(state.interaction.request?.arguments, JSON.stringify(panArgs))

  state = mapContainerProjectionDefinition.apply(state, ptcEnd(4, 'root-ptc-1:ptc:2', 'map_use', {
    meta: { kind: 'map-use', schemaVersion: 1, record: panReceipt },
  }, 1_800))

  assert.equal(state.interaction.request, null)
  assert.equal(state.interaction.observedAt, 1_800)
  assert.equal(state.interaction.usedObservationId, 'obs-use-1')
  assert.equal(state.revision, 1)
  assert.deepEqual(state.view, panView)

  state = mapContainerProjectionDefinition.apply(state, ptcStart(5, 'root-ptc-1:ptc:3', 'map_use', { action: 'finish' }, 2_000))
  assert.equal(state.interaction.actions, 1, 'finish does not consume an action')
  state = mapContainerProjectionDefinition.apply(state, ptcEnd(6, 'root-ptc-1:ptc:3', 'map_use', {
    meta: { kind: 'map-use', schemaVersion: 1, record: finishReceipt },
  }, 2_200))
  assert.equal(state.interaction.stopped, 'finished')
  assert.equal(state.interaction.lastResult?.action, 'finish')
})

test('PTC folds map_markup, map_edit_annotation, map_compare_views, and map_mark_changes', () => {
  const beforeObs = observationRecord('obs-before', 'root-ptc-1:ptc:2', 3, 1, beforeSelection)
  const afterObs = observationRecord('obs-after', 'root-ptc-1:ptc:5', 9, 3, afterSelection)
  const proposal = {
    proposalId: 'vprop-0123456789abcdef01234567',
    observationId: beforeObs.observationId,
    observationAttachmentSha256: beforeObs.attachment.sha256,
    observationAttachment: beforeObs.attachment,
    sourceCallId: 'root-ptc-1:ptc:3',
    sourceCallSeq: 5,
    mapRevision: 1,
    modelProvider: 'fixture',
    modelName: 'vision-model',
    purpose: 'target',
    category: 'building',
    note: 'visible roof',
    confidence: 'likely',
    pixelGeometry: { type: 'point', point: [10, 20] },
    geometry: { type: 'Point', coordinates: [116.4, 39.9] },
    status: 'proposed',
    createdAt: '2026-11-10T00:00:00.000Z',
    reviewedAt: null,
    humanEdited: false,
    acceptedFeatureId: null,
  }
  const markupMeta = buildVisualProposalMeta({
    observationId: beforeObs.observationId,
    callId: 'root-ptc-1:ptc:3',
    sourceCallSeq: 5,
    targetRevision: 1,
    purpose: 'target',
    modelProvider: 'fixture',
    modelName: 'vision-model',
    proposals: [proposal],
    limitations: [],
  })

  const verdict = compareObservationEvidence({
    before: beforeObs,
    after: afterObs,
    beforeCallId: beforeObs.callId,
    afterCallId: afterObs.callId,
  })
  assert.equal(verdict.status, 'ok')
  const comparisonId = 'vcompare-0123456789abcdef01234567'
  const compareMeta = buildVisualComparisonMeta({
    comparisonId,
    callId: 'root-ptc-1:ptc:6',
    callSeq: 11,
    beforeObservationId: beforeObs.observationId,
    afterObservationId: afterObs.observationId,
    beforeAttachmentSha256: beforeObs.attachment.sha256,
    afterAttachmentSha256: afterObs.attachment.sha256,
    beforeRelease: {
      role: 'before',
      sourceId: 'esri-wayback',
      releaseId: '10',
      publishedAt: '2014-02-20T00:00:00.000Z',
      acquiredAt: null,
      acquisitionScope: 'unknown',
      overlayCount: 0,
      overlayVisible: false,
    },
    afterRelease: {
      role: 'after',
      sourceId: 'esri-wayback',
      releaseId: '32246',
      publishedAt: '2026-01-26T00:00:00.000Z',
      acquiredAt: null,
      acquisitionScope: 'unknown',
      overlayCount: 0,
      overlayVisible: false,
    },
    comparability: verdict.comparability,
    limitations: verdict.limitations,
    sourceKind: 'map-observation',
    sourceVersion: 3,
    composition,
    focus: null,
    createdAt: '2026-11-10T00:00:00.000Z',
  })
  const changeItem = {
    changeId: 'vchange-0123456789abcdef01234567',
    comparisonId,
    beforeObservationId: beforeObs.observationId,
    afterObservationId: afterObs.observationId,
    beforeAttachmentSha256: beforeObs.attachment.sha256,
    afterAttachmentSha256: afterObs.attachment.sha256,
    observationAttachment: afterObs.attachment,
    sourceCallId: 'root-ptc-1:ptc:7',
    sourceCallSeq: 13,
    mapRevision: 3,
    modelProvider: 'fixture',
    modelName: 'vision-model',
    kind: 'appeared',
    category: 'building',
    note: 'new roof',
    confidence: 'likely',
    pixelGeometry: { type: 'point', point: [10, 20] },
    geometry: { type: 'Point', coordinates: [116.4, 39.9] },
    status: 'proposed',
    createdAt: '2026-11-10T00:00:00.000Z',
    reviewedAt: null,
    humanEdited: false,
    acceptedFeatureId: null,
  }
  const markChangesMeta = buildVisualChangeMeta({
    comparisonId,
    callId: 'root-ptc-1:ptc:7',
    sourceCallSeq: 13,
    targetRevision: 3,
    modelProvider: 'fixture',
    modelName: 'vision-model',
    changes: [changeItem],
    limitations: [],
  })
  const editAnnotationMeta = {
    kind: AGENT_ANNOTATION_META_KIND,
    schemaVersion: AGENT_ANNOTATION_SCHEMA_VERSION,
    sourceCallSeq: 15,
    targetRevision: 4,
    operationId: 'agent-ann-apply-1',
    sessionId: 'ptc-session',
    at: '2026-11-10T00:01:00.000Z',
    featureId: 'ann-0123456789abcdef01234567',
    change: { op: 'visual-proposal-apply', proposalId: proposal.proposalId },
  }

  const events = [
    turnStart(0, 1),
    ptcStart(1, 'root-ptc-1:ptc:1', 'map_set_basemap', {}),
    ptcEnd(2, 'root-ptc-1:ptc:1', 'map_set_basemap', { meta: buildMapChangeMeta(1, 0, { op: 'set-basemap', selection: beforeSelection }) }),
    ptcStart(3, 'root-ptc-1:ptc:2', 'map_observe', {}),
    ptcEnd(4, 'root-ptc-1:ptc:2', 'map_observe', { meta: buildMapObservationMeta(beforeObs) }),
    ptcStart(5, 'root-ptc-1:ptc:3', 'map_markup', {}),
    ptcEnd(6, 'root-ptc-1:ptc:3', 'map_markup', { meta: markupMeta }),
    ptcStart(7, 'root-ptc-1:ptc:4', 'map_set_basemap', {}),
    ptcEnd(8, 'root-ptc-1:ptc:4', 'map_set_basemap', { meta: buildMapChangeMeta(7, 2, { op: 'set-basemap', selection: afterSelection }) }),
    ptcStart(9, 'root-ptc-1:ptc:5', 'map_observe', {}),
    ptcEnd(10, 'root-ptc-1:ptc:5', 'map_observe', { meta: buildMapObservationMeta(afterObs) }),
    ptcStart(11, 'root-ptc-1:ptc:6', 'map_compare_views', {}),
    ptcEnd(12, 'root-ptc-1:ptc:6', 'map_compare_views', { meta: compareMeta }),
    ptcStart(13, 'root-ptc-1:ptc:7', 'map_mark_changes', {}),
    ptcEnd(14, 'root-ptc-1:ptc:7', 'map_mark_changes', { meta: markChangesMeta }),
    ptcStart(15, 'root-ptc-1:ptc:8', 'map_edit_annotation', {}),
    ptcEnd(16, 'root-ptc-1:ptc:8', 'map_edit_annotation', { meta: editAnnotationMeta }),
  ]

  const state = replay(events)
  assert.equal(state.revision, 5)
  assert.equal(state.visualProposals[0]?.status, 'agent-applied')
  assert.equal(state.comparisons.length, 1)
  assert.equal(state.visualChanges.length, 1)
  assert.ok(state.layers.some(layer => layer.role === 'user-annotation'))
  assert.ok(state.layers.some(layer => layer.role === 'visual-change'))
  assert.deepEqual(state.pendingCalls, [])
  assert.deepEqual(replay(events), state)
})

test('PTC refuses error, unpaired, stale revision, and wrong sourceCallSeq while native tool/result keeps strict sourceEventSeqs', () => {
  // Error result leaves map unchanged and logs failed-result diagnostic when meta is present.
  let state = mapContainerProjectionDefinition.apply(state0, ptcStart(0, 'ptc:err', 'map_set_mode'))
  state = mapContainerProjectionDefinition.apply(state, ptcEnd(1, 'ptc:err', 'map_set_mode', {
    isError: true,
    meta: buildMapChangeMeta(0, 0, { op: 'set-mode', mode: 'scene' }),
  }))
  assert.equal(state.mode, 'map')
  assert.equal(state.revision, 0)
  assert.deepEqual(state.pendingCalls, [])
  assert.deepEqual(state.diagnostics, [{ seq: 1, code: 'failed-result' }])

  // Unpaired subCallId is a no-op.
  const unpaired = mapContainerProjectionDefinition.apply(state0, ptcEnd(2, 'ptc:unknown', 'map_set_mode', {
    meta: buildMapChangeMeta(0, 0, { op: 'set-mode', mode: 'scene' }),
  }))
  assert.equal(unpaired, state0)

  // Stale revision on PTC settleMapResult records stale-revision.
  state = mapContainerProjectionDefinition.apply(state0, ptcStart(0, 'ptc:stale', 'map_set_mode'))
  state = mapContainerProjectionDefinition.apply(state, ptcEnd(1, 'ptc:stale', 'map_set_mode', {
    meta: buildMapChangeMeta(0, 99, { op: 'set-mode', mode: 'scene' }),
  }))
  assert.equal(state.revision, 0)
  assert.deepEqual(state.diagnostics, [{ seq: 1, code: 'stale-revision' }])

  // Wrong sourceCallSeq in meta across settleMapResult, map_use, map_edit_annotation, foldComparisonResult, map_markup, map_mark_changes.
  let wrongSeq = mapContainerProjectionDefinition.apply(state0, ptcStart(0, 'ptc:seq-map', 'map_set_mode'))
  wrongSeq = mapContainerProjectionDefinition.apply(wrongSeq, ptcEnd(1, 'ptc:seq-map', 'map_set_mode', {
    meta: buildMapChangeMeta(999, 0, { op: 'set-mode', mode: 'scene' }),
  }))
  assert.equal(wrongSeq.revision, 0)
  assert.deepEqual(wrongSeq.diagnostics, [{ seq: 1, code: 'call-pairing' }])

  let wrongAnn = mapContainerProjectionDefinition.apply(state0, ptcStart(0, 'ptc:seq-ann', 'map_edit_annotation'))
  wrongAnn = mapContainerProjectionDefinition.apply(wrongAnn, ptcEnd(1, 'ptc:seq-ann', 'map_edit_annotation', {
    meta: {
      kind: AGENT_ANNOTATION_META_KIND,
      schemaVersion: AGENT_ANNOTATION_SCHEMA_VERSION,
      sourceCallSeq: 999,
      targetRevision: 0,
      operationId: 'agent-ann-wrong',
      sessionId: 'ptc-session',
      at: '2026-11-10T00:01:00.000Z',
      change: { op: 'annotation-layer-style', symbol: null },
    },
  }))
  assert.equal(wrongAnn.revision, 0)
  assert.deepEqual(wrongAnn.diagnostics, [{ seq: 1, code: 'call-pairing' }])

  const cmpBefore = observationRecord('obs-cmp-before', 'ptc:cmp-before', 3, 1, beforeSelection)
  const cmpAfter = observationRecord('obs-cmp-after', 'ptc:cmp-after', 7, 2, afterSelection)
  const cmpVerdict = compareObservationEvidence({
    before: cmpBefore,
    after: cmpAfter,
    beforeCallId: cmpBefore.callId,
    afterCallId: cmpAfter.callId,
  })
  assert.equal(cmpVerdict.status, 'ok')
  let wrongCompare = replay([
    ptcStart(1, 'ptc:cmp-set-1', 'map_set_basemap'),
    ptcEnd(2, 'ptc:cmp-set-1', 'map_set_basemap', { meta: buildMapChangeMeta(1, 0, { op: 'set-basemap', selection: beforeSelection }) }),
    ptcStart(3, 'ptc:cmp-before', 'map_observe'),
    ptcEnd(4, 'ptc:cmp-before', 'map_observe', { meta: buildMapObservationMeta(cmpBefore) }),
    ptcStart(5, 'ptc:cmp-set-2', 'map_set_basemap'),
    ptcEnd(6, 'ptc:cmp-set-2', 'map_set_basemap', { meta: buildMapChangeMeta(5, 1, { op: 'set-basemap', selection: afterSelection }) }),
    ptcStart(7, 'ptc:cmp-after', 'map_observe'),
    ptcEnd(8, 'ptc:cmp-after', 'map_observe', { meta: buildMapObservationMeta(cmpAfter) }),
    ptcStart(9, 'ptc:seq-cmp', 'map_compare_views'),
  ])
  wrongCompare = mapContainerProjectionDefinition.apply(wrongCompare, ptcEnd(10, 'ptc:seq-cmp', 'map_compare_views', {
    meta: buildVisualComparisonMeta({
      comparisonId: 'vcompare-0123456789abcdef01234567',
      callId: 'ptc:seq-cmp',
      callSeq: 999,
      beforeObservationId: cmpBefore.observationId,
      afterObservationId: cmpAfter.observationId,
      beforeAttachmentSha256: cmpBefore.attachment.sha256,
      afterAttachmentSha256: cmpAfter.attachment.sha256,
      beforeRelease: {
        role: 'before',
        sourceId: 'esri-wayback',
        releaseId: '10',
        publishedAt: '2014-02-20T00:00:00.000Z',
        acquiredAt: null,
        acquisitionScope: 'unknown',
        overlayCount: 0,
        overlayVisible: false,
      },
      afterRelease: {
        role: 'after',
        sourceId: 'esri-wayback',
        releaseId: '32246',
        publishedAt: '2026-01-26T00:00:00.000Z',
        acquiredAt: null,
        acquisitionScope: 'unknown',
        overlayCount: 0,
        overlayVisible: false,
      },
      comparability: cmpVerdict.comparability,
      limitations: cmpVerdict.limitations,
      sourceKind: 'map-observation',
      sourceVersion: 3,
      composition,
      focus: null,
      createdAt: '2026-11-10T00:00:00.000Z',
    }),
  }))
  assert.equal(wrongCompare.comparisons.length, 0)
  assert.deepEqual(wrongCompare.diagnostics, [{ seq: 10, code: 'comparison-pairing' }])

  const obs = observationRecord('obs-bad', 'ptc:obs', 1, 0)
  let withObs = mapContainerProjectionDefinition.apply(state0, ptcStart(1, 'ptc:obs', 'map_observe'))
  withObs = mapContainerProjectionDefinition.apply(withObs, ptcEnd(2, 'ptc:obs', 'map_observe', { meta: buildMapObservationMeta(obs) }))

  let wrongMarkup = mapContainerProjectionDefinition.apply(withObs, ptcStart(3, 'ptc:seq-markup', 'map_markup'))
  wrongMarkup = mapContainerProjectionDefinition.apply(wrongMarkup, ptcEnd(4, 'ptc:seq-markup', 'map_markup', {
    meta: buildVisualProposalMeta({
      observationId: obs.observationId,
      callId: 'ptc:seq-markup',
      sourceCallSeq: 999,
      targetRevision: 0,
      purpose: 'target',
      modelProvider: 'fixture',
      modelName: 'vision-model',
      proposals: [],
      limitations: [],
    }),
  }))
  assert.equal(wrongMarkup.revision, 0)
  assert.deepEqual(wrongMarkup.diagnostics, [{ seq: 4, code: 'visual-proposal-pairing' }])

  let wrongMarkChanges = mapContainerProjectionDefinition.apply(withObs, ptcStart(3, 'ptc:seq-changes', 'map_mark_changes'))
  wrongMarkChanges = mapContainerProjectionDefinition.apply(wrongMarkChanges, ptcEnd(4, 'ptc:seq-changes', 'map_mark_changes', {
    meta: buildVisualChangeMeta({
      comparisonId: 'vcompare-0123456789abcdef01234567',
      callId: 'ptc:seq-changes',
      sourceCallSeq: 999,
      targetRevision: 0,
      modelProvider: 'fixture',
      modelName: 'vision-model',
      changes: [],
      limitations: [],
    }),
  }))
  assert.equal(wrongMarkChanges.revision, 0)
  assert.deepEqual(wrongMarkChanges.diagnostics, [{ seq: 4, code: 'comparison-pairing' }])

  let wrongUse = mapContainerProjectionDefinition.apply(withObs, turnStart(0, 1, 1_000))
  wrongUse = mapContainerProjectionDefinition.apply(wrongUse, ptcStart(3, 'ptc:seq-use', 'map_use', { action: 'finish' }, 1_200))
  wrongUse = mapContainerProjectionDefinition.apply(wrongUse, ptcEnd(4, 'ptc:seq-use', 'map_use', {
    meta: {
      kind: 'map-use',
      schemaVersion: 1,
      record: {
        callId: 'ptc:seq-use',
        sourceCallSeq: 999,
        turnStartSeq: 0,
        controlEpoch: 0,
        observationId: '',
        targetRevision: 0,
        expiresAtMs: 30_000,
        action: 'finish',
        viewId: '',
        view: null,
        hits: [],
      },
    },
  }, 1_300))
  assert.equal(wrongUse.interaction.stopped, null)
  assert.equal(wrongUse.interaction.request, null)

  // Native tool/result without sourceEventSeqs still fails strict citation check on map_edit_annotation and map_compare_views.
  let nativeAnn = mapContainerProjectionDefinition.apply(state0, { type: 'tool/call', seq: 0, time: 1_000, data: { turn: 1, step: 1, callId: 'nat:ann', name: 'map_edit_annotation', arguments: '{}' } })
  nativeAnn = mapContainerProjectionDefinition.apply(nativeAnn, {
    type: 'tool/result',
    seq: 1,
    time: 1_001,
    data: {
      turn: 1,
      step: 1,
      message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'nat:ann', content: [{ type: 'text', text: 'ok' }] }], source: { kind: 'tool', callId: 'nat:ann' } },
      meta: {
        kind: AGENT_ANNOTATION_META_KIND,
        schemaVersion: AGENT_ANNOTATION_SCHEMA_VERSION,
        sourceCallSeq: 0,
        targetRevision: 0,
        operationId: 'agent-ann-nocite',
        sessionId: 's',
        at: '2026-11-10T00:01:00.000Z',
        change: { op: 'annotation-layer-style', symbol: null },
      },
    },
  })
  assert.deepEqual(nativeAnn.diagnostics, [{ seq: 1, code: 'call-pairing' }])

  let nativeCompare = mapContainerProjectionDefinition.apply(state0, { type: 'tool/call', seq: 0, time: 1_000, data: { turn: 1, step: 1, callId: 'nat:cmp', name: 'map_compare_views', arguments: '{}' } })
  nativeCompare = mapContainerProjectionDefinition.apply(nativeCompare, {
    type: 'tool/result',
    seq: 1,
    time: 1_001,
    data: {
      turn: 1,
      step: 1,
      message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'nat:cmp', content: [{ type: 'text', text: 'ok' }] }], source: { kind: 'tool', callId: 'nat:cmp' } },
      meta: {},
    },
  })
  assert.deepEqual(nativeCompare.diagnostics, [{ seq: 1, code: 'comparison-pairing' }])
})

test('PTC events survive real Session log append and SessionStore replay', async () => {
  const rig = await mapRig()
  try {
    const session = await rig.session('ptc-replay')
    session.append('turn/start', { turn: 1 })
    const start = session.append('tool/ptc-dispatch-start', {
      rootCallId: 'root-1',
      parentCallId: 'root-1',
      subCallId: 'root-1:ptc:1',
      name: 'map_add_layer',
      arguments: { path: 'a.geojson' },
    })
    assert.deepEqual(rig.state(session).pendingCalls, [{
      callId: 'root-1:ptc:1',
      callSeq: start.seq,
      name: 'map_add_layer',
    }])
    const meta = buildMapChangeMeta(start.seq, 0, { op: 'add-layer', layer: layerPayload('a', pointCollection(), start.seq) })
    session.append('tool/ptc-dispatch', {
      rootCallId: 'root-1',
      parentCallId: 'root-1',
      subCallId: 'root-1:ptc:1',
      name: 'map_add_layer',
      arguments: { path: 'a.geojson' },
      isError: false,
      content: [{ type: 'text', text: 'ok' }],
      meta,
    })
    const liveState = rig.state(session)
    assert.equal(liveState.revision, 1)
    assert.equal(liveState.layers.length, 1)
    assert.equal(liveState.layers[0].id, 'a')

    // Replay from raw events through projection fold matches live state.
    const replayed = replay(session.snapshotEvents())
    assert.deepEqual(replayed, liveState)
  } finally {
    await rig.dispose()
  }
})
