/** Export facts retained by the Conversation definition during assembly and replay. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { ConversationNodeAssembler } from '../../../packages/client/ui-conversation/lib/types/client/conversation/assembler.js'
import { ConversationEventRegistry } from '../../../packages/client/ui-conversation/lib/types/client/conversation/event-registry.js'
import { parseSessionLog } from '../../../packages/test-support/llm-replay/lib/index.js'
import { turnExportsDefinition as definition } from '../src/client/turn-exports.ts'

const recordedExport = new URL('../../../snapshots/session/map-data-resourcing/session.v4.jsonl', import.meta.url)

function call(callId, name = 'data_export', turn = 1, step = 2) {
  return { type: 'tool/call', data: { turn, step, callId, name } }
}

function result(callId, artifacts, { isError = false, turn = 1, step = 2, schemaVersion = 1, surfaceOp = 'append' } = {}) {
  return {
    type: 'tool/result', surfaceOp,
    data: {
      turn, step, message: { source: { callId }, isError },
      meta: { kind: 'data-export', schemaVersion, tool: 'data_export', format: 'shapefile', artifacts, limitations: [] },
    },
  }
}

function artifact(ref, layerId = null) {
  return { ref, layerId, algorithm: 'data-export-shapefile', sourceRef: 'res-source@v1', featureCount: 1 }
}

function fold(events) {
  let state = definition.start({}, { event: { type: 'turn/start', data: { turn: 1 } } })
  let published = null
  const updates = []
  for (const event of events) {
    if (definition.match[event.type]?.(event)?.id === '1') state = definition.update({ state }, { event })
    published = definition.buildLocationData({ state }, 'turn', published)
    updates.push(published)
  }
  return updates
}

test('published export versions appear once in order across retries of the same turn', () => {
  const first = artifact('art-first@v1', '道路')
  const second = artifact('art-second@v1')
  const successor = artifact('art-first@v2')
  const events = [
    call('whole-map'), result('whole-map', [first, second, first]),
    call('retry'), result('retry', [first]),
    call('new-version'), result('new-version', [successor]),
  ]
  const updates = fold(events)
  assert.equal(updates[0], null)
  assert.equal(updates[1].key, definition.kind)
  assert.strictEqual(updates[3], updates[1])
  assert.deepEqual([...updates.at(-1).value.values()], [
    { ref: first.ref, layerId: first.layerId, format: 'shapefile' },
    { ref: second.ref, layerId: null, format: 'shapefile' },
    { ref: successor.ref, layerId: null, format: 'shapefile' },
  ])
  assert.deepEqual(fold(JSON.parse(JSON.stringify(events))).at(-1), updates.at(-1))
})

test('failures, unmatched results and invalid metadata never announce a download', () => {
  const valid = [artifact('art-first@v1')]
  const updates = fold([
    result('unmatched', valid),
    call('other', 'map_get_state'), result('other', valid),
    call('failed'), result('failed', valid, { isError: true }),
    call('wrong-step'), result('wrong-step', valid, { step: 3 }),
    call('wrong-turn'), result('wrong-turn', valid, { turn: 2 }),
    call('replaced'), result('replaced', valid, { surfaceOp: { op: 'replace' } }),
    call('invalid-version'), result('invalid-version', valid, { schemaVersion: 2 }),
    call('invalid-refs'), result('invalid-refs', [artifact('art-loose'), artifact('res-not-an-artifact@v1'), artifact('../other')]),
  ])
  assert.ok(updates.every(update => update === null))
})

test('the recorded v4 Shapefile export restores its card data through the Conversation assembler', {
  skip: existsSync(recordedExport) ? false : 'The private recorded Session is absent from the public checkout',
}, async context => {
  const ref = 'art-recorded-export@v1'
  const events = parseSessionLog(readFileSync(recordedExport, 'utf8').replaceAll('"{{id:1}}"', JSON.stringify(ref)))
  const cordis = new Context()
  context.after(() => cordis.fiber.dispose())
  const registry = new ConversationEventRegistry(cordis)
  registry.register(definition)
  const readTimeline = ({ timeline }) => timeline
  const assembler = new ConversationNodeAssembler(registry, {
    entries: () => [{ target: 'test', create: () => ({ empty: null, apply: readTimeline, replace: readTimeline }) }],
  })
  assembler.replaceWindow(events.map(event => ({ type: 'event', event })), false)
  assembler.activateTarget('test')
  const timeline = assembler.snapshot('test')
  assert.deepEqual([...timeline.turns.get(1).data.get('mapExports').values()], [
    { ref, layerId: 'hospitals', format: 'shapefile' },
  ])
})
