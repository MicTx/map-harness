import { createMapTestSession } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  TOOL_ACTIVATION_META_KIND,
  TOOL_ACTIVATION_PROJECTION_KEY,
  TOOL_ACTIVATION_SCHEMA_VERSION,
  createStoreActivationResolver,
  isToolActive,
  parseToolActivationMeta,
  toolActivationMetaSchema,
  toolActivationProjectionDefinition,
} from '../src/activation-projection.ts'
import { defineToolPack, ToolPackRegistry } from '../src/pack.ts'

function dummyDef(name) {
  return defineTool({
    name,
    description: `Tool ${name}`,
    parameters: {},
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute() {
      return { ok: true }
    },
  })
}

test('toolActivationMetaSchema validates v1 activation metadata and rejects invalid versions/kinds', () => {
  const valid = {
    kind: TOOL_ACTIVATION_META_KIND,
    schemaVersion: TOOL_ACTIVATION_SCHEMA_VERSION,
    activatedPacks: ['geo'],
    activatedTools: ['terrain_viewshed'],
  }
  assert.deepEqual(parseToolActivationMeta(valid), valid)
  assert.equal(toolActivationMetaSchema.safeParse({ ...valid, schemaVersion: 2 }).success, false)
  assert.equal(toolActivationMetaSchema.safeParse({ ...valid, kind: 'other' }).success, false)
  assert.equal(parseToolActivationMeta(null), undefined)
})

test('toolActivation projection folds non-error tool/result events monotonically and replays across restore/hydrate', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    const handle = await ctx.sessionProjections.register(toolActivationProjectionDefinition)

    assert.equal(toolActivationProjectionDefinition.key, TOOL_ACTIVATION_PROJECTION_KEY)
    assert.equal(toolActivationProjectionDefinition.stateVersion, 1)

    const session = await createMapTestSession(ctx)
    const initialState = handle.stateOf(session)
    assert.deepEqual(initialState, { activatedPacks: [], activatedTools: [] })

    // Error tool/result must NOT activate packs or tools.
    const errCallSeq = session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: ToolCallId('call-err'),
      name: 'tool_activate',
      arguments: '{"packs":["geo"]}',
    }).seq
    session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: ToolCallId('call-err'),
        content: [{ type: 'text', text: 'Error: failed' }],
        isError: true,
      }),
      error: { name: 'Error', code: 'UNKNOWN_PACK' },
      meta: {
        kind: TOOL_ACTIVATION_META_KIND,
        schemaVersion: TOOL_ACTIVATION_SCHEMA_VERSION,
        activatedPacks: ['geo'],
        activatedTools: [],
      },
    }, { surfaceOp: 'append', sourceEventSeqs: [errCallSeq] })

    assert.equal(handle.stateOf(session), initialState)

    // Non-error tool/result activates 'geo' and 'stats_hotspot'.
    const okCall1Seq = session.append('tool/call', {
      turn: 1,
      step: 2,
      callId: ToolCallId('call-ok-1'),
      name: 'tool_activate',
      arguments: '{"packs":["geo"],"tools":["stats_hotspot"]}',
    }).seq
    session.append('tool/result', {
      turn: 1,
      step: 2,
      message: createToolResultMessage({
        callId: ToolCallId('call-ok-1'),
        content: [{ type: 'text', text: '{"ok":true}' }],
        isError: false,
      }),
      meta: {
        kind: TOOL_ACTIVATION_META_KIND,
        schemaVersion: TOOL_ACTIVATION_SCHEMA_VERSION,
        activatedPacks: ['geo'],
        activatedTools: ['stats_hotspot'],
      },
    }, { surfaceOp: 'append', sourceEventSeqs: [okCall1Seq] })

    const afterFirst = handle.stateOf(session)
    assert.deepEqual(afterFirst, {
      activatedPacks: ['geo'],
      activatedTools: ['stats_hotspot'],
    })

    // Duplicate activation preserves Object.is reference equality (no-op).
    const okCall2Seq = session.append('tool/call', {
      turn: 1,
      step: 3,
      callId: ToolCallId('call-ok-2'),
      name: 'tool_activate',
      arguments: '{"packs":["geo"]}',
    }).seq
    session.append('tool/result', {
      turn: 1,
      step: 3,
      message: createToolResultMessage({
        callId: ToolCallId('call-ok-2'),
        content: [{ type: 'text', text: '{"ok":true}' }],
        isError: false,
      }),
      meta: {
        kind: TOOL_ACTIVATION_META_KIND,
        schemaVersion: TOOL_ACTIVATION_SCHEMA_VERSION,
        activatedPacks: ['geo'],
        activatedTools: [],
      },
    }, { surfaceOp: 'append', sourceEventSeqs: [okCall2Seq] })

    assert.equal(handle.stateOf(session), afterFirst)

    // Second distinct activation appends monotonically in order.
    const okCall3Seq = session.append('tool/call', {
      turn: 1,
      step: 4,
      callId: ToolCallId('call-ok-3'),
      name: 'tool_activate',
      arguments: '{"packs":["terrain"]}',
    }).seq
    session.append('tool/result', {
      turn: 1,
      step: 4,
      message: createToolResultMessage({
        callId: ToolCallId('call-ok-3'),
        content: [{ type: 'text', text: '{"ok":true}' }],
        isError: false,
      }),
      meta: {
        kind: TOOL_ACTIVATION_META_KIND,
        schemaVersion: TOOL_ACTIVATION_SCHEMA_VERSION,
        activatedPacks: ['terrain'],
        activatedTools: ['stats_hotspot', 'viz_density'],
      },
    }, { surfaceOp: 'append', sourceEventSeqs: [okCall3Seq] })

    assert.deepEqual(handle.stateOf(session), {
      activatedPacks: ['geo', 'terrain'],
      activatedTools: ['stats_hotspot', 'viz_density'],
    })

    // Verify cold restore equivalence from empty checkpoint over full log.
    const allEvents = session.snapshotEvents()
    const restored = ctx.sessionProjections.restore(
      {},
      allEvents,
      SessionLogOffset(0),
      session.header,
      session.inheritedEventCount,
    )
    assert.deepEqual(restored.checkpoint[TOOL_ACTIVATION_PROJECTION_KEY]?.val, {
      activatedPacks: ['geo', 'terrain'],
      activatedTools: ['stats_hotspot', 'viz_density'],
    })

    // Verify isToolActive over registry + store resolver across progressive & all modes.
    const registry = new ToolPackRegistry()
    registry.register(defineToolPack({
      id: 'geo',
      title: 'Geo',
      description: 'Geo',
      tools: [
        { definition: dummyDef('geo_buffer') },
        { definition: dummyDef('core_ping'), exposure: 'core' },
      ],
    }))
    registry.register(defineToolPack({
      id: 'stats',
      title: 'Stats',
      description: 'Stats',
      tools: [
        { definition: dummyDef('stats_hotspot') },
        { definition: dummyDef('stats_zonal') },
      ],
    }))

    const resolver = createStoreActivationResolver(ctx.sessions, handle)
    assert.equal(isToolActive(session.id, 'core_ping', registry, 'progressive', resolver), true)
    assert.equal(isToolActive(session.id, 'geo_buffer', registry, 'progressive', resolver), true)
    assert.equal(isToolActive(session.id, 'stats_hotspot', registry, 'progressive', resolver), true)
    assert.equal(isToolActive(session.id, 'stats_zonal', registry, 'progressive', resolver), false)
    assert.equal(isToolActive(session.id, 'stats_zonal', registry, 'all', resolver), true)
    assert.equal(isToolActive(session.id, 'unknown_tool', registry, 'all', resolver), false)
  } finally {
    await ctx.fiber.dispose()
  }
})
