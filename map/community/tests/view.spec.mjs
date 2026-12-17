/** Exercise the shipped module, including registration, using the public loader and hook signatures. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../plugin/client/index.js', import.meta.url), 'utf8')
const point = (name, x, y) => feature(name, 'Point', [x, y])
const feature = (name, type, coordinates) => ({ type: 'Feature', properties: { name }, geometry: { type, coordinates } })
const sample = {
  kind: 'dsh-plugin-map/v1',
  layers: [
    { name: 'Points', features: [point('A', 179, 0), point('B', -179, 0)] },
    { name: 'Route', lengthKm: 222.39, features: [feature('Link', 'LineString', [[179, 0], [-179, 0]])] },
    { name: 'Area', areaKm2: 25, features: [feature('Boundary', 'Polygon', [
      [[179, 0], [180, 0.1], [179, 0.2], [179, 0]],
      [[179.05, 0.05], [179.1, 0.06], [179.05, 0.07], [179.05, 0.05]],
    ])] },
  ],
}

function harness(language = 'en') {
  let manifest
  let dictionary
  let turnMap, tail
  let style
  const cards = new Map()
  const disposers = []
  const cells = []
  let cursor
  const react = {
    useMemo: create => create(),
    useState(initial) {
      const slot = cursor++
      cells[slot] ??= initial
      return [cells[slot], value => { cells[slot] = typeof value === 'function' ? value(cells[slot]) : value }]
    },
    useRef(initial) {
      const slot = cursor++
      cells[slot] ??= { current: initial }
      return cells[slot]
    },
    useEffect() {},
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props)
      return { type, props: props ?? {}, children: children.flat().filter(v => v !== false && v != null) }
    },
  }
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: registration => { manifest = registration } } },
    document: {
      createElement(tag) {
        assert.equal(tag, 'style')
        return { dataset: {}, remove() { style = undefined } }
      },
      head: { appendChild(node) { style = node } },
    },
  })
  assert.equal(manifest.id, 'dsh-plugin-map')
  const plugin = manifest.factory(id => {
    assert.equal(id, 'react')
    return react
  })
  plugin.apply({
    effect: setup => disposers.push(setup()),
    locale: { register(ns, dicts) {
      assert.equal(ns, 'communityMap')
      assert.deepEqual(Object.keys(dicts.en).sort(), Object.keys(dicts.zh).sort())
      dictionary = dicts[language]
      return () => { dictionary = undefined }
    } },
    uiConversation: { events: { register(definition) {
      turnMap = definition
      return () => { turnMap = undefined }
    } } },
    slots: {
      inject(slot, setup) {
        if (slot === 'conversation.chat.turnTail') return setup()
        assert.equal(slot, 'tool.call.toolview')
        const cleanups = [...setup()]
        return () => cleanups.forEach(dispose => dispose())
      },
      register({ name, key, locale }, component) {
        if (name === 'conversation.chat.turnTail') {
          tail = component
          return () => { tail = undefined }
        }
        assert.equal(name, 'tool.call.toolview')
        assert.equal(locale, 'communityMap')
        cards.set(key, component)
        return () => cards.delete(key)
      },
    },
  })
  assert.deepEqual([...cards.keys()], ['map_view', 'map_search'])
  assert.match(style.textContent, /\.dpm-map/)
  function render(meta = sample, { phase = 'result', toolName = 'map_view', ...overrides } = {}) {
    cursor = 0
    const tree = cards.get(toolName)({
      t(key) {
        assert.ok(dictionary[key], key)
        return dictionary[key]
      },
      phase, callId: 'sample', toolName, block: { meta, ...overrides },
    })
    const nodes = []
    const text = []
    function visit(node) {
      if (typeof node !== 'object') return text.push(node)
      nodes.push(node)
      node.children.forEach(visit)
    }
    visit(tree)
    return {
      text: text.join(' '),
      all: tag => nodes.filter(item => item.type === tag).map(item => item.props),
      button: name => nodes.find(item => item.type === 'button' &&
        (item.props['aria-label'] === name || item.children.includes(name))).props,
    }
  }
  return {
    render, turnMap,
    tail(last) {
      cursor = 0
      return tail({ turn: { data: new Map([['communityMap', last]]) }, t: key => dictionary[key] })
    },
    dispose() {
      disposers.reverse().forEach(dispose => dispose())
      assert.equal(cards.size, 0)
      assert.equal(style, undefined)
      assert.equal(turnMap, undefined)
      assert.equal(tail, undefined)
      assert.equal(dictionary, undefined)
    },
  }
}

test('map layers, measures, holes and nearby coordinates across the antimeridian survive replay', () => {
  const { render, dispose } = harness()
  const view = render()
  assert.match(view.text, /Length 222.39 km/)
  assert.match(view.text, /Area 25 km²/)
  assert.equal(view.all('circle').length, 2)
  assert.equal(view.all('path')[1].d.split('Z').length, 3)
  assert.equal(view.all('path')[1].fillRule, 'evenodd')
  const [a, b] = view.all('circle')
  assert.ok(a.cx < b.cx && a.cx >= 0 && b.cx <= 480)
  assert.equal(view.all('svg')[0].tabIndex, 0)
  dispose()
})

test('layers, labels and zoom are reversible, and pointer cancellation stops panning', () => {
  const { render } = harness()
  const first = () => render().all('circle')[0].cx
  const x = first()
  render().button('Zoom in').onClick()
  assert.ok(first() < x)
  render().button('Fit all').onClick()
  assert.equal(first(), x)
  const svg = render().all('svg')[0]
  svg.onPointerDown({ pointerId: 4, isPrimary: true, button: 0, clientX: 10, clientY: 10, currentTarget: {
    setPointerCapture(id) { assert.equal(id, 4) },
  } })
  svg.onPointerMove({ pointerId: 4, clientX: 25, clientY: 10 })
  assert.ok(Math.abs(first() - x - 15) < 1e-8)
  svg.onPointerCancel({ pointerId: 4 })
  svg.onPointerMove({ pointerId: 4, clientX: 99, clientY: 10 })
  assert.ok(Math.abs(first() - x - 15) < 1e-8)
  svg.onKeyDown({ key: 'Home', preventDefault() {}, stopPropagation() {} })
  assert.equal(first(), x)
  assert.ok(render().all('text').some(item => item.className === 'dpm-name'))
  render().all('input')[0].onChange()
  assert.ok(!render().all('text').some(item => item.className === 'dpm-name'))
  const toggles = render().all('button').filter(item => item['aria-pressed'])
  toggles.forEach(item => item.onClick())
  assert.equal(render().all('circle').length, 0)
  assert.match(render().text, /All layers are hidden/)
  toggles[0].onClick()
  assert.equal(render().all('circle').length, 2)
})

test('fixed localized copy handles loading, failure, empty search and incompatible data', () => {
  const { render } = harness('zh')
  for (const phase of ['preparing', 'start']) assert.match(render(null, { phase }).text, /处理中/)
  assert.match(render({ ...sample, layers: [] }, { toolName: 'map_search' }).text, /地点搜索.*没有匹配/)
  const failed = render(null, { isError: true, content: [{ type: 'text', text: 'private' }] })
  assert.match(failed.text, /重试/)
  assert.doesNotMatch(failed.text, /private/)
  for (const meta of [null, { ...sample, kind: 'v0' }, { ...sample, layers: [null] },
    { ...sample, layers: [{ name: 'x', features: [point('A', 0, NaN)] }] },
    { ...sample, layers: [{ name: 'x', features: Array(201).fill(point('A', 0, 0)) }] },
    { ...sample, layers: [{ name: 'x', features: [feature('XX', 'LineString', Array(2001).fill([0, 0]))] }] },
  ]) assert.match(render(meta).text, /无法显示/)
})

test('a single point has a finite graticule at either pole, and labels remain text', () => {
  const { render } = harness()
  for (const lat of [-90, 90]) {
    const view = render({ ...sample, layers: [{ name: 'Point', features: [point('<img>', 180, lat)] }] })
    assert.equal(view.all('circle')[0].cx, 240)
    assert.match(view.text, /<img>/)
    assert.equal(view.all('img').length, 0)
    assert.doesNotMatch(view.text, /NaN|Infinity/)
  }
})

test('online results identify the coordinate reference and failure hints omit response data', () => {
  const { render } = harness()
  assert.match(render({ ...sample, source: 'tianditu' }, { toolName: 'map_search' }).text, /Tianditu · CGCS2000/)
  assert.match(render(sample).text, /WGS 84/)
  const options = { toolName: 'map_search', isError: true, content: [{ type: 'text', text: 'SEARCH_NOT_CONFIGURED private' }] }
  const failure = render(null, options)
  assert.match(failure.text, /Configure Tianditu/)
  assert.doesNotMatch(failure.text, /private/)
})

test('the completed reply replays only a matching successful map from this turn', () => {
  const { turnMap, tail, dispose } = harness()
  const start = { type: 'turn/start', data: { turn: 3 } }
  const call = { type: 'tool/call', data: { turn: 3, step: 7, name: 'map_view', callId: 'walk' } }
  const result = { type: 'tool/result', surfaceOp: 'append', data: {
    turn: 3, step: 7, message: { source: { callId: 'walk' } }, meta: sample,
  } }
  const initial = turnMap.start({}, { event: start })
  assert.equal(turnMap.match[call.type](call).id, turnMap.match[result.type](result).id)
  assert.equal(turnMap.update({ state: initial }, { event: result }), initial)
  const pending = turnMap.update({ state: initial }, { event: call })
  assert.equal(turnMap.buildLocationData({ state: pending }, 'turn'), null)
  assert.equal(tail(undefined), null)
  const state = turnMap.update({ state: pending }, { event: result })
  const projected = turnMap.buildLocationData({ state }, 'turn')
  assert.equal(projected.turn, 3)
  assert.equal(projected.value.callId, 'walk')
  assert.equal(tail(projected.value).type, 'section')
  assert.equal(turnMap.buildLocationData({ state }, 'turn', projected), projected)
  assert.equal(turnMap.update({ state }, { event: result }), state)
  dispose()
})

test('the shortest segments stay eastbound even when the longest gap lies on the route', () => {
  const { render, dispose } = harness()
  const positions = [[-150, 5], [0, 8], [110, 9], [-170, 10]]
  const view = render({ kind: sample.kind, layers: [
    { name: 'Stops', features: positions.map(([x, y], index) => point(String(index), x, y)) },
    { name: 'Route', features: [feature('Eastbound', 'LineString', positions)] },
  ] })
  const xs = view.all('path')[0].d.slice(1).split('L').map(pair => Number(pair.split(',')[0]))
  assert.ok(xs.every((x, i) => x >= 0 && x <= 480 && (!i || x > xs[i - 1])))
  assert.deepEqual(view.all('circle').map(dot => dot.cx), xs)
  dispose()
})
