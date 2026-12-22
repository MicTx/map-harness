import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import { JSDOM } from 'jsdom'
import React from 'react'
import { tsImport } from 'tsx/esm/api'
import { createMapSessionBinding } from '../src/client/default-open.ts'

const { createElement, act } = React
globalThis.React = React
const uiPrimitivesRequire = createRequire(new URL('../../../packages/client/ui-primitives/package.json', import.meta.url))
globalThis.IS_REACT_ACT_ENVIRONMENT = true
let createRootFn
const createRoot = (...args) => (createRootFn ??= uiPrimitivesRequire('react-dom/client').createRoot)(...args)
const importClient = specifier => tsImport(specifier, { parentURL: import.meta.url, tsconfig: new URL('../tsconfig.json', import.meta.url).pathname })
const { MapSessionAction } = await importClient('../src/client/MapSessionAction.tsx')
const clientPlugin = await importClient('../src/client/index.ts')
const { MAP_THEME_TAG } = await importClient('../src/client/map-theme.ts')
const { en } = await importClient('../src/client/locales.ts')

function source(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    set(next) { value = next; for (const listener of [...listeners]) listener() },
    get listeners() { return listeners.size },
  }
}

function rig() {
  const mounted = source(undefined)
  const openTabs = source([])
  const adopted = new Map()
  const calls = []
  let expanded = false
  let serial = 0
  const publish = () => openTabs.set([...adopted].flatMap(([sessionId, tabs]) => tabs.map(tab => ({ ...tab, sessionId, tabId: tab.id }))))
  const sidebar = {
    mounted, openTabs,
    tabsIn: id => adopted.get(id) ?? [],
    openTabIn(id, kind) {
      if (!adopted.has(id)) return
      calls.push(['open', id])
      adopted.get(id).push({ id: `tab-${++serial}`, kind, contentId: `sidebar://${kind}` })
      expanded = true
      publish()
    },
    closeIn(id, tabId) {
      calls.push(['close', id, tabId])
      adopted.set(id, adopted.get(id).filter(tab => tab.id !== tabId))
      publish()
    },
    focus(id) { calls.push(['focus', mounted.getSnapshot(), id]) },
    isExpanded: () => expanded,
    toggleExpanded() { expanded = !expanded },
  }
  const binding = createMapSessionBinding(sidebar)
  return {
    sidebar, binding, calls, publish,
    adopt(id, tabs = [{ id: `guide-${id}`, kind: 'guide' }]) { adopted.set(id, tabs); publish() },
    maps: id => sidebar.tabsIn(id).filter(tab => tab.kind === 'map'),
  }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('default open waits for adoption and opens exactly once without timers', async t => {
  const r = rig(); t.after(() => r.binding.dispose())
  r.sidebar.mounted.set('a')
  r.binding.ensure('a')
  assert.deepEqual(r.calls, [])
  r.adopt('a')
  assert.deepEqual(r.calls, [], 'inventory notification cannot reenter the layout commit')
  await settle()
  assert.equal(r.maps('a').length, 1)
  r.publish(); r.binding.ensure('a')
  assert.deepEqual(r.calls, [['open', 'a']])
  r.sidebar.closeIn('a', r.maps('a')[0].id)
  r.binding.ensure('a'); r.publish()
  assert.equal(r.maps('a').length, 0, 'manual close is not undone')
  assert.equal(r.binding.open('a'), true)
  assert.equal(r.maps('a').length, 1, 'explicit action reopens the bound map')
})

test('restored and newly duplicated map tabs converge without touching other content', async t => {
  const r = rig(); t.after(() => r.binding.dispose())
  r.adopt('a', [
    { id: 'map-a', kind: 'map' }, { id: 'file-a', kind: 'file' }, { id: 'duplicate-a', kind: 'map' },
  ])
  r.adopt('b', [{ id: 'map-b', kind: 'map' }, { id: 'duplicate-b', kind: 'map' }])
  assert.equal(r.binding.owns('a', 'duplicate-a'), false, 'duplicate cannot render while reconciliation is queued')
  await settle()
  assert.deepEqual(r.maps('a').map(tab => tab.id), ['map-a'])
  assert.deepEqual(r.maps('b').map(tab => tab.id), ['map-b'])
  assert.equal(r.sidebar.tabsIn('a').some(tab => tab.id === 'file-a'), true)
  assert.equal(r.binding.owns('a', 'map-a'), true)
  assert.equal(r.binding.owns('a', 'map-b'), false)
  assert.equal(r.binding.owns('a', 'duplicate-a'), false)
  r.sidebar.openTabIn('a', 'map')
  await settle()
  assert.deepEqual(r.maps('a').map(tab => tab.id), ['map-a'])
})

test('session-bound navigation rejects stale actions and restores the existing map', t => {
  const r = rig(); t.after(() => r.binding.dispose())
  r.adopt('a', [{ id: 'map-a', kind: 'map' }])
  r.adopt('b', [{ id: 'map-b', kind: 'map' }])
  r.sidebar.mounted.set('a')
  r.binding.ensure('a')
  assert.equal(r.sidebar.isExpanded(), false, 'restored collapsed state is respected')
  assert.equal(r.binding.open('a'), true)
  assert.equal(r.sidebar.isExpanded(), true)
  r.sidebar.mounted.set('b')
  assert.equal(r.binding.open('a'), false)
  assert.equal(r.binding.open('b'), true)
  assert.deepEqual(r.calls, [['focus', 'a', 'map-a'], ['focus', 'b', 'map-b']])
})

test('an adopted empty layout is ready even though its inventory has no tabs', async t => {
  const r = rig(); t.after(() => r.binding.dispose())
  r.sidebar.mounted.set('a'); r.adopt('a', [])
  await settle()
  assert.equal(r.maps('a').length, 0, 'blank sessions do not allocate a map')
  r.binding.ensure('a')
  await settle()
  assert.equal(r.maps('a').length, 1)
})

test('unadopted saved tabs wait for the session header readiness signal', async t => {
  const r = rig(); t.after(() => r.binding.dispose())
  r.sidebar.openTabs.set([{ sessionId: 'a', tabId: 'saved', kind: 'guide' }])
  r.sidebar.mounted.set('a')
  assert.equal(r.binding.open('a'), false)
  r.adopt('a')
  r.binding.ensure('a')
  await settle()
  assert.equal(r.maps('a').length, 1)
})

test('dispose removes subscriptions and makes old callbacks inert', () => {
  const r = rig()
  r.binding.dispose(); r.binding.dispose()
  assert.equal(r.sidebar.mounted.listeners, 0)
  assert.equal(r.sidebar.openTabs.listeners, 0)
  r.adopt('a'); r.sidebar.mounted.set('a'); r.binding.ensure('a')
  assert.equal(r.binding.open('a'), false)
  assert.deepEqual(r.calls, [])
})

test('MapSessionAction opens wide blank sessions and leaves narrow blank sessions available on click', async tContext => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
  const saved = new Map()
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Text', 'Comment', 'DocumentFragment', 'Document', 'Event', 'MouseEvent', 'getComputedStyle']) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: dom.window[name] })
  }
  tContext.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor === undefined) delete globalThis[name]
      else Object.defineProperty(globalThis, name, descriptor)
    }
    dom.window.close()
  })
  const calls = []
  const binding = {
    tabs: source([]),
    owns: () => true,
    ensure: id => calls.push(['ensure', id]),
    open: id => { calls.push(['open', id]); return true },
    dispose: () => {},
  }
  const container = dom.window.document.createElement('div')
  dom.window.document.body.append(container)
  const root = createRoot(container)
  const t = key => en[key] ?? key
  dom.window.matchMedia = () => ({ matches: false })
  act(() => {
    root.render(createElement(MapSessionAction, {
      sessionId: 's-blank',
      binding,
      useSession: selector => selector({ blank: true }),
      t,
    }))
  })
  assert.deepEqual(calls, [])
  act(() => container.querySelector('button').click())
  assert.deepEqual(calls.pop(), ['open', 's-blank'])
  dom.window.matchMedia = () => ({ matches: true })
  act(() => {
    root.render(createElement(MapSessionAction, {
      sessionId: 's-wide', binding, useSession: selector => selector({ blank: true }), t,
    }))
  })
  assert.deepEqual(calls.pop(), ['ensure', 's-wide'])
  act(() => {
    root.render(createElement(MapSessionAction, {
      sessionId: 's-live',
      binding,
      useSession: selector => selector({ blank: false }),
      t,
    }))
  })
  assert.deepEqual(calls, [['ensure', 's-live']])
  await act(async () => {
    container.querySelector('button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  assert.deepEqual(calls, [['ensure', 's-live'], ['open', 's-live']])
  act(() => root.unmount())
})

test('client plugin apply disposes theme stylesheet, binding, and resources cleanly', async tContext => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: dom.window.document })
  tContext.after(() => {
    if (savedDocument === undefined) delete globalThis.document
    else Object.defineProperty(globalThis, 'document', savedDocument)
    dom.window.close()
  })

  const r = rig()
  const registeredTabs = []
  const cordis = new Context()
  cordis.provide('slots', {
    inject: (_name, factory) => { const d = factory(); return typeof d === 'function' ? d : () => {} },
    register: () => () => {},
  })
  cordis.provide('sidebarRightTabs', {
    register: def => { registeredTabs.push(def); return () => {} },
  })
  cordis.provide('sidebarRight', r.sidebar)
  cordis.provide('locale', {
    register: () => () => {},
    bind: () => key => en[key] ?? key,
  })
  cordis.provide('sessions', {})
  cordis.provide('resources', { register: () => () => {} })
  cordis.provide('uiConversation', {
    events: { register: () => () => {} },
    imageUrl: async () => 'blob:x',
    send: async () => ({ ok: true }),
  })
  cordis.provide('browserStorage', {
    get: async () => null,
    set: async () => {},
    remove: async () => {},
  })

  const fiber = await cordis.plugin(clientPlugin)
  assert.equal(registeredTabs.length, 1)
  assert.equal(registeredTabs[0].title(), en['view.map'])
  assert.ok(dom.window.document.head.querySelector(`style[data-plugin-css="${MAP_THEME_TAG}"]`))
  await fiber.dispose()
  await cordis.fiber.dispose()
  assert.equal(dom.window.document.head.querySelector(`style[data-plugin-css="${MAP_THEME_TAG}"]`), null,
    'disposing the client plugin removes its refcounted stylesheet')
})
