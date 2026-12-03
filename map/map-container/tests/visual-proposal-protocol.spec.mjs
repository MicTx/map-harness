/**
 * Visual-proposal protocol fixtures: bounded model input, versioned meta
 * refusal, and the invariant that no missing field becomes inferred evidence.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_ACTIVE_VISUAL_PROPOSALS,
  MAX_VISUAL_PROPOSAL_ITEMS,
  VISUAL_PROPOSAL_META_KIND,
  VISUAL_PROPOSAL_SCHEMA_VERSION,
  buildVisualProposalMeta,
  decodeVisualProposalMeta,
  parseVisualProposalItems,
} from '../src/visual-proposal-protocol.ts'
import {
  initialMapProjectionState,
  mapProjectionStateSchema,
  settleVisualProposalResult,
} from '../src/protocol.ts'
import { mapContainerProjectionDefinition } from '../src/projection.ts'

const item = (overrides = {}) => ({
  kind: 'target',
  category: 'building',
  note: 'visible roof',
  confidence: 'likely',
  pixelGeometry: { type: 'point', point: [10, 20] },
  ...overrides,
})

const attachment = {
  attachmentId: 'att-1', mediaType: 'image/png', bytes: 10, width: 800, height: 600, sha256: 'a'.repeat(64),
}

const proposal = {
  proposalId: 'vprop-0123456789abcdef01234567',
  observationId: 'obs-1',
  observationAttachmentSha256: 'a'.repeat(64),
  observationAttachment: attachment,
  sourceCallId: 'call-1',
  sourceCallSeq: 4,
  mapRevision: 0,
  modelProvider: 'fixture',
  modelName: 'vision-model',
  purpose: 'target',
  category: 'building',
  note: 'visible roof',
  confidence: 'likely',
  pixelGeometry: { type: 'point', point: [10, 20] },
  geometry: { type: 'Point', coordinates: [100.1, 40.6] },
  status: 'proposed',
  createdAt: '2026-11-09T00:00:00.000Z',
  reviewedAt: null,
  humanEdited: false,
  acceptedFeatureId: null,
}

const meta = buildVisualProposalMeta({
  observationId: 'obs-1',
  callId: 'call-1',
  sourceCallSeq: 4,
  targetRevision: 0,
  purpose: 'target',
  modelProvider: 'fixture',
  modelName: 'vision-model',
  proposals: [proposal],
})

test('parseVisualProposalItems admits an empty honest result and each bounded geometry, and rejects hostile fields', () => {
  assert.deepEqual(parseVisualProposalItems([]), [])

  const admitted = parseVisualProposalItems([
    item(),
    item({ kind: 'sketch', confidence: 'uncertain', pixelGeometry: { type: 'polyline', points: [[1, 2], [3, 4]] } }),
    item({ pixelGeometry: { type: 'polygon', points: [[1, 2], [3, 2], [3, 4], [1, 2]] } }),
    item({ pixelGeometry: { type: 'bbox', corners: [[1, 2], [3, 2], [3, 4], [1, 4]] } }),
  ])
  assert.equal(admitted?.length, 4)
  for (const forbidden of [
    new Array(MAX_VISUAL_PROPOSAL_ITEMS + 1).fill(item()),
    [item({ confidence: 0.95 })],
    [item({ category: 'x'.repeat(513) })],
    [item({ note: '猫'.repeat(200) })],
    [item({ pixelGeometry: { type: 'point', point: [Number.NaN, 2] } })],
    [item({ pixelGeometry: { type: 'polyline', points: [[1, 2]] } })],
    [item({ pixelGeometry: { type: 'polygon', points: [[1, 2], [3, 2], [3, 4]] } })],
    [item({ pixelGeometry: { type: 'bbox', corners: [[1, 2], [3, 2], [3, 4]] } })],
    [item({ modelProvider: 'spoofed', accepted: true })],
    [item({ pixelGeometry: { type: 'point', point: [10, 20], url: 'https://example.invalid' } })],
  ]) assert.equal(parseVisualProposalItems(forbidden), undefined)
})

test('meta round trips with evidence limits and refuses unknown versions without defaults', () => {
  assert.equal(meta.kind, VISUAL_PROPOSAL_META_KIND)
  assert.equal(meta.schemaVersion, VISUAL_PROPOSAL_SCHEMA_VERSION)
  assert.equal(meta.record.observationKind, 'map-observation')
  assert.equal(meta.record.limitations.length, 3)
  assert.deepEqual(decodeVisualProposalMeta(meta), { status: 'ok', meta })
  assert.deepEqual(decodeVisualProposalMeta({ ...meta, schemaVersion: 2 }), { status: 'refused', code: 'unknown-schema-version' })
  assert.deepEqual(decodeVisualProposalMeta({ ...meta, kind: 'other' }), { status: 'refused', code: 'unknown-kind' })
  assert.deepEqual(decodeVisualProposalMeta({ ...meta, record: { ...meta.record, proposals: [{ ...proposal, acceptedFeatureId: 'ann-0123456789abcdef01234567' }] } }), { status: 'refused', code: 'invalid-meta' })
  assert.deepEqual(decodeVisualProposalMeta({ proposalId: proposal.proposalId }), { status: 'refused', code: 'unknown-kind' })
})

test('model self-assessment never becomes a probability and text bytes are bounded', () => {
  const parsed = parseVisualProposalItems([item({ confidence: 'likely' })])
  assert.equal(parsed?.[0]?.confidence, 'likely')
  assert.equal(Object.hasOwn(parsed?.[0] ?? {}, 'probability'), false)
  assert.equal(parseVisualProposalItems([item({ category: 'é'.repeat(257) })]), undefined)
})

test('settleVisualProposalResult prunes oldest unpinned resolved history past 900 and wireSchema enforces .max', () => {
  const baseObs = {
    observationId: 'obs-1',
    callId: 'obs-call',
    requestSeq: 1,
    mapRevision: 0,
    viewId: 'v-1',
    generation: 1,
    cameraEpoch: 0,
    gestureEpoch: 0,
    attachment,
    capturedAt: '2026-11-09T00:00:00.000Z',
    imageSize: { width: 800, height: 600 },
    mapContentRect: { x: 0, y: 0, width: 800, height: 600 },
    cssViewSize: { width: 800, height: 600 },
    camera: null,
    georeference: { kind: 'none', reason: 'unreadable-camera' },
    sources: [{ id: 'esri-world-imagery', kind: 'basemap', version: null, attribution: 'Source: Esri', policy: 'fixed' }],
    includedOverlays: [],
    limitations: [],
  }
  const makeId = n => `vprop-${n.toString(16).padStart(24, '0')}`
  const resolvedHistory = Array.from({ length: MAX_ACTIVE_VISUAL_PROPOSALS * 3 }, (_, idx) => ({
    ...proposal,
    proposalId: makeId(idx),
    status: 'rejected',
    reviewedAt: '2026-11-09T00:01:00.000Z',
  }))
  const pinnedRecord = resolvedHistory[0]
  const activeRecord = { ...proposal, proposalId: makeId(9999), status: 'proposed', reviewedAt: null }
  const state = {
    ...initialMapProjectionState(),
    latestObservation: baseObs,
    visualProposals: [pinnedRecord, ...resolvedHistory.slice(1, 899), activeRecord],
    operations: [{
      index: 1,
      operationId: 'op-pin',
      undoOf: null,
      writerId: 'agent',
      callId: 'call-pin',
      resultSeq: 2,
      revision: 0,
      summary: 'visual-proposal-dismiss',
      inverse: null,
      annotationInverse: { layer: null, visualProposal: pinnedRecord },
      post: {},
    }],
  }
  const nextProposal = { ...proposal, proposalId: makeId(10000), sourceCallId: 'call-new', sourceCallSeq: 5 }
  const nextMeta = buildVisualProposalMeta({
    observationId: 'obs-1',
    callId: 'call-new',
    sourceCallSeq: 5,
    targetRevision: 0,
    purpose: 'target',
    modelProvider: 'fixture',
    modelName: 'vision-model',
    proposals: [nextProposal],
  })
  const settled = settleVisualProposalResult(state, {
    resultSeq: 6,
    pending: { callId: 'call-new', callSeq: 5, name: 'map_markup' },
    isError: false,
    meta: nextMeta,
    citedCallSeq: 5,
  })
  assert.equal(settled.revision, 1)
  assert.equal(settled.visualProposals.length, MAX_ACTIVE_VISUAL_PROPOSALS * 3)
  assert.ok(settled.visualProposals.some(entry => entry.proposalId === pinnedRecord.proposalId), 'undo-pinned proposal stays retained')
  assert.ok(settled.visualProposals.some(entry => entry.proposalId === activeRecord.proposalId), 'active proposal stays retained')
  assert.equal(settled.visualProposals.some(entry => entry.proposalId === resolvedHistory[1].proposalId), false, 'oldest unpinned resolved entry is pruned')
  assert.equal(mapProjectionStateSchema.safeParse(settled).success, true)

  const wire = mapContainerProjectionDefinition.wire.view(settled)
  assert.equal(mapContainerProjectionDefinition.wire.viewSchema.safeParse(wire).success, true)
  const over = { ...wire, visualProposals: [...wire.visualProposals, nextProposal] }
  assert.equal(mapContainerProjectionDefinition.wire.viewSchema.safeParse(over).success, false)
})

test('visual proposals support delegated v4 observations and refuse v4 meta paired with v3 observations', () => {
  const delegatedObs = {
    observationId: 'obs-v4',
    callId: 'obs-call',
    requestSeq: 1,
    mapRevision: 0,
    viewId: 'v-1',
    generation: 1,
    cameraEpoch: 0,
    gestureEpoch: 0,
    attachment,
    capturedAt: '2026-11-09T00:00:00.000Z',
    imageSize: { width: 800, height: 600 },
    mapContentRect: { x: 0, y: 0, width: 800, height: 600 },
    cssViewSize: { width: 800, height: 600 },
    camera: null,
    georeference: { kind: 'none', reason: 'unreadable-camera' },
    sources: [{ id: 'esri-world-imagery', kind: 'basemap', version: null, attribution: 'Source: Esri', policy: 'fixed' }],
    includedOverlays: [],
    limitations: [],
    visualAnalysis: { provider: 'vision-prov', model: 'vision-child', childSessionId: 'child-1' },
  }
  const v4Proposal = { ...proposal, observationId: 'obs-v4', modelProvider: 'vision-prov', modelName: 'vision-child' }
  const v4Meta = buildVisualProposalMeta({
    observationId: 'obs-v4',
    callId: 'call-1',
    sourceCallSeq: 4,
    targetRevision: 0,
    purpose: 'target',
    observationVersion: 4,
    modelProvider: 'vision-prov',
    modelName: 'vision-child',
    proposals: [v4Proposal],
  })
  assert.deepEqual(decodeVisualProposalMeta(v4Meta), { status: 'ok', meta: v4Meta })
  const settledOk = settleVisualProposalResult(
    { ...initialMapProjectionState(), latestObservation: delegatedObs },
    { resultSeq: 5, pending: { callId: 'call-1', callSeq: 4, name: 'map_markup' }, isError: false, meta: v4Meta, citedCallSeq: 4 },
  )
  assert.equal(settledOk.revision, 1)

  const v3Obs = { ...delegatedObs }
  delete v3Obs.visualAnalysis
  const settledRefused = settleVisualProposalResult(
    { ...initialMapProjectionState(), latestObservation: v3Obs },
    { resultSeq: 5, pending: { callId: 'call-1', callSeq: 4, name: 'map_markup' }, isError: false, meta: v4Meta, citedCallSeq: 4 },
  )
  assert.equal(settledRefused.revision, 0)
  assert.equal(settledRefused.diagnostics.at(-1)?.code, 'visual-proposal-pairing')
})
