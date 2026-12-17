/**
 * Session-bound host-port fixtures: screenshots dispatch `map_observe`, pointer
 * actions cite the latest observation through `map_use`, element actions carry
 * the snapshot revision into the container change ops, and every refusal keeps
 * its stable code. The fake Agent exposes the services and nested-tool
 * executor the real Cordis composition provides.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MapCuaError } from '../src/actions.ts'
import { runInMapCuaCall } from '../src/call-scope.ts'
import { createSessionMapCuaPorts } from '../src/ports.ts'

const observation = {
  observationId: 'obs-9',
  mapContentRect: { x: 0, y: 0, width: 800, height: 600 },
  attachment: { attachmentId: 'sha256:abc', mediaType: 'image/png', bytes: 10, width: 800, height: 600 },
}

const baseState = {
  revision: 3,
  latestObservation: observation,
  layers: [{
    id: 'parks', name: 'Parks', visible: true, role: 'features', featureCount: 2,
    data: { type: 'FeatureCollection', features: [] },
  }],
  view: { center: [116.4, 39.9], zoom: 12, wkid: 4326, scale: 50_000, rotation: 0 },
  basemap: null,
}

const definitions = {
  observe: { name: 'map_observe' },
  use: { name: 'map_use' },
  setLayerState: { name: 'layer_set_state' },
  fitView: { name: 'map_fit_view' },
  setBasemap: { name: 'map_set_basemap' },
  setView: { name: 'map_set_view' },
  editAnnotation: { name: 'map_edit_annotation' },
}

function fakeAgent({ state = baseState, interaction = { stopped: null }, valueByTool = {}, origin = 'root', image = Uint8Array.from([1, 2, 3]) } = {}) {
  const events = []
  const calls = []
  const attachments = { readImage: async () => ({ data: image }) }
  const map = { stateOf: () => state, interactionOf: () => interaction }
  const agent = {
    session: { header: { origin }, append(type, data) { events.push({ type, data }); return { seq: events.length } } },
    ctx: {
      get: name => name === 'map' ? map : name === 'attachments' ? attachments : undefined,
      tools: {
        async execute(input) {
          calls.push(input)
          const call = input.calls[0]
          const value = valueByTool[call.name]
          return {
            results: [{
              callId: call.id,
              result: {
                isError: false,
                value: value ?? { ok: true },
                content: [{ type: 'text', text: 'ok' }],
                ...(call.name === 'map_observe' ? { meta: { kind: 'map-observation', schemaVersion: 1 } } : {}),
              },
            }],
            additionalContexts: [],
            concluded: false,
          }
        },
      },
    },
  }
  return { agent, events, calls, map }
}

const portsFor = (agent, options = {}) => createSessionMapCuaPorts(agent, {
  definitions,
  observeTimeoutMs: 5000,
  ...options,
})

const inCall = (agent, run) => runInMapCuaCall({
  name: 'cua', callId: 'call-cua-1', rootCallId: 'call-cua-1', signal: new AbortController().signal,
}, run)

const refuses = async (run, code, pattern) => {
  await assert.rejects(run, error => {
    assert.ok(error instanceof MapCuaError, `expected MapCuaError, got ${error?.name}`)
    assert.equal(error.code, code)
    if (pattern !== undefined) assert.match(error.message, pattern)
    return true
  })
}

test('screenshot dispatches map_observe and returns the published PNG through the attachment service', async () => {
  const { agent, events, calls } = fakeAgent({
    valueByTool: {
      map_observe: {
        observation_id: 'obs-9',
        image: { attachmentId: 'sha256:abc', bytes: 10, width: 800, height: 600 },
      },
    },
  })
  const ports = portsFor(agent)
  const shot = await inCall(agent, () => ports.screenshot(new AbortController().signal))
  assert.deepEqual(shot, {
    data: Buffer.from([1, 2, 3]).toString('base64'),
    width: 800,
    height: 600,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].calls[0].name, 'map_observe')
  assert.deepEqual(JSON.parse(calls[0].calls[0].arguments), { timeout_ms: 5000 })
  assert.deepEqual(events.map(event => event.type), ['tool/ptc-dispatch-start', 'tool/ptc-dispatch'])
  assert.deepEqual(events[1].data.meta, { kind: 'map-observation', schemaVersion: 1 })
})

test('screenshot refuses an incomplete observation image instead of reading the attachment', async () => {
  const { agent } = fakeAgent({ valueByTool: { map_observe: { observation_id: 'obs-9', image: { width: 800 } } } })
  await refuses(inCall(agent, () => portsFor(agent).screenshot(new AbortController().signal)), 'MAP_ACTION_REFUSED', /incomplete image reference/)
})

test('a click dispatches map_use with the latest observation and reports the hit', async () => {
  const { agent, calls } = fakeAgent({ valueByTool: { map_use: { hit: true } } })
  const ports = portsFor(agent)
  const result = await inCall(agent, () => ports.act({
    kind: 'click', xPx: 120, yPx: 340, button: 'left', clickCount: 1, modifiers: [],
  }, new AbortController().signal))
  assert.deepEqual(result, { dispatched: true, observationId: 'obs-9', hit: true, clicks: 1 })
  assert.equal(calls[0].calls[0].name, 'map_use')
  assert.deepEqual(JSON.parse(calls[0].calls[0].arguments), {
    action: 'click', observation_id: 'obs-9', x_px: 120, y_px: 340,
  })
})

test('pointer refusals happen before a map tool is dispatched', async () => {
  const { agent, calls } = fakeAgent()
  const ports = portsFor(agent)
  await refuses(inCall(agent, () => ports.act({
    kind: 'click', xPx: 900, yPx: 10, button: 'left', clickCount: 1, modifiers: [],
  }, new AbortController().signal)), 'OUTSIDE_SCREENSHOT', /outside the map content/)
  await refuses(inCall(agent, () => ports.act({
    kind: 'click', xPx: 10, yPx: 10, button: 'right', clickCount: 1, modifiers: [],
  }, new AbortController().signal)), 'UNSUPPORTED_ACTION', /left button only/)
  assert.equal(calls.length, 0)
})

test('keys dispatch the bound map_use actions: Escape finishes, arrows pan, zoom keys zoom', async () => {
  const { agent, calls } = fakeAgent({
    valueByTool: { map_use: { candidate_revision: 4 } },
  })
  const ports = portsFor(agent)
  const signal = new AbortController().signal
  assert.deepEqual(await inCall(agent, () => ports.act({ kind: 'key', key: 'Escape', binding: { effect: 'finish' }, modifiers: [] }, signal)), { candidate_revision: 4 })
  assert.deepEqual(await inCall(agent, () => ports.act({ kind: 'key', key: 'ArrowRight', binding: { effect: 'pan', dxPx: -80, dyPx: 0 }, modifiers: [] }, signal)), {
    dispatched: true, observationId: 'obs-9', candidateRevision: 4,
  })
  assert.deepEqual(await inCall(agent, () => ports.act({ kind: 'key', key: '+', binding: { effect: 'zoom', deltaZoom: 1 }, modifiers: [] }, signal)), {
    dispatched: true, observationId: 'obs-9', candidateRevision: 4,
  })
  assert.deepEqual(calls.map(call => JSON.parse(call.calls[0].arguments)), [
    { action: 'finish' },
    { action: 'pan', observation_id: 'obs-9', dx_px: -80, dy_px: 0 },
    { action: 'zoom', observation_id: 'obs-9', delta_zoom: 1 },
  ])
})

test('vertical scroll becomes a zoom with the clamped delta and anchor; horizontal scroll becomes a pan', async () => {
  const { agent, calls } = fakeAgent({ valueByTool: { map_use: { candidate_revision: 5 } } })
  const ports = portsFor(agent)
  const signal = new AbortController().signal
  const zoomed = await inCall(agent, () => ports.act({
    kind: 'scroll', xPx: 100, yPx: 200, deltaLinesX: 0, deltaLinesY: 3,
  }, signal))
  assert.deepEqual(zoomed, { dispatched: true, observationId: 'obs-9', candidateRevision: 5, deltaZoom: -1 })
  const panned = await inCall(agent, () => ports.act({
    kind: 'scroll', xPx: 100, yPx: 200, deltaLinesX: 2, deltaLinesY: 0,
  }, signal))
  assert.deepEqual(panned, { dispatched: true, observationId: 'obs-9', candidateRevision: 5 })
  assert.deepEqual(calls.map(call => JSON.parse(call.calls[0].arguments)), [
    { action: 'zoom', observation_id: 'obs-9', delta_zoom: -1, anchor_x_px: 100, anchor_y_px: 200 },
    { action: 'pan', observation_id: 'obs-9', dx_px: 80, dy_px: 0 },
  ])
})

test('element actions cite the snapshot revision and refuse a moved map before dispatching', async () => {
  const { agent, calls } = fakeAgent()
  const ports = portsFor(agent)
  const signal = new AbortController().signal
  const result = await inCall(agent, () => ports.act({
    kind: 'element', elementId: 'el-1', ref: 'parks', action: 'toggle-visibility', argument: false, revision: 3,
  }, signal))
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(JSON.parse(calls[0].calls[0].arguments), {
    states: [{ layer_id: 'parks', visible: false }], expected_revision: 3,
  })

  await refuses(inCall(agent, () => ports.act({
    kind: 'element', elementId: 'el-1', ref: 'parks', action: 'toggle-visibility', revision: 1,
  }, signal)), 'STALE_SNAPSHOT', /revision 1 to 3/)
})

test('a stopped interaction refuses new actions but still accepts finish', async () => {
  const { agent, calls } = fakeAgent({ interaction: { stopped: 'user-interrupted' } })
  const ports = portsFor(agent)
  const signal = new AbortController().signal
  await refuses(inCall(agent, () => ports.act({
    kind: 'click', xPx: 10, yPx: 10, button: 'left', clickCount: 1, modifiers: [],
  }, signal)), 'MAP_ACTION_REFUSED', /user took control/)
  await inCall(agent, () => ports.act({ kind: 'key', key: 'Escape', binding: { effect: 'finish' }, modifiers: [] }, signal))
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].calls[0].arguments), { action: 'finish' })
})

test('teammates and connections without an owner cannot reach the session map', async () => {
  const { agent } = fakeAgent({ origin: 'subagent' })
  await refuses(inCall(agent, () => portsFor(agent).snapshot(new AbortController().signal)), 'MAP_ACTION_REFUSED', /read-only access/)
  await refuses(inCall(agent, () => portsFor(undefined).screenshot(new AbortController().signal)), 'MAP_ACTION_REFUSED', /agent-owned connection/)
})

test('snapshot projects the live map state into the tree source', async () => {
  const { agent } = fakeAgent()
  const snapshot = await inCall(agent, () => portsFor(agent).snapshot(new AbortController().signal))
  assert.deepEqual(snapshot, {
    revision: 3,
    camera: { center: [116.4, 39.9], zoom: 12 },
    layers: [{ id: 'parks', title: 'Parks', visible: true, kind: 'features', featureCount: 2 }],
    annotations: [],
  })
})
