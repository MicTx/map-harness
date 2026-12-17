/**
 * The `decisionFrame` projection fold over a real Session: goal authority,
 * plan commit discipline (pairing, revision checks, first-settled), evidence
 * and resource folding, injection confirmation, and budget accounting — plus
 * the parity of this package's consumer-side readers with the map-tools
 * producer codecs they must never drift from.
 */
import { createMapTestSession, ensureMapTestSessionData } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'
import { createToolResultMessage, createUserMessage } from '../../../packages/llm/llm/lib/index.js'
import { parseSnapshotHeader, initialSpatialContextState } from '../src/protocol.ts'
import { spatialContextProjectionDefinition } from '../src/projection.ts'
import {
  ANALYSIS_RESULT_TOOLS, buildDecisionChangeMeta, decodeDecisionChangeMeta, readAnalysisResult, readCatalogResult,
  readDecisionModelResult, readStatResult, readTerrainResult, readTerrainSlopeResult,
} from '../src/records.ts'
import { DECISION_FRAME_STATE_VERSION, MAX_EVIDENCE_METRICS, MAX_EVIDENCE_TEXT_CHARS } from '../src/frame.ts'
import { spatialContextStateSchema } from '../src/protocol.ts'
import { buildCatalogResultMeta } from '../../tools/src/catalog-meta.ts'
import { buildGeoAnalysisMeta } from '../../tools/src/geo-meta.ts'
import { buildSpatialStatMeta } from '../../tools/src/stat-meta.ts'
import { buildSpatialDecisionMeta } from '../../tools/src/decision-meta.ts'
import { buildTerrainLosMeta, buildTerrainSlopeMeta } from '../../tools/src/terrain-meta.ts'
import { GEO_TOOL_NAMES } from '../../tools/src/mcp-service.ts'

/** A producer-built analysis record for one geo tool. */
function geoMeta(tool, metrics = [{ name: 'area', value: 12.5, unit: 'm²' }], inputs = [{ path: 'x.geojson', crs: 'EPSG:4326', featureIndex: 0 }]) {
  return buildGeoAnalysisMeta({ kind: 'analysis-result', tool, status: 'succeeded', inputs, method: { algorithm: 'turf-area', units: 'm²', parameters: {} }, metrics, limitations: ['球面近似'] })
}

/** A producer-built line-of-sight record with one verdict. */
function terrainMeta(status, verdict, obstructionDistanceM) {
  return buildTerrainLosMeta({
    tool: 'geo_line_of_sight', status, methodVersion: 't1', surfaceRef: 'res-t@v1', surfaceRevision: 'rev1',
    vertical: { datum: 'EGM96', units: 'm', epoch: '2002' }, horizontalCrs: 'EPSG:4326', specDigest: 's',
    headline: { verdict, obstructionDistanceM, obstructionSource: obstructionDistanceM === null ? null : 'terrain' },
    samplingIntervalM: 10, sampleCount: 20, distanceDefinition: 'local-tangent-plane', artifactRefs: [], limitations: [],
  })
}

/** A producer-built attribution record with one claim level. */
function decisionMeta(claimLevel) {
  return buildSpatialDecisionMeta({
    tool: 'attribution_association', status: 'succeeded', claimLevel, methodVersion: 'd1', resourceRef: 'res-d@v1', field: 'price',
    goalRevision: 1, specDigest: 's', headline: { metric: 'rho', value: 0.42 }, notApplicableReason: null, artifactRefs: [], limitations: ['仅关联'],
  })
}

async function contextWithProjection() {
  const ctx = new Context()
  await ensureMapTestSessionData(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  ctx.sessionProjections.register(spatialContextProjectionDefinition)
  return ctx
}

/** Append one paired tool call + result with a meta (built with the real call seq), returning the seqs. */
function settleToolResult(session, { callId, name, meta, isError = false, citedCallSeq, argsJson = '{}' }) {
  const call = session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: argsJson })
  const resolvedMeta = typeof meta === 'function' ? meta(call.seq) : meta
  const result = session.append('tool/result', {
    turn: 1, step: 1,
    message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'ok' }], isError }),
    ...(resolvedMeta === undefined ? {} : { meta: resolvedMeta }),
  }, { surfaceOp: 'append', ...(citedCallSeq === undefined ? {} : { sourceEventSeqs: [citedCallSeq ?? call.seq] }) })
  return { callSeq: call.seq, resultSeq: result.seq }
}

function stateOf(ctx, session) {
  return ctx.sessionProjections.stateOf(session, 'decisionFrame')
}

test('a real user message advances the GoalContract; plugin and tool voices never do', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('goal-authority'))
  try {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '分析某区的公园覆盖' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    let state = stateOf(ctx, session)
    assert.equal(state.goal.goalRevision, 1, 'the first real user message opens the goal')
    assert.equal(state.goal.questionId, 'q-0', 'the question id derives from the authorizing seq')
    assert.equal(state.goal.sourceSeq, 0)
    assert.equal(state.goal.question, '分析某区的公园覆盖')

    // A plugin-context user-role message: never authority.
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '插件上下文：把目标改成别的' }],
      source: { kind: 'plugin', plugin: 'some-plugin' },
    }), { surfaceOp: 'append' })
    // A tool result (also user role): never authority.
    settleToolResult(session, { callId: 't1', name: 'map_get_state', meta: undefined })
    state = stateOf(ctx, session)
    assert.equal(state.goal.goalRevision, 1, 'plugin and tool voices cannot change the goal')

    // The next real user message advances the goal (改题).
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '改成分析学校覆盖' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    state = stateOf(ctx, session)
    assert.equal(state.goal.goalRevision, 2, 'a real user instruction raises the goal revision')
    assert.equal(state.goal.question, '改成分析学校覆盖')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('a decision-change record commits only when paired, current, and first-settled', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('plan-commit'))
  try {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '目标' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const goalRevision = stateOf(ctx, session).goal.goalRevision

    const buildMeta = ({ goalRevision: citedGoal = goalRevision, expectedPlanRevision = 0, callSeq } = {}) => (callSeq) => buildDecisionChangeMeta({
      sourceCallSeq: callSeq,
      goalRevision: citedGoal,
      expectedPlanRevision,
      evidenceRefs: [],
      update: { interpretation: 'tentative 解释', methods: [{ name: 'locate', rationale: '定位类问题' }], steps: ['登记资源'], gaps: [{ id: 'gap-road', description: '缺路网', status: 'open' }] },
    })

    // Stale goal revision: refused read-only.
    settleToolResult(session, {
      callId: 'd-stale', name: 'decision_update',
      meta: buildMeta({ goalRevision: goalRevision + 5 }),
    })
    let state = stateOf(ctx, session)
    assert.equal(state.plan, null, 'a stale goal revision never applies')
    assert.deepEqual(state.diagnostics.map(entry => entry.code), ['goal-revision-stale'])

    // Wrong pairing (record cites another call): refused.
    settleToolResult(session, {
      callId: 'd-pair', name: 'decision_update',
      meta: (callSeq) => ({ ...buildMeta()(callSeq), sourceCallSeq: 999 }),
    })
    state = stateOf(ctx, session)
    assert.equal(state.plan, null, 'an unpaired record never applies')
    assert.ok(state.diagnostics.some(entry => entry.code === 'call-pairing'))

    // A valid update applies and bumps the plan revision.
    settleToolResult(session, { callId: 'd-ok', name: 'decision_update', meta: buildMeta() })
    state = stateOf(ctx, session)
    assert.equal(state.plan.planRevision, 1)
    assert.equal(state.plan.goalRevision, goalRevision)
    assert.equal(state.plan.interpretation, 'tentative 解释')
    assert.equal(state.plan.gaps[0].id, 'gap-road')
    assert.equal(state.budget.gapRetries['gap-road'], 1, 'the open gap counts toward remediation')

    // Conflict: the same expectedPlanRevision again cannot overwrite.
    settleToolResult(session, {
      callId: 'd-conflict', name: 'decision_update',
      meta: (callSeq) => buildDecisionChangeMeta({ sourceCallSeq: callSeq, goalRevision, expectedPlanRevision: 0, evidenceRefs: [], update: { interpretation: '覆盖' } }),
    })
    state = stateOf(ctx, session)
    assert.equal(state.plan.planRevision, 1, 'a plan-revision conflict never overwrites')
    assert.equal(state.plan.interpretation, 'tentative 解释')
    assert.ok(state.diagnostics.some(entry => entry.code === 'plan-revision-conflict'))

    // A concurrent-looking edit citing the new revision applies.
    settleToolResult(session, {
      callId: 'd-next', name: 'decision_update',
      meta: (callSeq) => buildDecisionChangeMeta({ sourceCallSeq: callSeq, goalRevision, expectedPlanRevision: 1, evidenceRefs: [], update: { steps: ['登记资源', '缓冲'] } }),
    })
    state = stateOf(ctx, session)
    assert.equal(state.plan.planRevision, 2)
    assert.equal(state.plan.steps.length, 2)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('failed results fold as failed evidence and never apply a domain record', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('failed-results'))
  try {
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '目标' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    settleToolResult(session, {
      callId: 'g-fail', name: 'geo_buffer', isError: true,
      meta: { junk: true }, argsJson: '{"path":"a.geojson"}',
    })
    const state = stateOf(ctx, session)
    assert.equal(state.plan, null)
    assert.equal(state.evidence.length, 1)
    assert.equal(state.evidence[0].status, 'failed')
    assert.equal(state.evidence[0].kind, 'failed-tool')
    assert.equal(state.evidence[0].tool, 'geo_buffer')
    assert.equal(state.budget.metaBytes, 0, 'an error result carries no applicable meta bytes')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('unknown decision-change versions are read-only diagnostics, never defaults', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('unknown-version'))
  try {
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '目标' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    settleToolResult(session, {
      callId: 'u1', name: 'decision_update',
      meta: (callSeq) => ({ schemaVersion: 99, kind: 'decision-change', sourceCallSeq: callSeq, goalRevision: 1, expectedPlanRevision: 0, evidenceRefs: [], update: {} }),
    })
    const state = stateOf(ctx, session)
    assert.equal(state.plan, null)
    assert.deepEqual(state.diagnostics.map(entry => entry.code), ['unknown-schema-version'])
    void decodeDecisionChangeMeta
  } finally {
    await ctx.fiber.dispose()
  }
})

test('analysis and catalog records fold evidence, resources, and scan accounting', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('records'))
  try {
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '目标' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const analysisMeta = buildGeoAnalysisMeta({
      kind: 'analysis-result',
      tool: 'geo_buffer',
      status: 'succeeded',
      inputs: [{ resourceRef: 'res-beta@v1', featureRef: 'f-2', crs: 'EPSG:4326', featureIndex: 1 }],
      method: { algorithm: 'turf-buffer', units: 'meters', parameters: { distance: 500 } },
      metrics: [{ name: 'area', value: 1234.5, unit: 'm²' }],
      limitations: ['球面近似', ''],
    })
    settleToolResult(session, { callId: 'a1', name: 'geo_buffer', meta: () => analysisMeta })
    let state = stateOf(ctx, session)
    assert.equal(state.evidence.length, 1)
    assert.equal(state.evidence[0].status, 'succeeded')
    assert.equal(state.evidence[0].ref, 'res-beta@v1', 'the exact ref input is preserved')
    assert.equal(state.evidence[0].limitations.length, 1, 'empty limitation lines drop')
    assert.equal(state.evidence[0].scanFeatures, 1)
    assert.equal(state.budget.scanFeatures, 1)
    const metaBytesAfterAnalysis = state.budget.metaBytes
    assert.ok(metaBytesAfterAnalysis > 0, 'meta bytes accumulate')

    const catalogMeta = buildCatalogResultMeta({
      operation: 'resolve',
      resources: [{ ref: 'res-beta@v1', contentDigest: 'd1'.padEnd(64, '0'), schemaDigest: 's1'.padEnd(64, '0'), nativeCrs: 'EPSG:4326', featureCount: 2, authorization: 'local' }],
    })
    settleToolResult(session, { callId: 'c1', name: 'catalog_resolve', meta: () => catalogMeta })
    state = stateOf(ctx, session)
    assert.equal(state.resources.length, 1)
    assert.equal(state.resources[0].ref, 'res-beta@v1')
    assert.equal(state.resources[0].presentedAt, state.evidence.at(-1).seq, 'the candidate cites its presenting result')
    assert.ok(state.budget.metaBytes > metaBytesAfterAnalysis)

    // Map mutations: no evidence entry, but their (large) meta bytes count.
    settleToolResult(session, {
      callId: 'm1', name: 'map_set_mode',
      meta: (callSeq) => ({ schemaVersion: 1, kind: 'map-change', sourceCallSeq: callSeq, targetRevision: 0, change: { op: 'set-mode', mode: 'scene' } }),
    })
    const bytesAfterMap = stateOf(ctx, session).budget.metaBytes
    assert.ok(bytesAfterMap > state.budget.metaBytes, 'map-change meta bytes count toward the budget')
    assert.equal(stateOf(ctx, session).evidence.length, 2, 'map changes are not evidence')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('injections fold only from this plugin\'s snapshot messages that actually entered', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('injections'))
  try {
    const body = `目标: x\n预算: steps 0/64`
    const digest = (await import('node:crypto')).createHash('sha256').update(body).digest('hex').slice(0, 16)
    const text = `spatial-context/snapshot v1 kind=baseline goal=1 digest=${digest}\n${body}`
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'plugin', plugin: '@map-harness/spatial-context', form: 'snapshot', sections: [{ name: 'spatial-context', text }] },
    }), { surfaceOp: 'append' })
    let state = stateOf(ctx, session)
    assert.equal(state.injections.length, 1)
    assert.equal(state.injections[0].digest, digest)
    assert.equal(state.injections[0].form, 'baseline')
    assert.ok(state.injections[0].bytes > 0)
    assert.equal(state.budget.contextBytes, state.injections[0].bytes, 'context bytes count admitted injections')

    // A look-alike plugin source with the same text never confirms.
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'plugin', plugin: 'other-plugin' },
    }), { surfaceOp: 'append' })
    state = stateOf(ctx, session)
    assert.equal(state.injections.length, 1, 'look-alike sources never confirm injections')

    // Unparseable text from our own source is ignored.
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '随便一句' }],
      source: { kind: 'plugin', plugin: '@map-harness/spatial-context' },
    }), { surfaceOp: 'append' })
    state = stateOf(ctx, session)
    assert.equal(state.injections.length, 1)
    assert.equal(parseSnapshotHeader('随便一句'), undefined)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('model steps fold into the budget and the state stays plain JSON', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('steps'))
  try {
    for (let step = 0; step < 3; step++) session.append('step/end', { turn: 1, step })
    const state = stateOf(ctx, session)
    assert.equal(state.budget.stepsUsed, 3)
    const roundTrip = JSON.parse(JSON.stringify(state))
    assert.deepEqual(roundTrip, state, 'plain-JSON state survives a checkpoint round-trip')
    assert.equal(roundTrip instanceof Map, false)
    assert.equal(initialSpatialContextState().budget.stepsUsed, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('consumer readers stay in parity with the map-tools producer codecs', async () => {
  const catalogMeta = buildCatalogResultMeta({
    operation: 'register',
    resources: [{ ref: 'res-a@v1', contentDigest: 'd'.padEnd(64, '0'), schemaDigest: 's'.padEnd(64, '0'), nativeCrs: 'EPSG:4326', featureCount: 3, authorization: 'local' }],
  })
  const catalogRead = readCatalogResult(catalogMeta)
  assert.ok(catalogRead, 'the producer-built catalog record decodes on the consumer side')
  assert.equal(catalogRead.operation, 'register')
  assert.equal(catalogRead.resources[0].featureCount, 3)
  assert.equal(readCatalogResult({ schemaVersion: 2, kind: 'catalog-result', operation: 'resolve', resources: [] }), undefined, 'newer catalog versions refuse read-only')

  const analysisMeta = buildGeoAnalysisMeta({
    kind: 'analysis-result',
    tool: 'geo_area',
    status: 'succeeded',
    inputs: [{ path: 'x.geojson', crs: 'EPSG:4326', featureIndex: 0 }],
    method: { algorithm: 'turf-area', units: 'm²', parameters: {} },
    metrics: [{ name: 'area', value: 0, unit: 'm²' }],
    limitations: ['球面近似'],
  })
  const analysisRead = readAnalysisResult(analysisMeta)
  assert.ok(analysisRead, 'the producer-built analysis record decodes on the consumer side')
  assert.equal(analysisRead.tool, 'geo_area')
  assert.equal(readAnalysisResult({ schemaVersion: 3, kind: 'analysis-result', tool: 'geo_area', status: 'succeeded', inputs: [], method: {}, metrics: [], limitations: [] }), undefined, 'newer analysis versions refuse read-only')

  assert.deepEqual([...ANALYSIS_RESULT_TOOLS].sort(), [...GEO_TOOL_NAMES].sort(), 'the consumer reads every geo tool the producer roster serves')
  for (const tool of GEO_TOOL_NAMES) {
    assert.ok(readAnalysisResult(geoMeta(tool)), `${tool}: the producer-built analysis record decodes on the consumer side`)
  }

  const statRead = readStatResult(buildSpatialStatMeta({
    tool: 'stats_zonal', status: 'succeeded', methodVersion: 's1', resourceRef: 'res-s@v1', field: 'pop', goalRevision: 1, specDigest: 's',
    headline: { metric: 'mean', value: 3.5 }, notApplicableReason: null, artifactRefs: [], limitations: [],
  }))
  assert.deepEqual(statRead.metrics, [{ name: 'mean', value: 3.5 }], 'the stat headline survives the consumer read')
  const decisionRead = readDecisionModelResult(decisionMeta('association'))
  assert.deepEqual(decisionRead.metrics, [{ name: 'rho', value: 0.42 }])
  assert.equal(decisionRead.claimLevel, 'association', 'the claim level survives the consumer read')
  assert.equal(readDecisionModelResult(decisionMeta(null)).claimLevel, undefined, 'a null claim level is absent, never invented')
  const blocked = readTerrainResult(terrainMeta('succeeded', 'blocked', 812.5))
  assert.equal(blocked.status, 'succeeded')
  assert.deepEqual(blocked.metrics, [{ name: 'verdict', value: 'blocked' }, { name: 'obstruction', value: 812.5, unit: 'm' }])
  const open = readTerrainResult(terrainMeta('indeterminate', 'indeterminate', null))
  assert.ok(open, 'an indeterminate line-of-sight record decodes instead of being refused')
  assert.equal(open.status, 'unknown', 'an indeterminate verdict is never success')

  const slopeRecord = (status, headline) => buildTerrainSlopeMeta({
    tool: 'terrain_slope', status, methodVersion: 't1', surfaceRef: 'res-g@v1', surfaceRevision: 'rev1', headline, limitations: ['grid spacing'],
  })
  const slope = readTerrainSlopeResult(slopeRecord('succeeded', { slopeMinDeg: 1.5, slopeMeanDeg: 4.25, slopeMaxDeg: 9, cells: 12, missingCells: 2 }))
  assert.equal(slope.status, 'succeeded')
  assert.equal(slope.ref, 'res-g@v1')
  assert.deepEqual(slope.metrics, [
    { name: 'slope_mean', value: 4.25, unit: '°' }, { name: 'slope_max', value: 9, unit: '°' }, { name: 'missing_cells', value: 2 },
  ], 'the mean, the maximum, and the missing-cell count are the kept values')
  const noSlope = readTerrainSlopeResult(slopeRecord('indeterminate', { slopeMinDeg: null, slopeMeanDeg: null, slopeMaxDeg: null, cells: 0, missingCells: 9 }))
  assert.equal(noSlope.status, 'unknown', 'a grid without one computable cell is never success')
  assert.equal(readTerrainResult(slopeRecord('succeeded', { slopeMinDeg: 1, slopeMeanDeg: 1, slopeMaxDeg: 1, cells: 1, missingCells: 0 })), undefined, 'the line-of-sight reader refuses slope records')

  const decisionRecord = buildDecisionChangeMeta({ sourceCallSeq: 4, goalRevision: 1, expectedPlanRevision: 0, evidenceRefs: [9], update: { steps: ['a'] } })
  assert.equal(decodeDecisionChangeMeta(decisionRecord).status, 'ok')
  assert.equal(decisionRecord.kind, 'decision-change')
})

test('the wider analysis families fold through their real meta protocols, never invented evidence', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('families'))
  try {
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '目标' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const cases = [
      {
        name: 'stats_zonal',
        meta: { schemaVersion: 1, kind: 'spatial-stat', tool: 'stats_zonal', status: 'partial', resourceRef: 'res-s@v1', field: 'pop', specDigest: 'x', headline: { metric: 'mean', value: 3.5, unit: '人' }, limitations: ['抽样'] },
        expect: { status: 'partial', ref: 'res-s@v1' },
      },
      {
        name: 'attribution_effect',
        meta: { schemaVersion: 1, kind: 'spatial-decision', tool: 'attribution_effect', status: 'not_applicable', claimLevel: null, methodVersion: 'm1', resourceRef: null, field: null, goalRevision: 1, specDigest: 'x', headline: { metric: 'effect', value: null, unit: '' }, notApplicableReason: '缺分母', artifactRefs: [], limitations: [] },
        expect: { status: 'not_applicable', ref: undefined },
      },
      {
        name: 'viz_create_style',
        meta: { schemaVersion: 1, kind: 'viz-style', tool: 'viz_create_style', styleVersion: 'sty-1@v1', dataRef: 'res-v@v1', field: 'score', unit: '分', measure: 'total', breaks: [1, 2], breaksSourceRef: null, artifactRefs: ['art-sty@v1'], limitations: [] },
        expect: { status: 'succeeded', ref: 'res-v@v1' },
      },
      {
        name: 'run_submit',
        meta: { schemaVersion: 1, kind: 'accessibility-run', tool: 'run_submit', runId: 'run-1', operationRef: 'op-1', status: 'running', goalRevision: 1, requestDigest: null, metrics: null, artifactRefs: [], comparisonDigest: null, limitations: [] },
        expect: { status: 'unknown', ref: undefined },
      },
      {
        name: 'run_get',
        meta: { schemaVersion: 1, kind: 'accessibility-run', tool: 'run_get', runId: 'run-1', operationRef: 'op-1', status: 'succeeded', goalRevision: 1, requestDigest: null, metrics: { outcome: 'complete', populationDenominator: 100, coveredPopulation: 90, uncoveredPopulation: 10, coverageRatio: 0.9 }, artifactRefs: ['art-run@v1'], comparisonDigest: null, limitations: [] },
        expect: { status: 'succeeded', ref: 'art-run@v1' },
      },
      {
        name: 'geo_line_of_sight',
        meta: { schemaVersion: 1, kind: 'spatial-terrain', tool: 'geo_line_of_sight', status: 'succeeded', methodVersion: 't1', surfaceRef: 'res-t@v1', surfaceRevision: 'v1', vertical: { datum: 'EGM96', units: 'm', epoch: '2002' }, horizontalCrs: 'EPSG:4326', limitations: [] },
        expect: { status: 'succeeded', ref: 'res-t@v1' },
      },
      {
        name: 'scale_read',
        meta: { schemaVersion: 1, kind: 'spatial-scale', tool: 'scale_read', methodVersion: 's1', scaleRef: 'sc-1', sourceRef: null, manifestDigest: null, artifactRef: null, recordDigest: null, authorization: 'local', limitations: [] },
        expect: { status: 'succeeded', ref: 'sc-1' },
      },
    ]
    for (const [index, testCase] of cases.entries()) {
      settleToolResult(session, { callId: `f-${index}`, name: testCase.name, meta: testCase.meta })
    }
    const state = stateOf(ctx, session)
    assert.equal(state.evidence.length, cases.length, 'every family folds exactly one entry')
    for (const [index, testCase] of cases.entries()) {
      const entry = state.evidence[index]
      assert.equal(entry.tool, testCase.name)
      assert.equal(entry.status, testCase.expect.status, `${testCase.name} keeps the record's own status`)
      assert.equal(entry.ref, testCase.expect.ref, `${testCase.name} keeps the record's own ref`)
      assert.equal(entry.kind, 'analysis-result')
    }
    const pendingRun = state.evidence.find(entry => entry.tool === 'run_submit')
    assert.ok(pendingRun.limitations.some(line => line.includes('未终态')), 'a non-terminal run never counts as success')

    // A foreign or malformed meta refuses read-only: diagnostic, no evidence.
    settleToolResult(session, { callId: 'f-bad', name: 'stats_zonal', meta: { schemaVersion: 2, kind: 'spatial-stat', tool: 'stats_zonal', status: 'succeeded' } })
    const after = stateOf(ctx, session)
    assert.equal(after.evidence.length, cases.length, 'a refused record adds no evidence')
    assert.equal(after.diagnostics.some(diagnostic => diagnostic.code === 'invalid-meta'), true)

    // A failed (cancelled) wider tool result is failed evidence, never success.
    settleToolResult(session, { callId: 'f-err', name: 'run_get', isError: true })
    const failed = stateOf(ctx, session).evidence.at(-1)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.tool, 'run_get')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('evidence keeps the reported values, the claim level, and the goal it settled under', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('evidence-values'))
  try {
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '目标一' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const longName = 'n'.repeat(MAX_EVIDENCE_TEXT_CHARS + 10)
    const manyMetrics = [
      { name: longName, value: 1, unit: 'm' }, { name: 'b', value: null, unit: '' }, { name: 'c', value: 3, unit: 'km' }, { name: 'd', value: 4, unit: 'km' },
    ]
    settleToolResult(session, { callId: 'u-1', name: 'geo_union', meta: geoMeta('geo_union', manyMetrics) })
    settleToolResult(session, { callId: 'a-1', name: 'attribution_association', meta: decisionMeta('association') })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    settleToolResult(session, { callId: 'l-1', name: 'geo_line_of_sight', meta: terrainMeta('indeterminate', 'indeterminate', null) })
    const [union, association, sight] = stateOf(ctx, session).evidence
    assert.equal(union.tool, 'geo_union', 'a geo tool beyond the first four folds evidence')
    assert.equal(union.metrics.length, MAX_EVIDENCE_METRICS, 'only the first bounded values are kept')
    assert.equal(union.metrics[0].name.length, MAX_EVIDENCE_TEXT_CHARS, 'a long metric name is clipped')
    assert.deepEqual(union.metrics[1], { name: 'b', value: null }, 'a missing value stays null and an empty unit is omitted')
    assert.equal(union.goalRevision, 1)
    assert.equal(association.claimLevel, 'association')
    assert.deepEqual(association.metrics, [{ name: 'rho', value: 0.42 }])
    assert.equal(sight.status, 'unknown', 'an indeterminate line of sight is evidence of an open question')
    assert.equal(sight.goalRevision, 2, 'evidence records the goal current at settlement')
    assert.equal(spatialContextStateSchema.safeParse(stateOf(ctx, session)).success, true, 'the folded state round-trips its persisted schema')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('a projection cache row from the previous state generation is never reused', () => {
  assert.equal(DECISION_FRAME_STATE_VERSION, 3)
  assert.equal(spatialContextProjectionDefinition.stateVersion, DECISION_FRAME_STATE_VERSION, 'the registered unit cites the single version source')
  const previous = { ...initialSpatialContextState(), stateVersion: 2 }
  assert.equal(spatialContextStateSchema.safeParse(previous).success, false, 'a version-2 row does not validate as current state')
})

test('recommendations settle for budgeting without claiming an analysis evidence entry', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('recommend-not-evidence'))
  try {
    settleToolResult(session, { callId: 'recommend', name: 'viz_recommend' })
    const state = stateOf(ctx, session)
    assert.ok(state.seenTools.includes('viz_recommend'))
    assert.equal(state.pendingCalls.length, 0)
    assert.equal(state.evidence.length, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('the frame tool-name list stays pinned to the unified spatial catalog', async () => {
  const { FRAME_SPATIAL_TOOL_NAMES } = await import('../src/protocol.ts')
  const { SPATIAL_MCP_TOOL_NAMES } = await import('../../tools/src/spatial-catalog.ts')
  assert.deepEqual([...FRAME_SPATIAL_TOOL_NAMES].sort(), [...SPATIAL_MCP_TOOL_NAMES].sort(), 'every unified spatial tool folds; no strays')
  assert.ok(FRAME_SPATIAL_TOOL_NAMES.includes('map_compare_views'), 'two-image comparison folds into the frame tool list')
  assert.ok(FRAME_SPATIAL_TOOL_NAMES.includes('map_mark_changes'), 'two-image candidates fold into the frame tool list')
})

test('hasObservedMap remains true after >16 distinct spatial tools evict map_observe from seenTools', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('has-observed-map-retention'))
  try {
    settleToolResult(session, { callId: 'obs-0', name: 'map_observe' })
    assert.equal(stateOf(ctx, session).hasObservedMap, true)
    const otherTools = [
      'map_add_layer', 'map_draw', 'map_remove_layer', 'map_set_view',
      'map_fit_view', 'map_set_mode', 'map_set_basemap', 'map_set_imagery',
      'map_list_basemaps', 'map_get_state', 'map_locate', 'map_use',
      'map_markup', 'map_edit_annotation', 'map_refine_aoi', 'map_apply_patch',
      'map_undo',
    ]
    for (const [index, tool] of otherTools.entries()) {
      settleToolResult(session, { callId: `other-${index}`, name: tool })
    }
    const state = stateOf(ctx, session)
    assert.equal(state.seenTools.includes('map_observe'), false, 'map_observe was evicted from the 16-entry seenTools window')
    assert.equal(state.hasObservedMap, true, 'hasObservedMap stays true after seenTools eviction')
  } finally {
    await ctx.fiber.dispose()
  }
})
