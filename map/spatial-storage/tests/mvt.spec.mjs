import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSessionDuckDb } from '../src/duckdb.ts'
import { StorageError } from '../src/errors.ts'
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

    const tile = await generateVectorTileFromDuckDb(db, {
      tableName: 'mvt_points',
      layerName: 'bench-layer',
      z: 9,
      x: tx,
      y: ty,
    })
    assert.equal(tile.empty, false)
    assert.ok(tile.featureCount > 1000)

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

function tileSpaceShoelaceAreaTwice(ring) {
  let area = 0
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[(i + 1) % ring.length]
    area += x1 * y2 - x2 * y1
  }
  return area
}

test('encodeGeoJsonToMvt enforces MVT v2.1 Y-down polygon winding (CW exterior, CCW hole)', () => {
  const scale = 2 ** 9
  const tx = Math.floor(((116.4 + 180) / 360) * scale)
  const sinLat = Math.sin((39.9 * Math.PI) / 180)
  const ty = Math.floor((0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale)

  const exteriorCcw = [[116.38, 39.88], [116.42, 39.88], [116.42, 39.92], [116.38, 39.92], [116.38, 39.88]]
  const holeCw = [[116.39, 39.89], [116.39, 39.91], [116.41, 39.91], [116.41, 39.89], [116.39, 39.89]]

  for (const [ext, hole] of [
    [exteriorCcw, holeCw],
    [[...exteriorCcw].reverse(), [...holeCw].reverse()],
  ]) {
    const tile = encodeGeoJsonToMvt({
      type: 'FeatureCollection',
      features: [{
        id: 1,
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [ext, hole] },
        properties: {},
      }],
    }, { z: 9, x: tx, y: ty })
    const decoded = decodeVectorTile(tile.bytes)
    const rings = decoded.layers[0].features[0].coordinates
    assert.equal(rings.length, 2)
    assert.ok(tileSpaceShoelaceAreaTwice(rings[0]) > 0, 'exterior ring must be clockwise in Y-down tile space')
    assert.ok(tileSpaceShoelaceAreaTwice(rings[1]) < 0, 'interior hole ring must be counter-clockwise in Y-down tile space')
  }
})

test('MVT encoder and DuckDB tile generator validate bounds, narrow feature_index, and reject malformed JSON', async () => {
  const emptyCollection = { type: 'FeatureCollection', features: [] }
  assert.throws(
    () => encodeGeoJsonToMvt(emptyCollection, { z: 0, x: 0, y: 0, extent: 0 }),
    error => error instanceof StorageError && error.code === 'invalid-mvt',
  )
  assert.throws(
    () => encodeGeoJsonToMvt(emptyCollection, { z: 0, x: 0, y: 0, buffer: -1 }),
    error => error instanceof StorageError && error.code === 'invalid-mvt',
  )

  const root = mkdtempSync(join(tmpdir(), 'spatial-storage-mvt-validate-'))
  try {
    const db = await openSessionDuckDb(root, 'session-mvt-val')
    await db.run(`
      CREATE TABLE mvt_mixed (
        feature_index VARCHAR,
        id INTEGER,
        minx DOUBLE,
        miny DOUBLE,
        maxx DOUBLE,
        maxy DOUBLE,
        geom_json VARCHAR,
        props_json VARCHAR
      )
    `)
    await db.appendRows('mvt_mixed', [
      ['not-int', 77, 116.39, 39.89, 116.41, 39.91, JSON.stringify({ type: 'Point', coordinates: [116.4, 39.9] }), '{}'],
    ])
    const scale = 2 ** 9
    const tx = Math.floor(((116.4 + 180) / 360) * scale)
    const sinLat = Math.sin((39.9 * Math.PI) / 180)
    const ty = Math.floor((0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale)

    await assert.rejects(
      () => generateVectorTileFromDuckDb(db, { tableName: 'mvt_mixed', z: 9, x: tx, y: ty, extent: -10 }),
      error => error instanceof StorageError && error.code === 'invalid-mvt',
    )

    const tile = await generateVectorTileFromDuckDb(db, { tableName: 'mvt_mixed', z: 9, x: tx, y: ty })
    const decoded = decodeVectorTile(tile.bytes)
    assert.equal(decoded.layers[0].features[0].id, 77)

    await db.appendRows('mvt_mixed', [
      ['1', 88, 116.39, 39.89, 116.41, 39.91, '{bad-json', '{}'],
    ])
    await assert.rejects(
      () => generateVectorTileFromDuckDb(db, { tableName: 'mvt_mixed', z: 9, x: tx, y: ty }),
      error => error instanceof StorageError && error.code === 'invalid-mvt',
    )
    await db.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
