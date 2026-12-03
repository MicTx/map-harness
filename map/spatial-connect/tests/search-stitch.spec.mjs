/**
 * Loopback contract tests for vendor-agnostic auto-pagination, adaptive 2x2
 * quadtree spatial tiling, cross-page/cross-tile deduplication, per-request
 * keyring rotation/health reporting, fail-closed vs opt-in allow_partial,
 * region ceiling reporting, and cancellation.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { LBS_KEYRING_SERVICE } from '../../lbs-keyring/src/contract.ts'
import * as connectPlugin from '../src/plugin.ts'
import {
  SearchError,
  createSpatialSearch,
  poiFeatureIdentity,
  resolveSearchConfig,
  resolveSearchRequest,
  splitBboxQuad,
  stitchPagedSpatial,
} from '../src/index.ts'

async function fixture(t, handler, overrides = {}) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const service = createSpatialSearch(
    resolveSearchConfig(
      { apiKeyEnv: 'FIXTURE_STITCH_KEY', baseUrl, timeoutMs: 2000, retryDelayMs: 0, ...overrides },
      { FIXTURE_STITCH_KEY: 'fixture-secret-key' },
    ),
  )
  t.after(async () => {
    await service.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  return { service, baseUrl }
}

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}

function parsePostStr(request) {
  const url = new URL(request.url, 'http://fixture')
  return { url, args: JSON.parse(url.searchParams.get('postStr') ?? '{}') }
}

function inBbox(poi, bbox) {
  return poi.lon >= bbox[0] && poi.lon <= bbox[2] && poi.lat >= bbox[1] && poi.lat <= bbox[3]
}

test('resolveSearchRequest defaults search without offset to full stitch and rejects conflicting options', () => {
  const stitched = resolveSearchRequest({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9] })
  assert.equal(stitched.stitch, true)
  assert.equal(stitched.limit, 20)
  assert.equal(stitched.offset, 0)
  assert.equal(stitched.allow_partial, false)

  const singleByOffset = resolveSearchRequest({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], offset: 0 })
  assert.equal(singleByOffset.stitch, false)
  assert.equal(singleByOffset.limit, 10)

  const singleExplicit = resolveSearchRequest({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], limit: 5, stitch: false })
  assert.equal(singleExplicit.stitch, false)
  assert.equal(singleExplicit.limit, 5)

  assert.throws(() => resolveSearchRequest({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], offset: 10, stitch: true }), /SEARCH_INVALID_INPUT/)
  assert.throws(() => resolveSearchRequest({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], stitch: false, allow_partial: true }), /SEARCH_INVALID_INPUT/)
  assert.throws(() => resolveSearchRequest({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], offset: 0, allow_partial: true }), /SEARCH_INVALID_INPUT/)
})

test('auto-pagination stitches all pages without artificial count caps and deduplicates cross-page POIs', async t => {
  // 45 unique POIs + 2 cross-page duplicates (one by hotPointID, one by coord+name)
  const dataset = Array.from({ length: 45 }, (_, index) => ({
    hotPointID: `hp-${String(index + 1)}`,
    name: `乌鲁木齐广场-${String(index + 1)}`,
    address: `示例街道 ${String(index + 1)} 号`,
    lonlat: `${(87.55 + index * 0.001).toFixed(6)},${(43.80 + index * 0.0005).toFixed(6)}`,
  }))
  // Inject a cross-page duplicate (index 14 on page 1 repeated at index 15 on page 2 with slight jitter)
  // plus an intra-page duplicate without hotPointID matching coord + name + address.
  const noIdPoi = { name: '无编号广场', address: '人民路 1 号', lonlat: '87.610000,43.820000' }
  const vendorRows = [
    ...dataset.slice(0, 15),
    { ...dataset[14], lonlat: '87.564001,43.807001' }, // cross-page duplicate of item #15 by hotPointID
    noIdPoi,
    { name: '无编号广场', address: '人民路 1 号', lonlat: '87.6100004,43.8200004' }, // intra-page duplicate by rounded coord
    ...dataset.slice(15),
  ]

  let requests = 0
  const { service } = await fixture(t, (request, response) => {
    requests += 1
    const { args } = parsePostStr(request)
    const slice = vendorRows.slice(args.start, args.start + args.count)
    json(response, { status: { infocode: 1000 }, count: String(vendorRows.length), pois: slice })
  }, { splitThreshold: 100 })

  const result = await service.search({ kind: 'search', query: '乌鲁木齐广场', bbox: [87.5, 43.7, 87.7, 43.9], limit: 15 })
  assert.equal(result.data.features.length, 46, 'all 45 unique IDed POIs + 1 unique un-IDed POI stitched')
  assert.equal(result.hasMore, false)
  assert.equal(result.nextOffset, null)
  assert.equal(result.stitch.coverage, 'complete')
  assert.equal(result.stitch.pagesFetched, 4)
  assert.equal(result.stitch.tilesFetched, 1)
  assert.equal(result.stitch.deduplicatedCount, 2)
  assert.equal(result.stitch.truncated, false)
  assert.deepEqual(result.stitch.failedTiles, [])
  assert.equal(requests, 4)
  assert.equal(result.data.features[0].properties.poi_id, 'hp-1')
})

test('adaptive 2x2 quadtree subdivides dense bbox cells, skips sparse quadrants, and deduplicates boundary POIs', async t => {
  // Place 12 POIs in SW quadrant, 0 in SE/NW, 2 in NE, plus 1 POI right on the center boundary (shared by all 4 quadrants)
  const pois = [
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `sw-${String(i)}`,
      name: `西南广场-${String(i)}`,
      address: `西南路 ${String(i)} 号`,
      lon: 87.51 + i * 0.005,
      lat: 43.71 + i * 0.005,
    })),
    { id: 'ne-1', name: '东北广场-1', address: '东北路 1 号', lon: 87.66, lat: 43.86 },
    { id: 'ne-2', name: '东北广场-2', address: '东北路 2 号', lon: 87.67, lat: 43.87 },
    { id: 'center', name: '中心边界广场', address: '中轴路 0 号', lon: 87.6, lat: 43.8 },
  ]

  const queriedBboxes = []
  const { service } = await fixture(t, (request, response) => {
    const { args } = parsePostStr(request)
    const bbox = args.mapBound.split(',').map(Number)
    queriedBboxes.push(bbox)
    const matched = pois.filter(poi => inBbox(poi, bbox))
    const slice = matched.slice(args.start, args.start + args.count).map(poi => ({
      hotPointID: poi.id,
      name: poi.name,
      address: poi.address,
      lonlat: `${String(poi.lon)},${String(poi.lat)}`,
    }))
    json(response, { status: { infocode: 1000 }, count: String(matched.length), pois: slice })
  }, { splitThreshold: 6, minCellSpanDeg: 0.01, maxTileDepth: 4 })

  const result = await service.search({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], limit: 4 })
  assert.equal(result.data.features.length, 15, 'all 15 unique POIs recovered across quadtree tiles')
  assert.equal(result.stitch.coverage, 'complete')
  assert.equal(result.stitch.truncated, false)
  assert.ok(result.stitch.tilesFetched >= 7, 'root split into 4 and dense SW split again')
  assert.ok(result.stitch.deduplicatedCount >= 3, 'center boundary POI deduplicated across adjacent quadrants')
  assert.equal(splitBboxQuad([0, 0, 2, 2]).length, 4)
})

test('quadtree stops cleanly at maxTileDepth / minCellSpanDeg and region stall reports honest truncation', async t => {
  // Stacked POIs at identical coordinates cannot be separated by subdivision; provider stalls after offset 2.
  const { service } = await fixture(t, (request, response) => {
    const { args } = parsePostStr(request)
    if (args.start === 0) {
      return json(response, {
        status: { infocode: 1000 },
        count: '10',
        pois: [
          { hotPointID: 's1', name: '重叠点1', lonlat: '87.6,43.8' },
          { hotPointID: 's2', name: '重叠点2', lonlat: '87.6,43.8' },
        ],
      })
    }
    json(response, { status: { infocode: 1000 }, count: '10', pois: [] })
  }, { splitThreshold: 5, maxTileDepth: 1, minCellSpanDeg: 0.05 })

  const bboxResult = await service.search({ kind: 'search', query: '重叠', bbox: [87.55, 43.75, 87.65, 43.85], limit: 2 })
  assert.equal(bboxResult.stitch.truncated, true)
  assert.equal(bboxResult.stitch.coverage, 'partial')
  assert.equal(bboxResult.data.features.length, 2)
  assert.ok(bboxResult.limitations.some(line => line.includes('minimum subdivision size')))

  const regionResult = await service.search({ kind: 'search', query: '重叠', region: '650100', limit: 2 })
  assert.equal(regionResult.stitch.truncated, true)
  assert.equal(regionResult.stitch.coverage, 'partial')
  assert.ok(regionResult.limitations.some(line => line.includes('Region pagination stopped')))
})

test('plugin wires per-request lbsKeyring selection, health reporting, and failover on rate limit', async t => {
  const reports = []
  let activeSlot = 0
  const slots = [
    { id: 'tianditu-0', ref: 'TIANDITU_API_KEY', value: 'key-alpha' },
    { id: 'tianditu-1', ref: 'TIANDITU_API_KEY_2', value: 'key-beta' },
  ]
  const cooled = new Set()
  const keyring = {
    async select(vendorId) {
      assert.equal(vendorId, 'tianditu')
      for (let i = 0; i < slots.length; i += 1) {
        const candidate = slots[(activeSlot + i) % slots.length]
        if (!cooled.has(candidate.id)) {
          activeSlot = (activeSlot + i + 1) % slots.length
          return { slot: { id: candidate.id, ref: candidate.ref }, value: candidate.value }
        }
      }
      return undefined
    },
    async report(entry) {
      reports.push(entry)
      if (entry.outcome === 'rate-limited' || entry.outcome === 'permission-denied') cooled.add(entry.slotId)
    },
  }

  const server = createServer((request, response) => {
    const { url, args } = parsePostStr(request)
    const tk = url.searchParams.get('tk')
    if (tk === 'key-alpha') return json(response, { status: { infocode: 429 } }, 429)
    const rows = [
      { hotPointID: 'k1', name: '广场A', lonlat: '87.60,43.80' },
      { hotPointID: 'k2', name: '广场B', lonlat: '87.61,43.81' },
      { hotPointID: 'k3', name: '广场C', lonlat: '87.62,43.82' },
    ]
    json(response, { status: { infocode: 1000 }, count: String(rows.length), pois: rows.slice(args.start, args.start + args.count) })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  ctx.effect(() => ctx.reflect.provide(LBS_KEYRING_SERVICE, keyring))
  await ctx.plugin(connectPlugin, {
    tianditu: {
      apiKeyEnv: 'TIANDITU_API_KEY',
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      timeoutMs: 2000,
      maxRetries: 2,
      retryDelayMs: 0,
    },
  })

  const service = ctx.get('spatialSearch')
  const result = await service.search({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], limit: 2 })
  assert.equal(result.data.features.length, 3)
  assert.equal(result.stitch.coverage, 'complete')
  assert.ok(reports.some(entry => entry.slotId === 'tianditu-0' && entry.outcome === 'rate-limited'))
  assert.ok(reports.some(entry => entry.slotId === 'tianditu-1' && entry.outcome === 'success'))
  assert.equal(JSON.stringify(result).includes('key-alpha'), false)
  assert.equal(JSON.stringify(result).includes('key-beta'), false)
})

test('exhausted tile failures fail closed by default and return failed_tiles with allow_partial: true', async t => {
  const { service } = await fixture(t, (request, response) => {
    const { args } = parsePostStr(request)
    const bbox = args.mapBound.split(',').map(Number)
    // Root probe triggers 2x2 split; SE quadrant persistently returns 429
    if (bbox[0] === 87.5 && bbox[2] === 87.7) {
      return json(response, {
        status: { infocode: 1000 },
        count: '10',
        pois: [{ hotPointID: 'r1', name: '根探测', lonlat: '87.52,43.72' }],
      })
    }
    if (bbox[0] >= 87.6 && bbox[1] < 43.8) {
      return json(response, { status: { infocode: 429 } }, 429)
    }
    json(response, {
      status: { infocode: 1000 },
      count: '1',
      pois: [{ hotPointID: `ok-${bbox[0]}-${bbox[1]}`, name: `分幅-${bbox[0]}`, lonlat: `${bbox[0] + 0.01},${bbox[1] + 0.01}` }],
    })
  }, { splitThreshold: 4, maxRetries: 1, retryDelayMs: 0 })

  await assert.rejects(
    service.search({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], limit: 4 }),
    /SEARCH_RATE_LIMITED/,
    'default allow_partial=false refuses incomplete registration',
  )

  const partial = await service.search({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], limit: 4, allow_partial: true })
  assert.equal(partial.stitch.coverage, 'partial')
  assert.equal(partial.data.features.length, 3, 'three healthy quadrants preserved')
  assert.equal(partial.stitch.failedTiles.length, 1)
  assert.equal(partial.stitch.failedTiles[0].code, 'SEARCH_RATE_LIMITED')
  assert.deepEqual(partial.stitch.failedTiles[0].bbox, [87.6, 43.7, 87.7, 43.8])
  assert.ok(partial.limitations.some(line => line.includes('allow_partial=true')))
})

test('cancellation mid-stitch aborts immediately even when allow_partial is true', async t => {
  const controller = new AbortController()
  let calls = 0
  const { service } = await fixture(t, (request, response) => {
    calls += 1
    const { args } = parsePostStr(request)
    if (calls === 1) {
      controller.abort()
      return json(response, { status: { infocode: 1000 }, count: '10', pois: [{ hotPointID: 'c1', name: '点1', lonlat: '87.6,43.8' }] })
    }
    json(response, { status: { infocode: 1000 }, count: '10', pois: [{ hotPointID: `c-${args.start}`, name: '点', lonlat: '87.6,43.8' }] })
  }, { splitThreshold: 100, maxRetries: 2, retryDelayMs: 50 })

  await assert.rejects(
    service.search({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], limit: 1, allow_partial: true }, controller.signal),
    /SEARCH_CANCELLED/,
  )
  assert.equal(calls, 1)
})

test('poiFeatureIdentity handles vendor IDs, rounded point fallback, and non-point geometry deterministically', () => {
  const a = { geometry: { type: 'Point', coordinates: [87.6000001, 43.8000002] }, properties: { provider: 'tianditu', poi_id: 'P-1', name: '广场' } }
  const b = { geometry: { type: 'Point', coordinates: [87.60005, 43.80005] }, properties: { provider: 'tianditu', poi_id: 'P-1', name: '广场(东)' } }
  assert.equal(poiFeatureIdentity(a), poiFeatureIdentity(b))

  const poly1 = { geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { b: 2, a: 1 } }
  const poly2 = { geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { a: 1, b: 2 } }
  assert.equal(poiFeatureIdentity(poly1), poiFeatureIdentity(poly2))
})

test('stitchPagedSpatial pure engine works independently of any vendor adapter', async () => {
  const result = await stitchPagedSpatial({
    pageSize: 2,
    splitThreshold: 10,
    minCellSpanDeg: 0.01,
    maxTileDepth: 2,
    maxOffset: 100,
    maxRetries: 0,
    retryDelayMs: 0,
    allowPartial: false,
    identityOf: item => item.id,
    fetchPage: async ({ offset, limit }) => {
      const all = [{ id: '1' }, { id: '2' }, { id: '3' }]
      const slice = all.slice(offset, offset + limit)
      const next = offset + slice.length
      return { items: slice, consumed: slice.length, total: all.length, hasMore: next < all.length, nextOffset: next < all.length ? next : null }
    },
  })
  assert.deepEqual(result.items, [{ id: '1' }, { id: '2' }, { id: '3' }])
  assert.equal(result.stats.coverage, 'complete')
  assert.equal(result.stats.pagesFetched, 2)
})

test('close waits for pending resolveSpec() to settle and rejects with SEARCH_DISPOSED without HTTP requests', async t => {
  let httpHits = 0
  const server = createServer((_request, response) => {
    httpHits += 1
    json(response, { status: { infocode: 1000 }, count: '0', pois: [] })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })

  let releaseSpec
  let specStarted
  const specStartedPromise = new Promise(resolve => { specStarted = resolve })
  const service = createSpatialSearch(async () => {
    specStarted()
    await new Promise(resolve => { releaseSpec = resolve })
    return resolveSearchConfig({ apiKeyEnv: 'K', baseUrl, timeoutMs: 2000, retryDelayMs: 0 }, { K: 'secret-k' })
  })

  const searchPromise = service.search({ kind: 'geocode', query: '天安门' })
  await specStartedPromise

  let closeResolved = false
  const closePromise = service.close().then(() => { closeResolved = true })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(closeResolved, false, 'close() must wait while resolveSpec() is pending')

  releaseSpec()
  await assert.rejects(searchPromise, /SEARCH_DISPOSED/)
  await closePromise
  assert.equal(closeResolved, true)
  assert.equal(httpHits, 0, 'zero HTTP requests sent after close()')
})

test('non-primitive vendor status.infocode rejects cleanly as SEARCH_UNAVAILABLE', async t => {
  const { service } = await fixture(t, (_request, response) => {
    json(response, { status: { infocode: { unexpected: true } }, count: '0', pois: [] })
  })
  await assert.rejects(
    service.search({ kind: 'search', query: '广场', bbox: [87.5, 43.7, 87.7, 43.9], limit: 1, stitch: false }),
    error => error instanceof SearchError && error instanceof HarnessError && error.name === 'SearchError' && error.code === 'SEARCH_UNAVAILABLE',
  )
})
