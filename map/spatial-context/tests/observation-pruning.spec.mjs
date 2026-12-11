import { createMapTestSession } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, createUserMessage, ToolCallId } from '../../../packages/llm/llm/lib/index.js'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import { imageOffloadProjection } from '../../../packages/compaction/compaction-image-offload/src/projection.ts'
import { MAP_OBSERVATION_META_KIND, VISUAL_COMPARISON_META_KIND } from '../../map-container/src/index.ts'
import {
  createObservationPruningTracker,
  pruneSupersededObservationImages,
  resolveObservationPruningConfig,
} from '../src/observation-pruning.ts'

async function createSessionHarness() {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  ctx.sessions.registerMessageProjection(imageOffloadProjection)
  const session = await createMapTestSession(ctx, SessionId(`obs-prune-${Date.now()}-${Math.random()}`))
  return { ctx, session }
}

function appendObserveResult(session, callId, observationId, turn = 1) {
  return session.append('tool/result', {
    turn,
    message: createToolResultMessage({
      callId: ToolCallId(callId),
      content: [
        { type: 'text', text: JSON.stringify({ observationId }) },
        { type: 'image', mediaType: 'image/png', data: Buffer.from(`png-${observationId}`).toString('base64') },
      ],
      isError: false,
    }),
    meta: {
      kind: MAP_OBSERVATION_META_KIND,
      schemaVersion: 4,
      record: { observationId },
    },
  }, { surfaceOp: 'append' })
}

function appendComparisonResult(session, callId, beforeObservationId, afterObservationId, turn = 2) {
  return session.append('tool/result', {
    turn,
    message: createToolResultMessage({
      callId: ToolCallId(callId),
      content: [
        { type: 'text', text: JSON.stringify({ beforeObservationId, afterObservationId }) },
        { type: 'image', mediaType: 'image/png', data: Buffer.from('cmp-before').toString('base64') },
        { type: 'image', mediaType: 'image/png', data: Buffer.from('cmp-after').toString('base64') },
      ],
      isError: false,
    }),
    meta: {
      kind: VISUAL_COMPARISON_META_KIND,
      schemaVersion: 2,
      record: { beforeObservationId, afterObservationId },
    },
  }, { surfaceOp: 'append' })
}

function imageOffloadedStates(session, seq) {
  const event = session.eventAt(seq)
  const msg = session.deriveEventMessage(event)
  return msg.content.filter(block => block.type === 'image').map(block => block.offloaded === true)
}

test('pruneSupersededObservationImages keeps newest observations, offloads older ones, and is idempotent', async (t) => {
  const { ctx, session } = await createSessionHarness()
  t.after(() => ctx.fiber.dispose())

  const obs1 = appendObserveResult(session, 'obs-1', 'obs-id-1', 1)
  const obs2 = appendObserveResult(session, 'obs-2', 'obs-id-2', 2)
  const obs3 = appendObserveResult(session, 'obs-3', 'obs-id-3', 3)

  const summary = pruneSupersededObservationImages(session, resolveObservationPruningConfig(undefined))
  assert.deepEqual(summary, { offloadedObservations: 2, offloadedImages: 2 })
  assert.deepEqual(imageOffloadedStates(session, obs1.seq), [true])
  assert.deepEqual(imageOffloadedStates(session, obs2.seq), [true])
  assert.deepEqual(imageOffloadedStates(session, obs3.seq), [false])

  const offloadEventsAfterFirst = session.snapshotEvents().filter(e => e.type === 'image/offload').length
  assert.equal(offloadEventsAfterFirst, 1)

  const secondPass = pruneSupersededObservationImages(session, resolveObservationPruningConfig(undefined))
  assert.deepEqual(secondPass, { offloadedObservations: 0, offloadedImages: 0 })
  assert.equal(session.snapshotEvents().filter(e => e.type === 'image/offload').length, 1)
})

test('active map_compare_views pairs and user-uploaded images are never offloaded', async (t) => {
  const { ctx, session } = await createSessionHarness()
  t.after(() => ctx.fiber.dispose())

  const userImg = session.append('user/message', createUserMessage({
    source: { kind: 'user' },
    content: [
      { type: 'text', text: '参考图' },
      { type: 'image', mediaType: 'image/png', data: Buffer.from('user-ref').toString('base64') },
    ],
  }), { surfaceOp: 'append' })

  const obs1 = appendObserveResult(session, 'obs-1', 'obs-before', 1)
  const obs2 = appendObserveResult(session, 'obs-2', 'obs-middle', 2)
  const obs3 = appendObserveResult(session, 'obs-3', 'obs-after', 3)
  const cmp = appendComparisonResult(session, 'cmp-1', 'obs-before', 'obs-after', 4)
  const obs4 = appendObserveResult(session, 'obs-4', 'obs-latest', 5)

  const summary = pruneSupersededObservationImages(session, resolveObservationPruningConfig(undefined))
  assert.deepEqual(summary, { offloadedObservations: 1, offloadedImages: 1 })
  assert.deepEqual(imageOffloadedStates(session, userImg.seq), [false])
  assert.deepEqual(imageOffloadedStates(session, obs1.seq), [false], 'before observation stays live for active comparison')
  assert.deepEqual(imageOffloadedStates(session, obs2.seq), [true], 'unreferenced intermediate observation offloaded')
  assert.deepEqual(imageOffloadedStates(session, obs3.seq), [false], 'after observation stays live for active comparison')
  assert.deepEqual(imageOffloadedStates(session, cmp.seq), [false, false], 'comparison result images preserved')
  assert.deepEqual(imageOffloadedStates(session, obs4.seq), [false], 'latest observation preserved')
})

test('resolveObservationPruningConfig validates bounds and enabled=false is a no-op', async (t) => {
  const { ctx, session } = await createSessionHarness()
  t.after(() => ctx.fiber.dispose())

  assert.throws(() => resolveObservationPruningConfig({ maxRetainedObservations: 0 }))
  const obs1 = appendObserveResult(session, 'obs-1', 'obs-id-1', 1)
  const obs2 = appendObserveResult(session, 'obs-2', 'obs-id-2', 2)

  const disabled = pruneSupersededObservationImages(session, resolveObservationPruningConfig({ enabled: false }))
  assert.deepEqual(disabled, { offloadedObservations: 0, offloadedImages: 0 })
  assert.deepEqual(imageOffloadedStates(session, obs1.seq), [false])

  const obs3 = appendObserveResult(session, 'obs-3', 'obs-id-3', 3)
  const retainTwo = pruneSupersededObservationImages(session, resolveObservationPruningConfig({ maxRetainedObservations: 2 }))
  assert.deepEqual(retainTwo, { offloadedObservations: 1, offloadedImages: 1 })
  assert.deepEqual(imageOffloadedStates(session, obs1.seq), [true])
  assert.deepEqual(imageOffloadedStates(session, obs2.seq), [false])
  assert.deepEqual(imageOffloadedStates(session, obs3.seq), [false])
})

test('createObservationPruningTracker isolates cursors across contexts and clears cleanly', async (t) => {
  const { ctx, session } = await createSessionHarness()
  t.after(() => ctx.fiber.dispose())

  const trackerA = createObservationPruningTracker()
  const trackerB = createObservationPruningTracker()
  const obs1 = appendObserveResult(session, 'obs-1', 'obs-id-1', 1)
  const obs2 = appendObserveResult(session, 'obs-2', 'obs-id-2', 2)
  const obs3 = appendObserveResult(session, 'obs-3', 'obs-id-3', 3)

  // Tracker A retains 2 (offloads obs1).
  const passA = pruneSupersededObservationImages(session, resolveObservationPruningConfig({ maxRetainedObservations: 2 }), trackerA)
  assert.deepEqual(passA, { offloadedObservations: 1, offloadedImages: 1 })
  assert.deepEqual(imageOffloadedStates(session, obs1.seq), [true])
  assert.deepEqual(imageOffloadedStates(session, obs2.seq), [false])

  // Tracker B independently sees obs1 already offloaded and offloads obs2 when retaining 1.
  const passB = pruneSupersededObservationImages(session, resolveObservationPruningConfig({ maxRetainedObservations: 1 }), trackerB)
  assert.deepEqual(passB, { offloadedObservations: 1, offloadedImages: 1 })
  assert.deepEqual(imageOffloadedStates(session, obs2.seq), [true])
  assert.deepEqual(imageOffloadedStates(session, obs3.seq), [false])

  trackerA.clear()
  trackerB.clear()
  const afterClear = pruneSupersededObservationImages(session, resolveObservationPruningConfig({ maxRetainedObservations: 1 }), trackerA)
  assert.deepEqual(afterClear, { offloadedObservations: 0, offloadedImages: 0 })
})
