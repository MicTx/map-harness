/** Map operation handler over fake host ports, driven through the channel as the upstream host would. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MapCuaError } from '../src/actions.ts'
import { createMapChannel } from '../src/channel.ts'
import { createMapCuaBackend } from '../src/index.ts'
import { createMapHandler } from '../src/handler.ts'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const limits = { maxElements: 2000, maxDepth: 25 }
const wire = { maxRequestBytes: 1024 * 1024, maxResponseBytes: 32 * 1024 * 1024 }

function fakePorts(overrides = {}) {
  const actions = []
  const captures = []
  const ports = {
    async screenshot() {
      const shot = { data: PNG, width: 800, height: 600, bounds: { x: 0, y: 0, width: 800, height: 600 } }
      captures.push(shot)
      return shot
    },
    async act(action) {
      actions.push(action)
      return { accepted: true, revision: actions.length }
    },
    async snapshot() {
      return {
        revision: 7,
        camera: { center: [116.39, 39.9], zoom: 12 },
        basemap: { id: 'esri-world-imagery', title: 'World Imagery' },
        layers: [
          { id: 'roads', title: 'Roads', visible: true, featureCount: 1234 },
          { id: 'parks', title: 'Parks', visible: false },
        ],
        annotations: [{ id: 'a1', title: 'Site A' }],
        selectedFeatureIds: ['f1'],
      }
    },
    ...overrides,
  }
  return { ports, actions, captures }
}

/** Drive a handler through a channel the way the host's native client does. */
function connect(ports, channelLimits = wire) {
  const { channel } = createMapChannel(createMapHandler(ports, limits), channelLimits)
  const queue = []
  const waiters = []
  let buffer = ''
  channel.stdout.setEncoding('utf8')
  channel.stdout.on('data', chunk => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const frame = JSON.parse(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      const waiter = waiters.shift()
      if (waiter) waiter(frame)
      else queue.push(frame)
    }
  })
  const reply = () => queue.length > 0
    ? Promise.resolve(queue.shift())
    : new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('no reply within 2000ms')) }, 2000)
      waiters.push(frame => { clearTimeout(timer); resolve(frame) })
    })
  const call = async (id, method, params) => {
    channel.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
    return reply()
  }
  return { channel, call }
}

const idsOf = tree => [...tree.matchAll(/\[el-[0-9a-z]+\]/g)].map(match => match[0].slice(1, -1))
const ok = frame => { assert.equal(frame.error, undefined, JSON.stringify(frame)); return frame.result }

test('the observe → act → verify flow runs over one connection: capabilities, app, windows, screenshot, clicks, state, invoke, key', async () => {
  const { ports, actions, captures } = fakePorts()
  const { channel, call } = connect(ports)
  const capabilities = ok(await call('1', 'getCapabilities', {}))
  assert.equal(capabilities.platform, 'map')
  assert.equal(capabilities.methods.length, 18)
  const app = ok(await call('2', 'getApp', { selector: 'map' }))
  assert.match(app.appHandle, /^map:[0-9a-f-]{36}$/)
  assert.equal(app.running, true)
  assert.equal(app.authorization.id.length, 64)
  const appHandle = app.appHandle
  const windows = ok(await call('3', 'listWindows', { appHandle }))
  assert.deepEqual(windows, [{ windowId: 'main', appName: 'Session map', title: 'Session map', bounds: { x: 0, y: 0, width: 0, height: 0 }, isOnScreen: true, onCurrentSpace: null }])
  const shot = ok(await call('4', 'screenshot', { appHandle, windowId: 'main' }))
  assert.deepEqual(shot, {
    mimeType: 'image/png', data: PNG, pixelWidth: 800, pixelHeight: 600, windowId: 'main',
    bounds: { x: 0, y: 0, width: 800, height: 600 }, coordinateSpace: 'window-pixels',
  })
  assert.equal(captures.length, 1)
  assert.deepEqual(ok(await call('5', 'listWindows', { appHandle }))[0].bounds, { x: 0, y: 0, width: 800, height: 600 })
  assert.deepEqual(ok(await call('6', 'click', { appHandle, windowId: 'main', x: 120, y: 340 })), { dispatched: true })
  assert.deepEqual(ok(await call('7', 'click', { appHandle, windowId: 'main', x: 500, y: 500, relative: true })), { dispatched: true })
  const state = ok(await call('8', 'getState', { appHandle, windowId: 'main', maxElements: 2000, maxDepth: 25 }))
  assert.equal(state.appHandle, appHandle)
  assert.equal(state.windowId, 'main')
  assert.equal(state.snapshotId, 'map-snapshot:7')
  assert.equal(state.truncated, false)
  assert.deepEqual(state.windows[0].bounds, { x: 0, y: 0, width: 800, height: 600 })
  assert.equal(state.tree.split('\n')[0], `window "Session map" [${idsOf(state.tree)[0]}]`)
  const [windowId, basemapId, roadsId, parksId, siteId] = idsOf(state.tree)
  assert.deepEqual(ok(await call('9', 'listActions', { appHandle, windowId: 'main', snapshotId: state.snapshotId, elementId: roadsId })), ['toggle-visibility', 'zoom-to'])
  assert.deepEqual(ok(await call('10', 'invoke', { appHandle, windowId: 'main', snapshotId: state.snapshotId, elementId: parksId })), { dispatched: true })
  assert.deepEqual(ok(await call('11', 'performAction', { appHandle, windowId: 'main', snapshotId: state.snapshotId, elementId: siteId, action: 'zoom-to' })), { dispatched: true })
  assert.deepEqual(ok(await call('12', 'performAction', { appHandle, snapshotId: state.snapshotId, elementId: roadsId, action: 'toggle-visibility', argument: false })), { dispatched: true })
  assert.equal(typeof ok(await call('13', 'getActionSchema', { action: 'toggle-visibility' })).properties.argument.description, 'string')
  assert.deepEqual(ok(await call('14', 'pressKey', { appHandle, key: 'Escape' })), { dispatched: true })
  assert.deepEqual(ok(await call('15', 'mouseMove', { appHandle, windowId: 'main', x: 10, y: 10 })), { dispatched: true, hoverRoute: 'window-message', systemPointerMoved: false })
  assert.equal((await call('16', 'sendKeyEvent', { appHandle, windowId: 'main', key: 'ZoomIn', direction: 'down' })).error.code, 'UNSUPPORTED_ACTION')
  assert.deepEqual(ok(await call('17', 'scroll', { appHandle, windowId: 'main', x: 400, y: 300, deltaLinesX: 0, deltaLinesY: -3 })), { dispatched: true })
  assert.deepEqual(ok(await call('18', 'drag', { appHandle, windowId: 'main', fromX: 10, fromY: 10, toX: 110, toY: 210, durationMs: 400, steps: 20 })), { dispatched: true })
  assert.deepEqual(ok(await call('19', 'mouseMove', { appHandle, windowId: 'main', x: 300, y: 280 })), { dispatched: true, hoverRoute: 'window-message', systemPointerMoved: false })
  assert.deepEqual(ok(await call('20', 'toggleMouse', { appHandle, windowId: 'main', mouseButton: 'left', direction: 'down' })), { dispatched: true })
  assert.deepEqual(ok(await call('21', 'mouseMove', { appHandle, windowId: 'main', x: 400, y: 300 })), { dispatched: true, hoverRoute: 'window-message', systemPointerMoved: false })
  assert.deepEqual(ok(await call('22', 'toggleMouse', { appHandle, windowId: 'main', mouseButton: 'left', direction: 'up' })), { dispatched: true })
  assert.deepEqual(actions.map(action => action.kind), [
    'click', 'click', 'element', 'element', 'element', 'key', 'scroll', 'drag', 'drag',
  ])
  assert.deepEqual(actions[0], { kind: 'click', xPx: 120, yPx: 340, button: 'left', clickCount: 1, modifiers: [] })
  assert.deepEqual(actions[1], { kind: 'click', xPx: 400, yPx: 300, button: 'left', clickCount: 1, modifiers: [] })
  assert.deepEqual(actions[2], { kind: 'element', elementId: parksId, ref: 'parks', action: 'toggle-visibility', revision: 7 })
  assert.deepEqual(actions[3], { kind: 'element', elementId: siteId, ref: 'a1', action: 'zoom-to', revision: 7 })
  assert.deepEqual(actions[4], { kind: 'element', elementId: roadsId, ref: 'roads', action: 'toggle-visibility', argument: false, revision: 7 })
  assert.deepEqual(actions[5], { kind: 'key', key: 'Escape', binding: { effect: 'finish' }, modifiers: [] })
  assert.deepEqual(actions[7], { kind: 'drag', fromXPx: 10, fromYPx: 10, toXPx: 110, toYPx: 210, button: 'left', modifiers: [], durationMs: 400, steps: 20 })
  assert.deepEqual(actions[8], { kind: 'drag', fromXPx: 300, fromYPx: 280, toXPx: 400, toYPx: 300, button: 'left', modifiers: [] })
  channel.close()
  await channel.waitForClose()
})

test('discovery methods: findApps matches, listApps is unconditional, and getApp refuses other selectors', async () => {
  const { ports } = fakePorts()
  const { channel, call } = connect(ports)
  assert.equal(ok(await call('1', 'listApps', {})).length, 1)
  assert.equal(ok(await call('2', 'findApps', { query: null, maxAppMatches: 10 }))[0].id, 'map')
  assert.deepEqual(ok(await call('3', 'findApps', { query: 'Safari' })), [])
  assert.deepEqual(await call('4', 'getApp', { selector: 'Safari' }), { id: '4', error: { code: 'INVALID_ARGUMENT', message: '"Safari" does not name the session map; use "map"' } })
  assert.deepEqual(await call('5', 'findApps', { query: '   ' }), { id: '5', error: { code: 'INVALID_ARGUMENT', message: 'A whitespace-only query matches nothing; pass an empty string or null to list every application' } })
  assert.equal(ok(await call('6', 'getApp', { selector: 'Session map' })).name, 'Session map')
  assert.equal(ok(await call('7', 'getCapabilities', {})).systemInput, false)
  channel.close()
})

test('coordinate input before a screenshot, and outside it, are refused with the translation codes', async () => {
  const { ports, actions } = fakePorts()
  const { channel, call } = connect(ports)
  const appHandle = ok(await call('1', 'getApp', { selector: 'map' })).appHandle
  assert.equal((await call('2', 'click', { appHandle, windowId: 'main', x: 1, y: 1 })).error.code, 'SCREENSHOT_REQUIRED')
  assert.equal((await call('3', 'click', { appHandle, windowId: 'main', x: 1, y: 1, relative: true })).error.code, 'SCREENSHOT_REQUIRED')
  assert.equal((await call('4', 'getState', { appHandle })).error, undefined)
  assert.equal((await call('5', 'click', { appHandle, windowId: 'main', x: 1, y: 1 })).error.code, 'SCREENSHOT_REQUIRED')
  ok(await call('6', 'screenshot', { appHandle, windowId: 'main' }))
  const outside = await call('7', 'click', { appHandle, windowId: 'main', x: 800, y: 0 })
  assert.deepEqual(outside.error, { code: 'OUTSIDE_SCREENSHOT', message: 'Coordinate (800, 0) lies outside the latest screenshot of 800x600 pixels' })
  assert.deepEqual(actions, [])
  channel.close()
})

test('element actions bind to the latest read: ids from it work, ids from a replaced snapshot are stale, unknown elements and actions are refused', async () => {
  let revision = 7
  const { ports, actions } = fakePorts({ snapshot: async () => ({ revision, layers: [{ id: 'roads', title: 'Roads', visible: true }], annotations: [] }) })
  const { channel, call } = connect(ports)
  const appHandle = ok(await call('1', 'getApp', { selector: 'map' })).appHandle
  const stale = await call('2', 'invoke', { appHandle, windowId: 'main', snapshotId: 'map-snapshot:7', elementId: 'el-x' })
  assert.deepEqual(stale.error, { code: 'STALE_SNAPSHOT', message: 'The map snapshot was never read or has changed; call getState again and use the element ids it returns' })
  const first = ok(await call('3', 'getState', { appHandle, windowId: 'main' }))
  const [roadsId] = idsOf(first.tree).slice(1)
  assert.equal(first.tree.split('\n').length, 5)
  assert.deepEqual(ok(await call('4', 'invoke', { appHandle, windowId: 'main', snapshotId: first.snapshotId, elementId: roadsId })), { dispatched: true })
  revision = 8
  const second = ok(await call('5', 'getState', { appHandle, windowId: 'main' }))
  assert.equal(second.snapshotId, 'map-snapshot:8')
  assert.equal((await call('6', 'invoke', { appHandle, windowId: 'main', snapshotId: first.snapshotId, elementId: roadsId })).error.code, 'STALE_SNAPSHOT')
  assert.deepEqual(ok(await call('7', 'invoke', { appHandle, windowId: 'main', snapshotId: second.snapshotId, elementId: roadsId })), { dispatched: true })
  assert.equal((await call('8', 'listActions', { appHandle, snapshotId: second.snapshotId, elementId: 'el-gone' })).error.code, 'STALE_SNAPSHOT')
  assert.equal((await call('9', 'performAction', { appHandle, snapshotId: second.snapshotId, elementId: roadsId, action: 'delete' })).error.code, 'UNSUPPORTED_ACTION')
  assert.equal((await call('10', 'performAction', { appHandle, snapshotId: second.snapshotId, elementId: roadsId, action: 'toggle-visibility', argument: 'yes' })).error.code, 'INVALID_ARGUMENT')
  assert.equal((await call('11', 'performAction', { appHandle, snapshotId: second.snapshotId, elementId: roadsId })).error.code, 'INVALID_ARGUMENT')
  assert.equal((await call('12', 'invoke', { appHandle, snapshotId: second.snapshotId })).error.code, 'INVALID_ARGUMENT')
  assert.equal((await call('13', 'getActionSchema', { action: 'press' })).error.code, 'UNSUPPORTED_ACTION')
  assert.deepEqual(actions.map(action => action.action), ['toggle-visibility', 'toggle-visibility'])
  channel.close()
})

test('a second getState reports a diff on request, and app-level reads report no window', async () => {
  let visible = true
  const { ports } = fakePorts({ snapshot: async () => ({ revision: 1, layers: [{ id: 'roads', title: 'Roads', visible }], annotations: [] }) })
  const { channel, call } = connect(ports)
  const appHandle = ok(await call('1', 'getApp', { selector: 'map' })).appHandle
  const first = ok(await call('2', 'getState', { appHandle, windowId: 'main', showDiff: true }))
  assert.equal(first.windowId, 'main')
  assert.ok(first.tree.startsWith('window "Session map"'))
  const unchanged = ok(await call('3', 'getState', { appHandle, windowId: 'main', showDiff: true }))
  assert.equal(unchanged.tree, 'no changes since the previous read')
  visible = false
  const roadsId = idsOf(first.tree)[1]
  const changed = ok(await call('4', 'getState', { appHandle, windowId: 'main', showDiff: true }))
  assert.equal(changed.tree, [
    'changes since the previous read (+ added, - removed; unchanged lines omitted)',
    `-    layer "Roads" [${roadsId}] visible`,
    `+    layer "Roads" [${roadsId}] hidden`,
  ].join('\n'))
  assert.equal(changed.snapshotId, 'map-snapshot:1')
  assert.equal(changed.truncated, false)
  const appLevel = ok(await call('5', 'getState', { appHandle, details: true }))
  assert.equal(appLevel.windowId, null)
  assert.ok(appLevel.tree.includes('(id roads; actions toggle-visibility, zoom-to)'))
  assert.equal(appLevel.windows.length, 1)
  channel.close()
})

test('scope refusals: foreign or missing handles, unknown windows, unsupported operations, and unbound keys', async () => {
  const { ports } = fakePorts()
  const { channel, call } = connect(ports)
  const appHandle = ok(await call('1', 'getApp', { selector: 'map' })).appHandle
  assert.equal((await call('2', 'listWindows', {})).error.code, 'INVALID_ARGUMENT')
  assert.match((await call('3', 'listWindows', { appHandle: 'map:someone-else' })).error.message, /not issued to this connection/)
  assert.match((await call('4', 'listWindows', { appHandle, windowId: 'side-panel' })).error.message, /windowId must be "main"/)
  assert.equal((await call('5', 'screenshot', { appHandle })).error.code, 'INVALID_ARGUMENT')
  assert.equal((await call('6', 'screenshot', { appHandle, windowId: 'other' })).error.code, 'INVALID_ARGUMENT')
  for (const [id, method, params] of [
    ['7', 'launchApp', { appHandle }], ['8', 'activate', { appHandle }], ['9', 'show', { appHandle, windowId: 'main' }],
    ['10', 'setValue', { appHandle, windowId: 'main', snapshotId: 's', elementId: 'e', value: 1 }],
    ['11', 'typeText', { appHandle, windowId: 'main', text: 'hi' }], ['12', 'paste', { appHandle, text: 'hi' }],
    ['13', 'permissionStatus', {}], ['14', 'releaseHeldInputs', {}],
  ]) {
    const frame = await call(id, method, params)
    assert.equal(frame.error.code, 'UNSUPPORTED_METHOD', method)
    assert.ok(frame.error.message.startsWith(`${method} `), frame.error.message)
  }
  assert.equal((await call('15', 'pressKey', { appHandle, key: 'Backspace' })).error.code, 'UNSUPPORTED_KEY')
  assert.equal((await call('16', 'click', { appHandle, windowId: 'main', x: 1, y: 1, useSystemInput: true })).error.code, 'INVALID_ARGUMENT')
  assert.equal((await call('17', 'click', { appHandle, windowId: 'main', snapshotId: 's', elementId: 'e' })).error.code, 'INVALID_ARGUMENT')
  assert.equal((await call('18', 'getState', { appHandle, maxElements: 0 })).error.code, 'INVALID_ARGUMENT')
  assert.equal((await call('19', 'getActionSchema', {})).error.code, 'INVALID_ARGUMENT')
  channel.close()
})

test('host port refusals surface with their code and a failing screenshot keeps the previous one', async () => {
  let captures = 0
  const { ports } = fakePorts({
    screenshot: async () => { captures += 1; throw new MapCuaError('NO_VIEW', 'Open this session\'s map before using it.') },
    act: async action => { if (action.kind === 'key') throw new Error('the user took control'); return {} },
  })
  const { channel, call } = connect(ports)
  const appHandle = ok(await call('1', 'getApp', { selector: 'map' })).appHandle
  assert.deepEqual(await call('2', 'screenshot', { appHandle, windowId: 'main' }), { id: '2', error: { code: 'NO_VIEW', message: 'Open this session\'s map before using it.' } })
  assert.equal(captures, 1)
  assert.deepEqual(ok(await call('3', 'listWindows', { appHandle }))[0].bounds, { x: 0, y: 0, width: 0, height: 0 })
  assert.deepEqual(await call('4', 'pressKey', { appHandle, key: 'Escape' }), { id: '4', error: { code: 'NATIVE_FAILURE', message: 'the user took control' } })
  channel.close()
})

test('each connection minted by the backend has its own handle and the same capabilities', async () => {
  const { ports } = fakePorts()
  const backend = createMapCuaBackend(ports, limits)
  assert.equal(backend.helperPath, 'map-cua-in-process')
  assert.equal(backend.capabilities.platform, 'map')
  assert.deepEqual(backend.permissionParameters('requestPermission', 'accessibility', 'zh-CN'), { permission: 'accessibility', locale: 'zh-CN' })
  await backend.disposeNative()
  const open = () => {
    const channel = backend.createChannel({ subprocess: { spawn() { throw new Error('nothing is spawned') } } }, { ...wire, cwd: '', timeoutMs: 1, axTimeoutMs: 1, connectTimeoutMs: 1, screenshotTimeoutMs: 1, graceMs: 1, textEventIntervalMs: 1, maxClickHoldMs: 1 })
    let buffer = ''
    const queue = []
    channel.stdout.setEncoding('utf8')
    channel.stdout.on('data', chunk => {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) { queue.push(JSON.parse(buffer.slice(0, newline))); buffer = buffer.slice(newline + 1) }
    })
    const call = async (id, method, params) => {
      channel.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
      while (queue.length === 0) await new Promise(resolve => setTimeout(resolve, 5))
      return queue.shift()
    }
    return { channel, call }
  }
  const first = open()
  const second = open()
  const a = ok(await first.call('1', 'getApp', { selector: 'map' }))
  const b = ok(await second.call('1', 'getApp', { selector: 'map' }))
  assert.notEqual(a.appHandle, b.appHandle)
  assert.match(a.appHandle, /^map:/)
  assert.equal((await second.call('2', 'listWindows', { appHandle: a.appHandle })).error.code, 'INVALID_ARGUMENT')
  first.channel.close()
  second.channel.close()
})

test('the handler can be called directly and reports aborts of the signal after the port settles', async () => {
  const { ports, actions } = fakePorts()
  const handle = createMapHandler(ports, limits)
  const appHandle = (await handle('getApp', { selector: 'map' }, new AbortController().signal)).appHandle
  const controller = new AbortController()
  const result = await handle('pressKey', { appHandle, key: 'ArrowLeft' }, controller.signal)
  assert.deepEqual(result, { dispatched: true })
  assert.equal(actions.length, 1)
  controller.abort()
  await assert.rejects(handle('pressKey', { appHandle, key: 'ArrowLeft' }, controller.signal), { name: 'AbortError' })
  assert.equal(actions.length, 1)
  const state = await handle('getState', { appHandle, windowId: 'main' }, new AbortController().signal)
  const roadsId = idsOf(state.tree)[2]
  await assert.rejects(
    handle('performAction', { appHandle, snapshotId: state.snapshotId, elementId: roadsId, action: 'toggle-visibility', argument: () => true }, new AbortController().signal),
    error => error instanceof MapCuaError && error.code === 'INVALID_ARGUMENT' && /JSON value/.test(error.message),
  )
  assert.deepEqual(await handle('performAction', { appHandle, snapshotId: state.snapshotId, elementId: roadsId, action: 'toggle-visibility', argument: true }, new AbortController().signal), { dispatched: true })
  assert.equal(actions.length, 2)
})
