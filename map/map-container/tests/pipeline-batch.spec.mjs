/**
 * Unit tests for `spatial_pipeline` (`spatial-pipeline-batch` v1) folding in
 * `@map-harness/map-container`: multi-step sequential revision advancement,
 * agent-annotation / visual-proposal / visual-change dispatch, JSONL replay
 * equivalence with sequential calls, atomic rollback & malformed meta refusal,
 * and tool-card entries for `tool_search`, `tool_activate`, `spatial_pipeline`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  AGENT_ANNOTATION_META_KIND,
  AGENT_ANNOTATION_SCHEMA_VERSION,
} from '../src/agent-annotation.ts'
import {
  SPATIAL_PIPELINE_BATCH_META_KIND,
  SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
  SPATIAL_PIPELINE_TOOL_NAME,
  buildMapChangeMeta,
  decodeSpatialPipelineBatchMeta,
  initialMapProjectionState,
} from '../src/protocol.ts'
import { mapContainerProjectionDefinition } from '../src/projection.ts'
import { buildVisualProposalMeta, VISUAL_PROPOSAL_META_KIND } from '../src/visual-proposal-protocol.ts'
import { buildVisualChangeMeta, buildVisualComparisonMeta, compareObservationEvidence } from '../src/comparison-protocol.ts'
import { buildMapObservationMeta, observationCompositionOf } from '../src/observation-protocol.ts'
import { waybackDescriptor } from '../src/wayback.ts'
import { parseBasemapSelection } from '../../layers/src/basemap.ts'
import { TOOL_CARD_DICTIONARY, TOOL_RUNTIME_CARD_ENTRIES, cardTitleOf, cardLinesOf, toolCardEntryOf } from '../src/tool-cards/index.ts'
import { toolCardModelOf } from '../src/client/tool-card-model.ts'
import { layerPayload, mapRig, pointCollection } from './map-rig.mjs'

const sha = value => createHash('sha256').update(value).digest('hex')

function batchMeta(outerCallSeq, steps, overrides = {}) {
  const succeededMutations = steps.filter(s => s.status === 'succeeded' && s.capability === 'map-mutation').length
  const initialRevision = overrides.initialRevision ?? 0
  return {
    kind: SPATIAL_PIPELINE_BATCH_META_KIND,
    schemaVersion: SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
    ...(outerCallSeq === undefined ? {} : { outerCallSeq }),
    atomicity: overrides.atomicity ?? 'atomic',
    ok: overrides.ok ?? true,
    rolledBack: overrides.rolledBack ?? false,
    initialRevision,
    finalRevision: overrides.finalRevision ?? (overrides.rolledBack ? initialRevision : initialRevision + succeededMutations),
    steps,
  }
}

test('multi-step spatial-pipeline-batch v1 folds sequentially, advances revision, and records operation summaries', async () => {
  const rig = await mapRig()
  try {
    const session = await rig.session('batch-multi')
    const call = rig.call(session, 'pipe-1', SPATIAL_PIPELINE_TOOL_NAME, {
      steps: [
        { id: 's1', tool: 'geo_buffer', args: {} },
        { id: 's2', tool: 'map_add_layer', args: { layer_id: 'parks' } },
        { id: 's3', tool: 'layer_set_style', args: { layer_id: 'parks' } },
        { id: 's4', tool: 'map_set_view', args: { center: [120.15, 30.28], zoom: 12 } },
        { id: 's5', tool: 'map_set_mode', args: { mode: 'scene' } },
      ],
    })
    assert.deepEqual(rig.state(session).pendingCalls, [
      { callId: 'pipe-1', callSeq: call.seq, name: SPATIAL_PIPELINE_TOOL_NAME },
    ])

    const addMeta = buildMapChangeMeta(
      call.seq,
      0,
      { op: 'add-layer', layer: layerPayload('parks', pointCollection(), call.seq) },
      { operationId: 'op-pipe-1', writerId: 'agent' },
    )
    const styleMeta = buildMapChangeMeta(
      call.seq,
      1,
      {
        op: 'set-symbol-style',
        entries: [{ layerId: 'parks', symbol: null }],
      },
      { operationId: 'op-pipe-2', writerId: 'agent' },
    )
    const viewMeta = buildMapChangeMeta(
      call.seq,
      2,
      { op: 'set-view', view: { center: [120.15, 30.28], zoom: 12, wkid: 4326 } },
      { operationId: 'op-pipe-3', writerId: 'agent' },
    )
    const modeMeta = buildMapChangeMeta(
      call.seq,
      3,
      { op: 'set-mode', mode: 'scene' },
      { operationId: 'op-pipe-4', writerId: 'agent' },
    )

    rig.result(session, call, {
      meta: batchMeta(call.seq, [
        { id: 's1', tool: 'geo_buffer', capability: 'publish', wave: 0, status: 'succeeded', durationMs: 4, meta: { kind: 'analysis-result' } },
        { id: 's2', tool: 'map_add_layer', capability: 'map-mutation', wave: 1, status: 'succeeded', durationMs: 2, meta: addMeta },
        { id: 's3', tool: 'layer_set_style', capability: 'map-mutation', wave: 2, status: 'succeeded', durationMs: 1, meta: styleMeta },
        { id: 's4', tool: 'map_set_view', capability: 'map-mutation', wave: 3, status: 'succeeded', durationMs: 1, meta: viewMeta },
        { id: 's5', tool: 'map_set_mode', capability: 'map-mutation', wave: 4, status: 'succeeded', durationMs: 1, meta: modeMeta },
      ]),
    })

    const state = rig.state(session)
    assert.deepEqual(state.pendingCalls, [])
    assert.deepEqual(state.diagnostics, [])
    assert.equal(state.revision, 4)
    assert.equal(state.lastCallId, 'pipe-1')
    assert.equal(state.layers.length, 1)
    assert.equal(state.layers[0].id, 'parks')
    assert.equal(state.layers[0].sourceCallSeq, call.seq)
    assert.deepEqual(state.view, { center: [120.15, 30.28], zoom: 12, wkid: 4326 })
    assert.equal(state.mode, 'scene')
    assert.equal(state.operations.length, 4)
    assert.deepEqual(state.operations.map(op => op.revision), [1, 2, 3, 4])
    assert.deepEqual(state.operations.map(op => op.index), [1, 2, 3, 4])
    assert.deepEqual(state.operations.map(op => op.operationId), ['op-pipe-1', 'op-pipe-2', 'op-pipe-3', 'op-pipe-4'])
  } finally {
    await rig.dispose()
  }
})

test('spatial-pipeline-batch dispatches map_markup, map_edit_annotation, and map_mark_changes steps', async () => {
  const rig = await mapRig()
  try {
    const session = await rig.session('batch-visual')
    const attachment = (id) => ({
      attachmentId: `att-${id}`,
      mediaType: 'image/png',
      bytes: 120,
      width: 800,
      height: 600,
      sha256: sha(id),
    })
    const release = (releaseId, publishedAt) => {
      const descriptor = waybackDescriptor({
        releaseId,
        itemId: releaseId.padEnd(32, '0'),
        title: `World Imagery (Wayback ${publishedAt.slice(0, 10)})`,
        publishedAt,
        layerIdentifier: `WB_${releaseId}_R01`,
        acquiredAt: null,
      })
      const parsed = parseBasemapSelection({ schemaVersion: 1, basemap: descriptor, labels: null })
      assert.equal(parsed.ok, true)
      return parsed.value
    }
    const beforeSel = release('10', '2014-02-20T00:00:00.000Z')
    const afterSel = release('32246', '2026-01-26T00:00:00.000Z')
    const composition = observationCompositionOf([])
    const obsRecord = (id, callId, seq, rev, sel) => ({
      observationId: id,
      callId,
      requestSeq: seq,
      mapRevision: rev,
      viewId: 'view-1',
      generation: 1,
      cameraEpoch: 0,
      gestureEpoch: 0,
      attachment: attachment(id),
      capturedAt: '2026-11-10T00:00:00.000Z',
      imageSize: { width: 800, height: 600 },
      mapContentRect: { x: 0, y: 0, width: 800, height: 600 },
      cssViewSize: { width: 800, height: 600 },
      camera: {
        center: [116.4, 39.9], extent: [116.3, 39.8, 116.5, 40.0], wkid: 4326,
        scale: 50000, zoom: 12, rotation: 0, mode: 'map', padding: [0, 0, 0, 0],
      },
      georeference: {
        kind: 'affine-2d', coefficients: [0.0001, 0, 116.3, 0, -0.0001, 40.0],
        wkid: 4326, maxResidualCssPx: 0,
      },
      sources: [{
        id: sel.basemap.id,
        kind: 'basemap',
        version: sel.basemap.release.version,
        attribution: sel.basemap.attribution,
        policy: 'approved',
      }],
      basemap: sel,
      includedOverlays: ['attribution'],
      limitations: [],
      composition,
    })

    // Seed two observations (each matching the active basemap) and one comparison so map_markup + map_mark_changes pair validly.
    const bm1 = rig.call(session, 'bm-1', 'map_set_basemap', {})
    rig.result(session, bm1, { meta: buildMapChangeMeta(bm1.seq, 0, { op: 'set-basemap', selection: beforeSel }) })
    const obs1Call = rig.call(session, 'obs-1', 'map_observe', {})
    rig.result(session, obs1Call, {
      meta: buildMapObservationMeta(obsRecord('obs-before', 'obs-1', obs1Call.seq, 1, beforeSel)),
    })
    const bm2 = rig.call(session, 'bm-2', 'map_set_basemap', {})
    rig.result(session, bm2, { meta: buildMapChangeMeta(bm2.seq, 1, { op: 'set-basemap', selection: afterSel }) })
    const obs2Call = rig.call(session, 'obs-2', 'map_observe', {})
    rig.result(session, obs2Call, {
      meta: buildMapObservationMeta(obsRecord('obs-after', 'obs-2', obs2Call.seq, 2, afterSel)),
    })
    const cmpCall = rig.call(session, 'cmp-1', 'map_compare_views', {})
    const beforeObs = rig.state(session).observationHistory[0]
    const afterObs = rig.state(session).observationHistory[1]
    assert.ok(beforeObs && afterObs, `observations failed to fold: ${JSON.stringify(rig.state(session).diagnostics)}`)
    const verdict = compareObservationEvidence({ before: beforeObs, after: afterObs, beforeCallId: 'obs-1', afterCallId: 'obs-2' })
    assert.equal(verdict.status, 'ok')
    const comparisonId = 'vcompare-0123456789abcdef01234567'
    rig.result(session, cmpCall, {
      meta: buildVisualComparisonMeta({
        comparisonId,
        callId: 'cmp-1',
        callSeq: cmpCall.seq,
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
      }),
    })

    const pipeCall = rig.call(session, 'pipe-vis', SPATIAL_PIPELINE_TOOL_NAME, { steps: [] })
    const proposalId = 'vprop-0123456789abcdef01234567'
    const changeId = 'vchange-0123456789abcdef01234567'
    const markupMeta = buildVisualProposalMeta({
      observationId: 'obs-after',
      callId: 'pipe-vis',
      sourceCallSeq: pipeCall.seq,
      targetRevision: 2,
      purpose: 'target',
      modelProvider: 'fixture',
      modelName: 'vision',
      proposals: [{
        proposalId,
        observationId: 'obs-after',
        observationAttachmentSha256: afterObs.attachment.sha256,
        observationAttachment: afterObs.attachment,
        sourceCallId: 'pipe-vis',
        sourceCallSeq: pipeCall.seq,
        mapRevision: 2,
        modelProvider: 'fixture',
        modelName: 'vision',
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
      }],
    })
    assert.equal(markupMeta.kind, VISUAL_PROPOSAL_META_KIND)

    const changeMeta = buildVisualChangeMeta({
      comparisonId,
      callId: 'pipe-vis',
      sourceCallSeq: pipeCall.seq,
      targetRevision: 3,
      modelProvider: 'fixture',
      modelName: 'vision',
      limitations: [],
      changes: [{
        changeId,
        comparisonId,
        beforeObservationId: 'obs-before',
        afterObservationId: 'obs-after',
        beforeAttachmentSha256: beforeObs.attachment.sha256,
        afterAttachmentSha256: afterObs.attachment.sha256,
        observationAttachment: afterObs.attachment,
        sourceCallId: 'pipe-vis',
        sourceCallSeq: pipeCall.seq,
        mapRevision: 3,
        modelProvider: 'fixture',
        modelName: 'vision',
        kind: 'appeared',
        category: 'building',
        note: 'new wing',
        confidence: 'likely',
        pixelGeometry: { type: 'point', point: [20, 30] },
        geometry: { type: 'Point', coordinates: [116.41, 39.91] },
        status: 'proposed',
        createdAt: '2026-11-10T00:00:00.000Z',
        reviewedAt: null,
        humanEdited: false,
        acceptedFeatureId: null,
      }],
    })

    const annotationMeta = {
      kind: AGENT_ANNOTATION_META_KIND,
      schemaVersion: AGENT_ANNOTATION_SCHEMA_VERSION,
      sourceCallSeq: pipeCall.seq,
      targetRevision: 4,
      operationId: 'op-apply-prop',
      sessionId: session.id,
      at: '2026-11-10T00:01:00Z',
      featureId: 'ann-0123456789abcdef01234567',
      change: { op: 'visual-proposal-apply', proposalId },
    }

    rig.result(session, pipeCall, {
      meta: batchMeta(pipeCall.seq, [
        { id: 'mk', tool: 'map_markup', capability: 'map-mutation', wave: 0, status: 'succeeded', durationMs: 1, meta: markupMeta },
        { id: 'mc', tool: 'map_mark_changes', capability: 'map-mutation', wave: 1, status: 'succeeded', durationMs: 1, meta: changeMeta },
        { id: 'ed', tool: 'map_edit_annotation', capability: 'map-mutation', wave: 2, status: 'succeeded', durationMs: 1, meta: annotationMeta },
      ], { initialRevision: 2 }),
    })

    const settled = rig.state(session)
    assert.deepEqual(settled.diagnostics, [])
    assert.equal(settled.revision, 5)
    assert.equal(settled.visualProposals[0].status, 'agent-applied')
    assert.equal(settled.visualChanges.length, 1)
    assert.ok(settled.layers.some(layer => layer.role === 'user-annotation'))
  } finally {
    await rig.dispose()
  }
})

test('JSONL replay equivalence: cold replay matches live batch fold and matches sequential calls', async () => {
  const batchRig = await mapRig()
  const seqRig = await mapRig()
  try {
    const batchSession = await batchRig.session('jsonl-batch')
    const pipeCall = batchRig.call(batchSession, 'pipe-eq', SPATIAL_PIPELINE_TOOL_NAME, { steps: [] })
    const layer = layerPayload('roads', pointCollection(), pipeCall.seq)
    batchRig.result(batchSession, pipeCall, {
      meta: batchMeta(pipeCall.seq, [
        {
          id: 'add',
          tool: 'map_add_layer',
          capability: 'map-mutation',
          wave: 0,
          status: 'succeeded',
          durationMs: 2,
          meta: buildMapChangeMeta(pipeCall.seq, 0, { op: 'add-layer', layer }, { operationId: 'op-1' }),
        },
        {
          id: 'view',
          tool: 'map_set_view',
          capability: 'map-mutation',
          wave: 1,
          status: 'succeeded',
          durationMs: 1,
          meta: buildMapChangeMeta(pipeCall.seq, 1, { op: 'set-view', view: { center: [116.4, 39.9], zoom: 11, wkid: 4326 } }, { operationId: 'op-2' }),
        },
        {
          id: 'mode',
          tool: 'map_set_mode',
          capability: 'map-mutation',
          wave: 2,
          status: 'succeeded',
          durationMs: 1,
          meta: buildMapChangeMeta(pipeCall.seq, 2, { op: 'set-mode', mode: 'scene' }, { operationId: 'op-3' }),
        },
      ]),
    })

    // Cold JSONL replay of the batch session produces byte-identical projection state.
    const serializedLog = batchSession.snapshotEvents().map(event => JSON.parse(JSON.stringify(event)))
    const replayed = batchRig.ctx.sessionProjections.restore(
      {},
      serializedLog,
      0,
      batchSession.header,
      batchSession.inheritedEventCount,
    )
    assert.deepEqual(replayed.snapshot.values.mapContainer, batchRig.view(batchSession))
    assert.deepEqual(replayed.checkpoint.mapContainer.val, batchRig.state(batchSession))

    // Sequential calls produce equivalent layers, view, mode, revision, and operation summaries.
    const seqSession = await seqRig.session('jsonl-seq')
    const c1 = seqRig.call(seqSession, 's-1', 'map_add_layer', {})
    seqRig.result(seqSession, c1, {
      meta: buildMapChangeMeta(c1.seq, 0, { op: 'add-layer', layer: layerPayload('roads', pointCollection(), c1.seq) }, { operationId: 'op-1' }),
    })
    const c2 = seqRig.call(seqSession, 's-2', 'map_set_view', {})
    seqRig.result(seqSession, c2, {
      meta: buildMapChangeMeta(c2.seq, 1, { op: 'set-view', view: { center: [116.4, 39.9], zoom: 11, wkid: 4326 } }, { operationId: 'op-2' }),
    })
    const c3 = seqRig.call(seqSession, 's-3', 'map_set_mode', {})
    seqRig.result(seqSession, c3, {
      meta: buildMapChangeMeta(c3.seq, 2, { op: 'set-mode', mode: 'scene' }, { operationId: 'op-3' }),
    })

    const batchView = batchRig.view(batchSession)
    const seqView = seqRig.view(seqSession)
    assert.equal(batchView.revision, seqView.revision)
    assert.deepEqual(batchView.view, seqView.view)
    assert.equal(batchView.mode, seqView.mode)
    assert.deepEqual(batchView.layers.map(({ id, name, data }) => ({ id, name, data })), seqView.layers.map(({ id, name, data }) => ({ id, name, data })))
    assert.deepEqual(batchView.operations.map(op => op.summary), seqView.operations.map(op => op.summary))
  } finally {
    await batchRig.dispose()
    await seqRig.dispose()
  }
})

test('atomic rollback, error results, and invalid batch meta make no map changes', async () => {
  const rig = await mapRig()
  try {
    const session = await rig.session('batch-reject')

    // 1. Atomic rollback: ok=false, rolledBack=true -> pending cleared, revision stays 0, no diagnostic.
    const cRollback = rig.call(session, 'pipe-rb', SPATIAL_PIPELINE_TOOL_NAME, {})
    const addMeta = buildMapChangeMeta(cRollback.seq, 0, { op: 'add-layer', layer: layerPayload('ghost', pointCollection(), cRollback.seq) })
    rig.result(session, cRollback, {
      meta: batchMeta(cRollback.seq, [
        { id: 's1', tool: 'map_add_layer', capability: 'map-mutation', wave: 0, status: 'succeeded', durationMs: 1, meta: addMeta },
        { id: 's2', tool: 'map_remove_layer', capability: 'map-mutation', wave: 1, status: 'failed', durationMs: 1, error: 'LAYER_NOT_FOUND' },
      ], { ok: false, rolledBack: true }),
    })
    assert.equal(rig.state(session).revision, 0)
    assert.equal(rig.state(session).layers.length, 0)
    assert.deepEqual(rig.state(session).pendingCalls, [])
    assert.deepEqual(rig.state(session).diagnostics, [])

    // 2. isError=true -> pending cleared, revision stays 0, failed-result diagnostic.
    const cErr = rig.call(session, 'pipe-err', SPATIAL_PIPELINE_TOOL_NAME, {})
    rig.result(session, cErr, {
      isError: true,
      meta: batchMeta(cErr.seq, []),
    })
    assert.equal(rig.state(session).revision, 0)
    assert.deepEqual(rig.state(session).pendingCalls, [])
    assert.deepEqual(rig.state(session).diagnostics.at(-1), { seq: cErr.seq + 1, code: 'failed-result' })

    // 3. Unknown schemaVersion -> unknown-schema-version diagnostic, no changes.
    const cFuture = rig.call(session, 'pipe-v99', SPATIAL_PIPELINE_TOOL_NAME, {})
    rig.result(session, cFuture, {
      meta: { ...batchMeta(cFuture.seq, []), schemaVersion: 99 },
    })
    assert.equal(rig.state(session).revision, 0)
    assert.deepEqual(rig.state(session).diagnostics.at(-1)?.code, 'unknown-schema-version')

    // 4. Malformed meta -> invalid-meta diagnostic, no changes.
    const cBad = rig.call(session, 'pipe-bad', SPATIAL_PIPELINE_TOOL_NAME, {})
    rig.result(session, cBad, {
      meta: { kind: SPATIAL_PIPELINE_BATCH_META_KIND, schemaVersion: 1, steps: 'not-an-array' },
    })
    assert.equal(rig.state(session).revision, 0)
    assert.deepEqual(rig.state(session).diagnostics.at(-1)?.code, 'invalid-meta')

    // 5. Mismatched outerCallSeq -> call-pairing diagnostic, no changes.
    const cPair = rig.call(session, 'pipe-pair', SPATIAL_PIPELINE_TOOL_NAME, {})
    rig.result(session, cPair, {
      meta: batchMeta(cPair.seq + 999, []),
    })
    assert.equal(rig.state(session).revision, 0)
    assert.deepEqual(rig.state(session).diagnostics.at(-1)?.code, 'call-pairing')

    assert.equal(decodeSpatialPipelineBatchMeta('not-an-object').code, 'invalid-meta')
    assert.equal(decodeSpatialPipelineBatchMeta({ kind: 'other', schemaVersion: 1 }).code, 'unknown-kind')
  } finally {
    await rig.dispose()
  }
})

test('tool-cards registers runtime meta-tool entries without altering TOOL_CARD_DICTIONARY keys', () => {
  const runtimeKeys = ['tool_search', 'tool_activate', 'spatial_pipeline']
  assert.deepEqual(Object.keys(TOOL_RUNTIME_CARD_ENTRIES).sort(), [...runtimeKeys].sort())
  for (const key of runtimeKeys) {
    assert.equal(Object.hasOwn(TOOL_CARD_DICTIONARY, key), false, `${key} stays outside TOOL_CARD_DICTIONARY`)
    const entry = toolCardEntryOf(key)
    assert.ok(entry, `${key} resolves via toolCardEntryOf`)
    assert.match(entry.action, /\p{Script=Han}/u)
    assert.doesNotMatch(entry.action, /_/)
  }

  assert.equal(cardTitleOf(toolCardEntryOf('tool_search'), { query: '缓冲区' }), '检索空间工具 · 缓冲区')
  assert.equal(cardTitleOf(toolCardEntryOf('tool_activate'), { packs: ['geo-analysis', 'spatial-terrain'] }), '激活工具包 · geo-analysis、spatial-terrain')
  assert.equal(cardTitleOf(toolCardEntryOf('spatial_pipeline'), { steps: [{ id: 'a' }, { id: 'b' }], atomicity: 'atomic' }), '执行空间流水线 · 2 步')

  const ok = toolCardModelOf(toolCardEntryOf('spatial_pipeline'), {
    phase: 'result',
    argsRaw: JSON.stringify({ steps: [{ id: 'a' }, { id: 'b' }], atomicity: 'atomic' }),
    text: JSON.stringify({ succeededCount: 2, failedCount: 0, rolledBack: false, finalRevision: 3 }),
    isError: false,
    interrupted: false,
  })
  assert.equal(ok.state, 'ok')
  assert.deepEqual(cardLinesOf(toolCardEntryOf('spatial_pipeline').result, {
    succeededCount: 2, failedCount: 0, rolledBack: false, finalRevision: 3,
  }).map(l => `${l.label}:${l.text}`), ['成功步数:2 步', '失败步数:0 步', '已回滚:否', '最终版本:3'])

  // Sanity check initial state still uses expected schema.
  assert.equal(mapContainerProjectionDefinition.apply(initialMapProjectionState(), { type: 'step/end', seq: 0, time: 0, data: {} }).revision, 0)
})
