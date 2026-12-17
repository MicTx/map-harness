/**
 * Unit tests for `spatial_pipeline` (`spatial-pipeline-batch` v1) folding in
 * `@map-harness/spatial-context`: batch evidence folding without `evidenceId`
 * collision, catalog resource admission, statistical & decision-model record
 * folding, `seenTools` and `budget` accounting, and rollback/invalid meta refusal.
 */
import { createMapTestSession, ensureMapTestSessionData } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'
import { createToolResultMessage, createUserMessage } from '../../../packages/llm/llm/lib/index.js'
import {
  SPATIAL_PIPELINE_BATCH_META_KIND,
  SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
  SPATIAL_PIPELINE_TOOL_NAME,
  evidenceIdOf,
} from '../src/index.ts'
import { spatialContextProjectionDefinition } from '../src/projection.ts'
import { buildCatalogResultMeta } from '../../tools/src/catalog-meta.ts'
import { buildGeoAnalysisMeta } from '../../tools/src/geo-meta.ts'
import { buildSpatialStatMeta } from '../../tools/src/stat-meta.ts'

async function contextWithProjection() {
  const ctx = new Context()
  await ensureMapTestSessionData(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  ctx.sessionProjections.register(spatialContextProjectionDefinition)
  return ctx
}

function stateOf(ctx, session) {
  return ctx.sessionProjections.stateOf(session, 'decisionFrame')
}

function batchMeta(outerCallSeq, steps, overrides = {}) {
  return {
    kind: SPATIAL_PIPELINE_BATCH_META_KIND,
    schemaVersion: SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
    ...(outerCallSeq === undefined ? {} : { outerCallSeq }),
    atomicity: overrides.atomicity ?? 'atomic',
    ok: overrides.ok ?? true,
    rolledBack: overrides.rolledBack ?? false,
    initialRevision: overrides.initialRevision ?? 0,
    finalRevision: overrides.finalRevision ?? 0,
    steps,
  }
}

test('spatial-pipeline-batch folds evidence, catalog resources, stats, seenTools, and budget without evidenceId collisions', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('sc-batch-ok'))
  try {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '分析医院缓冲区与热点分布' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })

    const call = session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: 'pipe-1',
      name: SPATIAL_PIPELINE_TOOL_NAME,
      arguments: JSON.stringify({ steps: [] }),
    })
    assert.deepEqual(stateOf(ctx, session).pendingCalls, [
      { callId: 'pipe-1', callSeq: call.seq, name: SPATIAL_PIPELINE_TOOL_NAME },
    ])

    const catalogMeta = buildCatalogResultMeta({
      operation: 'resolve',
      resources: [{
        ref: 'res-hospitals@v1',
        contentDigest: 'a'.repeat(64),
        schemaDigest: 'b'.repeat(64),
        nativeCrs: 'EPSG:4326',
        featureCount: 18,
        authorization: 'local',
      }],
    })
    const geoMeta = buildGeoAnalysisMeta({
      kind: 'analysis-result',
      tool: 'geo_buffer',
      status: 'succeeded',
      inputs: [
        { resourceRef: 'res-hospitals@v1', featureRef: 'f-1', crs: 'EPSG:4326', featureIndex: 0 },
        { resourceRef: 'res-hospitals@v1', featureRef: 'f-2', crs: 'EPSG:4326', featureIndex: 1 },
      ],
      method: { algorithm: 'turf-buffer', units: 'meters', parameters: { distance: 500 } },
      metrics: [{ name: 'area', value: 785398, unit: 'm²' }],
      limitations: ['球面近似'],
    })
    const statMeta = buildSpatialStatMeta({
      tool: 'stats_hotspot',
      status: 'succeeded',
      methodVersion: 's1',
      resourceRef: 'res-hospitals@v1',
      field: 'beds',
      goalRevision: 1,
      specDigest: 'spec-1',
      headline: { metric: 'z_max', value: 3.12 },
      notApplicableReason: null,
      artifactRefs: ['art-hot@v1'],
      limitations: ['999次置换'],
    })
    const mapMeta = {
      schemaVersion: 8,
      kind: 'map-change',
      sourceCallSeq: call.seq,
      targetRevision: 0,
      change: { op: 'set-mode', mode: 'scene' },
    }

    const fullBatchMeta = batchMeta(call.seq, [
      { id: 'cat', tool: 'catalog_resolve', capability: 'read', wave: 0, status: 'succeeded', durationMs: 2, meta: catalogMeta },
      { id: 'buf', tool: 'geo_buffer', capability: 'publish', wave: 1, status: 'succeeded', durationMs: 3, meta: geoMeta },
      { id: 'hot', tool: 'stats_hotspot', capability: 'read', wave: 1, status: 'succeeded', durationMs: 5, meta: statMeta },
      { id: 'viz', tool: 'map_set_mode', capability: 'map-mutation', wave: 2, status: 'succeeded', durationMs: 1, meta: mapMeta },
      { id: 'ext', tool: 'external_mcp_tool', capability: 'read', wave: 2, status: 'succeeded', durationMs: 1, meta: { ok: true } },
    ])

    const result = session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({ callId: 'pipe-1', content: [{ type: 'text', text: 'ok' }], isError: false }),
      meta: fullBatchMeta,
    }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

    const state = stateOf(ctx, session)
    assert.deepEqual(state.pendingCalls, [])
    assert.deepEqual(state.diagnostics, [])
    assert.deepEqual(state.seenTools, ['catalog_resolve', 'geo_buffer', 'stats_hotspot', 'map_set_mode'])
    assert.equal(state.resources.length, 1)
    assert.equal(state.resources[0].ref, 'res-hospitals@v1')
    assert.equal(state.resources[0].presentedAt, result.seq)

    // Three evidence-producing steps share result.seq, with distinct step-scoped evidenceIds.
    assert.equal(state.evidence.length, 3)
    assert.deepEqual(state.evidence.map(e => e.evidenceId), [
      evidenceIdOf(result.seq, 'cat'),
      evidenceIdOf(result.seq, 'buf'),
      evidenceIdOf(result.seq, 'hot'),
    ])
    assert.equal(new Set(state.evidence.map(e => e.evidenceId)).size, 3)
    assert.deepEqual(state.evidence.map(e => e.seq), [result.seq, result.seq, result.seq])
    assert.equal(state.evidence[1].scanFeatures, 2)
    assert.equal(state.evidence[2].ref, 'res-hospitals@v1')
    assert.equal(state.budget.scanFeatures, 2)
    assert.equal(state.budget.metaBytes, Buffer.byteLength(JSON.stringify(fullBatchMeta)))
  } finally {
    await ctx.fiber.dispose()
  }
})

test('spatial-pipeline-batch handles atomic rollback, errors, and invalid meta cleanly', async () => {
  const ctx = await contextWithProjection()
  const session = await createMapTestSession(ctx, SessionId('sc-batch-reject'))
  try {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '测试回滚' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })

    const geoMeta = buildGeoAnalysisMeta({
      kind: 'analysis-result',
      tool: 'geo_area',
      status: 'succeeded',
      inputs: [{ path: 'a.geojson', crs: 'EPSG:4326', featureIndex: 0 }],
      method: { algorithm: 'turf-area', units: 'm²', parameters: {} },
      metrics: [{ name: 'area', value: 100, unit: 'm²' }],
      limitations: [],
    })

    // 1. Atomic rollback: no evidence, no resources, no seenTools added; batch bytes accounted.
    const cRb = session.append('tool/call', { turn: 1, step: 1, callId: 'rb', name: SPATIAL_PIPELINE_TOOL_NAME, arguments: '{}' })
    const rbMeta = batchMeta(cRb.seq, [
      { id: 'area', tool: 'geo_area', capability: 'read', wave: 0, status: 'succeeded', durationMs: 1, meta: geoMeta },
      { id: 'fail', tool: 'map_add_layer', capability: 'map-mutation', wave: 1, status: 'failed', durationMs: 1, error: 'CAPACITY' },
    ], { ok: false, rolledBack: true })
    session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId: 'rb', content: [{ type: 'text', text: 'rolled back' }], isError: false }),
      meta: rbMeta,
    }, { surfaceOp: 'append', sourceEventSeqs: [cRb.seq] })

    let state = stateOf(ctx, session)
    assert.equal(state.evidence.length, 0)
    assert.deepEqual(state.seenTools, [])
    assert.deepEqual(state.diagnostics, [])
    assert.equal(state.budget.metaBytes, Buffer.byteLength(JSON.stringify(rbMeta)))

    // 2. Malformed batch meta -> invalid-meta diagnostic.
    const cBad = session.append('tool/call', { turn: 1, step: 2, callId: 'bad', name: SPATIAL_PIPELINE_TOOL_NAME, arguments: '{}' })
    session.append('tool/result', {
      turn: 1, step: 2,
      message: createToolResultMessage({ callId: 'bad', content: [{ type: 'text', text: 'bad' }], isError: false }),
      meta: { kind: SPATIAL_PIPELINE_BATCH_META_KIND, schemaVersion: 1, steps: 'invalid' },
    }, { surfaceOp: 'append' })
    state = stateOf(ctx, session)
    assert.equal(state.diagnostics.at(-1)?.code, 'invalid-meta')
    assert.equal(state.evidence.length, 0)

    // 3. Error result -> failed-tool evidence entry for spatial_pipeline.
    const cErr = session.append('tool/call', { turn: 1, step: 3, callId: 'err', name: SPATIAL_PIPELINE_TOOL_NAME, arguments: '{}' })
    session.append('tool/result', {
      turn: 1, step: 3,
      message: createToolResultMessage({ callId: 'err', content: [{ type: 'text', text: 'failed' }], isError: true }),
    }, { surfaceOp: 'append' })
    state = stateOf(ctx, session)
    assert.equal(state.evidence.length, 1)
    assert.equal(state.evidence[0].kind, 'failed-tool')
    assert.equal(state.evidence[0].tool, SPATIAL_PIPELINE_TOOL_NAME)
    assert.equal(state.evidence[0].status, 'failed')
  } finally {
    await ctx.fiber.dispose()
  }
})
