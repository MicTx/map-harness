/** Export facts retained by the Conversation definition during assembly and replay. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { JSDOM } from 'jsdom'
import React from 'react'
import { tsImport } from 'tsx/esm/api'
import { ConversationNodeAssembler } from '../../../packages/client/ui-conversation/lib/types/client/conversation/assembler.js'
import { ConversationEventRegistry } from '../../../packages/client/ui-conversation/lib/types/client/conversation/event-registry.js'
import { parseSessionLog } from '../../../packages/test-support/llm-replay/lib/index.js'
import { downloadMapArtifact } from '../src/client/artifact-download.ts'
import { turnExportsDefinition as definition } from '../src/client/turn-exports.ts'

const { createElement, act } = React
globalThis.React = React
const uiPrimitivesRequire = createRequire(new URL('../../../packages/client/ui-primitives/package.json', import.meta.url))
globalThis.IS_REACT_ACT_ENVIRONMENT = true
let createRootFn
const createRoot = (...args) => (createRootFn ??= uiPrimitivesRequire('react-dom/client').createRoot)(...args)
const importClient = specifier => tsImport(specifier, { parentURL: import.meta.url, tsconfig: new URL('../tsconfig.json', import.meta.url).pathname })
const { MapExportCards } = await importClient('../src/client/MapExportCards.tsx')
const { en } = await importClient('../src/client/locales.ts')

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

test('downloadMapArtifact maps HTTP refusals, blocks path traversal, and defers blob revocation on success', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
  const saved = new Map()
  for (const name of ['window', 'document', 'HTMLAnchorElement']) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: dom.window[name] })
  }
  const savedFetch = globalThis.fetch
  const savedCreateObjectURL = URL.createObjectURL
  const savedRevokeObjectURL = URL.revokeObjectURL
  t.after(() => {
    globalThis.fetch = savedFetch
    URL.createObjectURL = savedCreateObjectURL
    URL.revokeObjectURL = savedRevokeObjectURL
    for (const [name, descriptor] of saved) {
      if (descriptor === undefined) delete globalThis[name]
      else Object.defineProperty(globalThis, name, descriptor)
    }
    dom.window.close()
  })

  for (const [status, expectedCode] of [[400, 'unknown-session'], [403, 'unauthorized'], [404, 'unknown-ref'], [409, 'digest-mismatch']]) {
    globalThis.fetch = async () => new Response('err', { status })
    assert.deepEqual(await downloadMapArtifact('s1', 'art-1@v1'), { ok: false, code: expectedCode })
  }

  globalThis.fetch = async () => new Response('ok', {
    status: 200,
    headers: { 'content-disposition': 'attachment; filename="../evil.geojson"' },
  })
  assert.deepEqual(await downloadMapArtifact('s1', 'art-1@v1'), { ok: false, code: 'invalid-response' })

  const events = []
  URL.createObjectURL = () => { events.push('create'); return 'blob:dl-1' }
  URL.revokeObjectURL = () => { events.push('revoke') }
  dom.window.HTMLAnchorElement.prototype.click = function () { events.push(`click:${this.download}`) }
  globalThis.fetch = async () => new Response('geojson', {
    status: 200,
    headers: { 'content-disposition': 'attachment; filename="roads.geojson"' },
  })
  const ok = await downloadMapArtifact('s1', 'art-1@v1')
  assert.deepEqual(ok, { ok: true })
  assert.deepEqual(events, ['create', 'click:roads.geojson'])
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(events, ['create', 'click:roads.geojson', 'revoke'])
})

test('MapExportCards renders pending state and surfaces error alert on failed download', async tContext => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
  const saved = new Map()
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Text', 'Comment', 'DocumentFragment', 'Document', 'Event', 'MouseEvent', 'getComputedStyle']) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: dom.window[name] })
  }
  const savedFetch = globalThis.fetch
  tContext.after(() => {
    globalThis.fetch = savedFetch
    for (const [name, descriptor] of saved) {
      if (descriptor === undefined) delete globalThis[name]
      else Object.defineProperty(globalThis, name, descriptor)
    }
    dom.window.close()
  })
  let releaseFetch
  globalThis.fetch = () => new Promise(resolve => { releaseFetch = resolve })
  const container = dom.window.document.createElement('div')
  dom.window.document.body.append(container)
  const root = createRoot(container)
  const t = (key, params) => {
    const template = en[key] ?? key
    return params === undefined ? template : template.replace(/\{(\w+)\}/gu, (_whole, name) => params[name] ?? '')
  }
  const turn = {
    data: new Map([
      ['mapExports', new Map([['art-x@v1', { ref: 'art-x@v1', layerId: 'roads', format: 'geojson' }]])],
    ]),
  }
  act(() => {
    root.render(createElement(MapExportCards, {
      turn,
      sessionId: 's1',
      useProjection: (_ns, selector) => selector({ layers: [{ id: 'roads', name: 'Main Roads' }] }),
      t,
    }))
  })
  const button = container.querySelector('button')
  assert.ok(button)
  assert.ok(container.textContent.includes('Main Roads'))
  await act(async () => { button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })) })
  assert.equal(button.getAttribute('aria-busy'), 'true')
  await act(async () => {
    releaseFetch(new Response('missing', { status: 404 }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  assert.equal(container.querySelector('[data-map-export-error]')?.textContent, t('download.error.unknown-ref'))
  act(() => root.unmount())
})
