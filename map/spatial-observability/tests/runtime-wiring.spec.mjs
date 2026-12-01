/**
 * Unit tests for `@map-harness/spatial-observability` plugin wiring:
 * verifies Cordis registration (`spatialObservability`), sanitized health
 * reporting across all six closed planes, non-blocking operation telemetry,
 * and fail-safe config validation.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SPATIAL_OBSERVABILITY_SERVICE,
  apply,
  createSpatialObservabilityService,
  inject,
  name,
} from '../src/plugin.ts'

test('plugin exports Cordis metadata and registers spatialObservability service', () => {
  assert.equal(name, '@map-harness/spatial-observability')
  assert.deepEqual(inject, [])
  assert.equal(SPATIAL_OBSERVABILITY_SERVICE, 'spatialObservability')

  const provided = new Map()
  const cleanups = []
  const service = apply({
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
  })

  assert.equal(provided.get('spatialObservability'), service)
  const report = service.healthReport()
  assert.equal(report.status, 'ok')
  assert.equal(report.ready, true)
  assert.equal(report.planes.process.status, 'ready')

  for (const cleanup of cleanups) cleanup()
  assert.equal(provided.has('spatialObservability'), false)
})

test('recordOperation and reportPlane scrub sensitive secrets/paths and never throw on bad inputs', () => {
  const service = createSpatialObservabilityService({ logCapacity: 32, sampleEvery: 1 })
  service.reportPlane('provider', 'degraded', {
    detail: 'C:\\Users\\alice\\token=sk-secret123 failed',
    code: 'UPSTREAM_UNAVAILABLE',
  })
  service.recordOperation({
    plane: 'catalog',
    outcome: 'failed',
    segment: 'commit',
    latencyMs: 12.4,
    code: 'CATALOG_UNAVAILABLE',
    detail: '/Users/secret/path/data.geojson api_key=abc123456',
  })
  // Invalid vocabulary names never throw; drops are counted internally.
  service.recordOperation({ plane: 'unknown-plane', outcome: 'succeeded' })

  const health = service.healthReport()
  assert.equal(health.status, 'degraded')
  assert.equal(health.ready, false)
  assert.equal(health.heldBack.length, 1)
  assert.equal(health.heldBack[0].plane, 'provider')
  assert.doesNotMatch(JSON.stringify(health), /sk-secret123|C:\\Users\\alice/i)

  const exported = service.diagnosticExport()
  assert.doesNotMatch(exported, /sk-secret123|abc123456|\/Users\/secret\/path/i)

  service.reportPlane('provider', 'ready', { detail: 'recovered' })
  assert.equal(service.healthReport().status, 'ok')
})

test('createSpatialObservabilityService rejects invalid numeric bounds loudly at load', () => {
  assert.throws(() => createSpatialObservabilityService({ logCapacity: 0 }), /positive integer/)
  assert.throws(() => createSpatialObservabilityService({ sampleEvery: -1 }), /positive integer/)
})
