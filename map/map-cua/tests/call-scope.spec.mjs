/**
 * Call-scope fixtures: the per-`cua` AsyncLocalStorage scope, PTC-compatible
 * sub-dispatch start/settle events that carry map projections, and the nested
 * registry dispatch a host port performs. The scope is the only bridge between
 * an upstream `cua` execution and the map tools its ports run.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  currentMapCuaCall,
  dispatchMapTool,
  runInMapCuaCall,
  settleMapSubDispatch,
  startMapSubDispatch,
} from '../src/call-scope.ts'
import { MapCuaError } from '../src/actions.ts'

const definition = name => ({ name, description: `${name} fixture`, parameters: {}, execute: async () => ({}) })
const outerExec = (overrides = {}) => ({
  name: 'cua',
  callId: 'call-cua-1',
  rootCallId: 'call-cua-1',
  arguments: { method: 'click' },
  signal: new AbortController().signal,
  ...overrides,
})

function fakeAgent(execute = async () => ({ results: [], additionalContexts: [], concluded: false })) {
  const events = []
  const calls = []
  const agent = {
    session: {
      append(type, data) {
        events.push({ type, data })
        return { seq: events.length }
      },
    },
    ctx: {
      tools: {
        async execute(input) {
          calls.push(input)
          return execute(input)
        },
      },
    },
  }
  return { agent, events, calls }
}

test('the call scope is absent outside a cua execution and returns the enclosing execution inside one', () => {
  assert.equal(currentMapCuaCall(), undefined)
  const exec = outerExec()
  const { agent } = fakeAgent()
  runInMapCuaCall(exec, () => {
    assert.equal(currentMapCuaCall(), exec)
    assert.equal(startMapSubDispatch(definition('map_use'), {}, agent).rootCallId, exec.rootCallId)
  })
  assert.equal(currentMapCuaCall(), undefined)
})

test('sub-dispatch start appends PTC events and namespaces sub-call ids under the outer cua call', () => {
  const exec = outerExec()
  const { agent, events } = fakeAgent()
  runInMapCuaCall(exec, () => {
    const first = startMapSubDispatch(definition('map_observe'), { timeout_ms: 5000 }, agent)
    const second = startMapSubDispatch(definition('map_use'), { action: 'finish' }, agent)
    assert.deepEqual(first, {
      rootCallId: 'call-cua-1',
      parentCallId: 'call-cua-1',
      subCallId: 'call-cua-1:cua:1',
      name: 'map_observe',
      arguments: { timeout_ms: 5000 },
    })
    assert.equal(second.subCallId, 'call-cua-1:cua:2')
  })
  assert.deepEqual(events.map(event => event.type), ['tool/ptc-dispatch-start', 'tool/ptc-dispatch-start'])
  assert.deepEqual(events[0].data, {
    rootCallId: 'call-cua-1',
    parentCallId: 'call-cua-1',
    subCallId: 'call-cua-1:cua:1',
    name: 'map_observe',
    arguments: { timeout_ms: 5000 },
  })
})

test('map tools dispatch only inside a cua call', () => {
  const { agent } = fakeAgent()
  assert.throws(
    () => startMapSubDispatch(definition('map_use'), {}, agent),
    error => error instanceof MapCuaError && error.code === 'MAP_ACTION_REFUSED',
  )
})

test('settling a successful sub-dispatch records its content and meta on the PTC dispatch event', () => {
  const { agent, events } = fakeAgent()
  runInMapCuaCall(outerExec(), () => {
    const start = startMapSubDispatch(definition('map_use'), { action: 'done' }, agent)
    settleMapSubDispatch(start, {
      ok: true,
      result: {
        isError: false,
        value: { ok: true },
        content: [{ type: 'text', text: 'ok' }],
        meta: { kind: 'map-use', schemaVersion: 1 },
      },
    }, agent)
  })
  assert.deepEqual(events[1], {
    type: 'tool/ptc-dispatch',
    data: {
      rootCallId: 'call-cua-1',
      parentCallId: 'call-cua-1',
      subCallId: 'call-cua-1:cua:1',
      name: 'map_use',
      arguments: { action: 'done' },
      isError: false,
      content: [{ type: 'text', text: 'ok' }],
      meta: { kind: 'map-use', schemaVersion: 1 },
    },
  })
})

test('settling a refused sub-dispatch records the failure text and structured error identity', () => {
  const { agent, events } = fakeAgent()
  runInMapCuaCall(outerExec(), () => {
    const start = startMapSubDispatch(definition('map_use'), {}, agent)
    settleMapSubDispatch(start, {
      ok: false,
      error: { message: 'The map moved on', info: { name: 'HarnessError', code: 'STALE_OBSERVATION', reason: 'stale' } },
    }, agent)
  })
  const dispatch = events[1]
  assert.equal(dispatch.type, 'tool/ptc-dispatch')
  assert.equal(dispatch.data.isError, true)
  assert.deepEqual(dispatch.data.content, [{ type: 'text', text: 'map_use failed: The map moved on' }])
  assert.deepEqual(dispatch.data.error, { name: 'HarnessError', code: 'STALE_OBSERVATION', reason: 'stale' })
})

test('dispatchMapTool executes exactly one nested call and reports success or the tool failure', async () => {
  const success = fakeAgent(async input => ({
    results: [{
      callId: input.calls[0].id,
      result: { isError: false, value: { hit: true }, content: [{ type: 'text', text: 'hit' }] },
    }],
    additionalContexts: [],
    concluded: false,
  }))
  const exec = outerExec()
  const outcome = await runInMapCuaCall(exec, () => dispatchMapTool(
    success.agent, definition('map_use'), { action: 'click', x_px: 10 }, exec.signal, 'call-cua-1:cua:1',
  ))
  assert.deepEqual(outcome, { ok: true, result: { isError: false, value: { hit: true }, content: [{ type: 'text', text: 'hit' }] } })
  const input = success.calls[0]
  assert.equal(input.agent, success.agent)
  assert.deepEqual(input.calls, [{
    id: 'call-cua-1:cua:1', type: 'tool-call', name: 'map_use', arguments: '{"action":"click","x_px":10}',
  }])
  assert.equal(input.log, undefined, 'nested map tools never enter the root tool log')

  const failure = fakeAgent(async () => ({
    results: [{
      callId: 'call-cua-1:cua:1',
      result: {
        isError: true,
        error: { message: 'stale observation', info: { name: 'HarnessError', code: 'STALE_OBSERVATION' } },
        content: [{ type: 'text', text: 'stale observation' }],
      },
    }],
    additionalContexts: [],
    concluded: false,
  }))
  const refused = await runInMapCuaCall(exec, () => dispatchMapTool(
    failure.agent, definition('map_use'), { action: 'click' }, exec.signal, 'call-cua-1:cua:1',
  ))
  assert.deepEqual(refused, {
    ok: false,
    error: { message: 'stale observation', info: { name: 'HarnessError', code: 'STALE_OBSERVATION' } },
  })
})

test('a dispatch that settles without a result reports a refusal instead of a success', async () => {
  const { agent } = fakeAgent(async () => ({ results: [], additionalContexts: [], concluded: false }))
  const outcome = await runInMapCuaCall(outerExec(), () => dispatchMapTool(
    agent, definition('map_use'), {}, outerExec().signal, 'call-cua-1:cua:1',
  ))
  assert.deepEqual(outcome, { ok: false, error: { message: 'map_use did not run' } })
})
