/**
 * Host-half runtime health endpoint: `GET /api/map/health`. Reports sanitized
 * per-plane operational readiness from `spatialObservability` when mounted,
 * alongside the active map container status, without disclosing filesystem
 * paths, credentials, geometry payloads, or user session identifiers.
 *
 * @module @map-harness/map-container/health-route
 */
import type { Context } from '@deepseek-ai/cordis'

/** Path of the sanitized map runtime health endpoint. */
export const MAP_HEALTH_ROUTE = '/api/map/health'

/** Structural slice read from `ctx.spatialObservability` without creating a compile-time dependency edge. */
export interface HealthObservabilityProvider {
  /** Return the current sanitized per-plane health report. */
  healthReport(): {
    readonly methodVersion: string
    readonly ready: boolean
    readonly status: 'ok' | 'degraded'
    readonly planes: Readonly<Record<string, unknown>>
    readonly heldBack: readonly unknown[]
    readonly transitions?: readonly unknown[]
    readonly telemetry: { readonly degraded: boolean; readonly totalDrops: number }
  }
}

/** Optional extra runtime facts merged safely into the health response. */
export interface MapHealthRuntimeSnapshot {
  /** Number of mounted map service sources or channels ready. */
  readonly renderReady: boolean
}

/** Sanitized JSON payload returned by `GET /api/map/health`. */
export interface MapHealthResponseBody {
  readonly ok: true
  readonly status: 'ok' | 'degraded'
  readonly ready: boolean
  readonly methodVersion: string
  readonly planes: Readonly<Record<string, unknown>>
  readonly heldBack: readonly unknown[]
  readonly telemetry: { readonly degraded: boolean; readonly totalDrops: number }
  readonly container: { readonly renderReady: boolean }
}

interface ConnectionFetchSurface {
  readonly fetch?: {
    register(route: {
      readonly path: string
      readonly methods: readonly ['GET']
      readonly requestBody: 'buffered' | 'streaming'
      readonly fetch: (request: Request) => Promise<Response>
    }): () => Promise<void>
  }
}

const DEFAULT_PLANES = ['process', 'provider', 'catalog', 'run', 'data', 'render'] as const

function defaultHealthBody(snapshot: MapHealthRuntimeSnapshot): MapHealthResponseBody {
  const ready = snapshot.renderReady
  const nowMs = Date.now()
  const planes = Object.fromEntries(
    DEFAULT_PLANES.map(plane => [
      plane,
      {
        plane,
        status: plane === 'render' && !snapshot.renderReady ? 'degraded' : 'ready',
        detail: plane === 'render' && !snapshot.renderReady ? 'render initialization pending' : 'nominal',
        sinceMs: nowMs,
      },
    ]),
  )
  return {
    ok: true,
    status: ready ? 'ok' : 'degraded',
    ready,
    methodVersion: 'spatial-observability@1',
    planes,
    heldBack: ready ? [] : [planes.render],
    telemetry: { degraded: false, totalDrops: 0 },
    container: { renderReady: snapshot.renderReady },
  }
}

/**
 * Handle one `GET /api/map/health` request and return sanitized JSON readiness.
 * @param _request - incoming GET request (accepts no parameters).
 * @param readObservability - optional lookup for the mounted `spatialObservability` service.
 * @param readSnapshot - optional lookup for container render readiness.
 * @returns HTTP 200 JSON response with `cache-control: no-store`.
 */
export function serveHealthRequest(
  _request: Request,
  readObservability?: () => HealthObservabilityProvider | undefined,
  readSnapshot?: () => MapHealthRuntimeSnapshot,
): Response {
  const snapshot = readSnapshot?.() ?? { renderReady: true }
  const provider = readObservability?.()
  const body: MapHealthResponseBody = provider === undefined
    ? defaultHealthBody(snapshot)
    : (() => {
      const report = provider.healthReport()
      const ready = report.ready && snapshot.renderReady
      return {
        ok: true,
        status: ready ? 'ok' : 'degraded',
        ready,
        methodVersion: report.methodVersion,
        planes: report.planes,
        heldBack: report.heldBack,
        telemetry: report.telemetry,
        container: { renderReady: snapshot.renderReady },
      }
    })()

  return Response.json(body, {
    status: 200,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/**
 * Register `GET /api/map/health` on the host Connection fetch router when present.
 * @param ctx - host root context.
 * @param readSnapshot - optional lookup for container render readiness.
 * @returns async disposer, or `undefined` when no Connection is mounted.
 */
export function registerHealthRoute(
  ctx: Context,
  readSnapshot?: () => MapHealthRuntimeSnapshot,
): (() => Promise<void>) | undefined {
  const connection = ctx.get('connection', false) as ConnectionFetchSurface | undefined
  if (connection?.fetch === undefined) return undefined
  return connection.fetch.register({
    path: MAP_HEALTH_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async request => serveHealthRequest(
      request,
      () => ctx.get('spatialObservability', false) as HealthObservabilityProvider | undefined,
      readSnapshot,
    ),
  })
}
