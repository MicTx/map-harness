import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSessionDuckDb } from '../src/duckdb.ts'
import {
  assertValidTileCoords,
  decodeVectorTile,
  encodeGeoJsonToMvt,
  generateVectorTileFromDuckDb,
  tileBoundsWebMercator,
  tileBoundsWgs84,
} from '../src/mvt.ts'

test('MVT tile bounds and validation reject out-of-range coordinates', () => {
  const scale = 2 ** 9
  const tx = Math.floor(((116.4 + 180) / 360) * scale)
  const sinLat = Math.sin((39.9 * Math.PI) / 180)
  const ty = Math.floor((0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale)
  const [minLon, minLat, maxLon, maxLat] = tileBoundsWgs84(9, tx, ty)
  assert.ok(minLon < 116.4 && maxLon > 116.4)
  assert.ok(minLat < 39.9 && maxLat > 39.9)

  const [mx0, my0, mx1, my1] = tileBoundsWebMercator(0, 0, 0)
  assert.ok(mx0 < 0 && mx1 > 0 && my0 < 0 && my1 > 0)

  assert.throws(() => assertValidTileCoords(-1, 0, 0), RangeError)
  assert.throws(() => assertValidTileCoords(2, 4, 0), RangeError)
  assert.throws(() => assertValidTileCoords(2, 0, -1), RangeError)
})

test('encodeGeoJsonToMvt round-trips Point, LineString, Polygon, MultiPolygon, scalar tags, and empty tiles', () => {
  const collection = {
    type: 'FeatureCollection',
    features: [
      {
        id: 101,
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [116.4, 39.9] },
        properties: { name: 'Beijing', rank: 1, neg: -42, ratio: 0.75, active: true },
      },
      {
        id: 102,
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [[116.38, 39.88], [116.42, 39.92]] },
        properties: { name: 'Axis' },
      },
      {
        id: 103,
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [[116.39, 39.89], [116.41, 39.89], [116.41, 39.91], [116.39, 39.91], [116.39, 39.89]],
          ],
        },
        properties: { kind: 'zone' },
      },
      {
        id: 104,
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            [[[116.36, 39.86], [116.37, 39.86], [116.37, 39.87], [116.36, 39.87], [116.36, 39.86]]],
          ],
        },
        properties: { kind: 'multi' },
      },
    ],
  }
  const scale = 2 ** 9
  const tx = Math.floor(((116.4 + 180) / 360) * scale)
  const sinLat = Math.sin((39.9 * Math.PI) / 180)
  const ty = Math.floor((0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale)

  const tile = encodeGeoJsonToMvt(collection, { z: 9, x: tx, y: ty, layerName: 'study' })
  assert.equal(tile.empty, false)
  assert.equal(tile.featureCount, 4)
  assert.ok(tile.bytes.byteLength > 20)
  assert.match(tile.etag, /^"[0-9a-f]{24}"$/)

  const repeat = encodeGeoJsonToMvt(collection, { z: 9, x: tx, y: ty, layerName: 'study' })
  assert.equal(repeat.etag, tile.etag)

  const decoded = decodeVectorTile(tile.bytes)
  assert.equal(decoded.layers.length, 1)
  const layer = decoded.layers[0]
  assert.equal(layer.name, 'study')
  assert.equal(layer.version, 2)
  assert.equal(layer.extent, 4096)
  assert.equal(layer.features.length, 4)
  assert.deepEqual(layer.features[0]?.id, 101)
  assert.equal(layer.features[0]?.type, 'Point')
  assert.equal(layer.features[0]?.properties.name, 'Beijing')
  assert.equal(layer.features[0]?.properties.rank, 1)
  assert.equal(layer.features[0]?.properties.neg, -42)
  assert.equal(layer.features[0]?.properties.ratio, 0.75)
  assert.equal(layer.features[0]?.properties.active, true)
  assert.equal(layer.features[1]?.type, 'LineString')
  assert.equal(layer.features[2]?.type, 'Polygon')
  assert.equal(layer.features[3]?.type, 'Polygon')
  assert.ok(layer.features[2].coordinates[0].length >= 4)

  const emptyTile = encodeGeoJsonToMvt(collection, { z: 9, x: 0, y: 0, layerName: 'study' })
  assert.equal(emptyTile.empty, true)
  assert.equal(emptyTile.featureCount, 0)
  assert.equal(emptyTile.bytes.byteLength, 0)
})

test('generateVectorTileFromDuckDb serves MVT tiles from DuckDB rows and meets 10k-point encode budget', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spatial-storage-mvt-'))
  try {
    const db = await openSessionDuckDb(root, 'session-mvt')
    await db.run(`
      CREATE TABLE mvt_points (
        feature_index INTEGER,
        minx DOUBLE,
        miny DOUBLE,
        maxx DOUBLE,
        maxy DOUBLE,
        geom_json VARCHAR,
        props_json VARCHAR
      )
    `)
    const rows = []
    for (let i = 0; i < 10_000; i += 1) {
      const lon = 116.2 + (i % 100) * 0.004
      const lat = 39.75 + Math.floor(i / 100) * 0.004
      rows.push([
        i,
        lon,
        lat,
        lon,
        lat,
        JSON.stringify({ type: 'Point', coordinates: [lon, lat] }),
        JSON.stringify({ idx: i, group: i % 5 }),
      ])
    }
    await db.appendRows('mvt_points', rows)

    const scale = 2 ** 9
    const tx = Math.floor(((116.4 + 180) / 360) * scale)
    const sinLat = Math.sin((39.9 * Math.PI) / 180)
    const ty = Math.floor((0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale)

    const t0 = performance.now()
    const tile = await generateVectorTileFromDuckDb(db, {
      tableName: 'mvt_points',
      layerName: 'bench-layer',
      z: 9,
      x: tx,
      y: ty,
    })
    const elapsedMs = performance.now() - t0
    assert.equal(tile.empty, false)
    assert.ok(tile.featureCount > 1000)
    assert.ok(elapsedMs < 1000, `10k DuckDB MVT query+encode took ${elapsedMs.toFixed(1)}ms`)

    const decoded = decodeVectorTile(tile.bytes)
    assert.equal(decoded.layers[0]?.name, 'bench-layer')
    assert.equal(decoded.layers[0]?.features.length, tile.featureCount)

    const empty = await generateVectorTileFromDuckDb(db, {
      tableName: 'mvt_points',
      layerName: 'bench-layer',
      z: 9,
      x: 0,
      y: 0,
    })
    assert.equal(empty.empty, true)
    assert.equal(empty.bytes.byteLength, 0)
    await db.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
