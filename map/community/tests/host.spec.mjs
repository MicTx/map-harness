/** Run the community bundle without network access or operator credentials. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, inject, name } from '../plugin/host/index.js'

const definitions = []
apply({ tools: { register: tool => definitions.push(tool) } })
const [view, search] = definitions
const run = (tool, args, signal = new AbortController().signal) => tool.execute(args, { signal })
const feature = (type, coordinates, title = 'Sample') => ({
  type: 'Feature', geometry: { type, coordinates }, properties: { name: title },
})
const layer = (...features) => ({ name: 'Layer', features })
const show = (...features) => run(view, { layers: [layer(...features)] })
const location = feature('Point', [20, 30])
const localPoint = { name: 'Central Park', coordinates: [-73.96, 40.78] }
const online = { query: '公园', provider: 'tianditu' }
const env = 'DSH_PLUGIN_MAP_TIANDITU_KEY'
const mockKey = 'mock-key-' + process.pid
const page = { count: '1', status: { infocode: 1000 }, pois: [{ name: '公园', lonlat: '116.1,40.1' }] }

function credentials(t, key = mockKey) {
  const previous = process.env[env]
  if (key === null) delete process.env[env]
  else process.env[env] = key
  t.after(() => {
    if (previous === undefined) delete process.env[env]
    else process.env[env] = previous
  })
}

test('DSH registers scoped tools and replayable map metadata', async () => {
  assert.equal(name, 'dsh-plugin-map')
  assert.deepEqual(inject, ['tools'])
  assert.deepEqual(definitions.map(tool => tool.name), ['map_view', 'map_search'])
  const args = { layers: [layer(location)] }
  const result = await run(view, args)
  assert.deepEqual(result.layers, args.layers)
  assert.deepEqual(view.output.presentationMeta(args, result), { kind: 'dsh-plugin-map/v1', source: 'local', layers: args.layers })
  assert.deepEqual(JSON.parse(view.output.render(args, result)[0].text), result)
})

test('the shortest line crossing the dateline is about 222 km, with no cross-layer totals', async () => {
  const line = feature('LineString', [[179, 0], [-179, 0]])
  const other = { name: 'Other', features: [location] }
  const { layers } = await run(view, { layers: [layer(line), other] })
  assert.ok(Math.abs(layers[0].lengthKm - 222.39016) < 1e-5)
  assert.deepEqual(layers[1], other)
})

test('area subtracts interior holes regardless of winding and line lengths aggregate', async () => {
  const exterior = [[179, 0], [-179, 0], [-179, 2], [179, 2], [179, 0]]
  const hole = [[179.5, 0.5], [-179.5, 0.5], [-179.5, 1.5], [179.5, 1.5], [179.5, 0.5]]
  const line = feature('LineString', [[0, 0], [1, 0]])
  const shape = feature('Polygon', [exterior, hole])
  const { layers: [measured] } = await show(shape, line, line)
  assert.ok(measured.areaKm2 > 37080 && measured.areaKm2 < 37090)
  assert.ok(Math.abs(measured.lengthKm - 222.39016) < 1e-5)
  const reverse = await show(feature('Polygon', [exterior, hole.toReversed()]))
  assert.equal(measured.areaKm2, reverse.layers[0].areaKm2)
})

test('invalid display inputs fail before returning partial results', async () => {
  for (const bad of [
    null, {}, { layers: [] }, { layers: [layer()] }, { layers: [layer(location), layer(location)] },
    { layers: Array.from({ length: 9 }, (_, i) => ({ name: String(i), features: [location] })) },
    { layers: [layer(...Array(201).fill(location))] },
    { layers: [layer(feature('LineString', Array(2000).fill([0, 1])), location)] },
  ]) await assert.rejects(run(view, bad), /INVALID_ARGS/)
  for (const bad of [
    feature('Point', [NaN, 1]), feature('Point', [1, 2, 3]), feature('Point', [0, 91]),
    feature('Point', ['1', 0]), feature('LineString', [[1, 2]]), feature('MultiPoint', [[1, 2]]),
    feature('Polygon', [[[0, 0], [2, 0], [2, 1], [0, 2]]]), feature('Polygon', [Array(4).fill([0, 0])]),
    feature('Point', [0, 0], 'a\u202eb'), { ...location, properties: { name: 'Test', extra: true } },
  ]) await assert.rejects(show(location, bad), /INVALID_ARGS/)
})

test('offline search is case insensitive, has an empty state and never attempts an online fallback', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('offline') })
  const points = [localPoint, { name: 'Market', coordinates: [2, 1] }]
  const found = await run(search, { points, query: ' PARK ' })
  assert.equal(found.layers[0].features.length, 1)
  assert.deepEqual(found.layers[0].features[0], feature('Point', localPoint.coordinates, localPoint.name))
  assert.deepEqual(await run(search, { query: '駅', points }), { source: 'local', layers: [] })
  for (const bad of [
    { query: 'Park' }, { query: ' ', points }, { query: '超'.repeat(129), points },
    { ...online, points }, { ...online, key: 'unexpected' }, { ...online, provider: 'auto' },
    { query: 'Test', points: [{ ...localPoint, coordinates: [-181, 0] }] },
  ]) await assert.rejects(run(search, bad), /INVALID_ARGS/)
  assert.equal(network.mock.callCount(), 0)
})

test('online mode requires a dedicated host key before any request', async t => {
  credentials(t, null)
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('offline') })
  await assert.rejects(run(search, online), /SEARCH_NOT_CONFIGURED/)
  assert.equal(network.mock.callCount(), 0)
})

test('online mode uses only the fixed HTTPS endpoint, forbids redirects and publishes only named points', async t => {
  credentials(t)
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json({
    ...page, pois: [{ ...page.pois[0], address: mockKey, url: mockKey }],
  }))
  const result = await run(search, online)
  const [url, options] = network.mock.calls[0].arguments
  assert.equal(url.origin + url.pathname, 'https://api.tianditu.gov.cn/v2/search')
  assert.equal(url.searchParams.get('tk'), mockKey)
  assert.equal(JSON.parse(url.searchParams.get('postStr')).keyWord, online.query)
  assert.equal(options.redirect, 'error')
  assert.ok(options.signal instanceof AbortSignal)
  assert.deepEqual(result.layers[0].features, [feature('Point', [116.1, 40.1], '公园')])
  assert.ok(!JSON.stringify([result, search.output.presentationMeta(online, result), search.output.render(online, result)]).includes(mockKey))
})

test('transport failures and malicious response fields never expose the user credential', async t => {
  credentials(t)
  const cases = [
    () => { throw new Error(mockKey) },
    () => new Response(mockKey, { status: 403 }),
    () => Response.json({ ...page, status: 403, message: mockKey }),
    () => Response.json({ ...page, pois: [{ ...page.pois[0], name: 'echo ' + mockKey }] }),
    () => Response.json({ ...page, pois: [{ name: 'X', lonlat: mockKey }] }),
    () => Response.json({ ...page, count: '11', pois: Array(11).fill(page.pois[0]) }),
    () => new Response('x'.repeat(262145)),
    () => new Response('{}', { headers: { 'content-length': '262145' } }),
  ]
  const network = t.mock.method(globalThis, 'fetch')
  for (const create of cases) {
    network.mock.mockImplementation(create)
    await assert.rejects(run(search, online), error =>
      error.message.startsWith('SEARCH_UNAVAILABLE') && !error.stack.includes(mockKey) && !error.cause)
  }
})

test('pre-cancelled calls stay offline and abort propagates in flight', async t => {
  credentials(t)
  const controller = new AbortController()
  const network = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    controller.abort()
    signal.throwIfAborted()
  })
  await assert.rejects(run(search, online, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(network.mock.callCount(), 0)
  await assert.rejects(run(search, online, controller.signal), { name: 'AbortError' })
  assert.equal(network.mock.callCount(), 1)
})
