import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { defineToolPack, ToolPackRegistry } from '../src/pack.ts'

function makeDummyTool(name, options = {}) {
  return defineTool({
    name,
    description: options.description ?? `Tool ${name}`,
    parameters: {
      value: { type: 'string', description: 'Input value' },
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    ...(options.isConcurrencySafe !== undefined ? { isConcurrencySafe: options.isConcurrencySafe } : {}),
    async execute() {
      return { ok: true }
    },
  })
}

test('defineToolPack normalizes defaults and rejects invalid or duplicate tool names', () => {
  const pack = defineToolPack({
    id: 'geo',
    title: 'Geometry Tools',
    description: 'Vector geometry helpers',
    tools: [
      {
        definition: makeDummyTool('geo_buffer'),
        concurrency: 'safe',
        pipeline: 'read',
        keywords: ['buffer', '缓冲区'],
      },
      {
        definition: makeDummyTool('geo_area', {
          isConcurrencySafe: (args) => args.value !== 'exclusive',
        }),
        exposure: 'core',
        pipeline: 'read',
      },
    ],
  })

  assert.equal(pack.id, 'geo')
  assert.equal(pack.defaultExposure, 'deferred')
  assert.equal(pack.tools[0].exposure, 'deferred')
  assert.equal(pack.tools[1].exposure, 'core')
  assert.equal(typeof pack.tools[1].concurrency, 'function')

  assert.throws(() => defineToolPack({
    id: '   ',
    title: 'Bad',
    description: 'Empty id',
    tools: [],
  }), /non-empty string/)

  assert.throws(() => defineToolPack({
    id: 'dup',
    title: 'Dup',
    description: 'Dup tools',
    tools: [
      { definition: makeDummyTool('dup_tool') },
      { definition: makeDummyTool('dup_tool') },
    ],
  }), /duplicate tool "dup_tool"/)
})

test('ToolPackRegistry registers, looks up, rejects conflicts, and disposes reversibly', () => {
  const registry = new ToolPackRegistry()
  let changes = 0
  const off = registry.onChange(() => { changes += 1 })

  const geoPack = defineToolPack({
    id: 'geo',
    title: 'Geometry',
    description: 'Geometry operations',
    tools: [
      { definition: makeDummyTool('geo_buffer'), concurrency: 'safe', pipeline: 'read' },
      { definition: makeDummyTool('geo_union'), concurrency: 'safe', pipeline: 'read' },
    ],
  })

  const disposeGeo = registry.register(geoPack)
  assert.equal(changes, 1)
  assert.equal(registry.getPack('geo'), geoPack)
  assert.equal(registry.getTool('geo_buffer')?.definition.name, 'geo_buffer')
  assert.equal(registry.packOfTool('geo_union'), geoPack)
  assert.equal(registry.listPacks().length, 1)
  assert.equal(registry.listTools().length, 2)

  // Reject duplicate pack id.
  assert.throws(() => registry.register(defineToolPack({
    id: 'geo',
    title: 'Geo Duplicate',
    description: 'Duplicate id',
    tools: [{ definition: makeDummyTool('geo_other') }],
  })), /already registered/)

  // Reject duplicate tool name across packs without leaving partial state.
  assert.throws(() => registry.register(defineToolPack({
    id: 'other',
    title: 'Other',
    description: 'Colliding tool',
    tools: [
      { definition: makeDummyTool('other_first') },
      { definition: makeDummyTool('geo_buffer') },
    ],
  })), /conflicts with existing registration in pack "geo"/)
  assert.equal(registry.getPack('other'), undefined)
  assert.equal(registry.getTool('other_first'), undefined)

  // Reversible disposal is idempotent and allows re-registration.
  disposeGeo()
  disposeGeo()
  assert.equal(changes, 2)
  assert.equal(registry.getPack('geo'), undefined)
  assert.equal(registry.getTool('geo_buffer'), undefined)
  assert.equal(registry.packOfTool('geo_buffer'), undefined)
  assert.equal(registry.listPacks().length, 0)
  assert.equal(registry.listTools().length, 0)

  const disposeAgain = registry.register(geoPack)
  assert.equal(registry.getPack('geo'), geoPack)
  disposeAgain()
  off()
})

test('resolveConcurrency handles safe, exclusive, predicate, throwing predicate, and unknown tools', () => {
  const registry = new ToolPackRegistry()
  registry.register(defineToolPack({
    id: 'mixed',
    title: 'Mixed',
    description: 'Mixed concurrency policies',
    tools: [
      { definition: makeDummyTool('t_safe'), concurrency: 'safe' },
      { definition: makeDummyTool('t_exclusive'), concurrency: 'exclusive' },
      {
        definition: makeDummyTool('t_pred'),
        concurrency: (args) => typeof args === 'object' && args !== null && args.mode === 'read',
      },
      {
        definition: makeDummyTool('t_throws'),
        concurrency: () => {
          throw new Error('boom')
        },
      },
    ],
  }))

  assert.equal(registry.resolveConcurrency('t_safe', {}), true)
  assert.equal(registry.resolveConcurrency('t_exclusive', {}), false)
  assert.equal(registry.resolveConcurrency('t_pred', { mode: 'read' }), true)
  assert.equal(registry.resolveConcurrency('t_pred', { mode: 'write' }), false)
  assert.equal(registry.resolveConcurrency('t_throws', {}), false)
  assert.equal(registry.resolveConcurrency('nonexistent_tool', {}), false)
})
