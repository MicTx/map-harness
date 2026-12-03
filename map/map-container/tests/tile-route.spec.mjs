import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeVectorTile } from '../../spatial-storage/src/mvt.ts'
import {
  createTileRouteCache,
  parseTileRequestUrl,
  serveTileRequest,
} from '../src/tile-route.ts'

function tileForLonLat(lon, lat, z) {
  const scale = 2 ** z
  const x = Math.floor(((lon + 180) / 360) * scale)
  const sin = Math.sin((lat * Math.PI) / 180)
  const y = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale)
  return { x, y }
}

test('parseTileRequestUrl accepts query and .mvt path forms and rejects invalid input', () => {
  const q = parseTileRequestUrl(new URL('https://map.local/api/map/tiles?session=s1&layer=pts&z=9&x=421&y=193'))
  assert.equal(q.ok, true)
  if (q.ok) assert.deepEqual(q.value, { sessionId: 's1', layerId: 'pts', z: 9, x: 421, y: 193 })

  const p = parseTileRequestUrl(new URL('https://map.local/api/map/tiles/s1/pts/9/421/193.mvt'))
  assert.equal(p.ok, true)
  if (p.ok) assert.deepEqual(p.value, { sessionId: 's1', layerId: 'pts', z: 9, x: 421, y: 193 })

  assert.deepEqual(parseTileRequestUrl(new URL('https://map.local/api/map/tiles?session=../bad&layer=pts&z=1&x=0&y=0')), { ok: false, code: 'unknown-session' })
  assert.deepEqual(parseTileRequestUrl(new URL('https://map.local/api/map/tiles?session=s1&layer=bad/id&z=1&x=0&y=0')), { ok: false, code: 'unknown-layer' })
  assert.deepEqual(parseTileRequestUrl(new URL('https://map.local/api/map/tiles?session=s1&layer=pts&z=2&x=9&y=0')), { ok: false, code: 'invalid-tile' })
  assert.deepEqual(parseTileRequestUrl(new URL('https://map.local/api/map/tiles?session=s1&layer=pts&z=1&x=0&y=0&extra=1')), { ok: false, code: 'invalid-tile' })
})

test('serveTileRequest serves MVT v2.1 bytes, caches hits, honors If-None-Match 304, returns 204 when empty, and hydrates dataRef layers', async () => {
  const { x, y } = tileForLonLat(116.4, 39.9, 9)
  const collection = {
    type: 'FeatureCollection',
    features: [
      { id: 1, type: 'Feature', geometry: { type: 'Point', coordinates: [116.4, 39.9] }, properties: { title: 'Center' } },
    ],
  }
  const externalJson = new TextEncoder().encode(JSON.stringify(collection))
  let catalogReads = 0

  const layers = {
    inlineLayer: { id: 'inlineLayer', displayDigest: 'dig-inline', data: collection },
    externalLayer: {
      id: 'externalLayer',
      displayDigest: 'dig-ext',
      dataRef: { ref: 'res-large@v1', digest: 'dig-ext' },
      resourceRef: 'res-large@v1',
    },
  }

  const host = {
    async readLayer(sessionId, layerId) {
      if (sessionId !== 'sess-1') return null
      return layers[layerId] ?? null
    },
    catalog: {
      deploymentDomain: () => 'local',
      forSession(sessionId) {
        return {
          async readResourceBytes(ref) {
            if (sessionId !== 'sess-1' || ref !== 'res-large@v1') {
              throw Object.assign(new Error('denied'), { code: 'GOVERNANCE_DENIED' })
            }
            catalogReads += 1
            return {
              bytes: externalJson,
              resource: { mediaType: 'application/geo+json', nativeCrs: 'EPSG:4326' },
            }
          },
          async readArtifactBytes() {
            throw Object.assign(new Error('missing'), { code: 'CATALOG_NOT_FOUND' })
          },
        }
      },
    },
  }

  const cache = createTileRouteCache(16, 1024 * 1024)

  const first = await serveTileRequest(
    new Request(`https://map.local/api/map/tiles/sess-1/externalLayer/9/${x}/${y}.mvt`),
    host,
    cache,
  )
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-type'), 'application/vnd.mapbox-vector-tile')
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(first.headers.get('x-map-tile-features'), '1')
  const etag = first.headers.get('etag')
  assert.ok(etag)
  const decoded = decodeVectorTile(new Uint8Array(await first.arrayBuffer()))
  assert.equal(decoded.layers[0]?.name, 'externalLayer')
  assert.equal(decoded.layers[0]?.features[0]?.properties.title, 'Center')
  assert.equal(catalogReads, 1)

  const notModified = await serveTileRequest(
    new Request(`https://map.local/api/map/tiles?session=sess-1&layer=externalLayer&z=9&x=${x}&y=${y}`, {
      headers: { 'if-none-match': etag },
    }),
    host,
    cache,
  )
  assert.equal(notModified.status, 304)
  assert.equal(catalogReads, 1)
  assert.equal(cache.stats().hits, 1)

  const empty = await serveTileRequest(
    new Request('https://map.local/api/map/tiles/sess-1/inlineLayer/9/0/0.mvt'),
    host,
    cache,
  )
  assert.equal(empty.status, 204)
  assert.equal(empty.headers.get('x-map-tile-features'), '0')

  const cross = await serveTileRequest(
    new Request(`https://map.local/api/map/tiles/sess-other/inlineLayer/9/${x}/${y}.mvt`),
    host,
    cache,
  )
  assert.equal(cross.status, 404)
})

test('tile route admits Unicode/spaced layer IDs, refuses malformed GeoJSON with 400, and memoizes inline digests', async t => {
  const { x, y } = tileForLonLat(116.4, 39.9, 9)
  const validCollection = {
    type: 'FeatureCollection',
    features: [
      { id: 1, type: 'Feature', geometry: { type: 'Point', coordinates: [116.4, 39.9] }, properties: { title: 'Road' } },
    ],
  }
  const malformedCollection = {
    type: 'FeatureCollection',
    features: [null],
  }
  for (const id of ['道路', 'layer 1', 'hospitals (imported)']) {
    const parsedQuery = parseTileRequestUrl(new URL(`https://map.local/api/map/tiles?session=s1&layer=${encodeURIComponent(id)}&z=9&x=${x}&y=${y}`))
    assert.equal(parsedQuery.ok, true)
    const parsedPath = parseTileRequestUrl(new URL(`https://map.local/api/map/tiles/s1/${encodeURIComponent(id)}/9/${x}/${y}.mvt`))
    assert.equal(parsedPath.ok, true)
    if (parsedPath.ok) assert.equal(parsedPath.value.layerId, id)
  }
  for (const badId of ['bad/id', '..', 'bad\nid', '   ']) {
    assert.deepEqual(
      parseTileRequestUrl(new URL(`https://map.local/api/map/tiles?session=s1&layer=${encodeURIComponent(badId)}&z=1&x=0&y=0`)),
      { ok: false, code: 'unknown-layer' },
    )
  }

  const layers = {
    '道路': { id: '道路', data: validCollection },
    'layer 1': { id: 'layer 1', data: validCollection },
    'hospitals (imported)': { id: 'hospitals (imported)', data: validCollection },
    'broken-layer': { id: 'broken-layer', data: malformedCollection },
  }
  const host = {
    async readLayer(sessionId, layerId) {
      if (sessionId !== 's1') return null
      return layers[layerId] ?? null
    },
  }
  const cache = createTileRouteCache(16, 1024 * 1024)

  const unicodeRes = await serveTileRequest(
    new Request(`https://map.local/api/map/tiles/s1/${encodeURIComponent('道路')}/9/${x}/${y}.mvt`),
    host,
    cache,
  )
  assert.equal(unicodeRes.status, 200)

  const spacedRes = await serveTileRequest(
    new Request(`https://map.local/api/map/tiles?session=s1&layer=${encodeURIComponent('hospitals (imported)')}&z=9&x=${x}&y=${y}`),
    host,
    cache,
  )
  assert.equal(spacedRes.status, 200)

  const badGeoJson = await serveTileRequest(
    new Request(`https://map.local/api/map/tiles/s1/broken-layer/9/${x}/${y}.mvt`),
    host,
    cache,
  )
  assert.equal(badGeoJson.status, 400)
  assert.deepEqual(await badGeoJson.json(), { ok: false, code: 'invalid-tile' })

  const memoLayer = { id: 'memo-layer', data: { type: 'FeatureCollection', features: [{ id: 1, type: 'Feature', geometry: { type: 'Point', coordinates: [116.4, 39.9] }, properties: {} }] } }
  const memoHost = {
    async readLayer() { return memoLayer },
  }
  const stringifyMock = t.mock.method(JSON, 'stringify')
  const memoCache = createTileRouteCache(16, 1024 * 1024)
  await serveTileRequest(new Request(`https://map.local/api/map/tiles/s1/memo-layer/9/${x}/${y}.mvt`), memoHost, memoCache)
  await serveTileRequest(new Request(`https://map.local/api/map/tiles/s1/memo-layer/9/${x}/${y}.mvt`), memoHost, memoCache)
  await serveTileRequest(new Request(`https://map.local/api/map/tiles/s1/memo-layer/9/${x + 1}/${y}.mvt`), memoHost, memoCache)
  assert.equal(stringifyMock.mock.callCount(), 1, 'repeated tile fetches on same inline layer.data must hit WeakMap digest cache')
})
