/** Pure translation of CUA operation parameters into map actions. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAP_KEY_BINDINGS, MAP_KEY_PAN_STEP_PX, MAP_KEY_ZOOM_STEP, MapCuaError, translateOperation, translateTreeOptions } from '../src/actions.ts'

const shot = { screenshot: { width: 800, height: 600 } }
const none = { screenshot: null }
const scope = { appHandle: 'map:nonce', windowId: 'main' }
const refuses = (run, code, pattern) => {
  assert.throws(run, error => {
    assert.ok(error instanceof MapCuaError, `expected MapCuaError, got ${error?.name}`)
    assert.equal(error.code, code)
    if (pattern !== undefined) assert.match(error.message, pattern)
    return true
  })
}

test('absolute coordinates pass through as screenshot pixels', () => {
  const action = translateOperation('click', { ...scope, x: 120, y: 340 }, shot)
  assert.deepEqual(action, { kind: 'click', xPx: 120, yPx: 340, button: 'left', clickCount: 1, modifiers: [] })
  assert.deepEqual(translateOperation('mouseMove', { ...scope, x: 799.5, y: 0 }, shot), { kind: 'move', xPx: 799.5, yPx: 0 })
  assert.deepEqual(translateOperation('mouseMove', { ...scope, x: 1, y: 2, relative: false }, shot), { kind: 'move', xPx: 1, yPx: 2 })
})

test('relative thousandths floor to screenshot pixels and never exceed the last pixel', () => {
  assert.deepEqual(
    translateOperation('click', { ...scope, x: 500, y: 500, relative: true }, shot),
    { kind: 'click', xPx: 400, yPx: 300, button: 'left', clickCount: 1, modifiers: [] },
  )
  const edge = translateOperation('click', { ...scope, x: 999, y: 999, relative: true }, { screenshot: { width: 1000, height: 1000 } })
  assert.equal(edge.xPx, 999)
  assert.equal(edge.yPx, 999)
  const tiny = translateOperation('click', { ...scope, x: 999, y: 999, relative: true }, { screenshot: { width: 1, height: 1 } })
  assert.deepEqual([tiny.xPx, tiny.yPx], [0, 0])
  const floors = translateOperation('click', { ...scope, x: 1, y: 1, relative: true }, shot)
  assert.deepEqual([floors.xPx, floors.yPx], [0, 0])
})

test('coordinate input before any screenshot is refused with SCREENSHOT_REQUIRED in both modes', () => {
  refuses(() => translateOperation('click', { ...scope, x: 10, y: 10 }, none), 'SCREENSHOT_REQUIRED', /screenshot/)
  refuses(() => translateOperation('click', { ...scope, x: 10, y: 10, relative: true }, none), 'SCREENSHOT_REQUIRED')
  refuses(() => translateOperation('drag', { ...scope, fromX: 0, fromY: 0, toX: 1, toY: 1 }, none), 'SCREENSHOT_REQUIRED')
  refuses(() => translateOperation('scroll', { ...scope, x: 0, y: 0, deltaLinesX: 0, deltaLinesY: 1 }, none), 'SCREENSHOT_REQUIRED')
})

test('absolute coordinates outside the latest screenshot are refused with OUTSIDE_SCREENSHOT', () => {
  refuses(() => translateOperation('click', { ...scope, x: 800, y: 0 }, shot), 'OUTSIDE_SCREENSHOT', /800x600/)
  refuses(() => translateOperation('click', { ...scope, x: 0, y: 600 }, shot), 'OUTSIDE_SCREENSHOT')
  refuses(() => translateOperation('mouseMove', { ...scope, x: 1000, y: 1000 }, shot), 'OUTSIDE_SCREENSHOT')
  assert.doesNotThrow(() => translateOperation('click', { ...scope, x: 799, y: 599 }, shot))
})

test('drag converts both points in the same mode and carries the host duration and steps', () => {
  assert.deepEqual(
    translateOperation('drag', { ...scope, fromX: 10, fromY: 20, toX: 110, toY: 220, mouseButton: 'right', modifiers: ['shift'], durationMs: 400, steps: 20 }, shot),
    {
      kind: 'drag', fromXPx: 10, fromYPx: 20, toXPx: 110, toYPx: 220, button: 'right', modifiers: ['shift'], durationMs: 400, steps: 20,
    },
  )
  assert.deepEqual(
    translateOperation('drag', { ...scope, fromX: 0, fromY: 0, toX: 500, toY: 500, relative: true }, shot),
    { kind: 'drag', fromXPx: 0, fromYPx: 0, toXPx: 400, toYPx: 300, button: 'left', modifiers: [] },
  )
  refuses(() => translateOperation('drag', { ...scope, fromX: 0, fromY: 0, toX: 10, toY: 10, durationMs: 0 }, shot), 'INVALID_ARGUMENT', /durationMs/)
  refuses(() => translateOperation('drag', { ...scope, fromX: 0, fromY: 0, toX: 10, toY: 10, steps: 241 }, shot), 'INVALID_ARGUMENT', /steps/)
  refuses(() => translateOperation('drag', { ...scope, fromX: 0, fromY: 0, toX: 800, toY: 0 }, shot), 'OUTSIDE_SCREENSHOT')
})

test('scroll carries line deltas within ±10 and refuses a scroll with both deltas zero', () => {
  assert.deepEqual(
    translateOperation('scroll', { ...scope, x: 400, y: 300, deltaLinesX: -2, deltaLinesY: 10 }, shot),
    { kind: 'scroll', xPx: 400, yPx: 300, deltaLinesX: -2, deltaLinesY: 10 },
  )
  const edge = translateOperation('scroll', { ...scope, x: 999, y: 999, relative: true, deltaLinesX: 0, deltaLinesY: -10 }, shot)
  assert.deepEqual([edge.xPx, edge.yPx], [799, 599])
  refuses(() => translateOperation('scroll', { ...scope, x: 1, y: 1, deltaLinesX: 0, deltaLinesY: 0 }, shot), 'INVALID_ARGUMENT', /nonzero/)
  refuses(() => translateOperation('scroll', { ...scope, x: 1, y: 1, deltaLinesX: 11, deltaLinesY: 0 }, shot), 'INVALID_ARGUMENT', /deltaLinesX/)
  refuses(() => translateOperation('scroll', { ...scope, x: 1, y: 1, deltaLinesX: 0, deltaLinesY: -11 }, shot), 'INVALID_ARGUMENT', /deltaLinesY/)
  refuses(() => translateOperation('scroll', { ...scope, x: 1, y: 1, deltaLinesX: 1.5, deltaLinesY: 0 }, shot), 'INVALID_ARGUMENT')
})

test('click options pass through; a double click of a non-left button is refused', () => {
  assert.deepEqual(
    translateOperation('click', { ...scope, x: 5, y: 5, mouseButton: 'middle', holdMs: 250, modifiers: ['command', 'ctrl'] }, shot),
    { kind: 'click', xPx: 5, yPx: 5, button: 'middle', clickCount: 1, holdMs: 250, modifiers: ['command', 'ctrl'] },
  )
  assert.deepEqual(
    translateOperation('click', { ...scope, x: 5, y: 5, clickCount: 2 }, shot),
    { kind: 'click', xPx: 5, yPx: 5, button: 'left', clickCount: 2, modifiers: [] },
  )
  refuses(() => translateOperation('click', { ...scope, x: 5, y: 5, mouseButton: 'right', clickCount: 2 }, shot), 'INVALID_ARGUMENT', /clickCount/)
  refuses(() => translateOperation('click', { ...scope, x: 5, y: 5, mouseButton: 'back' }, shot), 'INVALID_ARGUMENT', /mouseButton/)
  refuses(() => translateOperation('click', { ...scope, x: 5, y: 5, clickCount: 3 }, shot), 'INVALID_ARGUMENT', /clickCount/)
  refuses(() => translateOperation('click', { ...scope, x: 5, y: 5, holdMs: -1 }, shot), 'INVALID_ARGUMENT', /holdMs/)
  refuses(() => translateOperation('click', { ...scope, x: 5, y: 5, modifiers: 'shift' }, shot), 'INVALID_ARGUMENT', /modifiers/)
})

test('toggleMouse requires its button and direction', () => {
  assert.deepEqual(translateOperation('toggleMouse', { ...scope, mouseButton: 'left', direction: 'down' }, none), {
    kind: 'toggleMouse', button: 'left', direction: 'down',
  })
  refuses(() => translateOperation('toggleMouse', { ...scope, direction: 'up' }, none), 'INVALID_ARGUMENT', /mouseButton/)
  refuses(() => translateOperation('toggleMouse', { ...scope, mouseButton: 'left', direction: 'click' }, none), 'INVALID_ARGUMENT', /direction/)
})

test('keys resolve through the bindings; the press and event forms differ by direction', () => {
  assert.deepEqual(translateOperation('pressKey', { appHandle: 'map:nonce', key: 'ArrowLeft', modifiers: ['shift'] }, none), {
    kind: 'key', key: 'ArrowLeft', binding: { effect: 'pan', dxPx: MAP_KEY_PAN_STEP_PX, dyPx: 0 }, modifiers: ['shift'],
  })
  assert.deepEqual(translateOperation('sendKeyEvent', { appHandle: 'map:nonce', windowId: 'main', key: 'Escape', direction: 'down' }, none), {
    kind: 'key', key: 'Escape', binding: { effect: 'finish' }, modifiers: [], direction: 'down',
  })
  refuses(() => translateOperation('sendKeyEvent', { appHandle: 'map:nonce', key: 'Escape' }, none), 'INVALID_ARGUMENT', /direction/)
})

test('every bound key has its documented effect and unknown keys are refused with UNSUPPORTED_KEY', () => {
  const binding = key => MAP_KEY_BINDINGS[key]
  assert.deepEqual(binding('ArrowLeft'), { effect: 'pan', dxPx: MAP_KEY_PAN_STEP_PX, dyPx: 0 })
  assert.deepEqual(binding('ArrowRight'), { effect: 'pan', dxPx: -MAP_KEY_PAN_STEP_PX, dyPx: 0 })
  assert.deepEqual(binding('ArrowUp'), { effect: 'pan', dxPx: 0, dyPx: MAP_KEY_PAN_STEP_PX })
  assert.deepEqual(binding('ArrowDown'), { effect: 'pan', dxPx: 0, dyPx: -MAP_KEY_PAN_STEP_PX })
  for (const key of ['+', '=', 'ZoomIn']) assert.deepEqual(binding(key), { effect: 'zoom', deltaZoom: MAP_KEY_ZOOM_STEP }, key)
  for (const key of ['-', '_', 'ZoomOut']) assert.deepEqual(binding(key), { effect: 'zoom', deltaZoom: -MAP_KEY_ZOOM_STEP }, key)
  assert.deepEqual(binding('Escape'), { effect: 'finish' })
  assert.equal(binding('Enter'), undefined)
  assert.equal(Object.keys(MAP_KEY_BINDINGS).length, 11)
  for (const key of ['a', 'Enter', 'Return', 'esc', ' ']) {
    refuses(() => translateOperation('pressKey', { appHandle: 'map:nonce', key }, none), 'UNSUPPORTED_KEY', new RegExp(`Key "${key}"`))
  }
  const message = (() => { try { translateOperation('pressKey', { appHandle: 'map:x', key: 'q' }, none) } catch (error) { return error.message } })()
  assert.match(message, /bound keys: ArrowLeft/)
})

test('getState options validate types and the native limit range, and need no screenshot', () => {
  assert.deepEqual(translateOperation('getState', { appHandle: 'map:nonce' }, none), { kind: 'tree', options: {} })
  assert.deepEqual(translateOperation('getState', { appHandle: 'map:nonce', windowId: 'main' }, none), { kind: 'tree', options: {} })
  assert.deepEqual(
    translateTreeOptions({ appHandle: 'map:nonce', windowId: 'main', includeMenus: true, details: false, showDiff: true, maxElements: 50, maxDepth: 3 }),
    { includeMenus: true, details: false, showDiff: true, maxElements: 50, maxDepth: 3 },
  )
  assert.deepEqual(translateTreeOptions({ appHandle: 'map:nonce', maxElements: 10000, maxDepth: 100 }), { maxElements: 10000, maxDepth: 100 })
  for (const bad of [{ maxElements: 0 }, { maxElements: 10001 }, { maxElements: 2.5 }, { maxDepth: 101 }, { details: 'yes' }, { showDiff: 1 }]) {
    refuses(() => translateTreeOptions({ appHandle: 'map:nonce', ...bad }), 'INVALID_ARGUMENT')
  }
  assert.deepEqual(translateOperation('screenshot', scope, none), { kind: 'screenshot' })
})

test('missing or ill-typed scope and coordinate fields are refused with INVALID_ARGUMENT', () => {
  const base = { appHandle: 'map:nonce', windowId: 'main', x: 1, y: 1 }
  for (const bad of [
    { x: 1, y: 1 }, { ...base, appHandle: '' }, { ...base, appHandle: 7 }, { windowId: 'main', x: 1, y: 1 },
    { appHandle: 'map:nonce', x: 1, y: 1 }, { ...base, x: -1 }, { ...base, y: Number.NaN }, { ...base, x: '1' },
    { ...base, relative: 'yes' }, { ...base, x: 1000, y: 0, relative: true }, { ...base, x: -1, y: 0, relative: true }, { ...base, x: 1.5, y: 0, relative: true },
  ]) {
    refuses(() => translateOperation('click', bad, shot), 'INVALID_ARGUMENT')
  }
  refuses(() => translateOperation('click', null, shot), 'INVALID_ARGUMENT', /params/)
  refuses(() => translateOperation('click', [1, 2], shot), 'INVALID_ARGUMENT', /params/)
  refuses(() => translateOperation('pressKey', { appHandle: 'map:nonce', key: '' }, none), 'INVALID_ARGUMENT', /key/)
  refuses(() => translateOperation('pressKey', { windowId: 'main', key: 'Enter' }, none), 'INVALID_ARGUMENT', /appHandle/)
})

test('element targets and system input are refused for pointer and key input', () => {
  const element = { appHandle: 'map:nonce', windowId: 'main', snapshotId: 's', elementId: 'el-1' }
  for (const method of ['click', 'mouseMove']) {
    refuses(() => translateOperation(method, element, shot), 'INVALID_ARGUMENT', /Element targets/)
  }
  for (const [method, params] of [
    ['click', { ...scope, x: 1, y: 1, useSystemInput: true }], ['mouseMove', { ...scope, x: 1, y: 1, useSystemInput: true }],
    ['drag', { ...scope, fromX: 1, fromY: 1, toX: 2, toY: 2, useSystemInput: true }],
    ['pressKey', { appHandle: 'map:nonce', key: 'Enter', useSystemInput: true }],
    ['click', { ...scope, x: 1, y: 1, useSystemInput: 'yes' }],
  ]) {
    refuses(() => translateOperation(method, params, shot), 'INVALID_ARGUMENT', /useSystemInput/)
  }
  assert.deepEqual(translateOperation('mouseMove', { ...scope, x: 1, y: 1, useSystemInput: false }, shot), { kind: 'move', xPx: 1, yPx: 1 })
})

test('operations the map does not serve are refused with UNSUPPORTED_METHOD naming the method', () => {
  for (const method of ['launchApp', 'activate', 'show', 'setValue', 'selectText', 'typeText', 'paste', 'getHeldInputs', 'permissionStatus', 'nonsense']) {
    refuses(() => translateOperation(method, { ...scope, text: 'x', value: 1 }, shot), 'UNSUPPORTED_METHOD', new RegExp(`^${method} `))
  }
})
