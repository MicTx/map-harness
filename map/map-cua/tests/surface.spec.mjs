/** Map surface identity and capability builders. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAP_APP_ID, MAP_APP_NAME, MAP_AUTHORIZATION_ID, MAP_CUA_CAPABILITIES, MAP_CUA_METHODS, MAP_WINDOW_BOUNDS_UNCAPTURED,
  MAP_WINDOW_ID, capabilitiesResult, findAppsResult, getAppResult, listAppsResult, listWindowsResult,
} from '../src/surface.ts'

test('listApps exposes one running application without a distinguishing selector', () => {
  assert.deepEqual(listAppsResult(), [{ isRunning: true, id: MAP_APP_ID, identity: null, displayName: MAP_APP_NAME }])
  assert.equal(MAP_APP_ID, 'map')
  assert.equal(MAP_APP_NAME, 'Session map')
})

test('findApps lists every application for a null or empty query and matches partially, ignoring case', () => {
  assert.deepEqual(findAppsResult(null), listAppsResult())
  assert.deepEqual(findAppsResult(''), listAppsResult())
  assert.equal(findAppsResult('SESSION')[0].displayName, MAP_APP_NAME)
  assert.equal(findAppsResult('aP')[0].id, MAP_APP_ID)
  assert.deepEqual(findAppsResult('Safari'), [])
})

test('getApp returns the connection handle, running, with a stable 64-hex consent identity', () => {
  const result = getAppResult('map:nonce-1')
  assert.deepEqual(result, {
    appHandle: 'map:nonce-1', name: MAP_APP_NAME, running: true,
    authorization: { id: MAP_AUTHORIZATION_ID, name: MAP_APP_NAME },
  })
  assert.match(MAP_AUTHORIZATION_ID, /^[a-f0-9]{64}$/)
  assert.equal(getAppResult('map:nonce-2').authorization.id, MAP_AUTHORIZATION_ID)
  assert.equal(getAppResult('map:nonce-2').appHandle, 'map:nonce-2')
})

test('listWindows reports the one window with the given bounds and unknown Space membership', () => {
  const bounds = { x: 0, y: 0, width: 1024, height: 768 }
  assert.deepEqual(listWindowsResult(bounds), [{
    windowId: MAP_WINDOW_ID, appName: MAP_APP_NAME, title: 'Session map', bounds, isOnScreen: true, onCurrentSpace: null,
  }])
  assert.equal(MAP_WINDOW_ID, 'main')
  assert.deepEqual(MAP_WINDOW_BOUNDS_UNCAPTURED, { x: 0, y: 0, width: 0, height: 0 })
  assert.deepEqual(listWindowsResult(MAP_WINDOW_BOUNDS_UNCAPTURED)[0].bounds, MAP_WINDOW_BOUNDS_UNCAPTURED)
})

test('capabilities report the map platform, granted permissions, window keyboard scope, and the served methods', () => {
  assert.deepEqual(capabilitiesResult(), {
    platform: 'map',
    permissions: { accessibility: true, screenRecording: true },
    appLevelAccessibility: true,
    systemInput: false,
    keyboard: ['window'],
    sessionLocked: false,
    methods: [...MAP_CUA_METHODS],
    coordinateSpace: 'screenshot-pixels',
    browser: false,
  })
  assert.deepEqual(MAP_CUA_CAPABILITIES, {
    platform: 'map', methods: [...MAP_CUA_METHODS], appLevelAccessibility: true, systemInput: false,
    keyboard: ['window'], browser: false, coordinateSpace: 'screenshot-pixels',
  })
})

test('the served methods cover discovery, state, element actions, pointer, keyboard, and screenshot, and no desktop-only operation', () => {
  const served = [
    'getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState', 'listActions', 'getActionSchema',
    'performAction', 'invoke', 'click', 'drag', 'scroll', 'mouseMove', 'toggleMouse', 'pressKey', 'sendKeyEvent', 'screenshot',
  ]
  for (const method of served) assert.ok(MAP_CUA_METHODS.includes(method), method)
  for (const method of ['launchApp', 'activate', 'show', 'setValue', 'selectText', 'typeText', 'paste']) {
    assert.ok(!MAP_CUA_METHODS.includes(method), method)
  }
  assert.equal(new Set(MAP_CUA_METHODS).size, MAP_CUA_METHODS.length)
  assert.equal(MAP_CUA_METHODS.length, served.length)
})
