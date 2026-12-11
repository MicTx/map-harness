import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { defineToolPack, ToolPackRegistry } from '../src/pack.ts'
import {
  MAX_PIPELINE_STEPS,
  SPATIAL_PIPELINE_BATCH_META_KIND,
  SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
  extractStepRefs,
  parseStepRef,
  resolveStepArgs,
  spatialPipelineBatchMetaSchema,
} from '../src/pipeline-protocol.ts'
import {
  PipelineValidationError,
  executePipelineBatch,
  validatePipelineBatch,
} from '../src/pipeline-engine.ts'

function createFakeExec(signal = new AbortController().signal) {
  const deferredContexts = []
  return {
    callId: ToolCallId('pipe-call-1'),
    rootCallId: ToolCallId('pipe-call-1'),
    name: 'spatial_pipeline',
    arguments: {},
    token: Symbol('exec'),
    signal,
    deferContext(msg) {
      deferredContexts.push(msg)
    },
    concludeTurn() {},
    deferredContexts,
  }
}

function makeStepTool(name, handler) {
  return defineTool({
    name,
    description: `Step tool ${name}`,
    parameters: {
      val: { type: 'json' },
      fail: { type: 'boolean' },
      delayMs: { type: 'number' },
      items: { type: 'array' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      return handler(args)
    },
  })
}

test('parseStepRef, extractStepRefs, and resolveStepArgs resolve nested dot and bracket paths', () => {
  const parsed = parseStepRef('steps.buf_1.output.features[0].geometry.rings.1')
  assert.deepEqual(parsed, {
    raw: 'steps.buf_1.output.features[0].geometry.rings.1',
    stepId: 'buf_1',
    segments: ['features', 0, 'geometry', 'rings', 1],
  })
  assert.deepEqual(parseStepRef('steps.s1.output'), {
    raw: 'steps.s1.output',
    stepId: 's1',
    segments: [],
  })
  assert.equal(parseStepRef('steps..output.x'), undefined)

  const rawArgs = {
    primary: { $ref: 'steps.s1.output.features[0].id' },
    nested: [
      { geom: { $ref: 'steps.s2.output' } },
      { literal: 42 },
    ],
  }
  const extracted = extractStepRefs(rawArgs)
  assert.equal(extracted.invalidRefs.length, 0)
  assert.deepEqual(extracted.refs.map(r => r.stepId), ['s1', 's2'])

  const completed = new Map([
    ['s1', { features: [{ id: 'feat-A' }] }],
    ['s2', { type: 'Polygon', coordinates: [[[0, 0]]] }],
  ])
  const resolved = resolveStepArgs(rawArgs, completed)
  assert.deepEqual(resolved, {
    primary: 'feat-A',
    nested: [
      { geom: { type: 'Polygon', coordinates: [[[0, 0]]] } },
      { literal: 42 },
    ],
  })
})

test('validatePipelineBatch enforces max steps, duplicates, cycles, unsupported, recursive, and unactivated tools', () => {
  const registry = new ToolPackRegistry()
  registry.register(defineToolPack({
    id: 'geo',
    title: 'Geo',
    description: 'Geo tools',
    tools: [
      { definition: makeStepTool('geo_read', async a => a), concurrency: 'safe', pipeline: 'read' },
      { definition: makeStepTool('geo_mutate', async a => a), concurrency: 'exclusive', pipeline: 'map-mutation' },
      { definition: makeStepTool('geo_unsupported', async a => a), concurrency: 'exclusive', pipeline: 'unsupported' },
      { definition: makeStepTool('geo_deferred', async a => a), concurrency: 'safe', pipeline: 'read', exposure: 'deferred' },
    ],
  }))

  const activeTools = new Set(['geo_read', 'geo_mutate', 'geo_unsupported'])
  const isToolActive = name => activeTools.has(name)

  // Empty batch
  assert.throws(
    () => validatePipelineBatch({ steps: [] }, { registry, isToolActive }),
    err => err instanceof PipelineValidationError && err.code === 'PIPELINE_EMPTY_BATCH',
  )

  // Exceeds MAX_PIPELINE_STEPS (16)
  const tooMany = Array.from({ length: MAX_PIPELINE_STEPS + 1 }, (_, i) => ({
    id: `s${i}`,
    tool: 'geo_read',
    args: {},
  }))
  assert.throws(
    () => validatePipelineBatch({ steps: tooMany }, { registry, isToolActive }),
    err => err instanceof PipelineValidationError && err.code === 'PIPELINE_MAX_STEPS_EXCEEDED',
  )

  // Duplicate step id
  assert.throws(
    () => validatePipelineBatch({
      steps: [
        { id: 's1', tool: 'geo_read', args: {} },
        { id: 's1', tool: 'geo_read', args: {} },
      ],
    }, { registry, isToolActive }),
    err => err instanceof PipelineValidationError && err.code === 'PIPELINE_DUPLICATE_STEP_ID',
  )

  // Recursive spatial_pipeline
  assert.throws(
    () => validatePipelineBatch({
      steps: [{ id: 's1', tool: 'spatial_pipeline', args: {} }],
    }, { registry, isToolActive }),
    err => err instanceof PipelineValidationError && err.code === 'PIPELINE_RECURSIVE_CALL',
  )

  // Unactivated tool produces TOOL_NOT_ACTIVATED hint
  assert.throws(
    () => validatePipelineBatch({
      steps: [{ id: 's1', tool: 'geo_deferred', args: {} }],
    }, { registry, isToolActive }),
    err => err instanceof PipelineValidationError
      && err.code === 'TOOL_NOT_ACTIVATED'
      && err.message.includes('tool_activate'),
  )

  // Unsupported tool
  assert.throws(
    () => validatePipelineBatch({
      steps: [{ id: 's1', tool: 'geo_unsupported', args: {} }],
    }, { registry, isToolActive }),
    err => err instanceof PipelineValidationError && err.code === 'PIPELINE_UNSUPPORTED_TOOL',
  )

  // Cycle via $ref
  assert.throws(
    () => validatePipelineBatch({
      steps: [
        { id: 'a', tool: 'geo_read', args: { val: { $ref: 'steps.b.output.x' } } },
        { id: 'b', tool: 'geo_read', args: { val: { $ref: 'steps.a.output.y' } } },
      ],
    }, { registry, isToolActive }),
    err => err instanceof PipelineValidationError && err.code === 'PIPELINE_CYCLE',
  )
})

test('executePipelineBatch runs concurrency-safe reads in parallel waves and map-mutations sequentially via MapShadowAdapter', async () => {
  let activeReadCount = 0
  let maxObservedParallelReads = 0
  const mutationSequence = []

  const registry = new ToolPackRegistry()
  registry.register(defineToolPack({
    id: 'spatial',
    title: 'Spatial',
    description: 'Read + mutation tools',
    defaultExposure: 'core',
    tools: [
      {
        definition: makeStepTool('geo_read', async (args) => {
          activeReadCount += 1
          maxObservedParallelReads = Math.max(maxObservedParallelReads, activeReadCount)
          await new Promise(resolve => setTimeout(resolve, args.delayMs ?? 20))
          activeReadCount -= 1
          return { result: args.val }
        }),
        concurrency: 'safe',
        pipeline: 'read',
      },
      {
        definition: makeStepTool('map_add_layer', async args => ({ added: args.val })),
        concurrency: 'exclusive',
        pipeline: 'map-mutation',
      },
    ],
  }))

  const shadowAdapter = {
    createShadow({ outerCallSeq }) {
      return { state: { layers: [] }, revision: 10, outerCallSeq }
    },
    async executeMutation({ step, resolvedArgs, shadow }) {
      mutationSequence.push({
        stepId: step.id,
        prevRevision: shadow.revision,
        outerCallSeq: shadow.outerCallSeq,
        val: resolvedArgs.val,
      })
      const nextRevision = shadow.revision + 1
      const prevLayers = shadow.state.layers
      return {
        output: { layerId: `layer-${step.id}`, revision: nextRevision, val: resolvedArgs.val },
        meta: { kind: 'map-change', revision: nextRevision, outerCallSeq: shadow.outerCallSeq },
        nextState: { layers: [...prevLayers, step.id] },
        nextRevision,
      }
    },
  }

  const plan = validatePipelineBatch({
    atomicity: 'atomic',
    steps: [
      { id: 'r1', tool: 'geo_read', args: { val: 'alpha', delayMs: 25 } },
      { id: 'r2', tool: 'geo_read', args: { val: 'beta', delayMs: 25 } },
      { id: 'r3', tool: 'geo_read', args: { val: 'gamma', delayMs: 25 } },
      {
        id: 'm1',
        tool: 'map_add_layer',
        args: { val: { $ref: 'steps.r1.output.result' } },
      },
      {
        id: 'm2',
        tool: 'map_add_layer',
        args: { val: { $ref: 'steps.r2.output.result' } },
        dependsOn: ['r3'],
      },
    ],
  }, {
    registry,
    isToolActive: () => true,
  })

  // Wave 0 should contain r1, r2, r3; Wave 1 should contain m1, m2.
  assert.equal(plan.waves.length, 2)
  assert.deepEqual(plan.waves[0].map(s => s.step.id), ['r1', 'r2', 'r3'])
  assert.deepEqual(plan.waves[1].map(s => s.step.id), ['m1', 'm2'])

  const result = await executePipelineBatch(plan, {
    registry,
    exec: createFakeExec(),
    maxParallel: 4,
    mapShadowAdapter: shadowAdapter,
    outerCallSeq: 77,
  })

  assert.equal(result.ok, true)
  assert.equal(result.rolledBack, false)
  assert.equal(result.initialRevision, 10)
  assert.equal(result.finalRevision, 12)
  assert.ok(maxObservedParallelReads >= 2, `expected parallel read overlap, got ${maxObservedParallelReads}`)
  assert.deepEqual(mutationSequence, [
    { stepId: 'm1', prevRevision: 10, outerCallSeq: 77, val: 'alpha' },
    { stepId: 'm2', prevRevision: 11, outerCallSeq: 77, val: 'beta' },
  ])

  assert.equal(result.batchMeta.kind, SPATIAL_PIPELINE_BATCH_META_KIND)
  assert.equal(result.batchMeta.schemaVersion, SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION)
  assert.equal(spatialPipelineBatchMetaSchema.safeParse(result.batchMeta).success, true)
})

test('executePipelineBatch supports atomic rollback and best-effort partial continuation', async () => {
  const registry = new ToolPackRegistry()
  registry.register(defineToolPack({
    id: 'spatial',
    title: 'Spatial',
    description: 'Test failure modes',
    defaultExposure: 'core',
    tools: [
      {
        definition: makeStepTool('geo_read', async (args) => {
          if (args.fail === true) throw new Error('read failure')
          return { ok: true, val: args.val }
        }),
        concurrency: 'safe',
        pipeline: 'read',
      },
      {
        definition: makeStepTool('map_mutate', async (args) => {
          if (args.fail === true) throw new Error('mutation failure')
          return { mutated: args.val }
        }),
        concurrency: 'exclusive',
        pipeline: 'map-mutation',
      },
    ],
  }))

  let rollbackCount = 0
  const adapter = {
    createShadow() {
      return { state: {}, revision: 3 }
    },
    async executeMutation({ step, resolvedArgs, shadow }) {
      if (resolvedArgs.fail === true) throw new Error(`mutation ${step.id} failed`)
      return {
        output: { mutated: resolvedArgs.val },
        nextState: { step: step.id },
        nextRevision: shadow.revision + 1,
      }
    },
    rollback() {
      rollbackCount += 1
    },
  }

  // Atomic mode rolls back shadow revision and skips subsequent wave steps.
  const atomicPlan = validatePipelineBatch({
    atomicity: 'atomic',
    steps: [
      { id: 'm1', tool: 'map_mutate', args: { val: 'first' } },
      { id: 'm2', tool: 'map_mutate', args: { fail: true }, dependsOn: ['m1'] },
      { id: 'r_after', tool: 'geo_read', args: { val: 'never' }, dependsOn: ['m2'] },
    ],
  }, { registry, isToolActive: () => true })

  const atomicRes = await executePipelineBatch(atomicPlan, {
    registry,
    exec: createFakeExec(),
    mapShadowAdapter: adapter,
  })
  assert.equal(atomicRes.ok, false)
  assert.equal(atomicRes.rolledBack, true)
  assert.equal(atomicRes.initialRevision, 3)
  assert.equal(atomicRes.finalRevision, 3)
  assert.equal(rollbackCount, 1)
  assert.equal(atomicRes.steps.find(s => s.id === 'r_after')?.status, 'skipped')

  // Best-effort mode continues independent branches while skipping dependents of failed steps.
  const bestEffortPlan = validatePipelineBatch({
    atomicity: 'best-effort',
    steps: [
      { id: 'fail_root', tool: 'geo_read', args: { fail: true } },
      { id: 'ok_root', tool: 'geo_read', args: { val: 'independent' } },
      { id: 'dep_child', tool: 'geo_read', args: { val: { $ref: 'steps.fail_root.output.val' } } },
      { id: 'ok_child', tool: 'geo_read', args: { val: { $ref: 'steps.ok_root.output.val' } } },
    ],
  }, { registry, isToolActive: () => true })

  const bestEffortRes = await executePipelineBatch(bestEffortPlan, {
    registry,
    exec: createFakeExec(),
  })
  assert.equal(bestEffortRes.ok, false)
  assert.equal(bestEffortRes.rolledBack, false)
  assert.equal(bestEffortRes.succeededCount, 2)
  assert.equal(bestEffortRes.failedCount, 1)
  assert.equal(bestEffortRes.skippedCount, 1)
  assert.equal(bestEffortRes.steps.find(s => s.id === 'dep_child')?.status, 'skipped')
  assert.equal(bestEffortRes.steps.find(s => s.id === 'ok_child')?.status, 'succeeded')
})
