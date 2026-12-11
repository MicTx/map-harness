/**
 * Integration fixtures for built-in on-demand `map_run_code` and concurrent
 * Agent Team execution over REAL services (`NodePtcRuntime`, `ToolRuntime`,
 * `AgentLoop`, `TeamService`, `SubagentRuntime`, `mapContainer`,
 * `spatialCatalog`, `spatialContext`, and `@map-harness/map-tools`).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '../../../packages/util/brand/lib/index.js'
import { createUserMessage, LlmAdapter } from '../../../packages/llm/llm/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import * as JsonlSessionPersistence from '../../../packages/session/session-persistence-jsonl/lib/index.js'
import FsLocal from '../../../packages/fs/fs-local/lib/index.js'
import SubprocessLocal from '../../../packages/subprocess/subprocess-local/lib/index.js'
import SandboxLocal from '../../../packages/sandbox/sandbox-local/lib/index.js'
import SandboxPolicy from '../../../packages/sandbox/sandbox-policy/lib/index.js'
import NodePtcRuntime from '../../../packages/ptc-runtime/ptc-runtime-node/lib/index.js'
import AgentLoop from '../../../packages/core/agent-loop/lib/index.js'
import SubagentRuntime from '../../../packages/subagent/subagent/lib/index.js'
import * as SubagentSpawn from '../../../packages/subagent/subagent-spawn-in-process/lib/index.js'
import * as ToolSubagent from '../../../packages/subagent/tool-subagent/lib/index.js'
import TeamService from '../../../packages/team/agent-team/lib/index.js'
import * as ToolAgentTeam from '../../../packages/team/tool-agent-team/lib/index.js'
import { mountAgentLoopTestDependencies } from '../../../packages/test-support/agent-loop-testkit/lib/index.js'
import * as mapContainerPlugin from '../../map-container/src/plugin.ts'
import { mapContainerProjectionDefinition } from '../../map-container/src/projection.ts'
import * as spatialCatalogPlugin from '../../spatial-catalog/src/plugin.ts'
import { spatialCatalogProjectionDefinition } from '../../spatial-catalog/src/projection.ts'
import * as spatialContextPlugin from '../../spatial-context/src/plugin.ts'
import { spatialContextProjectionDefinition } from '../../spatial-context/src/projection.ts'
import * as mapToolsPlugin from '../src/a-index.ts'
import { CONCURRENCY_SAFE_SPATIAL_TOOLS, LEAD_ONLY_MAP_TOOL_NAMES } from '../src/spatial-catalog.ts'
import { MAP_RUN_CODE_TOOL_NAME } from '../src/ptc-tool.ts'
import { TEAMMATE_MAP_WRITE_DENIAL } from '../src/team-scope.ts'

function squareGeoJson(lon, lat, size = 0.01) {
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat]]],
      },
      properties: { name: 'square' },
    }],
  }
}

function pointGeoJson(lon, lat, name) {
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: { name },
    }],
  }
}

function textChunks(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolCallsChunks(calls) {
  const chunks = []
  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index]
    const callId = brandString(call.callId)
    const argsJson = JSON.stringify(call.args)
    chunks.push(
      { type: 'block-start', index, blockType: 'tool-call' },
      { type: 'tool-call-delta', index, id: callId, name: call.name, argumentsDelta: argsJson },
      { type: 'block-end', index, block: { type: 'tool-call', id: callId, name: call.name, arguments: argsJson } },
    )
  }
  chunks.push(
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 10 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  )
  return chunks
}

class ScriptedAdapter extends LlmAdapter {
  constructor(handler) {
    super()
    this.handler = handler
    this.requests = []
    this.error = null
  }

  resolveModel(provider, model) {
    return Promise.resolve({ provider, id: model, name: model })
  }

  async * stream(options) {
    this.requests.push(options)
    let chunks
    try {
      chunks = await this.handler(options)
    } catch (error) {
      this.error = error
      throw error
    }
    for (const chunk of chunks) {
      if (options.signal?.aborted) throw new Error('aborted')
      yield chunk
    }
  }
}

function waitForIdle(ctx, agent) {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

function replayProjection(definition, session) {
  let state = definition.init(session.header, session.inheritedEventCount)
  for (const event of session.snapshotEvents()) {
    state = definition.apply(state, event)
  }
  return state
}

function toolResultsFromMessages(messages) {
  const results = []
  for (const message of messages) {
    if (message.role !== 'tool') continue
    const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    results.push({ callId: message.toolCallId, isError: message.isError === true, text })
  }
  return results
}

function userTextsFromMessages(messages) {
  return messages
    .filter(message => message.role === 'user')
    .flatMap(message => message.content)
    .flatMap(block => block.type === 'text' ? [block.text] : [])
}

test('map_run_code runs concurrent Promise.all spatial reads, catalog_register, decision_update, and map_add_layer with clean projection replay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'map-ptc-conc-'))
  writeFileSync(join(dir, 'square.geojson'), JSON.stringify(squareGeoJson(116.0, 39.0)))
  writeFileSync(join(dir, 'points.geojson'), JSON.stringify(pointGeoJson(116.05, 39.05, 'park')))
  writeFileSync(join(dir, 'point-b.geojson'), JSON.stringify(pointGeoJson(116.1, 39.1, 'station')))

  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  await ctx.plugin(FsLocal, { cwd: dir })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(SubprocessLocal)
  await ctx.plugin(SandboxLocal, {})
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
  await ctx.plugin(NodePtcRuntime, {})
  await ctx.plugin(mapContainerPlugin)
  await ctx.plugin(spatialCatalogPlugin, { root: join(dir, 'catalog') })
  await ctx.plugin(spatialContextPlugin)
  await ctx.plugin(mapToolsPlugin, { toolSurface: 'full' })

  for (const name of CONCURRENCY_SAFE_SPATIAL_TOOLS) {
    assert.equal(ctx.tools.get(name)?.isConcurrencySafe?.({}), true, `${name} must declare isConcurrencySafe`)
  }
  assert.equal(ctx.tools.get('map_add_layer')?.isConcurrencySafe?.({}), false, 'mutating tools remain exclusive')
  assert.ok(ctx.tools.get(MAP_RUN_CODE_TOOL_NAME), 'map_run_code registers when ptcRuntime is mounted')

  let turnStep = 0
  let capturedProgramOutput = ''
  const adapter = new ScriptedAdapter((options) => {
    turnStep += 1
    if (turnStep === 1) {
      const hasMapRunCode = options.tools?.some(tool => tool.name === MAP_RUN_CODE_TOOL_NAME)
      assert.equal(hasMapRunCode, true, 'native root session exposes map_run_code on demand')
      const program = [
        'const state = await tools.map_get_state({});',
        'const reg = await tools.catalog_register({ path: "points.geojson", name: "parks" });',
        'const [area, dist, resolved] = await Promise.all([',
        '  tools.geo_area({ path: "square.geojson" }),',
        '  tools.geo_distance({ path_a: "points.geojson", path_b: "point-b.geojson" }),',
        '  tools.catalog_resolve({ resource: reg.resource.ref }),',
        ']);',
        'const plan = await tools.decision_update({',
        '  goal_revision: 1,',
        '  expected_plan_revision: 0,',
        '  interpretation: "Assess park coverage",',
        '  steps: ["register data", "compute area and distance", "add layer"],',
        '});',
        'const added = await tools.map_add_layer({ ref: reg.resource.ref, layer_id: "parks" });',
        'inspect({',
        '  initialRev: state.revision,',
        '  areaM2: area.area_m2,',
        '  distM: dist.distance_m,',
        '  resolvedRef: resolved.resource.ref,',
        '  planRev: plan.applied_plan_revision,',
        '  addedLayer: added.layer.id,',
        '});',
      ].join('\n')
      return toolCallsChunks([{
        callId: 'ptc-batch-1',
        name: MAP_RUN_CODE_TOOL_NAME,
        args: { description: 'Batch read, register, analyze, and map', code: program },
      }])
    }
    const results = toolResultsFromMessages(options.messages)
    const ptcResult = results.find(item => item.callId === 'ptc-batch-1')
    assert.ok(ptcResult, 'expected map_run_code result')
    assert.equal(ptcResult.isError, false, `map_run_code failed: ${ptcResult.text}`)
    capturedProgramOutput = ptcResult.text
    return textChunks('Completed batched spatial analysis and layer load.')
  })

  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(AgentLoop, { agents: [] })

  const lead = await ctx.agentLoop.create(SessionId('ptc-lead-1'), { provider: 'mock', model: 'mock' }, { cwd: dir })
  const idle = waitForIdle(ctx, lead)
  lead.followup(createUserMessage({ content: [{ type: 'text', text: 'Register parks and measure square' }], source: { kind: 'user' } }))
  await idle
  if (adapter.error !== null) throw adapter.error

  assert.match(capturedProgramOutput, /addedLayer:\s*'parks'/)
  assert.match(capturedProgramOutput, /planRev:\s*1/)
  assert.match(capturedProgramOutput, /initialRev:\s*0/)

  const events = lead.session.snapshotEvents()
  const startEvents = events.filter(event => event.type === 'tool/ptc-dispatch-start')
  const finishEvents = events.filter(event => event.type === 'tool/ptc-dispatch')
  assert.equal(startEvents.length, 7, 'all 7 nested spatial calls log tool/ptc-dispatch-start')
  assert.equal(finishEvents.length, 7, 'all 7 nested spatial calls log tool/ptc-dispatch')
  assert.equal(finishEvents.every(event => event.data.isError === false), true, 'every nested dispatch succeeded')

  const liveMap = ctx.sessionProjections.stateOf(lead.session, 'mapContainer')
  assert.equal(liveMap.revision, 1)
  assert.equal(liveMap.layers.length, 1)
  assert.equal(liveMap.layers[0].id, 'parks')
  assert.deepEqual(liveMap.pendingCalls, [])

  const liveCatalog = ctx.sessionProjections.stateOf(lead.session, 'spatialCatalog')
  assert.deepEqual(liveCatalog.pendingCalls, [])

  const liveFrame = ctx.sessionProjections.stateOf(lead.session, 'decisionFrame')
  assert.equal(liveFrame.plan?.planRevision, 1)
  assert.deepEqual(liveFrame.pendingCalls, [])

  assert.deepEqual(replayProjection(mapContainerProjectionDefinition, lead.session), liveMap)
  assert.deepEqual(replayProjection(spatialCatalogProjectionDefinition, lead.session), liveCatalog)
  assert.deepEqual(replayProjection(spatialContextProjectionDefinition, lead.session), liveFrame)
})

test('Agent Team spawns concurrent teammates with read-only Lead map access, parallel map_run_code, and Lead-owned map updates', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'map-team-conc-'))
  writeFileSync(join(dir, 'base.geojson'), JSON.stringify(squareGeoJson(116.0, 39.0)))
  writeFileSync(join(dir, 'zone-alpha.geojson'), JSON.stringify(pointGeoJson(116.02, 39.02, 'alpha')))
  writeFileSync(join(dir, 'zone-beta.geojson'), JSON.stringify(pointGeoJson(116.04, 39.04, 'beta')))

  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  await ctx.plugin(FsLocal, { cwd: dir })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(JsonlSessionPersistence, { root: join(dir, 'sessions') })
  await ctx.plugin(SubprocessLocal)
  await ctx.plugin(SandboxLocal, {})
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access' })
  await ctx.plugin(NodePtcRuntime, {})
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(TeamService, { defaultEnabled: true })
  await ctx.plugin(ToolSubagent, { provider: 'spawn', toolName: 'subagent' })
  await ctx.plugin(ToolAgentTeam)
  await ctx.plugin(mapContainerPlugin)
  await ctx.plugin(spatialCatalogPlugin, { root: join(dir, 'catalog') })
  await ctx.plugin(spatialContextPlugin)
  await ctx.plugin(mapToolsPlugin, { toolSurface: 'full' })

  const teammateSteps = new Map()
  let leadStep = 0
  const teammateDenials = { alpha: [], beta: [] }
  const teammateSeenLeadLayers = { alpha: [], beta: [] }
  const teammatePtcOutputs = { alpha: '', beta: '' }

  const adapter = new ScriptedAdapter((options) => {
    const users = userTextsFromMessages(options.messages)
    const allUsers = users.join('\n')
    const who = allUsers.includes('Analyze ZONE_ALPHA')
      ? 'alpha'
      : allUsers.includes('Analyze ZONE_BETA')
        ? 'beta'
        : 'lead'

    if (who !== 'lead') {
      const step = (teammateSteps.get(who) ?? 0) + 1
      teammateSteps.set(who, step)
      const zoneFile = who === 'alpha' ? 'zone-alpha.geojson' : 'zone-beta.geojson'
      if (step === 1) {
        const ptcCode = [
          'const [state, area] = await Promise.all([',
          '  tools.map_get_state({}),',
          '  tools.geo_area({ path: "base.geojson" }),',
          ']);',
          'let deniedMsg = "";',
          'try {',
          `  await tools.map_add_layer({ path: "${zoneFile}", layer_id: "${who}-nested" });`,
          '} catch (err) {',
          '  deniedMsg = err instanceof Error ? err.message : String(err);',
          '}',
          'inspect({ layerCount: state.layers.length, baseId: state.layers[0]?.id, areaM2: area.area_m2, deniedMsg });',
        ].join('\n')
        return toolCallsChunks([
          { callId: `${who}-read`, name: 'map_get_state', args: {} },
          { callId: `${who}-write`, name: 'map_add_layer', args: { path: zoneFile, layer_id: `${who}-direct` } },
          { callId: `${who}-obs`, name: 'map_observe', args: {} },
          { callId: `${who}-ptc`, name: MAP_RUN_CODE_TOOL_NAME, args: { description: `Inspect Lead map and area for ${who}`, code: ptcCode } },
        ])
      }
      const results = toolResultsFromMessages(options.messages)
      const readRes = results.find(item => item.callId === `${who}-read`)
      const writeRes = results.find(item => item.callId === `${who}-write`)
      const obsRes = results.find(item => item.callId === `${who}-obs`)
      const ptcRes = results.find(item => item.callId === `${who}-ptc`)
      assert.equal(readRes?.isError, false, `${who} map_get_state must succeed: ${readRes?.text}`)
      teammateSeenLeadLayers[who] = JSON.parse(readRes.text).layers.map(layer => layer.id)
      assert.equal(writeRes?.isError, true, `${who} map_add_layer must be denied`)
      assert.equal(obsRes?.isError, true, `${who} map_observe must be denied`)
      teammateDenials[who].push(writeRes.text, obsRes.text)
      assert.equal(ptcRes?.isError, false, `${who} map_run_code must succeed: ${ptcRes?.text}`)
      teammatePtcOutputs[who] = ptcRes.text
      return textChunks(`ARTIFACT:${zoneFile}`)
    }

    leadStep += 1
    if (leadStep === 1) {
      return toolCallsChunks([
        { callId: 'lead-base', name: 'map_add_layer', args: { path: 'base.geojson', layer_id: 'base' } },
      ])
    }
    if (leadStep === 2) {
      const baseRes = toolResultsFromMessages(options.messages).find(item => item.callId === 'lead-base')
      assert.equal(baseRes?.isError, false, `lead map_add_layer failed: ${baseRes?.text}`)
      return toolCallsChunks([
        { callId: 'spawn-alpha', name: 'subagent', args: { name: 'alpha', description: 'Analyze ZONE_ALPHA', prompt: 'Analyze ZONE_ALPHA using map_get_state and map_run_code.' } },
        { callId: 'spawn-beta', name: 'subagent', args: { name: 'beta', description: 'Analyze ZONE_BETA', prompt: 'Analyze ZONE_BETA using map_get_state and map_run_code.' } },
      ])
    }
    const leadResults = toolResultsFromMessages(options.messages)
    for (const id of ['spawn-alpha', 'spawn-beta']) {
      const spawnRes = leadResults.find(item => item.callId === id)
      assert.ok(spawnRes, `missing ${id} result`)
      assert.equal(spawnRes.isError, false, `${id} failed: ${spawnRes.text}`)
    }
    const allUserTexts = users.join('\n')
    const hasAlpha = allUserTexts.includes('ARTIFACT:zone-alpha.geojson')
    const hasBeta = allUserTexts.includes('ARTIFACT:zone-beta.geojson')
    if (hasAlpha && hasBeta && !toolResultsFromMessages(options.messages).some(r => r.callId === 'lead-add-alpha')) {
      return toolCallsChunks([
        { callId: 'lead-add-alpha', name: 'map_add_layer', args: { path: 'zone-alpha.geojson', layer_id: 'alpha' } },
        { callId: 'lead-add-beta', name: 'map_add_layer', args: { path: 'zone-beta.geojson', layer_id: 'beta' } },
      ])
    }
    if (toolResultsFromMessages(options.messages).some(r => r.callId === 'lead-add-alpha')) {
      return textChunks('Both teammate artifacts added to the Lead map.')
    }
    return textChunks('Spawned alpha and beta.')
  })

  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(AgentLoop, { agents: [] })

  const lead = await ctx.agentLoop.create(SessionId('team-lead-1'), { provider: 'mock', model: 'mock' }, { cwd: dir })
  assert.equal(ctx.agentTeams.isEnabled(lead), true, 'TeamService defaultEnabled activates on root startup')

  const firstIdle = waitForIdle(ctx, lead)
  lead.followup(createUserMessage({ content: [{ type: 'text', text: 'Load base and delegate alpha and beta' }], source: { kind: 'user' } }))
  await firstIdle
  while (await ctx.subagents.waitForTreeWork(lead)) {
    if (lead.status !== 'idle') await waitForIdle(ctx, lead)
  }
  if (lead.status !== 'idle') await waitForIdle(ctx, lead)
  if (adapter.error !== null) throw adapter.error

  assert.deepEqual(teammateSeenLeadLayers.alpha, ['base'])
  assert.deepEqual(teammateSeenLeadLayers.beta, ['base'])
  for (const who of ['alpha', 'beta']) {
    for (const msg of teammateDenials[who]) {
      assert.ok(msg.includes(TEAMMATE_MAP_WRITE_DENIAL), `${who} expected teammate write denial, got: ${msg}`)
    }
    assert.match(teammatePtcOutputs[who], /baseId:\s*'base'/)
    assert.ok(teammatePtcOutputs[who].includes(TEAMMATE_MAP_WRITE_DENIAL), `${who} nested map_add_layer inside map_run_code must be denied`)
  }

  const finalMap = ctx.sessionProjections.stateOf(lead.session, 'mapContainer')
  assert.equal(finalMap.revision, 3)
  assert.deepEqual(finalMap.layers.map(layer => layer.id), ['base', 'alpha', 'beta'])
  assert.equal(LEAD_ONLY_MAP_TOOL_NAMES.has('map_add_layer'), true)
  assert.equal(LEAD_ONLY_MAP_TOOL_NAMES.has('map_observe'), true)
})
