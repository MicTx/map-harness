import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import React from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

registerHooks({
  load(url, context, nextLoad) {
    if (/\.css(?:$|\?)/.test(url)) {
      return {
        shortCircuit: true,
        format: 'module',
        source: 'export default new Proxy({}, { get: (_target, prop) => String(prop) })',
      }
    }
    return nextLoad(url, context)
  },
})

const { createElement, act } = React
globalThis.React = React
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const uiPrimitivesRequire = createRequire(new URL('../../../packages/client/ui-primitives/package.json', import.meta.url))
const { createRoot } = uiPrimitivesRequire('react-dom/client')

const tsconfig = new URL('../tsconfig.json', import.meta.url).pathname
const importClient = specifier => tsImport(specifier, { parentURL: import.meta.url, tsconfig })
const { MapHarnessMark, MapHarnessName } = await importClient('../src/client/Brand.tsx')
const { communityEditionLabel, normalizeDocumentTitle } = await importClient('../src/client/edition.ts')
const { apply } = await importClient('../src/client/index.ts')

function mount(node) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://example.test/' })
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const root = createRoot(dom.window.document.getElementById('root'))
  const render = element => act(() => { root.render(element) })
  const cleanup = () => {
    act(() => { root.unmount() })
    dom.window.close()
    globalThis.window = prevWindow
    globalThis.document = prevDocument
  }
  render(node)
  return { dom, render, cleanup }
}

test('MapHarnessMark renders accessible pin SVG with size and className', () => {
  const { dom, cleanup } = mount(createElement(MapHarnessMark, { size: 24, className: 'hero-mark' }))
  try {
    const svg = dom.window.document.querySelector('svg')
    assert.ok(svg)
    assert.equal(svg.getAttribute('aria-hidden'), 'true')
    assert.equal(svg.getAttribute('width'), '24')
    assert.equal(svg.getAttribute('height'), '24')
    assert.equal(svg.getAttribute('class'), 'hero-mark')
  } finally {
    cleanup()
  }
})

test('MapHarnessName renders localized community edition and trimmed org name', () => {
  assert.equal(communityEditionLabel('zh-CN'), '社区版')
  assert.equal(communityEditionLabel('en-US'), 'Community edition')
  assert.equal(communityEditionLabel(''), 'Community edition')

  const dom = new JSDOM('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>', { url: 'https://example.test/' })
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const root = createRoot(dom.window.document.getElementById('root'))
  try {
    act(() => { root.render(createElement(MapHarnessName)) })
    assert.match(dom.window.document.body.textContent ?? '', /Map Harness/)
    assert.match(dom.window.document.body.textContent ?? '', /社区版/)

    dom.window.document.documentElement.lang = 'en'
    act(() => { root.render(createElement(MapHarnessName, {})) })
    assert.match(dom.window.document.body.textContent ?? '', /Community edition/)

    act(() => { root.render(createElement(MapHarnessName, { orgName: ' 示例单位 ' })) })
    assert.match(dom.window.document.body.textContent ?? '', /示例单位/)
    const spans = dom.window.document.querySelectorAll('span')
    assert.equal(spans[0]?.getAttribute('style'), null)
  } finally {
    act(() => { root.unmount() })
    dom.window.close()
    globalThis.window = prevWindow
    globalThis.document = prevDocument
  }
})

test('normalizeDocumentTitle rewrites generic DSH fallback titles while preserving session prefixes', () => {
  assert.equal(normalizeDocumentTitle('DSH 本地构建'), 'Map Harness')
  assert.equal(normalizeDocumentTitle('DSH Local Build'), 'Map Harness')
  assert.equal(normalizeDocumentTitle('DSHローカルビルド'), 'Map Harness')
  assert.equal(normalizeDocumentTitle('Compilación local de DSH'), 'Map Harness')
  assert.equal(normalizeDocumentTitle('分析图层 — DSH 本地构建'), '分析图层 — Map Harness')
  assert.equal(normalizeDocumentTitle(''), 'Map Harness')
  assert.equal(normalizeDocumentTitle('Custom Deployment Title'), 'Custom Deployment Title')
  assert.equal(normalizeDocumentTitle('分析图层 — Map Harness'), '分析图层 — Map Harness')
})

test('client apply(ctx) registers brand slots and keeps document.title normalized until disposed', async () => {
  const dom = new JSDOM('<!doctype html><html><head><title>DSH 本地构建</title></head><body></body></html>', { url: 'https://example.test/' })
  const prevDocument = globalThis.document
  const prevObserver = globalThis.MutationObserver
  globalThis.document = dom.window.document
  globalThis.MutationObserver = dom.window.MutationObserver

  const injections = []
  const registrations = []
  const cleanups = []
  const fakeCtx = {
    slots: {
      inject(slot, factory) {
        injections.push(slot)
        const result = factory()
        if (result && typeof result[Symbol.iterator] === 'function') {
          for (const _item of result) { /* exhaust generator */ }
        }
      },
      register(target, component) {
        registrations.push({ target, component })
        return () => {}
      },
    },
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
  }
  try {
    apply(fakeCtx)
    assert.deepEqual(injections, ['sidebar.brand.name', 'sidebar.brand.mark', 'conversation.hero.brand.mark'])
    assert.deepEqual(
      registrations.map(r => r.target.name),
      ['sidebar.brand.mark', 'sidebar.brand.name', 'conversation.hero.brand.mark'],
    )
    assert.equal(dom.window.document.title, 'Map Harness')

    dom.window.document.title = '城市规划 — DSH Local Build'
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(dom.window.document.title, '城市规划 — Map Harness')

    for (const cleanup of cleanups) cleanup()
    dom.window.document.title = 'DSH 本地构建'
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(dom.window.document.title, 'DSH 本地构建')
  } finally {
    dom.window.close()
    globalThis.document = prevDocument
    globalThis.MutationObserver = prevObserver
  }
})

test('built lib/client.js externalizes React instead of bundling React internals', { skip: !existsSync(new URL('../lib/client.js', import.meta.url)) }, () => {
  const clientCode = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(clientCode, /require\(["']react\/jsx-runtime["']\)/)
  assert.doesNotMatch(clientCode, /__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE/)
  assert.doesNotMatch(clientCode, /SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED/)
})
