import { ToolStep } from '../../../packages/core/tools/lib/pipeline.js'
import { createMapTestSession, ensureMapTestSessionData } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '../../../packages/fs/fs-local/lib/index.js'
import { ToolCallId } from '../../../packages/llm/llm/lib/index.js'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'
import SystemPrompt from '../../../packages/core/system-prompt/lib/index.js'
import ToolRuntime from '../../../packages/core/tools/lib/index.js'
import { executeModelToolFixture, executeToolFixture } from '../../../packages/test-support/tool-testkit/lib/index.js'
import * as mapContainerPlugin from '../../map-container/src/plugin.ts'
import { pointCollection } from '../../map-container/tests/map-rig.mjs'
import ToolRuntimeService from '../../tool-runtime/src/plugin.ts'
import { createArcgisMcpRuntime } from '../../arcgis-mcp/src/runtime.ts'
import * as mapToolsPlugin from '../src/a-index.ts'
import * as mapToolsMcpPlugin from '../src/mcp.ts'
import { mapAddLayer } from '../src/map-tools.ts'
import { createSpatialMcpToolDefinitions } from '../src/mcp-tools.ts'
import {
  SPATIAL_MCP_TOOL_NAMES,
  SPATIAL_TOOL_PACKS,
  isSpatialToolConcurrencySafe,
} from '../src/spatial-catalog.ts'

test('14 ToolPacks cover all 75 tools with exact exposure, guidance, presentation, and concurrency policies', () => {
  assert.equal(SPATIAL_TOOL_PACKS.length, 14)

  const expectedCounts = {
    'map-core': 12,
    'map-basemap-imagery': 3,
    'map-visual-review': 5,
    'map-layer-collab': 3,
    'geo-analysis': 10,
    'catalog-data': 5,
    'decision-frame': 1,
    'accessibility-runs': 3,
    'spatial-statistics': 6,
    'decision-models': 8,
    'spatial-viz': 7,
    'spatial-terrain': 4,
    'spatial-stream': 5,
    'spatial-scale': 3,
  }

  const allNames = []
  for (const pack of SPATIAL_TOOL_PACKS) {
    assert.equal(pack.tools.length, expectedCounts[pack.id], `pack ${pack.id} tool count mismatch`)
    if (pack.id === 'map-core') {
      assert.equal(pack.defaultExposure, 'core')
    } else {
      assert.equal(pack.defaultExposure, 'deferred')
      assert.ok(typeof pack.guidance === 'string' && pack.guidance.trim().length > 20, `pack ${pack.id} missing guidance`)
    }
    for (const spec of pack.tools) {
      allNames.push(spec.definition.name)
      assert.equal(typeof spec.definition.presentCall, 'function', `${spec.definition.name} missing presentCall`)
      assert.equal(typeof spec.definition.presentResult, 'function', `${spec.definition.name} missing presentResult`)
      assert.equal(typeof spec.definition.isConcurrencySafe, 'function', `${spec.definition.name} missing isConcurrencySafe`)
    }
  }

  assert.equal(allNames.length, 75)
  assert.deepEqual([...allNames].sort(), [...SPATIAL_MCP_TOOL_NAMES].sort())

  assert.equal(isSpatialToolConcurrencySafe('map_get_state', {}), true)
  assert.equal(isSpatialToolConcurrencySafe('geo_area', { path: 'a.geojson' }), true)
  assert.equal(isSpatialToolConcurrencySafe('map_add_layer', { path: 'a.geojson' }), false)
  assert.equal(isSpatialToolConcurrencySafe('geo_buffer', { path: 'a.geojson', distance_m: 100 }), true)
  assert.equal(isSpatialToolConcurrencySafe('geo_buffer', { ref: { resource: 'res-1@v1', feature: 'f-1' }, distance_m: 100 }), false)
  assert.equal(isSpatialToolConcurrencySafe('unknown_tool', {}), false)
})

test('createSpatialMcpToolDefinitions propagates isConcurrencySafe onto every wrapped MCP tool', () => {
  const ctx = new Context()
  try {
    const service = {
      catalog: () => [
        {
          name: 'geo_area',
          description: 'Area',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
        },
        {
          name: 'geo_buffer',
          description: 'Buffer',
          inputSchema: { type: 'object', properties: { path: { type: 'string' }, ref: { type: 'object' }, distance_m: { type: 'number' } }, required: ['distance_m'], additionalProperties: false },
        },
        {
          name: 'map_add_layer',
          description: 'Add layer',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
        },
      ],
      async callTool() {
        return { content: [{ type: 'text', text: '{}' }], structuredContent: {} }
      },
    }

    const [areaTool, bufferTool, addLayerTool] = createSpatialMcpToolDefinitions(ctx, service)
    assert.equal(areaTool.isConcurrencySafe?.({ path: 'a.geojson' }), true)
    assert.equal(addLayerTool.isConcurrencySafe?.({ path: 'a.geojson' }), false)
    assert.equal(bufferTool.isConcurrencySafe?.({ path: 'a.geojson', distance_m: 100 }), true)
    assert.equal(bufferTool.isConcurrencySafe?.({ ref: { resource: 'res-1@v1', feature: 'f-1' }, distance_m: 100 }), false)
  } finally {
    void ctx.fiber.dispose()
  }
})

test('ToolRuntime + map-tools executes multi-step spatial_pipeline through MapShadowAdapter, folds into mapContainer, and rolls back on failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'map-tools-runtime-'))
  writeFileSync(join(dir, 'point.geojson'), JSON.stringify(pointCollection()))

  const ctx = new Context()
  try {
    await ensureMapTestSessionData(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(LocalFileSystem, { cwd: dir })
    await ctx.plugin(mapContainerPlugin)
    await ctx.plugin(ToolRuntimeService, { exposureMode: 'progressive' })

    const mcpRuntime = await createArcgisMcpRuntime()
    const unprovideMcp = ctx.reflect.provide('arcgisMcp', mcpRuntime.service)
    const toolsFiber = await ctx.plugin(mapToolsPlugin)

    try {
      assert.equal(ctx.toolRuntime.registry.listPacks().length, 14)
      assert.equal(ctx.toolRuntime.registry.listTools().length, 75)
      assert.equal(ctx.toolRuntime.registry.getTool('catalog_resolve').exposure, 'core')

      const session = await createMapTestSession(ctx, SessionId('runtime-pipe-1'), { meta: { cwd: dir } })

      // 1. Progressive search & activation
      const searchRes = await executeModelToolFixture(ctx, {
        agent: { ctx, session },
        name: 'tool_search',
        arguments: { query: '面积' },
        callId: ToolCallId('search-1'),
        signal: new AbortController().signal,
      })
      assert.equal(searchRes.isError, false)
      assert.ok(searchRes.value.matches.some(m => m.name === 'geo_area'))

      const activateCallId = ToolCallId('activate-1')
      session.append('turn/start', { turn: 1 })
      const activateCall = session.append('tool/call', {
        turn: 1, step: 1, callId: activateCallId, name: 'tool_activate',
        arguments: JSON.stringify({ packs: ['geo-analysis'] }),
      })
      const activateRes = await executeModelToolFixture(ctx, {
        agent: { ctx, session },
        name: 'tool_activate',
        arguments: { packs: ['geo-analysis'] },
        callId: activateCallId,
        signal: new AbortController().signal,
      })
      assert.equal(activateRes.isError, false)
      session.append('tool/result', {
        turn: 1, step: 1,
        message: { role: 'tool', toolCallId: activateCallId, content: activateRes.content, isError: false },
        meta: activateRes.meta,
      }, { surfaceOp: 'append', sourceEventSeqs: [activateCall.seq] })
      assert.equal(ctx.toolRuntime.isToolActive(session, 'geo_area'), true)

      // 2. Multi-step spatial_pipeline: parallel reads + sequential shadow mutations
      const pipeCallId = ToolCallId('pipe-ok')
      const pipeArgs = {
        atomicity: 'atomic',
        steps: [
          { id: 'state0', tool: 'map_get_state', args: {} },
          { id: 'dist0', tool: 'geo_distance', args: { path_a: 'point.geojson', path_b: 'point.geojson' } },
          { id: 'add', tool: 'map_add_layer', args: { path: 'point.geojson', layer_id: 'pts' } },
          {
            id: 'style',
            tool: 'layer_set_style',
            args: {
              layer_id: { $ref: 'steps.add.output.layer.id' },
              preset: 'marker-circle-blue',
              expected_revision: 1,
            },
          },
          { id: 'view', tool: 'map_set_view', args: { center: [116.4, 39.9], zoom: 11 }, dependsOn: ['style'] },
        ],
      }
      const pipeCall = session.append('tool/call', {
        turn: 1, step: 2, callId: pipeCallId, name: 'spatial_pipeline',
        arguments: JSON.stringify(pipeArgs),
      })
      const pipeRes = await executeModelToolFixture(ctx, {
        agent: { ctx, session },
        name: 'spatial_pipeline',
        arguments: pipeArgs,
        callId: pipeCallId,
        signal: new AbortController().signal,
      })
      assert.equal(pipeRes.isError, false)
      assert.equal(pipeRes.value.ok, true, `pipeline failed: ${JSON.stringify(pipeRes.value.steps)}`)
      assert.equal(pipeRes.value.initialRevision, 0)
      assert.equal(pipeRes.value.finalRevision, 3)
      assert.equal(pipeRes.meta.kind, 'spatial-pipeline-batch')
      assert.equal(pipeRes.meta.outerCallSeq, pipeCall.seq)

      // Feedback notice attached on tools/post-execute
      assert.ok(
        pipeRes.additionalContexts?.some(msg => msg.source?.kind === 'tool-runtime-map-feedback'),
        'expected compact post-action map feedback notice',
      )

      // Live map state stayed untouched until tool/result is accepted into session log
      assert.equal(ctx.map.stateOf(session).revision, 0)

      // Accept pipeline result into session log -> folds all 3 mutations sequentially
      session.append('tool/result', {
        turn: 1, step: 2,
        message: { role: 'tool', toolCallId: pipeCallId, content: pipeRes.content, isError: false },
        meta: pipeRes.meta,
      }, { surfaceOp: 'append', sourceEventSeqs: [pipeCall.seq] })

      const settled = ctx.map.stateOf(session)
      assert.equal(settled.revision, 3)
      assert.deepEqual(settled.layers.map(l => l.id), ['pts'])
      assert.ok(settled.layers[0].symbol !== undefined, 'layer_set_style step should have styled the layer added in step add')
      assert.deepEqual(settled.view.center, [116.4, 39.9])

      // 3. Atomic rollback on mutation failure keeps live map untouched
      const failCallId = ToolCallId('pipe-fail')
      const failArgs = {
        atomicity: 'atomic',
        steps: [
          { id: 'add2', tool: 'map_add_layer', args: { path: 'point.geojson', layer_id: 'pts-temp' } },
          { id: 'badStyle', tool: 'layer_set_style', args: { layer_id: 'nonexistent', preset: 'point-highlight' } },
        ],
      }
      const failCall = session.append('tool/call', {
        turn: 1, step: 3, callId: failCallId, name: 'spatial_pipeline',
        arguments: JSON.stringify(failArgs),
      })
      const failRes = await executeModelToolFixture(ctx, {
        agent: { ctx, session },
        name: 'spatial_pipeline',
        arguments: failArgs,
        callId: failCallId,
        signal: new AbortController().signal,
      })
      assert.equal(failRes.isError, false)
      assert.equal(failRes.value.ok, false)
      assert.equal(failRes.value.rolledBack, true)
      assert.equal(failRes.value.initialRevision, 3)
      assert.equal(failRes.value.finalRevision, 3)

      session.append('tool/result', {
        turn: 1, step: 3,
        message: { role: 'tool', toolCallId: failCallId, content: failRes.content, isError: false },
        meta: failRes.meta,
      }, { surfaceOp: 'append', sourceEventSeqs: [failCall.seq] })

      const afterRollback = ctx.map.stateOf(session)
      assert.equal(afterRollback.revision, 3)
      assert.deepEqual(afterRollback.layers.map(l => l.id), ['pts'])

      // 4. Direct call without shadow override or accepted tool/call still fails loud
      await assert.rejects(
        mapAddLayer.execute({ path: 'point.geojson', layer_id: 'unpaired' }, {
          callId: ToolCallId('missing-call'),
          rootCallId: ToolCallId('missing-call'),
          name: 'map_add_layer',
          arguments: {},
          token: Symbol('direct'),
          signal: new AbortController().signal,
          agent: { ctx, session },
          deferContext() {},
          concludeTurn() {},
        }),
        /accepted tool\/call/,
      )
    } finally {
      await toolsFiber.dispose()
      void unprovideMcp()
      await mcpRuntime.dispose()
    }
  } finally {
    await ctx.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('map-tools/mcp wires packs cleanly when toolRuntime is mounted and respects deduplication', async () => {
  const ctx = new Context()
  const mcpRuntime = await createArcgisMcpRuntime()
  const unprovide = ctx.reflect.provide('arcgisMcp', mcpRuntime.service)
  try {
    await ensureMapTestSessionData(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ToolRuntimeService, { exposureMode: 'progressive' })

    const mcpFiber = await ctx.plugin(mapToolsMcpPlugin)
    try {
      assert.equal(ctx.toolRuntime.registry.listPacks().length, 14)
      assert.equal(ctx.toolRuntime.registry.listTools().length, 75)
      assert.equal(ctx.toolRuntime.registry.getTool('catalog_resolve').exposure, 'core')
      // Teammate guard denies Lead-only map-mutation dispatch from subagent callers,
      // while nested PTC dispatch on a root session reaches the handler boundary.
      const session = await createMapTestSession(ctx, SessionId('mcp-guard-1'))
      const teammateSession = await createMapTestSession(ctx, SessionId('mcp-guard-teammate'), { meta: { origin: 'subagent' } })
      const teammateAgent = { ctx, session: teammateSession, id: teammateSession.id, options: { provider: 'mock', model: 'mock' } }
      const teammateTools = ToolStep.capture(ctx.tools, teammateAgent)
      try {
        const teammateRes = await executeToolFixture(ctx, {
          agent: teammateAgent,
          toolStep: teammateTools,
          name: 'map_add_layer',
          arguments: { path: 'point.geojson' },
          callId: ToolCallId('teammate-1'),
          signal: new AbortController().signal,
        })
        assert.equal(teammateRes.isError, true)
        assert.match(teammateRes.error.message, /teammates have read-only access to the lead map/)
        const batch = await executeToolFixture(ctx, {
          agent: teammateAgent,
          toolStep: teammateTools,
          name: 'spatial_pipeline',
          arguments: { steps: [{ id: 'add', tool: 'map_add_layer', args: { path: 'point.geojson' } }] },
          callId: ToolCallId('teammate-pipeline'),
          signal: new AbortController().signal,
        })
        assert.equal(batch.isError, true)
        assert.match(batch.error.message, /teammates have read-only access to the lead map/)
      } finally {

      }

      const agent = { ctx, session, id: session.id, options: { provider: 'mock', model: 'mock' } }
      const toolSet = ToolStep.capture(ctx.tools, agent)
      try {
        const nestedRes = await executeToolFixture(ctx, {
          agent,
          toolStep: toolSet,
          name: 'map_add_layer',
          arguments: { path: 'point.geojson' },
          callId: ToolCallId('nested-1'),
          parent: Symbol('parent'),
          signal: new AbortController().signal,
        })
        assert.equal(nestedRes.isError, true)
        assert.match(nestedRes.error.message, /map container service unavailable/)
      } finally {

      }
    } finally {
      await mcpFiber.dispose()
    }
    assert.equal(ctx.toolRuntime.registry.listPacks().length, 0)
  } finally {
    void unprovide()
    await mcpRuntime.dispose()
    await ctx.fiber.dispose()
  }
})
