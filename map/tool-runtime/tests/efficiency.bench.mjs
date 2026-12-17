import { createMapTestSession, ensureMapTestSessionData } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '../../../packages/fs/fs-local/lib/index.js'
import { ToolCallId } from '../../../packages/llm/llm/lib/index.js'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'
import SystemPrompt, { renderPrompt } from '../../../packages/core/system-prompt/lib/index.js'
import ToolRuntime, { projectToolSchema } from '../../../packages/core/tools/lib/index.js'
import { ToolExecutionPipeline, executeToolBatch } from '../../../packages/core/tools/lib/pipeline.js'
import { executeModelToolFixture } from '../../../packages/test-support/tool-testkit/lib/index.js'
import * as mapContainerPlugin from '../../map-container/src/plugin.ts'
import * as spatialContextPlugin from '../../spatial-context/src/plugin.ts'
import { createArcgisMcpRuntime } from '../../arcgis-mcp/src/runtime.ts'
import * as mapToolsPlugin from '../../tools/src/a-index.ts'
import { createSpatialMcpToolDefinitions } from '../../tools/src/mcp-tools.ts'
import { SPATIAL_TOOL_PACKS } from '../../tools/src/packs.ts'
import ToolRuntimeService from '../src/plugin.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WORKTREE_ROOT = resolve(__dirname, '../../..')

const MAP_WEB_PINNED_TOOL_ORDER = [
  'tool_search',
  'tool_activate',
  'spatial_pipeline',
  'map_get_state',
  'map_locate',
  'map_add_layer',
  'map_remove_layer',
  'map_draw',
  'map_set_view',
  'map_fit_view',
  'map_set_mode',
  'map_observe',
  'map_use',
  'layer_set_style',
  'data_export',
  'map_set_basemap',
  'map_set_imagery',
  'map_markup',
  'map_compare_views',
  'map_mark_changes',
  'map_save',
  'layer_set_state',
  'catalog_register',
  'catalog_resolve',
  'spatial_tool_search',
  'spatial_tool_call',
  '<unlisted-tools>',
]

/** Extract `prefix: >- ...` text from a map-analyst preset YAML file. */
function extractPersonaPrefix(yamlText) {
  const lines = yamlText.split(/\r?\n/u)
  const prefixIdx = lines.findIndex(line => /^\s*prefix:\s*>?-?\s*$/u.test(line))
  assert.ok(prefixIdx >= 0, 'expected persona prefix block in map-analyst.patch.yml')
  const baseIndentMatch = lines[prefixIdx + 1]?.match(/^(\s+)/u)
  assert.ok(baseIndentMatch !== null && baseIndentMatch !== undefined, 'expected indented persona lines')
  const indent = baseIndentMatch[1].length
  const collected = []
  for (let i = prefixIdx + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim().length === 0) {
      collected.push('')
      continue
    }
    const leading = line.match(/^(\s*)/u)?.[1].length ?? 0
    if (leading < indent) break
    collected.push(line.slice(indent))
  }
  return collected.join(' ').trim()
}

/** Extract `toolOrder` list from `map/profiles/map-web/cordis.patch.yml` to verify alignment. */
function extractCordisPatchToolOrder(yamlText) {
  const lines = yamlText.split(/\r?\n/u)
  const idx = lines.findIndex(line => /^\s*toolOrder:\s*$/u.test(line))
  assert.ok(idx >= 0, 'expected toolOrder block in cordis.patch.yml')
  const order = []
  for (let i = idx + 1; i < lines.length; i += 1) {
    const m = lines[i].match(/^\s*-\s+['"]?([^'"]+)['"]?\s*$/u)
    if (m === null) break
    order.push(m[1])
  }
  return order
}

const SAMPLE_POINT = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'pt-1',
      geometry: { type: 'Point', coordinates: [116.397, 39.908] },
      properties: { name: 'Origin' },
    },
  ],
}

const SAMPLE_POLYGON = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'poly-1',
      geometry: {
        type: 'Polygon',
        coordinates: [[[116.39, 39.90], [116.40, 39.90], [116.40, 39.91], [116.39, 39.91], [116.39, 39.90]]],
      },
      properties: { name: 'Study Zone' },
    },
  ],
}

test('Metric A — Standalone progressive mode reduces initial prompt schema + persona tokens by >= 70%', async () => {
  let baselineYaml
  try {
    baselineYaml = execFileSync(
      'git',
      ['show', 'dfb7a99befeb8a310ee9e2565b732e4b0824e807:map/profiles/map-web/presets/map-analyst.patch.yml'],
      { cwd: WORKTREE_ROOT, encoding: 'utf8' },
    )
  } catch (_err) {
    baselineYaml = execFileSync(
      'git',
      ['show', 'HEAD~3:map/profiles/map-web/presets/map-analyst.patch.yml'],
      { cwd: WORKTREE_ROOT, encoding: 'utf8' },
    )
  }
  const currentYaml = readFileSync(
    join(WORKTREE_ROOT, 'map/profiles/map-web/presets/map-analyst.patch.yml'),
    'utf8',
  )

  const baselinePersona = extractPersonaPrefix(baselineYaml)
  const currentPersona = extractPersonaPrefix(currentYaml)

  // Baseline: all 75 spatial tools + baseline persona
  const baselineSchemas = SPATIAL_TOOL_PACKS.flatMap(pack =>
    pack.tools.map(spec => projectToolSchema(spec.definition, false)),
  )
  assert.equal(baselineSchemas.length, 75)
  const baselinePayloadChars = JSON.stringify(baselineSchemas).length + baselinePersona.length

  // Measure the standalone runtime with its default core pack.
  const ctx = new Context()
  try {
    await ensureMapTestSessionData(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {
      includeHarnessIdentity: false,
    })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ToolRuntimeService, { exposureMode: 'progressive' })

    const packDisposers = SPATIAL_TOOL_PACKS.map(pack => ctx.toolRuntime.registerPack(pack))
    try {
      const session = await createMapTestSession(ctx, SessionId('metric-a'))
      const agent = { id: session.id, session, ctx, options: { provider: 'mock', model: 'mock' } }
      const toolSet = await ctx.tools.resolve({
        agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      try {
        const assembly = await ctx.systemPrompt.assemble({ scope: agent, agent, toolSet })
        assert.equal(assembly.tools.length, 15, 'expected 3 meta-tools + 12 map-core tools')
        const catalogSection = assembly.sections.find(s => s.name === 'tool-runtime:catalog-index')
        assert.ok(catalogSection !== undefined && catalogSection.text.length > 0)

        const progressivePayloadChars = JSON.stringify(assembly.tools).length
          + catalogSection.text.length
          + currentPersona.length

        const reductionRatio = (baselinePayloadChars - progressivePayloadChars) / baselinePayloadChars
        const baselineEstTokens = Math.round(baselinePayloadChars / 4)
        const progressiveEstTokens = Math.round(progressivePayloadChars / 4)

        console.log(
          `[Metric A] Baseline: ${baselinePayloadChars} chars (~${baselineEstTokens} tokens) | `
          + `Progressive: ${progressivePayloadChars} chars (~${progressiveEstTokens} tokens) | `
          + `Reduction: ${(reductionRatio * 100).toFixed(2)}%`,
        )

        assert.ok(
          reductionRatio >= 0.70,
          `expected >= 70% initial token reduction, got ${(reductionRatio * 100).toFixed(2)}%`,
        )
      } finally {
        toolSet.dispose()
      }
    } finally {
      for (const dispose of packDisposers) dispose()
    }
  } finally {
    await ctx.fiber.dispose()
  }
})

test('Metric B — 4-step GIS workflow reduces tool-call turns 4 -> 1 (-75%) with equivalent MapProjectionState and DecisionFrame', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tool-runtime-bench-b-'))
  writeFileSync(join(dir, 'point.geojson'), JSON.stringify(SAMPLE_POINT))
  writeFileSync(join(dir, 'polygon.geojson'), JSON.stringify(SAMPLE_POLYGON))

  const ctx = new Context()
  try {
    await ensureMapTestSessionData(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(LocalFileSystem, { cwd: dir })
    await ctx.plugin(mapContainerPlugin)
    await ctx.plugin(spatialContextPlugin, {})
    await ctx.plugin(ToolRuntimeService, { exposureMode: 'progressive' })

    const mcpRuntime = await createArcgisMcpRuntime()
    const unprovideMcp = ctx.reflect.provide('arcgisMcp', mcpRuntime.service)
    const toolsFiber = await ctx.plugin(mapToolsPlugin)

    try {
      const runWorkflowInSession = async (sessionIdStr, mode) => {
        const session = await createMapTestSession(ctx, SessionId(sessionIdStr), { meta: { cwd: dir } })
        const agent = { id: session.id, session, ctx, options: { provider: 'mock', model: 'mock' } }
        session.append('turn/start', { turn: 1 })

        // Activate geo-analysis so geo_buffer & geo_area are admitted in both sessions.
        const actToolSet = await ctx.tools.resolve({
          agent,
          modelSelection: { provider: 'mock', model: 'mock' },
          signal: new AbortController().signal,
        })
        const actBatch = await ctx.tools.execute({
          calls: [{
            type: 'tool-call',
            id: ToolCallId(`${sessionIdStr}-act`),
            name: 'tool_activate',
            arguments: JSON.stringify({ packs: ['geo-analysis'] }),
          }],
          signal: new AbortController().signal,
          agent,
          toolSet: actToolSet,
          log: { turn: 1, step: 1 },
        })
        actToolSet.dispose()
        assert.equal(actBatch.results[0]?.result.isError, false)

        const execToolSet = await ctx.tools.resolve({
          agent,
          modelSelection: { provider: 'mock', model: 'mock' },
          signal: new AbortController().signal,
        })

        let toolCallTurns = 0
        try {
          if (mode === 'sequential') {
            const sequentialSteps = [
              { name: 'geo_buffer', args: { path: 'point.geojson', distance_m: 500 } },
              { name: 'geo_area', args: { path: 'polygon.geojson' } },
              { name: 'map_add_layer', args: { path: 'polygon.geojson', layer_id: 'study-area', name: 'Study Area' } },
              { name: 'layer_set_style', args: { layer_id: 'study-area', preset: 'fill-translucent-orange', expected_revision: 1 } },
            ]
            for (const [idx, item] of sequentialSteps.entries()) {
              const stepNum = idx + 2
              const batch = await ctx.tools.execute({
                calls: [{
                  type: 'tool-call',
                  id: ToolCallId(`${sessionIdStr}-s-${stepNum}`),
                  name: item.name,
                  arguments: JSON.stringify(item.args),
                }],
                signal: new AbortController().signal,
                agent,
                toolSet: execToolSet,
                log: { turn: 1, step: stepNum },
              })
              toolCallTurns += 1
              assert.equal(
                batch.results[0]?.result.isError,
                false,
                `sequential step ${item.name} failed: ${JSON.stringify(batch.results[0]?.result.error)}`,
              )
            }
          } else {
            const batch = await ctx.tools.execute({
              calls: [{
                type: 'tool-call',
                id: ToolCallId(`${sessionIdStr}-pipe`),
                name: 'spatial_pipeline',
                arguments: JSON.stringify({
                  atomicity: 'atomic',
                  steps: [
                    { id: 'buf', tool: 'geo_buffer', args: { path: 'point.geojson', distance_m: 500 } },
                    { id: 'area', tool: 'geo_area', args: { path: 'polygon.geojson' } },
                    { id: 'add', tool: 'map_add_layer', args: { path: 'polygon.geojson', layer_id: 'study-area', name: 'Study Area' } },
                    {
                      id: 'style',
                      tool: 'layer_set_style',
                      args: {
                        layer_id: { $ref: 'steps.add.output.layer.id' },
                        preset: 'fill-translucent-orange',
                        expected_revision: 1,
                      },
                    },
                  ],
                }),
              }],
              signal: new AbortController().signal,
              agent,
              toolSet: execToolSet,
              log: { turn: 1, step: 2 },
            })
            toolCallTurns += 1
            assert.equal(batch.results[0]?.result.isError, false)
            assert.equal(batch.results[0]?.result.value?.ok, true)
          }
        } finally {
          execToolSet.dispose()
        }

        return {
          toolCallTurns,
          mapState: ctx.map.stateOf(session),
          frame: ctx.spatialContext.frameOf(session),
        }
      }

      const seq = await runWorkflowInSession('bench-seq', 'sequential')
      const pipe = await runWorkflowInSession('bench-pipe', 'pipeline')

      assert.equal(seq.toolCallTurns, 4)
      assert.equal(pipe.toolCallTurns, 1)
      const turnReduction = (seq.toolCallTurns - pipe.toolCallTurns) / seq.toolCallTurns
      assert.equal(turnReduction, 0.75)

      // MapProjectionState equivalence
      assert.equal(pipe.mapState.revision, seq.mapState.revision)
      assert.equal(pipe.mapState.revision, 2)
      assert.equal(pipe.mapState.layers.length, seq.mapState.layers.length)
      assert.equal(pipe.mapState.layers[0]?.id, 'study-area')
      assert.deepEqual(pipe.mapState.layers[0]?.symbol, seq.mapState.layers[0]?.symbol)

      // DecisionFrame equivalence
      assert.ok(seq.frame !== undefined && pipe.frame !== undefined)
      assert.deepEqual(
        pipe.frame.evidence.map(e => ({ tool: e.tool, kind: e.kind, status: e.status, metrics: e.metrics })),
        seq.frame.evidence.map(e => ({ tool: e.tool, kind: e.kind, status: e.status, metrics: e.metrics })),
      )
      for (const toolName of ['geo_buffer', 'geo_area', 'map_add_layer', 'layer_set_style']) {
        assert.ok(seq.frame.seenTools.includes(toolName), `seq seenTools missing ${toolName}`)
        assert.ok(pipe.frame.seenTools.includes(toolName), `pipe seenTools missing ${toolName}`)
      }

      console.log(
        `[Metric B] Tool-call turns: ${seq.toolCallTurns} -> ${pipe.toolCallTurns} (-${(turnReduction * 100).toFixed(0)}%) | `
        + `Map revision=${pipe.mapState.revision}, layers=${pipe.mapState.layers.length} | `
        + `Evidence=${pipe.frame.evidence.length} entries`,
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

test('Metric C — MCP-wrapped concurrency-safe spatial tools run in parallel (< 120ms vs >= 160ms serial)', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)

    const delayMs = 40
    const delayedService = {
      catalog: () => [
        {
          name: 'map_get_state',
          description: 'Read map state',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
          name: 'map_locate',
          description: 'Locate coordinates',
          inputSchema: { type: 'object', properties: { lon: { type: 'number' }, lat: { type: 'number' } }, additionalProperties: false },
        },
        {
          name: 'geo_area',
          description: 'Measure area',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
        },
        {
          name: 'geo_distance',
          description: 'Measure distance',
          inputSchema: { type: 'object', properties: { path_a: { type: 'string' }, path_b: { type: 'string' } }, additionalProperties: false },
        },
      ],
      async callTool(name) {
        await new Promise(resolveDelay => setTimeout(resolveDelay, delayMs))
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, tool: name }) }],
          structuredContent: { ok: true, tool: name },
        }
      },
    }

    const wrappedDefs = createSpatialMcpToolDefinitions(ctx, delayedService)
    for (const def of wrappedDefs) {
      assert.equal(def.isConcurrencySafe?.({}), true, `${def.name} should propagate isConcurrencySafe=true`)
      ctx.tools.register(def)
    }

    const pipeline = new ToolExecutionPipeline(ctx)
    const start = performance.now()
    const batch = await executeToolBatch(
      {
        calls: [
          { type: 'tool-call', id: ToolCallId('par-1'), name: 'map_get_state', arguments: '{}' },
          { type: 'tool-call', id: ToolCallId('par-2'), name: 'map_locate', arguments: '{"lon":116.4,"lat":39.9}' },
          { type: 'tool-call', id: ToolCallId('par-3'), name: 'geo_area', arguments: '{"path":"poly.geojson"}' },
          { type: 'tool-call', id: ToolCallId('par-4'), name: 'geo_distance', arguments: '{"path_a":"a.geojson","path_b":"b.geojson"}' },
        ],
        signal: new AbortController().signal,
        maxParallelToolCalls: 4,
      },
      pipeline,
      () => 4,
    )
    const elapsedMs = performance.now() - start

    assert.equal(batch.results.length, 4)
    for (const entry of batch.results) {
      assert.equal(entry.result.isError, false)
    }

    console.log(
      `[Metric C] 4 x ${delayMs}ms MCP read calls elapsed: ${elapsedMs.toFixed(1)}ms (serial baseline >= ${4 * delayMs}ms)`,
    )
    assert.ok(elapsedMs < 120, `expected parallel elapsed < 120ms, got ${elapsedMs.toFixed(1)}ms`)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('Metric D — KV-cache prefix remains byte-identical across deferred pack activation', async () => {
  const patchText = readFileSync(join(WORKTREE_ROOT, 'map/profiles/map-web/cordis.patch.yml'), 'utf8')
  const patchToolOrder = extractCordisPatchToolOrder(patchText)
  assert.deepEqual(patchToolOrder, MAP_WEB_PINNED_TOOL_ORDER)

  const ctx = new Context()
  try {
    await ensureMapTestSessionData(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {
      includeHarnessIdentity: false,
      personaPrefix: 'Map analyst benchmark prefix.',
      toolOrder: patchToolOrder,
    })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(ToolRuntimeService, { exposureMode: 'progressive' })

    const mapTools = await ctx.plugin(mapToolsPlugin, { toolSurface: 'compact' })
    try {
      const session = await createMapTestSession(ctx, SessionId('metric-d'))
      const agent = { id: session.id, session, ctx, options: { provider: 'mock', model: 'mock' } }

      const toolSetBefore = await ctx.tools.resolve({
        agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      const assemblyBefore = await ctx.systemPrompt.assemble({ scope: agent, agent, toolSet: toolSetBefore })
      toolSetBefore.dispose()

      const pinnedCount = MAP_WEB_PINNED_TOOL_ORDER.length - 1
      assert.equal(assemblyBefore.tools.length, pinnedCount)

      // Activate 'geo-analysis' and 'spatial-statistics' via tool_activate
      session.append('turn/start', { turn: 1 })
      const activateCallId = ToolCallId('kv-act-1')
      const activateCall = session.append('tool/call', {
        turn: 1,
        step: 1,
        callId: activateCallId,
        name: 'tool_activate',
        arguments: JSON.stringify({ packs: ['geo-analysis', 'spatial-statistics'] }),
      })
      const actRes = await executeModelToolFixture(ctx, {
        agent,
        name: 'tool_activate',
        arguments: { packs: ['geo-analysis', 'spatial-statistics'] },
        callId: activateCallId,
        signal: new AbortController().signal,
      })
      assert.equal(actRes.isError, false)
      session.append('tool/result', {
        turn: 1,
        step: 1,
        message: { role: 'tool', toolCallId: activateCallId, content: actRes.content, isError: false },
        meta: actRes.meta,
      }, { surfaceOp: 'append', sourceEventSeqs: [activateCall.seq] })

      const toolSetAfter = await ctx.tools.resolve({
        agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      const assemblyAfter = await ctx.systemPrompt.assemble({ scope: agent, agent, toolSet: toolSetAfter })
      toolSetAfter.dispose()

      // Pinned prefix schemas must remain byte-identical at the start of assembly.tools
      assert.ok(assemblyAfter.tools.length > assemblyBefore.tools.length)
      assert.equal(
        JSON.stringify(assemblyAfter.tools.slice(0, pinnedCount)),
        JSON.stringify(assemblyBefore.tools),
        'pinned tool schema prefix must remain byte-identical after pack activation',
      )

      // Static persona + catalog index prefix must remain byte-identical before order:4500 active-pack guidance
      const staticSectionsBefore = assemblyBefore.sections.filter(s => s.name !== 'tool-runtime:active-packs')
      const staticSectionsAfter = assemblyAfter.sections.filter(s => s.name !== 'tool-runtime:active-packs')
      const staticRenderedBefore = renderPrompt({ ...assemblyBefore, sections: staticSectionsBefore })
      const staticRenderedAfter = renderPrompt({ ...assemblyAfter, sections: staticSectionsAfter })
      assert.equal(staticRenderedAfter, staticRenderedBefore)

      const fullPromptAfter = renderPrompt(assemblyAfter)
      assert.ok(fullPromptAfter.startsWith(staticRenderedBefore))
      const activeSection = assemblyAfter.sections.find(s => s.name === 'tool-runtime:active-packs')
      assert.ok(activeSection !== undefined && activeSection.text.includes('geo-analysis'))
      assert.ok(activeSection.text.includes('spatial-statistics'))

      console.log(
        `[Metric D] Pinned prefix schemas=${pinnedCount} byte-identical; total schemas ${assemblyBefore.tools.length} -> ${assemblyAfter.tools.length}; `
        + `static prompt prefix (${staticRenderedBefore.length} chars) preserved before active-packs section (${activeSection.text.length} chars)`,
      )
    } finally {
      await mapTools.dispose()
    }
  } finally {
    await ctx.fiber.dispose()
  }
})
