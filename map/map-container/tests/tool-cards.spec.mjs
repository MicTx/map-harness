import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import React from 'react'
import { tsImport } from 'tsx/esm/api'
import { MAX_CARD_LINES, TOOL_CARD_DICTIONARY, cardLinesOf, cardTitleOf, errorLinesOf, toolCardEntryOf } from '../src/tool-cards/index.ts'
import { toolCardModelOf } from '../src/client/tool-card-model.ts'

const { createElement, act } = React
globalThis.React = React
const uiPrimitivesRequire = createRequire(new URL('../../../packages/client/ui-primitives/package.json', import.meta.url))
globalThis.IS_REACT_ACT_ENVIRONMENT = true
let createRootFn
const createRoot = (...args) => (createRootFn ??= uiPrimitivesRequire('react-dom/client').createRoot)(...args)
const importClient = specifier => tsImport(specifier, { parentURL: import.meta.url, tsconfig: new URL('../tsconfig.json', import.meta.url).pathname })
const { MapToolCard } = await importClient('../src/client/MapToolCard.tsx')
const { en } = await importClient('../src/client/locales.ts')

const KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'fetch', 'other'])
const D = TOOL_CARD_DICTIONARY
const result = (argsRaw, value, isError = false) => ({ phase: 'result', argsRaw, text: typeof value === 'string' ? value : JSON.stringify(value), isError, interrupted: false })

test('entries name a Chinese action and a known kind', () => {
  for (const [name, entry] of Object.entries(D)) {
    assert.match(entry.action, /\p{Script=Han}/u, name)
    assert.doesNotMatch(entry.action, /_/, name)
    assert.ok(KINDS.has(entry.kind), name)
  }
  assert.equal(toolCardEntryOf('bash'), undefined)
  assert.equal(toolCardEntryOf('toString'), undefined)
})

test('titles summarize the key argument and hide geometry payloads', () => {
  assert.equal(cardTitleOf(D.map_add_layer, { name: '学校分布', path: 'data/sub/schools.geojson' }), '添加图层 · 学校分布')
  assert.equal(cardTitleOf(D.map_set_view, { center: [120.15312, 30.28745], zoom: 12 }), '移动视图 · 120.153°E, 30.287°N')
  assert.equal(cardTitleOf(D.map_use, { action: 'pan' }), '连续地图操作 · 平移')
  assert.deepEqual(cardLinesOf(D.map_draw.args, undefined), [])
  const lines = cardLinesOf(D.map_draw.args, { kind: 'polygon', coordinates: [[1, 2], [3, 4], [5, 6]], label: '入口' })
  assert.deepEqual(lines.map(l => `${l.label}:${l.text}`), ['标注:入口', '类型:面', '顶点数:3 个'])
})

test('values carry units and nested result members resolve', () => {
  const buffer = cardLinesOf(D.geo_buffer.result, { distance_m: 1500, area_m2: 2_500_000, status: 'succeeded' })
  assert.deepEqual(buffer.slice(0, 2).map(l => l.text), ['1.5 公里', '2.5 平方公里'])
  const layer = cardLinesOf(D.map_add_layer.result, { layer: { name: '学校', featureCount: 1280 }, total_layers: 3 })
  assert.deepEqual(layer.map(l => l.text), ['学校', '1,280 个', '3 个'])
  const observation = cardLinesOf(D.map_observe.result, {
    revision: 2,
    observation_id: 'obs-1',
    image: { width: 800, height: 600 },
    sources: [{ kind: 'basemap' }, { kind: 'vector-layer' }],
    positioning: 'affine-2d',
  })
  assert.deepEqual(observation.map(line => `${line.label}:${line.text}`), [
    '地图版本:2',
    '观察编号:obs-1',
    '图像:800×600 像素',
    '来源:底图、1 个矢量层',
    '定位:可定位',
  ])
})

test('error lines split the stable code from the reason', () => {
  assert.deepEqual(errorLinesOf('CRS_UNKNOWN: EPSG:9999 is not supported\nstack'), [
    { label: '错误码', text: 'CRS_UNKNOWN' }, { label: '原因', text: 'EPSG:9999 is not supported' },
  ])
  assert.deepEqual(errorLinesOf('plain failure'), [{ label: '原因', text: 'plain failure' }])
})

test('row model follows the call lifecycle', () => {
  const e = D.geo_area
  assert.equal(toolCardModelOf(e, { phase: 'preparing' }).state, 'preparing')
  const running = toolCardModelOf(e, { phase: 'start', argsRaw: '{"path":"a/b.geojson"}' })
  assert.deepEqual([running.state, running.title], ['running', '计算面积 · b.geojson'])
  const ok = toolCardModelOf(e, result('{"path":"b.geojson"}', { area_m2: 3200, status: 'succeeded' }))
  assert.deepEqual([ok.state, ok.result[0].text], ['ok', '3,200 平方米'])
  const failed = toolCardModelOf(e, result('{"path":"b.geojson"}', 'INVALID_GEOJSON: no features', true))
  assert.deepEqual([failed.state, failed.result.at(-1).text], ['error', 'no features'])
  const stopped = toolCardModelOf(e, { ...result(null, ''), interrupted: true })
  assert.deepEqual([stopped.state, stopped.title, stopped.raw], ['stopped', '计算面积', null])
})

test('malformed or partial input degrades to the action name', () => {
  for (const entry of Object.values(D)) {
    for (const argsRaw of ['', '{"pa', 'null', '[]', '{"center":"x","bbox":[1],"coordinates":5}']) {
      const model = toolCardModelOf(entry, { phase: 'start', argsRaw })
      assert.ok(model.title.startsWith(entry.action))
      assert.ok(model.args.length <= MAX_CARD_LINES)
    }
    assert.equal(toolCardModelOf(entry, result('{}', 'not json')).result.length, 0)
  }
})

test('catalog_register and catalog_merge cards summarize stitched coverage and merge stats', () => {
  const registered = cardLinesOf(D.catalog_register.result, {
    resource: { ref: 'res-1@v1' },
    total_feature_refs: 48,
    source: { coverage: 'complete', tiles_fetched: 4, pages_fetched: 7 },
    deduplicated: false,
    status: 'succeeded',
  })
  assert.deepEqual(registered.map(line => `${line.label}:${line.text}`), [
    '数据版本:res-1@v1',
    '要素版本:48 个',
    '覆盖:完整',
    '分幅:4 幅',
    '页数:7 页',
  ])

  assert.equal(cardTitleOf(D.catalog_merge, { name: '全城广场', refs: ['res-1@v1', 'res-2@v1'] }), '合并数据 · 全城广场')
  const merged = cardLinesOf(D.catalog_merge.result, {
    resource: { ref: 'res-3@v1' },
    total_feature_refs: 60,
    merge: { deduplicated_feature_count: 5 },
    status: 'succeeded',
  })
  assert.deepEqual(merged.map(line => `${line.label}:${line.text}`), [
    '数据版本:res-3@v1',
    '要素版本:60 个',
    '已去重:5 个',
    '状态:succeeded',
  ])
})

test('MapToolCard renders localized card.observe.error.storage copy for STORAGE_FAILED', tContext => {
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
  const container = dom.window.document.createElement('div')
  dom.window.document.body.append(container)
  const root = createRoot(container)
  const t = key => en[key] ?? key
  const block = {
    kind: 'tool_result',
    callId: 'c-obs-1',
    call: { argsRaw: '{}' },
    content: [{ type: 'text', text: 'STORAGE_FAILED: disk full' }],
    isError: true,
    error: { code: 'STORAGE_FAILED', name: 'Error', reason: 'disk full' },
  }
  act(() => {
    root.render(createElement(MapToolCard, { toolName: 'map_observe', phase: 'result', block, t }))
  })
  assert.ok(container.textContent.includes(en['card.observe.error.storage']))
  act(() => root.unmount())
})
