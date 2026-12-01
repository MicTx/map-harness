import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mulberry32 } from '../src/rand.ts'
import { buildWeightMatrix, haversineMeters } from '../src/weights.ts'
import { buildWeightMatrixFromDuckDb } from '../src/duckdb-weights.ts'
import { openSessionDuckDb } from '../../spatial-storage/src/duckdb.ts'

/** Naive O(N^2) oracle used strictly in tests to verify exact parity. */
function naiveWeightMatrix(coordinates, spec) {
  const n = coordinates.length
  const raw = Array.from({ length: n }, () => [])
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (haversineMeters(coordinates[i], coordinates[j]) <= spec.weights.bandMeters) {
        raw[i].push({ j, w: 1 })
        raw[j].push({ j: i, w: 1 })
      }
    }
  }
  const neighbors = spec.standardization === 'row'
    ? raw.map(row => {
        const total = row.reduce((sum, edge) => sum + edge.w, 0)
        return total === 0 ? row : row.map(edge => ({ j: edge.j, w: edge.w / total }))
      })
    : raw
  const islandIndexes = []
  let s0 = 0
  let s1 = 0
  let s2 = 0
  for (let i = 0; i < n; i++) {
    const row = neighbors[i]
    let rowSum = 0
    let rowSquared = 0
    for (const edge of row) {
      rowSum += edge.w
      rowSquared += edge.w * edge.w
    }
    if (rowSum === 0) islandIndexes.push(i)
    s0 += rowSum
    s1 += 2 * rowSquared
    s2 += (2 * rowSum) ** 2
  }
  return { n, neighbors, s0, s1, s2, islandIndexes }
}

test('spatial-grid buildWeightMatrix matches naive O(N^2) oracle bit-for-bit across clusters, antimeridian, and poles', () => {
  const rng = mulberry32(42)
  const rand = () => rng.next()
  const coords = []
  // Urban cluster + islands
  for (let i = 0; i < 200; i++) coords.push([116.3 + (rand() - 0.5) * 0.25, 39.9 + (rand() - 0.5) * 0.25])
  // Antimeridian crossing pairs
  for (let i = 0; i < 40; i++) coords.push([rand() > 0.5 ? 179.96 : -179.96, -10 + rand() * 20])
  // High latitude + polar points
  for (let i = 0; i < 30; i++) coords.push([-180 + rand() * 360, 89.2 + rand() * 0.78])

  for (const bandMeters of [1_500, 12_000, 95_000]) {
    for (const standardization of ['binary', 'row']) {
      const spec = { weights: { kind: 'distance-band', bandMeters }, standardization }
      const actual = buildWeightMatrix(coords, spec)
      const expected = naiveWeightMatrix(coords, spec)
      assert.deepEqual(actual, expected, `mismatch at band=${bandMeters}, std=${standardization}`)
    }
  }
})

test('spatial-grid buildWeightMatrix scales to 10,000 points in sub-second time and integrates with DuckDB table loader', async t => {
  const rng = mulberry32(1337)
  const rand = () => rng.next()
  const coords = Array.from({ length: 10_000 }, () => [
    120 + (rand() - 0.5) * 4,
    30 + (rand() - 0.5) * 4,
  ])
  const startedAt = performance.now()
  const matrix = buildWeightMatrix(coords, {
    weights: { kind: 'distance-band', bandMeters: 2_500 },
    standardization: 'row',
  })
  const elapsedMs = performance.now() - startedAt
  assert.equal(matrix.n, 10_000)
  assert.ok(elapsedMs < 1_000, `10k buildWeightMatrix took ${elapsedMs.toFixed(1)}ms; expected < 1000ms`)

  const root = mkdtempSync(join(tmpdir(), 'map-weights-duckdb-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const db = await openSessionDuckDb(root, 'stat-sess')
  try {
    await db.run('CREATE TABLE stat_units (i INTEGER, lon DOUBLE, lat DOUBLE)')
    const subset = coords.slice(0, 120)
    await db.appendRows('stat_units', subset.map(([lon, lat], i) => [i, lon, lat]))
    const fromDb = await buildWeightMatrixFromDuckDb(db, 'stat_units', {
      weights: { kind: 'distance-band', bandMeters: 15_000 },
      standardization: 'binary',
    })
    assert.deepEqual(fromDb, buildWeightMatrix(subset, {
      weights: { kind: 'distance-band', bandMeters: 15_000 },
      standardization: 'binary',
    }))
    await assert.rejects(() => buildWeightMatrixFromDuckDb(db, 'bad; DROP TABLE', {
      weights: { kind: 'distance-band', bandMeters: 1_000 },
      standardization: 'binary',
    }), err => err.code === 'STATS_INVALID_INPUT')
  } finally {
    await db.close()
  }
})
