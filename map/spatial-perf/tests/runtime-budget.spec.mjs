/**
 * Unit tests for `@map-harness/spatial-perf` plugin wiring and pre-commit
 * runtime admission budgets (including integration with `openScaleStore`).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {
  MAX_SESSION_LEDGERS,
  SPATIAL_PERF_SERVICE,
  PerfBudgetRefusal,
  apply,
  createSpatialPerfService,
  inject,
  name,
} from '../src/plugin.ts'
import { openScaleStore, ScaleStoreError } from '../../spatial-scale/src/store.ts'

test('plugin exports Cordis metadata and enforces cumulative per-session pre-commit budgets', () => {
  assert.equal(name, '@map-harness/spatial-perf')
  assert.deepEqual(inject, [])
  assert.equal(SPATIAL_PERF_SERVICE, 'spatialPerf')

  const provided = new Map()
  const cleanups = []
  const service = apply(
    {
      reflect: {
        provide(key, value) {
          provided.set(key, value)
          return () => { provided.delete(key) }
        },
      },
      effect(fn) {
        const cleanup = fn()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      },
    },
    { budgets: { maxProjectionBytes: 1_000, maxScanRows: 100 } },
  )

  assert.equal(provided.get('spatialPerf'), service)
  assert.equal(service.commitSpend('session-a', { projectionDeltaBytes: 600, steps: 1 }).status, 'admitted')
  // Cumulative crossing refuses cleanly and leaves accumulated spend unchanged at 600.
  const refused = service.commitSpend('session-a', { projectionDeltaBytes: 500, steps: 1 })
  assert.equal(refused.status, 'refused')
  assert.equal(refused.code, 'projection-bytes')
  assert.equal(service.accumulatedFor('session-a').projectionDeltaBytes, 600)
  // Independent sessions keep isolated ledgers.
  assert.equal(service.commitSpend('session-b', { projectionDeltaBytes: 900, steps: 1 }).status, 'admitted')
  assert.throws(() => service.admitOrThrow('session-b', { projectionDeltaBytes: 200 }), PerfBudgetRefusal)

  for (const cleanup of cleanups) cleanup()
  assert.equal(provided.has('spatialPerf'), false)
})

test('scale store enforces spatial-perf admissionGate before committing ingest or executing scans', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-scale-gate-'))
  try {
    const perf = createSpatialPerfService({ budgets: { maxScanRows: 3, maxBytesPerRead: 4096 } })
    const store = openScaleStore(dir, { admissionGate: perf })
    const digest = createHash('sha256').update('src').digest('hex')

    assert.throws(
      () => store.ingest({
        resourceId: 'too-many',
        sourceRef: 'res-a@v1',
        sourceDigest: digest,
        nativeCrs: 'EPSG:4326',
        authorization: 'local',
        chunkRows: 10,
        features: [0, 1, 2, 3].map(i => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [i, i] }, properties: { value: i } })),
      }),
      error => error instanceof ScaleStoreError && error.code === 'SCALE_TOO_LARGE',
    )

    const admitted = store.ingest({
      resourceId: 'within-budget',
      sourceRef: 'res-b@v1',
      sourceDigest: digest,
      nativeCrs: 'EPSG:4326',
      authorization: 'local',
      chunkRows: 10,
      features: [0, 1, 2].map(i => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [i, i] }, properties: { value: i } })),
    })
    assert.equal(admitted.manifest.schema.featureCount, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createSpatialPerfService rejects invalid budget bounds loudly at load', () => {
  assert.throws(() => createSpatialPerfService({ budgets: { maxScanRows: 0 } }), /spatial-perf config invalid/)
  assert.throws(() => createSpatialPerfService({ budgets: [] }), /config\.budgets must be a plain object/)
  assert.throws(() => createSpatialPerfService({ budgets: null }), /config\.budgets must be a plain object/)
})

test('apply forwards unprovide promise, clears ledgers on dispose, and bounds ledger capacity', async () => {
  let unprovided = false
  const cleanups = []
  const service = apply({
    reflect: {
      provide() {
        return async () => {
          await Promise.resolve()
          unprovided = true
        }
      },
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
  })

  service.commitSpend('session-1', { sessionBytes: 100, steps: 1 })
  assert.equal(service.accumulatedFor('session-1').sessionBytes, 100)

  // Fill past MAX_SESSION_LEDGERS and verify the oldest unaccessed session is evicted.
  for (let i = 0; i < MAX_SESSION_LEDGERS; i += 1) {
    service.commitSpend(`fill-${i}`, { sessionBytes: 50 })
  }
  assert.equal(service.accumulatedFor('session-1').sessionBytes, 0, 'oldest session ledger was evicted at cap')

  for (const cleanup of cleanups) await cleanup()
  assert.equal(unprovided, true, 'cleanup awaits unprovide()')
  assert.equal(service.accumulatedFor('fill-0').sessionBytes, 0, 'dispose clears retained session ledgers')
})
