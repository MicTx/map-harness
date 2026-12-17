import { ToolStep } from '../../../packages/core/tools/lib/pipeline.js'
import { createMapTestSession, ensureMapTestSessionData } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { defineTool, projectToolSchema } from '@deepseek-ai/dsh-tools'
import ToolRuntimeService, {
  EnhancedNativeStrategy,
  OrchestratedToolExecutor,
  SPATIAL_PIPELINE_BATCH_META_KIND,
  TOOL_ACTIVATION_META_KIND,
  TOOL_NOT_ACTIVATED_CODE,
  ToolPackRegistry,
  defineToolPack,
  isToolActive,
} from '../src/index.ts'

function createBufferTool() {
  return defineTool({
    name: 'geo_buffer',
    description: 'Create a buffer polygon around a feature.',
    parameters: {
      distance_m: { type: 'number', required: true, description: 'Buffer distance in meters' },
    },
    output: {
      schema: {
        type: 'object',
        properties: { buffered: { type: 'number' } },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      return { buffered: args.distance_m }
    },
  })
}

function createMapAddLayerTool() {
  return defineTool({
    name: 'map_add_layer',
    description: 'Add a layer to the map.',
    parameters: {
      name: { type: 'string', required: true },
    },
    output: {
      schema: {
        type: 'object',
        properties: { layerName: { type: 'string' }, revision: { type: 'integer' } },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ kind: 'map-change', revision: value.revision }),
    },
    async execute(args) {
      return { layerName: args.name, revision: 1 }
    },
  })
}

function makeFakeAgent(ctx, session) {
  return {
    id: session.id,
    session,
    ctx,
    options: { provider: 'mock', model: 'mock' },
  }
}

test('ToolRuntimeService mounts core tools, enforces progressive activation, heals unactivated calls, updates prompt, and collects telemetry', async () => {
  const ctx = new Context()
  try {
    await ensureMapTestSessionData(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolsService)
    await ctx.plugin(ToolRuntimeService, { exposureMode: 'progressive', maxParallel: 4 })

    const disposePack = ctx.toolRuntime.registerPack(defineToolPack({
      id: 'geo',
      title: 'Geometry Pack',
      description: 'Spatial geometry buffer and layer tools',
      guidance: 'Use geo_buffer before map_add_layer when buffering features.',
      tools: [
        {
          definition: createBufferTool(),
          exposure: 'deferred',
          concurrency: 'safe',
          pipeline: 'read',
          keywords: ['buffer', '缓冲区'],
        },
        {
          definition: createMapAddLayerTool(),
          exposure: 'deferred',
          concurrency: 'exclusive',
          pipeline: 'map-mutation',
          keywords: ['layer', '图层'],
        },
      ],
    }))

    const session = await createMapTestSession(ctx)
    const agent = makeFakeAgent(ctx, session)
    await ctx.parallel('agent/created', { agent })

    // Step 1: Resolve visible tools before activation — only the 3 pinned core meta-tools should be visible.
    const toolSet1 = ToolStep.capture(ctx.tools, agent)
    const visibleBefore = toolSet1.declarations.map(t => t.name).sort()
    assert.deepEqual(visibleBefore, ['spatial_pipeline', 'tool_activate', 'tool_search'])

    // Static catalog index should exist; dynamic active-packs section should be empty before activation.
    const promptBefore = await ctx.systemPrompt.assemble({ scope: agent, agent, toolStep: toolSet1 })
    assert.ok(promptBefore.sections.some(s => s.name === 'tool-runtime:catalog-index'))
    const activeSectionBefore = promptBefore.sections.find(s => s.name === 'tool-runtime:active-packs')
    assert.equal(activeSectionBefore?.text, '')

    // Calling unactivated deferred tool triggers TOOL_NOT_ACTIVATED self-healing interceptor.
    const unactivatedBatch = await ctx.tools.execute({
      calls: [{
        type: 'tool-call',
        id: ToolCallId('c-unactivated'),
        name: 'geo_buffer',
        arguments: '{"distance_m":500}',
      }],
      signal: new AbortController().signal,
      agent,
      toolStep: toolSet1,
      log: { turn: 1, step: 1 },
    })


    const unactivatedRes = unactivatedBatch.results[0]?.result
    assert.equal(unactivatedRes?.isError, true)
    assert.equal(unactivatedRes?.error?.info?.code, TOOL_NOT_ACTIVATED_CODE)
    assert.ok(unactivatedRes?.error?.message.includes('tool_activate'))

    // Step 2: Model calls tool_search (Chinese synonym "缓冲区") and tool_activate.
    const toolSet2 = ToolStep.capture(ctx.tools, agent)
    const activationBatch = await ctx.tools.execute({
      calls: [
        {
          type: 'tool-call',
          id: ToolCallId('c-search'),
          name: 'tool_search',
          arguments: '{"query":"缓冲区"}',
        },
        {
          type: 'tool-call',
          id: ToolCallId('c-activate'),
          name: 'tool_activate',
          arguments: '{"packs":["geo"]}',
        },
      ],
      signal: new AbortController().signal,
      agent,
      toolStep: toolSet2,
      log: { turn: 1, step: 2 },
    })


    const searchOutcome = activationBatch.results[0]?.result
    assert.equal(searchOutcome?.isError, false)
    assert.equal(searchOutcome?.value?.matches?.[0]?.name, 'geo_buffer')

    const activateOutcome = activationBatch.results[1]?.result
    assert.equal(activateOutcome?.isError, false)
    assert.equal(activateOutcome?.meta?.kind, TOOL_ACTIVATION_META_KIND)
    assert.equal(isToolActive(session.id, 'geo_buffer', ctx.toolRuntime.registry, 'progressive'), true)

    // Step 3: Resolve tools again — geo_buffer and map_add_layer are now active + dynamic guidance at order 4500 appears.
    const toolSet3 = ToolStep.capture(ctx.tools, agent)
    const visibleAfter = toolSet3.declarations.map(t => t.name).sort()
    assert.deepEqual(visibleAfter, ['geo_buffer', 'map_add_layer', 'spatial_pipeline', 'tool_activate', 'tool_search'])

    const promptAfter = await ctx.systemPrompt.assemble({ scope: agent, agent, toolStep: toolSet3 })
    const catalogIdx = promptAfter.sections.findIndex(s => s.name === 'tool-runtime:catalog-index')
    const activeIdx = promptAfter.sections.findIndex(s => s.name === 'tool-runtime:active-packs')
    assert.ok(catalogIdx >= 0 && activeIdx > catalogIdx, 'dynamic active-pack guidance must follow static catalog section')
    assert.ok(promptAfter.sections[activeIdx]?.text.includes('Geometry Pack'))

    // Execute map_add_layer and spatial_pipeline, verify post-action map feedback hook + batch meta.
    const execBatch = await ctx.tools.execute({
      calls: [
        {
          type: 'tool-call',
          id: ToolCallId('c-mutate'),
          name: 'map_add_layer',
          arguments: '{"name":"roads"}',
        },
        {
          type: 'tool-call',
          id: ToolCallId('c-pipe'),
          name: 'spatial_pipeline',
          arguments: JSON.stringify({
            steps: [
              { id: 'buf', tool: 'geo_buffer', args: { distance_m: 250 } },
              { id: 'lay', tool: 'map_add_layer', args: { name: 'buffer-layer' }, dependsOn: ['buf'] },
            ],
          }),
        },
      ],
      signal: new AbortController().signal,
      agent,
      toolStep: toolSet3,
      log: { turn: 1, step: 3 },
    })


    assert.equal(execBatch.results[0]?.result.isError, false)
    assert.ok(execBatch.additionalContexts.length >= 1, 'expected compact post-action map feedback notice')
    assert.equal(execBatch.results[1]?.result.isError, false)
    assert.equal(execBatch.results[1]?.result.meta?.kind, SPATIAL_PIPELINE_BATCH_META_KIND)
    assert.equal(typeof execBatch.results[1]?.result.meta?.outerCallSeq, 'number')

    const stats = ctx.toolRuntime.telemetry.snapshot()
    assert.equal(stats.totalCalls, 5)
    assert.equal(stats.notActivatedCalls, 1)
    assert.equal(stats.succeededCalls, 4)

    disposePack()
    assert.equal(ctx.toolRuntime.registry.getPack('geo'), undefined)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('OrchestratedToolExecutor supports pluggable ExecutionStrategy registration and switching', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolsService)

    const registry = new ToolPackRegistry()
    const executor = new OrchestratedToolExecutor(ctx, { registry })
    assert.ok(executor.activeStrategy() instanceof EnhancedNativeStrategy)

    let customInvoked = 0
    const customStrategy = {
      id: 'custom-mock',
      describe: tools => ({ schemas: tools.map(t => projectToolSchema(t, false)) }),
      async execute(input) {
        customInvoked += 1
        return {
          results: input.calls.map(c => ({
            callId: c.id,
            result: {
              isError: false,
              value: { strategy: 'custom-mock' },
              content: [{ type: 'text', text: '{"strategy":"custom-mock"}' }],
            },
          })),
          additionalContexts: [],
          concluded: false,
        }
      },
    }

    const disposeStrategy = executor.registerStrategy(customStrategy)
    executor.selectStrategy('custom-mock')
    assert.equal(executor.activeStrategy().id, 'custom-mock')

    const res = await executor.execute({
      calls: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'any_tool', arguments: '{}' }],
      signal: new AbortController().signal,
    })
    assert.equal(customInvoked, 1)
    assert.equal(res.results[0]?.result.value?.strategy, 'custom-mock')

    disposeStrategy()
    assert.equal(executor.activeStrategy().id, 'enhanced-native')
  } finally {
    await ctx.fiber.dispose()
  }
})
