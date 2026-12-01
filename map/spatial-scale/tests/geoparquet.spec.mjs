import test from 'node:test'
import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCALE_BUDGETS } from '../src/contract.ts'
import { openGeoParquetScaleStore } from '../src/parquet.ts'

function tempStore(t) {
  const root = mkdtempSync(join(tmpdir(), 'map-geoparquet-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, store: openGeoParquetScaleStore(root) }
}

function makeFeatures(count) {
  const features = []
  for (let i = 0; i < count; i += 1) {
    const lon = -10 + (i / Math.max(1, count - 1)) * 20
    const lat = -5 + ((i * 7) % 100) / 10
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [Number(lon.toFixed(6)), Number(lat.toFixed(6))] },
      properties: { value: i, score: i * 2, label: `row-${i}` },
    })
  }
  return features
}

const SOURCE_DIGEST = 'a'.repeat(64)

test('GeoParquet ingest writes ZSTD .parquet chunks idempotently, supports range/tile/query pushdown, and reads legacy .ndjson', async t => {
  const { store } = tempStore(t)
  const features = makeFeatures(120)

  const first = await store.ingestParquet({
    resourceId: 'parq-grid',
    sourceRef: 'res-parq-grid@v1',
    sourceDigest: SOURCE_DIGEST,
    nativeCrs: 'EPSG:4326',
    authorization: 'local',
    chunkRows: 30,
    features,
  })
  assert.equal(first.deduplicated, false)
  assert.equal(first.manifest.chunks.length, 4)
  assert.equal(first.manifest.chunks[0].format, 'geoparquet')

  const { dir } = store.readVersion(first.ref, 'local')
  assert.equal(lstatSync(store.chunkPath(dir, 0, 'geoparquet')).mode & 0o777, 0o600)

  const second = await store.ingestParquet({
    resourceId: 'parq-grid',
    sourceRef: 'res-parq-grid@v1',
    sourceDigest: SOURCE_DIGEST,
    nativeCrs: 'EPSG:4326',
    authorization: 'local',
    chunkRows: 30,
    features,
  })
  assert.equal(second.deduplicated, true)
  assert.equal(second.ref, first.ref)

  // Range read across Parquet chunks.
  const range = await store.readAsync(first.ref, { kind: 'range', fromChunk: 1, chunks: 2 }, 'local', SCALE_BUDGETS)
  assert.equal(range.kind, 'range')
  assert.equal(range.rowsScanned, 60)
  assert.equal(range.sample[0].index, 30)
  assert.equal(range.nextChunk, 3)

  // Tile read prunes non-overlapping Parquet chunks and matches exact coordinates.
  const tile = await store.readAsync(first.ref, { kind: 'tile', z: 2, x: 0, y: 0 }, 'local', SCALE_BUDGETS)
  assert.equal(tile.kind, 'tile')
  assert.ok(tile.chunksPruned >= 2, `expected bbox chunk pruning, pruned=${tile.chunksPruned}`)
  assert.ok(tile.matches > 0)

  // Query read pushes predicate + aggregate down into Parquet.
  const query = await store.readAsync(first.ref, { kind: 'query', field: 'score', op: '>=', value: 200 }, 'local', SCALE_BUDGETS)
  assert.equal(query.kind, 'query')
  assert.equal(query.matches, 20)
  assert.equal(query.aggregate.min, 200)
  assert.equal(query.aggregate.max, 238)

  // Legacy .ndjson versions continue working seamlessly through readAsync.
  const legacy = store.ingest({
    resourceId: 'legacy-grid',
    sourceRef: 'res-legacy-grid@v1',
    sourceDigest: SOURCE_DIGEST,
    nativeCrs: 'EPSG:4326',
    authorization: 'local',
    chunkRows: 30,
    features: makeFeatures(40),
  })
  assert.equal(legacy.manifest.chunks[0].format, undefined)
  const legacyRead = await store.readAsync(legacy.ref, { kind: 'query', field: 'value', op: '>=', value: 30 }, 'local', SCALE_BUDGETS)
  assert.equal(legacyRead.matches, 10)

  // Authorization & tamper detection fail loudly.
  await assert.rejects(() => store.readAsync(first.ref, { kind: 'range', fromChunk: 0, chunks: 1 }, 'other', SCALE_BUDGETS), err => err.code === 'SCALE_FORBIDDEN')
  assert.throws(() => store.read(first.ref, { kind: 'range', fromChunk: 0, chunks: 1 }, 'local', SCALE_BUDGETS), err => err.code === 'SCALE_INVALID_INPUT')
  writeFileSync(store.chunkPath(dir, 0, 'geoparquet'), Buffer.from('corrupt-parquet'))
  await assert.rejects(() => store.readAsync(first.ref, { kind: 'range', fromChunk: 0, chunks: 1 }, 'local', SCALE_BUDGETS), err => err.code === 'SCALE_IO')
})

test('GeoParquet handles 50,000-feature ingest and sub-second bbox tile queries', async t => {
  const { store } = tempStore(t)
  const features = makeFeatures(50_000)
  const budgets = {
    ...SCALE_BUDGETS,
    chunkRows: 10_000,
  }
  const version = await store.ingestParquet({
    resourceId: 'scale-50k',
    sourceRef: 'res-scale-50k@v1',
    sourceDigest: SOURCE_DIGEST,
    nativeCrs: 'EPSG:4326',
    authorization: 'local',
    chunkRows: 10_000,
    features,
  })
  assert.equal(version.manifest.chunks.length, 5)

  const startedAt = performance.now()
  const tile = await store.readAsync(version.ref, { kind: 'tile', z: 3, x: 1, y: 2 }, 'local', budgets)
  const elapsedMs = performance.now() - startedAt
  assert.ok(tile.chunksPruned >= 3, `50k tile should prune non-overlapping chunks (pruned ${tile.chunksPruned})`)
  assert.ok(elapsedMs < 1_000, `50k bbox tile query must complete in < 1000ms (took ${elapsedMs.toFixed(1)}ms)`)
})
