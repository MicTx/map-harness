/** Streaming FeatureCollection scanner and grid aggregation: exactness, bounds, determinism. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  aggregateGridFeatures,
  createFeatureCollectionScanner,
  createGridAggregator,
  GridAggregateFailure,
  scanFeatureCollectionChunks,
  StreamScanFailure,
} from '../src/index.ts'

function collectionOf(features) {
  return { type: 'FeatureCollection', features }
}

function pointFeature(id, lon, lat, score) {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { id, score },
  }
}

/** Split bytes into odd-sized chunks so features span boundaries. */
function chunkBytes(bytes, sizes) {
  const chunks = []
  let at = 0
  let index = 0
  while (at < bytes.length) {
    const size = sizes[index % sizes.length]
    chunks.push(bytes.subarray(at, at + size))
    at += size
    index += 1
  }
  return chunks
}

function utf8(text) {
  return new TextEncoder().encode(text)
}

test('the scanner visits every feature in order across chunk boundaries', () => {
  const features = [
    pointFeature('a', 116.1, 39.1, 1),
    pointFeature('b', 116.2, 39.2, 2),
    pointFeature('c', 116.3, 39.3, 3),
  ]
  const bytes = utf8(JSON.stringify(collectionOf(features)))
  const seen = []
  const count = scanFeatureCollectionChunks(chunkBytes(bytes, [7, 13, 3]), feature => seen.push(feature), { maxBytes: 1 << 20 })
  assert.equal(count, 3)
  assert.deepEqual(seen.map(feature => feature.id), ['a', 'b', 'c'])
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), features, 'round-trip preserves the feature objects')
})

test('compact and pretty-printed collections scan identically to JSON.parse', () => {
  const features = [pointFeature('x', 1.5, 2.5, 9), pointFeature('y', -3.25, 4.75, null)]
  for (const text of [JSON.stringify(collectionOf(features)), JSON.stringify(collectionOf(features), null, 2)]) {
    const seen = []
    scanFeatureCollectionChunks(chunkBytes(utf8(text), [11]), feature => seen.push(feature), { maxBytes: 1 << 20 })
    assert.deepEqual(JSON.parse(JSON.stringify(seen)), features)
  }
})

test('unicode escapes and nested arrays inside strings do not confuse the depth pass', () => {
  const feature = pointFeature('u', 1, 2, 3)
  feature.properties = { note: 'brace } inside \\" and [array]', values: [1, [2, [3]]] }
  const text = JSON.stringify(collectionOf([feature]))
  const seen = []
  scanFeatureCollectionChunks(chunkBytes(utf8(text), [5, 17, 2]), feature => seen.push(feature), { maxBytes: 1 << 20 })
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].properties.note, feature.properties.note)
  assert.deepEqual(seen[0].properties.values, [1, [2, [3]]])
})

test('oversize streams refuse at the byte limit; truncated streams refuse at close', () => {
  const features = Array.from({ length: 40 }, (_, index) => pointFeature(`f${index}`, 116 + index * 0.01, 39, index))
  const bytes = utf8(JSON.stringify(collectionOf(features)))
  assert.throws(
    () => scanFeatureCollectionChunks(chunkBytes(bytes, [64]), () => {}, { maxBytes: 256 }),
    error => error instanceof StreamScanFailure && error.code === 'stream-byte-limit-exceeded',
  )
  const truncated = utf8('{"type":"FeatureCollection","features":[{"type":"Feature","id":"cut"')
  assert.throws(
    () => scanFeatureCollectionChunks([truncated], () => {}, { maxBytes: 1 << 20 }),
    error => error instanceof StreamScanFailure && error.code === 'truncated-collection',
  )
  assert.throws(
    () => scanFeatureCollectionChunks([utf8('{"type":"Point"}')], () => {}, { maxBytes: 1 << 20 }),
    error => error instanceof StreamScanFailure && error.code === 'invalid-collection-shape',
  )
})

test('grid aggregation matches the hand-computed lattice and sums', () => {
  // Dyadic coordinates and a 0.25° grid: the lattice indices are exact integers.
  const features = [
    pointFeature('a', 116.5, 39.25, 10),
    pointFeature('b', 116.75, 39.5, 4),
    pointFeature('c', 116.75, 39.25, 6),
    pointFeature('d', 116.5, 39.25, null),
  ]
  const result = aggregateGridFeatures(features, { cellSizeDeg: 0.25, measure: 'sum', field: 'score', maxCells: 100 })
  // a,d → 466:157; c → 467:157; b → 467:158 (floor(116.5/0.25)=466, floor(116.75/0.25)=467).
  assert.equal(result.cells.length, 3)
  assert.equal(result.matched, 4)
  assert.equal(result.skipped, 0)
  const byCell = new Map(result.cells.map(cell => [`${cell.properties.cell_x}:${cell.properties.cell_y}`, cell]))
  const shared = byCell.get('466:157')
  assert.equal(shared.properties.count, 2)
  assert.equal(shared.properties.sum, 10, 'a contributes 10; d counts without summing')
  assert.equal(byCell.get('467:157').properties.sum, 6)
  assert.equal(byCell.get('467:158').properties.sum, 4)
  // Determinism: the identical input reproduces identical output.
  const again = aggregateGridFeatures(features, { cellSizeDeg: 0.25, measure: 'sum', field: 'score', maxCells: 100 })
  assert.deepEqual(again, result)
})

test('the incremental aggregator equals the batch form and the cell cap refuses', () => {
  const features = Array.from({ length: 30 }, (_, index) => pointFeature(`f${index}`, 116 + (index % 5) * 0.2, 39 + (index % 3) * 0.2, index))
  const params = { cellSizeDeg: 0.5, measure: 'count', maxCells: 8 }
  const batch = aggregateGridFeatures(features, params)
  const incremental = createGridAggregator(params)
  for (const feature of features) incremental.push(feature)
  assert.deepEqual(incremental.result(), batch)
  assert.throws(
    () => aggregateGridFeatures(features, { cellSizeDeg: 0.01, measure: 'count', maxCells: 3 }),
    error => error instanceof GridAggregateFailure && error.code === 'grid-cell-limit-exceeded',
  )
  assert.throws(
    () => aggregateGridFeatures([pointFeature('a', 1, 1, 1)], { cellSizeDeg: 0, measure: 'count', maxCells: 3 }),
    error => error instanceof GridAggregateFailure && error.code === 'invalid-cell-size',
  )
  assert.throws(
    () => aggregateGridFeatures([pointFeature('a', 1, 1, 1)], { cellSizeDeg: 0.5, measure: 'sum', maxCells: 3 }),
    error => error instanceof GridAggregateFailure && error.code === 'sum-field-required',
  )
})

test('the streaming scanner feeds the incremental aggregator end to end', () => {
  const features = Array.from({ length: 50 }, (_, index) => pointFeature(`f${index}`, 116 + (index % 4) * 0.3, 39 + (index % 2) * 0.3, index))
  const bytes = utf8(JSON.stringify(collectionOf(features)))
  const params = { cellSizeDeg: 0.5, measure: 'sum', field: 'score', maxCells: 100 }
  const aggregator = createGridAggregator(params)
  // Feed byte-by-byte through one scanner: the harshest chunking.
  const scanner = createFeatureCollectionScanner({ maxBytes: 1 << 20 }, feature => aggregator.push(feature))
  for (const byte of bytes) {
    scanner.push(utf8(String.fromCharCode(byte)))
  }
  assert.equal(scanner.end(), 50)
  const streamed = aggregator.result()
  const batch = aggregateGridFeatures(features, params)
  assert.deepEqual(streamed, batch)
})

test('concurrent and error-aborted scanners isolate UTF-8 TextDecoder state and reject malformed headers/tokens', () => {
  const seenA = []
  const seenB = []
  const scannerA = createFeatureCollectionScanner({ maxBytes: 1 << 20 }, feature => seenA.push(feature))
  const scannerB = createFeatureCollectionScanner({ maxBytes: 1 << 20 }, feature => seenB.push(feature))
  const docA = utf8(JSON.stringify(collectionOf([pointFeature('中文A', 116.1, 39.1, 1)])))
  const docB = utf8(JSON.stringify(collectionOf([pointFeature('城市B', 116.2, 39.2, 2)])))
  // Split docA mid-3-byte UTF-8 sequence for '中' (0xE4 0xB8 0xAD).
  const zhIndex = docA.indexOf(0xe4)
  assert.ok(zhIndex > 0)
  scannerA.push(docA.subarray(0, zhIndex + 2))
  // Interleave docB completely while scannerA holds partial UTF-8 bytes.
  scannerB.push(docB)
  assert.equal(scannerB.end(), 1)
  assert.equal(seenB[0].id, '城市B')
  // Finish scannerA cleanly.
  scannerA.push(docA.subarray(zhIndex + 2))
  assert.equal(scannerA.end(), 1)
  assert.equal(seenA[0].id, '中文A')

  // Aborted scanner holding trailing incomplete UTF-8 bytes does not corrupt the next scanner.
  const aborted = createFeatureCollectionScanner({ maxBytes: zhIndex + 2 }, () => {})
  assert.throws(
    () => aborted.push(docA),
    error => error instanceof StreamScanFailure && error.code === 'stream-byte-limit-exceeded',
  )
  const freshSeen = []
  assert.equal(scanFeatureCollectionChunks([docB], feature => freshSeen.push(feature), { maxBytes: 1 << 20 }), 1)
  assert.equal(freshSeen[0].id, '城市B')

  // Header false positives and non-object feature tokens fail fast.
  assert.throws(
    () => scanFeatureCollectionChunks([utf8('{"note":"FeatureCollection","features":[1]}')], () => {}, { maxBytes: 1 << 20 }),
    error => error instanceof StreamScanFailure && error.code === 'invalid-collection-shape',
  )
  assert.throws(
    () => scanFeatureCollectionChunks([utf8('{"type":"FeatureCollection","features":{"x":[1]}}')], () => {}, { maxBytes: 1 << 20 }),
    error => error instanceof StreamScanFailure && error.code === 'invalid-collection-shape',
  )
  assert.throws(
    () => scanFeatureCollectionChunks([utf8('{"type":"FeatureCollection","features":[123]}')], () => {}, { maxBytes: 1 << 20 }),
    error => error instanceof StreamScanFailure && error instanceof HarnessError && error.name === 'StreamScanFailure' && error.code === 'invalid-feature-json',
  )
})

test('grid aggregation skips non-finite coordinates and rejects non-positive or non-integer maxCells', () => {
  const result = aggregateGridFeatures([
    pointFeature('nan-x', Number.NaN, 39, 1),
    pointFeature('inf-y', 116, Number.POSITIVE_INFINITY, 1),
    pointFeature('ok', 116.5, 39.25, 5),
  ], { cellSizeDeg: 0.25, measure: 'count', maxCells: 10 })
  assert.equal(result.matched, 1)
  assert.equal(result.skipped, 2)
  assert.equal(result.cells.length, 1)

  for (const badMax of [0, -1, 1.5, Number.NaN]) {
    assert.throws(
      () => createGridAggregator({ cellSizeDeg: 0.5, measure: 'count', maxCells: badMax }),
      error => error instanceof GridAggregateFailure && error instanceof HarnessError && error.name === 'GridAggregateFailure' && error.code === 'grid-cell-limit-exceeded',
    )
  }
})

test('header scanner handles any top-level key order and ignores nested or escaped keys', () => {
  const featuresFirstBytes = utf8('{"features":[{"type":"Feature","id":"f1","properties":{"a":1}}],"type":"FeatureCollection"}')
  const seenSingle = []
  assert.equal(
    scanFeatureCollectionChunks([featuresFirstBytes], feature => seenSingle.push(feature), { maxBytes: 1 << 20 }),
    1,
  )
  assert.equal(seenSingle[0].id, 'f1')

  const seenByteByByte = []
  assert.equal(
    scanFeatureCollectionChunks(chunkBytes(featuresFirstBytes, [1]), feature => seenByteByByte.push(feature), { maxBytes: 1 << 20 }),
    1,
  )
  assert.equal(seenByteByByte[0].id, 'f1')

  const emptyBeforeType = utf8('{"features":[],"type":"FeatureCollection"}')
  assert.equal(
    scanFeatureCollectionChunks([emptyBeforeType], () => {}, { maxBytes: 1 << 20 }),
    0,
  )

  const nestedBeforeFeatures = utf8(
    '{"type":"FeatureCollection","note":"\\"features\\":[1]","meta":{"features":[123],"type":"Point"},"features":[{"type":"Feature","id":"ok"}]}',
  )
  const seenNested = []
  assert.equal(
    scanFeatureCollectionChunks(chunkBytes(nestedBeforeFeatures, [3]), feature => seenNested.push(feature), { maxBytes: 1 << 20 }),
    1,
  )
  assert.equal(seenNested[0].id, 'ok')

  assert.throws(
    () => scanFeatureCollectionChunks([utf8('{"meta":{"type":"FeatureCollection"},"features":[{"type":"Feature"}]}')], () => {}, { maxBytes: 1 << 20 }),
    error => error instanceof StreamScanFailure && error.code === 'invalid-collection-shape',
  )
  assert.throws(
    () => scanFeatureCollectionChunks([utf8('{"features":[{"type":"Feature"}],"type":"Point"}')], () => {}, { maxBytes: 1 << 20 }),
    error => error instanceof StreamScanFailure && error.code === 'invalid-collection-shape',
  )
})

test('header window limit is invariant across single-chunk and multi-chunk inputs', () => {
  const HEADER_WINDOW = 64 * 1024

  // 80 KB oversized header must fail with invalid-collection-shape in both 1 chunk and multi-chunk.
  const oversizedHeader = utf8(`{"type":"FeatureCollection","pad":"${'a'.repeat(80_000)}","features":[{"type":"Feature"}]}`)
  for (const chunks of [
    [oversizedHeader],
    [oversizedHeader.subarray(0, 66_000), oversizedHeader.subarray(66_000)],
    [oversizedHeader.subarray(0, 32_768), oversizedHeader.subarray(32_768)],
  ]) {
    assert.throws(
      () => scanFeatureCollectionChunks(chunks, () => {}, { maxBytes: 200_000 }),
      error => error instanceof StreamScanFailure && error.code === 'invalid-collection-shape',
    )
  }

  // Reverse key order with an 80 KB features array before "type" also exceeds HEADER_WINDOW in both 1 chunk and 2 chunks.
  const oversizedReverse = utf8(`{"features":[{"type":"Feature","properties":{"pad":"${'a'.repeat(80_000)}"}}],"type":"FeatureCollection"}`)
  for (const chunks of [
    [oversizedReverse],
    [oversizedReverse.subarray(0, 66_000), oversizedReverse.subarray(66_000)],
  ]) {
    assert.throws(
      () => scanFeatureCollectionChunks(chunks, () => {}, { maxBytes: 200_000 }),
      error => error instanceof StreamScanFailure && error.code === 'invalid-collection-shape',
    )
  }

  // Valid boundary: opening `[` at index HEADER_WINDOW - 1 (65535) succeeds across chunking strategies.
  const prefix = '{"type":"FeatureCollection","pad":"'
  const mid = '","features":['
  const validPadLen = HEADER_WINDOW - 1 - (prefix.length + mid.length - 1)
  const validBoundaryDoc = `${prefix}${'a'.repeat(validPadLen)}${mid}{"type":"Feature","id":"boundary-ok"}]}`
  assert.equal(validBoundaryDoc.indexOf('['), HEADER_WINDOW - 1)
  const validBoundaryBytes = utf8(validBoundaryDoc)
  for (const chunks of [
    [validBoundaryBytes],
    [validBoundaryBytes.subarray(0, HEADER_WINDOW - 1), validBoundaryBytes.subarray(HEADER_WINDOW - 1)],
    [validBoundaryBytes.subarray(0, HEADER_WINDOW), validBoundaryBytes.subarray(HEADER_WINDOW)],
    chunkBytes(validBoundaryBytes, [16_384, 8_192]),
  ]) {
    const seen = []
    assert.equal(scanFeatureCollectionChunks(chunks, feature => seen.push(feature), { maxBytes: 200_000 }), 1)
    assert.equal(seen[0].id, 'boundary-ok')
  }

  // Invalid boundary: opening `[` at index HEADER_WINDOW (65536) fails in both 1 chunk and 2 chunks.
  const invalidBoundaryDoc = `${prefix}${'a'.repeat(validPadLen + 1)}${mid}{"type":"Feature","id":"boundary-bad"}]}`
  assert.equal(invalidBoundaryDoc.indexOf('['), HEADER_WINDOW)
  const invalidBoundaryBytes = utf8(invalidBoundaryDoc)
  for (const chunks of [
    [invalidBoundaryBytes],
    [invalidBoundaryBytes.subarray(0, HEADER_WINDOW), invalidBoundaryBytes.subarray(HEADER_WINDOW)],
    [invalidBoundaryBytes.subarray(0, 32_768), invalidBoundaryBytes.subarray(32_768)],
  ]) {
    assert.throws(
      () => scanFeatureCollectionChunks(chunks, () => {}, { maxBytes: 200_000 }),
      error => error instanceof StreamScanFailure && error.code === 'invalid-collection-shape',
    )
  }

  // Large feature payload (> 80 KB) in a single chunk succeeds when the header opens before HEADER_WINDOW.
  const largeFeatureDoc = utf8(`{"type":"FeatureCollection","features":[{"type":"Feature","id":"big","properties":{"pad":"${'b'.repeat(80_000)}"}}]}`)
  const seenLarge = []
  assert.equal(scanFeatureCollectionChunks([largeFeatureDoc], feature => seenLarge.push(feature), { maxBytes: 200_000 }), 1)
  assert.equal(seenLarge[0].id, 'big')
})
