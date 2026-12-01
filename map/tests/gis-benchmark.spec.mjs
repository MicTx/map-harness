/** Offline reproducible GIS parity and throughput benchmark suite across JS, DuckDB, MVT, and optional Python worker. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  STATS_METHOD_VERSION,
  buildWeightMatrix,
  computeAutocorrelation,
  computeHotspot,
  validateAutocorrelationSpec,
  validateHotspotSpec,
} from '../spatial-statistics/src/index.ts'
import { openSessionDuckDb } from '../spatial-storage/src/duckdb.ts'
import {
  decodeVectorTile,
  encodeGeoJsonToMvt,
  generateVectorTileFromDuckDb,
  tileBoundsWgs84,
} from '../spatial-storage/src/mvt.ts'
import { createSpatialPythonService } from '../spatial-python/src/index.ts'

const hasPython3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

function makeGridUnits(rows, cols) {
  const units = []
  let idx = 0
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // Smooth spatial gradient around Beijing to trigger genuine positive spatial autocorrelation.
      const value = (r + 1) * 10 + (c + 1) * 5 + ((r + c) % 2)
      units.push({
        id: `u-${idx++}`,
        coordinates: [116.30 + c * 0.01, 39.85 + r * 0.01],
        value,
      })
    }
  }
  return units
}

test('offline GIS benchmark: 10k-feature MVT encode/decode throughput and DuckDB tile generation', async () => {
  const z = 11
  const scale = 2 ** z
  const tx = Math.floor(((116.4 + 180) / 360) * scale)
  const sinLat = Math.sin((39.9 * Math.PI) / 180)
  const ty = Math.floor((0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale)
  const [minLon, minLat, maxLon, maxLat] = tileBoundsWgs84(z, tx, ty)

  const features = []
  for (let i = 0; i < 10_000; i++) {
    const lon = minLon + ((i % 100) / 100) * (maxLon - minLon)
    const lat = minLat + (Math.floor(i / 100) / 100) * (maxLat - minLat)
    features.push({
      id: i + 1,
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: { kind: 'sensor', seq: i },
    })
  }

  const encodeStart = performance.now()
  const tile = encodeGeoJsonToMvt(
    { type: 'FeatureCollection', features },
    { z, x: tx, y: ty, layerName: 'bench_points' },
  )
  const encodeMs = performance.now() - encodeStart
  assert.equal(tile.empty, false)
  assert.ok(tile.bytes.byteLength > 1000)
  assert.ok(encodeMs < 2000, `expected 10k-point MVT encode < 2000ms, got ${encodeMs.toFixed(1)}ms`)

  const decoded = decodeVectorTile(tile.bytes)
  assert.equal(decoded.layers.length, 1)
  assert.equal(decoded.layers[0].features.length, 10_000)

  const dir = mkdtempSync(join(tmpdir(), 'dsh-gis-bench-duckdb-'))
  try {
    const db = await openSessionDuckDb(dir, 'sess-gis-bench')
    try {
      await db.run(`
        CREATE TABLE layer_bench (
          feature_index INTEGER,
          minx DOUBLE,
          miny DOUBLE,
          maxx DOUBLE,
          maxy DOUBLE,
          geom_json VARCHAR,
          props_json VARCHAR
        )
      `)
      const rows = features.slice(0, 2_000).map((f, i) => [
        i,
        f.geometry.coordinates[0],
        f.geometry.coordinates[1],
        f.geometry.coordinates[0],
        f.geometry.coordinates[1],
        JSON.stringify(f.geometry),
        JSON.stringify(f.properties),
      ])
      const duckStart = performance.now()
      await db.appendRows('layer_bench', rows)
      const duckTile = await generateVectorTileFromDuckDb(db, {
        tableName: 'layer_bench',
        layerName: 'layer_bench',
        z,
        x: tx,
        y: ty,
      })
      const duckMs = performance.now() - duckStart
      assert.equal(duckTile.empty, false)
      assert.equal(duckTile.featureCount, 2_000)
      assert.ok(duckMs < 5000, `expected 2k-row DuckDB ingest + MVT query < 5000ms, got ${duckMs.toFixed(1)}ms`)
    } finally {
      await db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('offline GIS benchmark: spatial-statistics autocorrelation/hotspot & Python Moran parity when python3 available', async () => {
  const units = makeGridUnits(5, 5)
  const autoSpec = {
    goalRevision: 1,
    resourceRef: 'res-bench@v1',
    field: 'score',
    weights: { kind: 'distance-band', bandMeters: 2500 },
    standardization: 'row',
    permutations: 99,
    seed: 42,
    multipleTesting: 'fdr-bh',
    methodVersion: STATS_METHOD_VERSION,
  }
  const hotspotSpec = { ...autoSpec }
  assert.deepEqual(validateAutocorrelationSpec(autoSpec), [])
  assert.deepEqual(validateHotspotSpec(hotspotSpec), [])

  const t0 = performance.now()
  const autoEvidence = await computeAutocorrelation(units, autoSpec)
  const hotspotEvidence = await computeHotspot(units, hotspotSpec)
  const statsMs = performance.now() - t0
  assert.equal(autoEvidence.status, 'succeeded')
  assert.ok(typeof autoEvidence.moranI === 'number' && autoEvidence.moranI > 0)
  assert.equal(hotspotEvidence.status, 'succeeded')
  assert.equal(hotspotEvidence.rows.length, 25)
  assert.ok(statsMs < 5000, `expected 25-unit stats + permutation benchmark < 5000ms, got ${statsMs.toFixed(1)}ms`)

  if (!hasPython3) return

  const matrix = buildWeightMatrix(units.map(u => u.coordinates), autoSpec)
  const denseWeights = Array.from({ length: units.length }, () => Array(units.length).fill(0))
  for (let i = 0; i < matrix.neighbors.length; i++) {
    for (const edge of matrix.neighbors[i]) {
      denseWeights[i][edge.j] = edge.w
    }
  }
  const pySvc = createSpatialPythonService({ enabled: true })
  try {
    const pyRes = await pySvc.runOp('moran_i', {
      values: units.map(u => u.value),
      weights: denseWeights,
    })
    assert.ok(
      Math.abs(pyRes.moranI - autoEvidence.moranI) < 1e-9,
      `JS vs Python Moran's I mismatch: js=${autoEvidence.moranI}, py=${pyRes.moranI}`,
    )
  } finally {
    pySvc.close()
  }
})
