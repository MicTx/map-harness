import { mountMapTestTools } from '../../tests/support/tools.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '../../../packages/fs/fs-local/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import { executeModelToolFixture } from '../../../packages/test-support/tool-testkit/lib/index.js'
import { ToolCallId } from '../../../packages/llm/llm/lib/index.js'
import {
  applyMapInteractionEvent,
  initialMapInteractionState,
  mapContainerProjectionDefinition,
} from '../../map-container/src/index.ts'
import { spatialCatalogProjectionDefinition } from '../../spatial-catalog/src/projection.ts'
import { spatialAccessibilityProjectionDefinition } from '../../spatial-accessibility/src/projection.ts'
import { spatialContextProjectionDefinition } from '../../spatial-context/src/projection.ts'
import * as mapToolsPlugin from '../src/a-index.ts'
import {
  CORE_SPATIAL_TOOL_NAMES,
  SPATIAL_MCP_TOOL_NAMES,
  SPATIAL_TOOL_CALL_NAME,
  SPATIAL_TOOL_SEARCH_NAME,
  TEAMMATE_MAP_WRITE_DENIAL,
  teammateMapWriteGuard,
} from '../src/a-index.ts'

test('compact default surface stays under 35 KB and full mode exposes all 75 tools', async () => {
  const ctx = new Context()
  try {
    await mountMapTestTools(ctx)

    const compactFiber = await ctx.plugin(mapToolsPlugin)
    const compactSchemas = ctx.tools.getAll()
    const compactNames = compactSchemas.map(tool => tool.name).sort()
    const expectedCompact = [...CORE_SPATIAL_TOOL_NAMES, SPATIAL_TOOL_SEARCH_NAME, SPATIAL_TOOL_CALL_NAME].sort()
    assert.deepEqual(compactNames, expectedCompact)
    assert.equal(CORE_SPATIAL_TOOL_NAMES.length, 21)
    assert.equal(ctx.tools.get('stats_zonal'), undefined)
    assert.equal(ctx.tools.get('geo_buffer'), undefined)

    const schemaBytes = Buffer.byteLength(JSON.stringify(compactSchemas), 'utf8')
    assert.ok(schemaBytes <= 35_000, `compact schemas byte size ${schemaBytes} exceeded 35,000`)
    await compactFiber.dispose()

    const fullFiber = await ctx.plugin(mapToolsPlugin, { toolSurface: 'full' })
    assert.deepEqual(
      ctx.tools.getAll().map(tool => tool.name).sort(),
      [...SPATIAL_MCP_TOOL_NAMES].sort(),
    )
    await fullFiber.dispose()

    await assert.rejects(async () => {
      await ctx.plugin(mapToolsPlugin, { toolSurface: 'invalid' })
    })
  } finally {
    await ctx.fiber.dispose()
  }
})

test('spatial_tool_search discovers non-core tools with bounded results and optional schemas', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await mountMapTestTools(ctx)
  await ctx.plugin(mapToolsPlugin)

  const searchTool = ctx.tools.get(SPATIAL_TOOL_SEARCH_NAME)
  assert.ok(searchTool)
  assert.equal(searchTool.isConcurrencySafe?.({}), true)

  const byQuery = await executeModelToolFixture(ctx, {
    callId: ToolCallId('search-1'),
    name: SPATIAL_TOOL_SEARCH_NAME,
    arguments: { query: 'hotspot', include_schema: false },
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(byQuery.isError, false)
  const queryPayload = JSON.parse(byQuery.content[0].text)
  assert.equal(queryPayload.totalCatalogTools, SPATIAL_MCP_TOOL_NAMES.length)
  assert.ok(queryPayload.tools.some(entry => entry.name === 'stats_hotspot' && entry.parameters === undefined))

  const compare = await executeModelToolFixture(ctx, {
    callId: ToolCallId('search-comparison'),
    name: SPATIAL_TOOL_SEARCH_NAME,
    arguments: { query: 'candidate ranking', include_schema: true },
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(compare.isError, false)
  const reader = JSON.parse(compare.content[0].text).tools.find(tool => tool.name === 'run_get')
  assert.match(reader.description, /net coverage/i)

  const byNames = await executeModelToolFixture(ctx, {
    callId: ToolCallId('search-2'),
    name: SPATIAL_TOOL_SEARCH_NAME,
    arguments: { names: ['geo_buffer', 'viz_classify'] },
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(byNames.isError, false)
  const namesPayload = JSON.parse(byNames.content[0].text)
  assert.equal(namesPayload.matched, 2)
  assert.ok(namesPayload.tools.every(entry => typeof entry.parameters === 'object'))

  const capped = await executeModelToolFixture(ctx, {
    callId: ToolCallId('search-3'),
    name: SPATIAL_TOOL_SEARCH_NAME,
    arguments: { limit: 99 },
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(capped.isError, false)
  assert.equal(JSON.parse(capped.content[0].text).tools.length, 15)
})

test('spatial_tool_call proxies execution, output, presentation cards, and teammate write guards', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'map-tool-discovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'poly.geojson'), JSON.stringify({
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { name: 'park' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[116.3, 39.9], [116.31, 39.9], [116.31, 39.91], [116.3, 39.91], [116.3, 39.9]]],
      },
    }],
  }))

  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(LocalFileSystem, { cwd: dir })
  await mountMapTestTools(ctx)
  await ctx.plugin(mapToolsPlugin)

  const proxyTool = ctx.tools.get(SPATIAL_TOOL_CALL_NAME)
  assert.ok(proxyTool)
  assert.equal(proxyTool.isConcurrencySafe?.({ name: 'geo_area', arguments: {} }), true)
  assert.equal(proxyTool.isConcurrencySafe?.({ name: 'geo_buffer', arguments: {} }), false)

  const callView = proxyTool.presentCall?.({ name: 'geo_area', arguments: { path: 'poly.geojson' } })
  assert.equal(callView?.title, '计算面积 · poly.geojson')

  const agent = { ctx, session: { id: SessionId('lead-1'), header: { cwd: dir, origin: 'root' } } }
  const areaResult = await executeModelToolFixture(ctx, {
    callId: ToolCallId('proxy-area-1'),
    name: SPATIAL_TOOL_CALL_NAME,
    arguments: { name: 'geo_area', arguments: { path: 'poly.geojson' } },
    agent,
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(areaResult.isError, false, areaResult.content[0]?.text)
  const areaJson = JSON.parse(areaResult.content[0].text)
  assert.ok(areaJson.area_m2 > 0)
  assert.equal(areaResult.meta?.kind, 'analysis-result')
  assert.equal(areaResult.meta?.tool, 'geo_area')

  const unknown = await executeModelToolFixture(ctx, {
    callId: ToolCallId('proxy-bad-1'),
    name: SPATIAL_TOOL_CALL_NAME,
    arguments: { name: 'does_not_exist', arguments: {} },
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(unknown.isError, true)

  const nonObjectArgs = await executeModelToolFixture(ctx, {
    callId: ToolCallId('proxy-bad-2'),
    name: SPATIAL_TOOL_CALL_NAME,
    arguments: { name: 'geo_area', arguments: '[1,2,3]' },
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(nonObjectArgs.isError, true)

  const subagentExec = {
    agent: { session: { id: SessionId('sub-1'), header: { origin: 'subagent' } } },
    name: SPATIAL_TOOL_CALL_NAME,
    arguments: { name: 'map_apply_patch', arguments: {} },
  }
  assert.equal(teammateMapWriteGuard(subagentExec), TEAMMATE_MAP_WRITE_DENIAL)

  const allowedSubagentExec = {
    agent: { session: { id: SessionId('sub-1'), header: { origin: 'subagent' } } },
    name: SPATIAL_TOOL_CALL_NAME,
    arguments: JSON.stringify({ name: 'geo_area', arguments: { path: 'poly.geojson' } }),
  }
  assert.equal(teammateMapWriteGuard(allowedSubagentExec), undefined)

  await assert.rejects(
    () => proxyTool.execute(
      { name: 'decision_update', arguments: {} },
      { ...subagentExec, callId: ToolCallId('sub-deny'), rootCallId: ToolCallId('sub-deny'), signal: AbortSignal.timeout(1_000) },
    ),
    new RegExp(TEAMMATE_MAP_WRITE_DENIAL),
  )
})

test('all four spatial projections and interaction accounting fold proxied calls identically to direct calls', () => {
  const replay = (def, events) => events.reduce(
    (state, event) => def.apply(state, event),
    def.init({ origin: 'root' }, 0),
  )

  const makePair = (proxied) => [
    {
      type: 'turn/start',
      seq: 1,
      time: 1000,
      data: { turn: 1 },
    },
    {
      type: 'tool/call',
      seq: 2,
      time: 1010,
      data: proxied
        ? { callId: 'c1', turn: 1, name: SPATIAL_TOOL_CALL_NAME, arguments: JSON.stringify({ name: 'geo_buffer', arguments: { path: 'a.geojson', distance_m: 100 } }) }
        : { callId: 'c1', turn: 1, name: 'geo_buffer', arguments: JSON.stringify({ path: 'a.geojson', distance_m: 100 }) },
    },
    {
      type: 'tool/call',
      seq: 3,
      time: 1020,
      data: proxied
        ? { callId: 'c2', turn: 1, name: SPATIAL_TOOL_CALL_NAME, arguments: { name: 'run_submit', arguments: {} } }
        : { callId: 'c2', turn: 1, name: 'run_submit', arguments: {} },
    },
    {
      type: 'tool/call',
      seq: 4,
      time: 1030,
      data: proxied
        ? { callId: 'c3', turn: 1, name: SPATIAL_TOOL_CALL_NAME, arguments: JSON.stringify({ name: 'map_use', arguments: { action: 'pan', dx_px: 20, dy_px: -10, observation_id: 'obs-1' } }) }
        : { callId: 'c3', turn: 1, name: 'map_use', arguments: JSON.stringify({ action: 'pan', dx_px: 20, dy_px: -10, observation_id: 'obs-1' }) },
    },
    {
      type: 'tool/call',
      seq: 5,
      time: 1040,
      data: proxied
        ? { callId: 'c4', turn: 1, name: SPATIAL_TOOL_CALL_NAME, arguments: { name: 'map_observe', arguments: {} } }
        : { callId: 'c4', turn: 1, name: 'map_observe', arguments: {} },
    },
  ]

  const directEvents = makePair(false)
  const proxiedEvents = makePair(true)

  assert.deepEqual(
    replay(mapContainerProjectionDefinition, proxiedEvents),
    replay(mapContainerProjectionDefinition, directEvents),
  )
  assert.deepEqual(
    replay(spatialCatalogProjectionDefinition, proxiedEvents),
    replay(spatialCatalogProjectionDefinition, directEvents),
  )
  assert.deepEqual(
    replay(spatialAccessibilityProjectionDefinition, proxiedEvents),
    replay(spatialAccessibilityProjectionDefinition, directEvents),
  )
  assert.deepEqual(
    replay(spatialContextProjectionDefinition, proxiedEvents),
    replay(spatialContextProjectionDefinition, directEvents),
  )

  const foldInteraction = (events) => events.reduce((s, e) => applyMapInteractionEvent(s, e), initialMapInteractionState())
  assert.deepEqual(foldInteraction(proxiedEvents), foldInteraction(directEvents))
  assert.equal(foldInteraction(proxiedEvents).observations, 1)
  assert.equal(foldInteraction(proxiedEvents).actions, 1)
  assert.equal(foldInteraction(proxiedEvents).request?.action, 'pan')
})

test('map-analyst preset and map-web patches align with the 21-tool compact surface and omit internal task slugs', () => {
  const presetYml = readFileSync(new URL('../../presets/map-analyst/agent.cordis.yml', import.meta.url), 'utf8')
  const patchPresetYml = readFileSync(new URL('../../profiles/map-web/presets/map-analyst.patch.yml', import.meta.url), 'utf8')
  const cordisPatchYml = readFileSync(new URL('../../profiles/map-web/cordis.patch.yml', import.meta.url), 'utf8')

  assert.equal(CORE_SPATIAL_TOOL_NAMES.includes('map_list_basemaps'), false)
  for (const [label, text] of [['agent.cordis.yml', presetYml], ['map-analyst.patch.yml', patchPresetYml]]) {
    assert.match(text, /spatial_tool_search/, `${label} must mention spatial_tool_search`)
    assert.match(text, /spatial_tool_call/, `${label} must mention spatial_tool_call`)
    assert.match(text, /discover basemap options via spatial_tool_search[\s\S]*map_list_basemaps/, `${label} must route map_list_basemaps through discovery`)
    assert.doesNotMatch(text, /\bP0c\b/, `${label} must not leak internal phase slug P0c`)
  }
  assert.match(cordisPatchYml, /# 0\.03 lattice \(~3 km\):/, 'cordis.patch.yml spacing comment must match spacingDeg: 0.03')
  for (const slug of ['P0c', 'brand-fork', 'rightbar-map-only', 'preview-restore']) {
    assert.equal(cordisPatchYml.includes(slug), false, `cordis.patch.yml must not leak task slug "${slug}"`)
  }
})
