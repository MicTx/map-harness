/** Keyless Baidu fixture lane: wire shape, pagination, route pricing, and loud shrinks. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wgs84ToGcj02 } from '../src/gcj02.ts'
import {
  AccessibilityError,
  BAIDU_CAPABILITY_DECLARATION,
  BAIDU_NETWORK_ID,
  CONTROLLED_NETWORK_ID,
  classifyBaiduFailure,
  collectPois,
  createBaiduNetworkProvider,
  createControlledNetworkProvider,
  parseBaiduRoute,
} from '../src/index.ts'
import {
  assertCancellationContract,
  assertIdentityContract,
  assertPaginationContract,
  assertPartialReadNeverComplete,
  assertRouteModePricing,
  assertServiceAreaBudgetContract,
  assertUnpricedModeContract,
  assertUnreachableLoud,
} from './provider-contract.shared.mjs'

const KEY = 'baidu-fixture-secret'
const BBOX = [116.3, 39.9, 116.36, 39.94]
const A = [116.305, 39.905]
const B = [116.355, 39.935]

function distanceKm(a, b) {
  const mid = ((a[1] + b[1]) / 2) * Math.PI / 180
  const x = (b[0] - a[0]) * Math.PI / 180 * Math.cos(mid)
  const y = (b[1] - a[1]) * Math.PI / 180
  return Math.sqrt(x * x + y * y) * 6371
}

function fixtureTransport(options = {}) {
  const state = { calls: [] }
  const transport = async (url, init) => {
    const parsed = new URL(url)
    const path = parsed.pathname
    state.calls.push({ path, url: parsed, key: parsed.searchParams.get('ak') })
    init?.signal?.throwIfAborted()
    if (options.httpStatus !== undefined) return { ok: false, status: options.httpStatus, text: async () => '' }
    if (parsed.searchParams.get('ak') !== (options.validKey ?? KEY)) return { ok: true, status: 200, text: async () => JSON.stringify({ status: 5, message: 'AK invalid' }) }
    if (options.rate === true || (options.rateOnCall !== undefined && state.calls.length === options.rateOnCall)) return { ok: true, status: 200, text: async () => JSON.stringify({ status: 4, message: 'quota exceeded' }) }
    if (path === '/place/v2/search') {
      const bounds = parsed.searchParams.get('bounds').split(',').map(Number)
      const empty = bounds[1] > 119
      const total = empty ? 0 : (options.poiTotal ?? 13)
      const page = Number(parsed.searchParams.get('page_num'))
      const size = Number(parsed.searchParams.get('page_size'))
      const results = page * size >= total ? [] : Array.from({ length: Math.min(size, total - page * size) }, (_, index) => {
        const id = page * size + index
        const [lng, lat] = wgs84ToGcj02([116.31 + id / 10000, 39.91 + id / 10000])
        return { uid: `poi-${id}`, location: { lng, lat } }
      })
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 0, total, results }) }
    }
    const origin = parsed.searchParams.get('origin').split(',').map(Number).reverse()
    const destination = parsed.searchParams.get('destination').split(',').map(Number).reverse()
    if (options.unreachable?.(origin, destination)) return { ok: true, status: 200, text: async () => JSON.stringify({ status: 0, message: 'no route found', result: { routes: [] } }) }
    const km = distanceKm(origin, destination)
    const driving = path.endsWith('/driving')
    const seconds = km / (driving ? 30 : 5) * 3600 + 60
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: 0, result: { routes: [{ distance: Math.round(km * 1000), duration: Math.round(seconds), steps: [{ path: [origin, destination].map(point => wgs84ToGcj02(point).join(',')).join(';') }] }] } }) }
  }
  return { transport, state }
}

function fixtureProvider(overrides = {}) {
  const handle = fixtureTransport(overrides.fixture ?? {})
  return { provider: createBaiduNetworkProvider({ apiKey: overrides.apiKey ?? KEY, apiKeyEnv: 'BAIDU_API_KEY', bbox: overrides.bbox ?? BBOX, spacingDeg: overrides.spacingDeg ?? 0.02, fetchImpl: handle.transport }), state: handle.state }
}

test('identity, declaration, and shared contracts hold for Baidu and controlled providers', async () => {
  const { provider } = fixtureProvider()
  await assertIdentityContract(provider, () => fixtureProvider().provider, { networkId: BAIDU_NETWORK_ID, refPattern: /^baidu-road-network-[0-9a-f]{16}@2$/ })
  await assertIdentityContract(createControlledNetworkProvider({ bbox: BBOX }), () => createControlledNetworkProvider({ bbox: BBOX }), { networkId: CONTROLLED_NETWORK_ID, refPattern: /^controlled-lattice-[0-9a-f]{16}@1$/ })
  assert.deepEqual(BAIDU_CAPABILITY_DECLARATION.mappable.map(face => face.face), ['route walk/drive', 'serviceArea', 'readPois', 'cancellation'])
  await assertRouteModePricing(provider, A, B)
  await assertRouteModePricing(createControlledNetworkProvider({ bbox: BBOX, spacingDeg: 0.02 }), A, B)
  await assertServiceAreaBudgetContract(provider, A, 20, 100)
  await assertUnpricedModeContract(provider, 'bike', A)
})

test('fixture wire shape carries ak, lat/lng coordinates, and Place v2 pagination', async () => {
  const { provider, state } = fixtureProvider()
  const route = await provider.route(A, B, { mode: 'drive', slice: 'midday' })
  assert.equal(state.calls[0].path, '/directionlite/v1/driving')
  assert.equal(state.calls[0].key, KEY)
  assert.equal(state.calls[0].url.searchParams.get('origin'), `${A[1]},${A[0]}`)
  assert.ok(route.distanceKm > 0 && route.minutes > 0)
  await assertPaginationContract(provider, BBOX, [120, 20, 120.01, 20.01], 7)
})

test('partial, cancellation, unreachable, and unsupported faces fail loudly', async () => {
  await assertPartialReadNeverComplete(() => fixtureProvider({ fixture: { rateOnCall: 2, poiTotal: 13 } }).provider, BBOX, 7)
  await assertCancellationContract(() => fixtureProvider().provider.route(A, B, { mode: 'walk', slice: 'midday', signal: AbortSignal.abort() }))
  await assertUnreachableLoud(() => fixtureProvider({ fixture: { unreachable: () => true } }).provider.route(A, B, { mode: 'drive', slice: 'midday' }), ['ACCESS_NOT_FOUND'])
  await assert.rejects(() => fixtureProvider({ fixture: { validKey: 'different' } }).provider.route(A, B, { mode: 'walk', slice: 'midday' }), error => error instanceof AccessibilityError && error.code === 'PERMISSION_DENIED' && !error.message.includes(KEY))
  await assert.rejects(() => fixtureProvider().provider.route(A, B, { mode: 'walk', slice: 'midday', barriers: [{ from: A, to: B, kind: 'blocked' }] }), error => error instanceof AccessibilityError && error.code === 'ACCESS_INVALID_INPUT')
})

test('official application-disabled and missing-AK codes are authorization failures', () => {
  assert.equal(classifyBaiduFailure(240, 'APP 服务被禁用'), 'PERMISSION_DENIED')
  assert.equal(classifyBaiduFailure(200), 'PERMISSION_DENIED')
  assert.equal(classifyBaiduFailure(7), 'ACCESS_NOT_FOUND')
})

test('WGS84 input is declared and GCJ-02 response coordinates do not become WGS84 node ids', async () => {
  const calls = []
  const gcj = [116.41024449916938, 39.91640428150164]
  const provider = createBaiduNetworkProvider({
    apiKey: KEY, apiKeyEnv: 'BAIDU_API_KEY', bbox: [116.4, 39.9, 116.42, 39.92],
    fetchImpl: async url => {
      calls.push(new URL(url))
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 0,
        result: { routes: [{ distance: 1000, duration: 120, steps: [{ path: gcj.join(',') }] }] },
        total: 1, results: [{ uid: 'known-point', location: { lng: gcj[0], lat: gcj[1] } }],
      }) }
    },
  })
  const route = await provider.route([116.404, 39.915], [116.42, 39.92], { mode: 'drive', slice: 'midday' })
  assert.equal(calls[0].searchParams.get('coord_type'), 'wgs84')
  assert.equal(calls[0].searchParams.get('ret_coordtype'), 'gcj02')
  assert.equal(route.minutes, 2)
  assert.equal(route.distanceKm, 1)
  assert.ok(!route.nodes.includes('baidu-116410244-39916404'))
  assert.match(provider.networkRef, /@2$/)
  const page = await provider.readPois([116.4, 39.9, 116.42, 39.92], { page: 0, pageSize: 1 })
  assert.equal(calls[1].searchParams.get('coord_type'), '1')
  assert.equal(calls[1].searchParams.get('ret_coordtype'), 'gcj02ll')
  assert.ok(Math.abs(page.items[0].coordinates[0] - 116.404) < 0.00002)
  assert.ok(Math.abs(page.items[0].coordinates[1] - 39.915) < 0.00002)
})

test('a capped Place total cannot be reported as an exhaustive collection', async () => {
  for (const total of [150, 151]) {
    const { provider, state } = fixtureProvider({ fixture: { poiTotal: total } })
    const collection = await collectPois(provider, BBOX, { pageSize: 20 })
    assert.equal(collection.coverage, 'partial')
    assert.equal(collection.interruptedBy, 'RATE_LIMITED')
    assert.equal(collection.items.length, 150)
    assert.equal(state.calls.length, 8, 'the limit is enforced before an additional vendor request')
  }
  const smaller = await collectPois(fixtureProvider({ fixture: { poiTotal: 149 } }).provider, BBOX, { pageSize: 20 })
  assert.equal(smaller.coverage, 'complete')
  assert.equal(smaller.items.length, 149)
})

test('status mapping and route parser stay inside the existing vocabulary', () => {
  assert.equal(classifyBaiduFailure(3, 'permission'), 'PERMISSION_DENIED')
  assert.equal(classifyBaiduFailure(4, 'quota'), 'RATE_LIMITED')
  assert.equal(classifyBaiduFailure(2, 'bad parameter'), 'ACCESS_INVALID_INPUT')
  assert.equal(classifyBaiduFailure(0, 'no route found'), 'ACCESS_NOT_FOUND')
  const parsed = parseBaiduRoute({ result: { routes: [{ distance: 1200, duration: 180, steps: [{ path: '116.3,39.9;116.31,39.91' }] }] } })
  assert.deepEqual(parsed, { metres: 1200, seconds: 180, path: [[116.3, 39.9], [116.31, 39.91]] })
  assert.equal(parseBaiduRoute({ result: { routes: [] } }), undefined)
})

test('baidu scrubs apiKey when fetchImpl rejects with request URL or AbortError', async () => {
  const secret = 'baidu+secret/leak=777'
  const encoded = encodeURIComponent(secret)
  const transportReject = createBaiduNetworkProvider({
    apiKey: secret,
    apiKeyEnv: 'BAIDU_API_KEY',
    bbox: BBOX,
    fetchImpl: async (url) => {
      throw Object.assign(new Error(`connect ECONNREFUSED ${url}`), { cause: new Error(`cause ${url}`) })
    },
  })
  await assert.rejects(
    () => transportReject.route(A, B, { mode: 'drive', slice: 'midday' }),
    (error) => error instanceof AccessibilityError
      && error.code === 'TEMPORARILY_UNAVAILABLE'
      && !error.message.includes(secret)
      && !error.message.includes(encoded)
      && !(error.stack ?? '').includes(secret)
      && !(error.stack ?? '').includes(encoded)
      && error.cause === undefined,
  )

  const controller = new AbortController()
  const abortReject = createBaiduNetworkProvider({
    apiKey: secret,
    apiKeyEnv: 'BAIDU_API_KEY',
    bbox: BBOX,
    fetchImpl: async (url) => {
      controller.abort()
      throw Object.assign(new Error(`Aborted ${url}`), { name: 'AbortError', cause: new Error(`cause ${url}`) })
    },
  })
  await assert.rejects(
    () => abortReject.route(A, B, { mode: 'drive', slice: 'midday', signal: controller.signal }),
    (error) => error instanceof Error
      && error.name === 'AbortError'
      && !error.message.includes(secret)
      && !error.message.includes(encoded)
      && !(error.stack ?? '').includes(secret)
      && !(error.stack ?? '').includes(encoded)
      && error.cause === undefined,
  )
})
