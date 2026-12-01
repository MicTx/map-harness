/**
 * Unit tests for `GET /api/map/health` route registration, sanitized payload
 * output with and without `spatialObservability`, degraded plane reporting,
 * and header hygiene.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAP_HEALTH_ROUTE, registerHealthRoute, serveHealthRequest } from '../src/health-route.ts'

test('serveHealthRequest returns default nominal 6-plane readiness when spatialObservability is absent', async () => {
  const response = serveHealthRequest(new Request('http://127.0.0.1/api/map/health'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.status, 'ok')
  assert.equal(body.ready, true)
  assert.deepEqual(Object.keys(body.planes).sort(), ['catalog', 'data', 'process', 'provider', 'render', 'run'])
  assert.equal(body.container.renderReady, true)
})

test('serveHealthRequest merges live spatialObservability report and degrades cleanly when a plane degrades', async () => {
  const response = serveHealthRequest(
    new Request('http://127.0.0.1/api/map/health'),
    () => ({
      healthReport: () => ({
        methodVersion: 'spatial-observability@1',
        ready: false,
        status: 'degraded',
        planes: {
          process: { plane: 'process', status: 'ready', detail: 'ok', sinceMs: 1 },
          provider: { plane: 'provider', status: 'degraded', detail: 'upstream offline', sinceMs: 2 },
          catalog: { plane: 'catalog', status: 'ready', detail: 'ok', sinceMs: 1 },
          run: { plane: 'run', status: 'ready', detail: 'ok', sinceMs: 1 },
          data: { plane: 'data', status: 'ready', detail: 'ok', sinceMs: 1 },
          render: { plane: 'render', status: 'ready', detail: 'ok', sinceMs: 1 },
        },
        heldBack: [{ plane: 'provider', status: 'degraded', detail: 'upstream offline', sinceMs: 2 }],
        telemetry: { degraded: false, totalDrops: 0 },
      }),
    }),
    () => ({ renderReady: true }),
  )
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.status, 'degraded')
  assert.equal(body.ready, false)
  assert.equal(body.heldBack.length, 1)
  assert.equal(body.heldBack[0].plane, 'provider')
})

test('registerHealthRoute registers GET /api/map/health on host connection and skips when absent', async () => {
  assert.equal(MAP_HEALTH_ROUTE, '/api/map/health')
  assert.equal(registerHealthRoute({ get: () => undefined }), undefined)

  const routes = []
  const disposer = registerHealthRoute({
    get(serviceName) {
      if (serviceName === 'connection') {
        return {
          fetch: {
            register(route) {
              routes.push(route)
              return async () => {}
            },
          },
        }
      }
      return undefined
    },
  })
  assert.equal(typeof disposer, 'function')
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/api/map/health')
  assert.deepEqual(routes[0].methods, ['GET'])
  const response = await routes[0].fetch(new Request('http://127.0.0.1/api/map/health'))
  assert.equal(response.status, 200)
})
