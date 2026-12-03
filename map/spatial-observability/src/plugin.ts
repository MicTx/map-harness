/**
 * Host Cordis plugin for `@map-harness/spatial-observability`: owns the live
 * {@link ObservabilityRuntime} instance, provides `spatialObservability` for
 * optional non-blocking telemetry reporting across map tools, providers,
 * catalog, and container routes, and exposes sanitized per-plane health.
 *
 * @module @map-harness/spatial-observability/plugin
 */
import {
  DEFAULT_OBS_CAPACITY,
  OBSERVABILITY_METHOD_VERSION,
  OBS_ERROR_CODE_LIST,
  OBS_HEALTH_PLANES,
  OBS_HEALTH_STATUSES,
  OBS_OUTCOMES,
  OBS_SEGMENTS,
  type ObsErrorCode,
  type ObsHealthPlane,
  type ObsHealthStatus,
  type ObsOutcome,
  type ObsSegment,
} from './contract.ts'
import type { ObsHealthTransition, ObsPlaneHealth, ObsReadiness } from './health.ts'
import { sanitizeValue } from './sanitize.ts'
import { ObservabilityRuntime, type ObservabilityRuntimeOptions } from './runtime.ts'

/** Cordis service identifier for the map observability plane. */
export const SPATIAL_OBSERVABILITY_SERVICE = 'spatialObservability'

/** Function-plugin name registered under the Cordis Loader. */
export const name = '@map-harness/spatial-observability'

/** Required host services: none — telemetry initializes standalone. */
export const inject: string[] = []

/** Validated deployment config accepted by `@map-harness/spatial-observability`. */
export interface SpatialObservabilityPluginConfig {
  /** Bounded in-memory log buffer capacity (positive integer). */
  readonly logCapacity?: number
  /** Deterministic 1-in-N debug/info log sampling ratio (positive integer). */
  readonly sampleEvery?: number
  /** Maximum distinct metric series allowed (positive integer). */
  readonly metricCapacity?: number
  /** Maximum serialized byte size of diagnostic exports (positive integer). */
  readonly maxExportBytes?: number
}

/** Structural host context subset accepted without requiring `@deepseek-ai/cordis` at runtime. */
export interface ObservabilityHostContext {
  readonly reflect: {
    provide(name: string, value: unknown): (() => void) | (() => Promise<void>)
  }
  effect(
    callback: () => (() => void) | (() => Promise<void>) | Generator<unknown, void, unknown> | void,
    label?: string,
  ): void
}

/** One bounded telemetry record submitted by an optional runtime consumer. */
export interface TelemetryOperationInput {
  /** Target architectural plane receiving the operation event. */
  readonly plane: ObsHealthPlane
  /** Settled outcome within the closed observability vocabulary. */
  readonly outcome: ObsOutcome
  /** Measured latency segment, when timing was collected. */
  readonly segment?: ObsSegment
  /** Non-negative duration in milliseconds. */
  readonly latencyMs?: number
  /** Closed error code when outcome is `failed` or `degraded`. */
  readonly code?: ObsErrorCode
  /** Prebuilt canonical `op-...` reference, when correlated to a session call. */
  readonly operationRef?: string
  /** Optional raw failure/detail note (scrubbed visibly before storage). */
  readonly detail?: string
}

/** Sanitized JSON response face returned by `healthReport()` and `/api/map/health`. */
export interface SpatialObservabilityHealthReport {
  /** Closed contract version (`spatial-observability@1`). */
  readonly methodVersion: typeof OBSERVABILITY_METHOD_VERSION
  /** True only when all six planes are `ready` and telemetry is clean. */
  readonly ready: boolean
  /** Coarse summary status derived from all planes and telemetry drop health. */
  readonly status: 'ok' | 'degraded'
  /** Individual health state for each of the six closed planes. */
  readonly planes: Readonly<Record<ObsHealthPlane, ObsPlaneHealth>>
  /** Any planes currently not in `ready` state, degraded first. */
  readonly heldBack: readonly ObsPlaneHealth[]
  /** Recent bounded status transitions across planes. */
  readonly transitions: readonly ObsHealthTransition[]
  /** Self-health summary of the telemetry pipeline itself. */
  readonly telemetry: {
    readonly degraded: boolean
    readonly totalDrops: number
  }
}

/** Live service face provided under `ctx.spatialObservability`. */
export interface SpatialObservabilityService {
  /** Underlying bounded observability runtime. */
  readonly runtime: ObservabilityRuntime
  /**
   * Update one plane's operational readiness state with sanitized detail.
   * Never throws: telemetry/health faults are counted internally rather than
   * interrupting spatial execution.
   */
  reportPlane(
    plane: ObsHealthPlane,
    status: ObsHealthStatus,
    options?: { readonly detail?: string; readonly code?: ObsErrorCode },
  ): void
  /**
   * Record one operation's outcome and optional segment latency, scrubbing any
   * raw detail text before logging or counting. Never throws.
   */
  recordOperation(input: TelemetryOperationInput): void
  /** Assemble the current sanitized per-plane health report. */
  healthReport(): SpatialObservabilityHealthReport
  /** Assemble the bounded, sanitized diagnostic export JSON document. */
  diagnosticExport(options?: { readonly maxBytes?: number }): string
}

function assertPositiveInt(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`spatial-observability config.${field} must be a positive integer`)
  }
  return value
}

function validateConfig(config: SpatialObservabilityPluginConfig = {}): ObservabilityRuntimeOptions {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new TypeError('spatial-observability config must be a plain object')
  }
  const logCapacity = assertPositiveInt(config.logCapacity, 'logCapacity')
  const sampleEvery = assertPositiveInt(config.sampleEvery, 'sampleEvery')
  const metricCapacity = assertPositiveInt(config.metricCapacity, 'metricCapacity')
  const maxExportBytes = assertPositiveInt(config.maxExportBytes, 'maxExportBytes')
  return {
    ...(logCapacity === undefined ? {} : { logCapacity }),
    ...(sampleEvery === undefined ? {} : { sampleEvery }),
    ...(metricCapacity === undefined ? {} : { metricCapacity }),
    ...(maxExportBytes === undefined ? {} : { maxExportBytes }),
  }
}

function scrubInlineDetail(detail: string): string {
  const valueChecked = sanitizeValue(detail).value
  const base = typeof valueChecked === 'string' ? valueChecked : String(valueChecked)
  return base.slice(0, 180)
}

function defaultCodeForPlane(plane: ObsHealthPlane): ObsErrorCode {
  if (plane === 'provider') return 'PROVIDER_UNAVAILABLE'
  if (plane === 'catalog') return 'CATALOG_UNAVAILABLE'
  if (plane === 'render') return 'RENDER_FAILED'
  if (plane === 'data') return 'FLUSH_FAILED'
  return 'TELEMETRY_DEGRADED'
}

function sanitizePlaneReport(plane: ObsPlaneHealth): ObsPlaneHealth {
  return {
    plane: plane.plane,
    status: plane.status,
    detail: scrubInlineDetail(plane.detail),
    ...(plane.code === undefined ? {} : { code: plane.code }),
    sinceMs: plane.sinceMs,
  }
}

/**
 * Construct a standalone {@link SpatialObservabilityService} wrapping an
 * {@link ObservabilityRuntime} instance.
 * @param config - validated plugin configuration options.
 * @returns live service API.
 */
export function createSpatialObservabilityService(
  config: SpatialObservabilityPluginConfig = {},
): SpatialObservabilityService {
  const options = validateConfig(config)
  const runtime = new ObservabilityRuntime({
    logCapacity: options.logCapacity ?? DEFAULT_OBS_CAPACITY,
    sampleEvery: options.sampleEvery ?? 1,
    metricCapacity: options.metricCapacity ?? DEFAULT_OBS_CAPACITY,
    ...(options.maxExportBytes === undefined ? {} : { maxExportBytes: options.maxExportBytes }),
  })

  const planeSet = new Set<string>(OBS_HEALTH_PLANES)
  const statusSet = new Set<string>(OBS_HEALTH_STATUSES)
  const outcomeSet = new Set<string>(OBS_OUTCOMES)
  const errorCodeSet = new Set<string>(OBS_ERROR_CODE_LIST)
  const segmentSet = new Set<string>(OBS_SEGMENTS)

  return {
    runtime,
    reportPlane(plane, status, reportOptions = {}) {
      try {
        if (!planeSet.has(plane) || !statusSet.has(status)) {
          runtime.metrics.countTelemetryDrop('log_sample', 1)
          return
        }
        let code: ObsErrorCode | undefined = reportOptions.code
        if (code !== undefined && !errorCodeSet.has(code)) {
          runtime.metrics.countTelemetryDrop('log_sample', 1)
          code = status === 'ready' ? undefined : defaultCodeForPlane(plane)
        }
        runtime.health.report(plane, status, {
          ...(reportOptions.detail === undefined ? {} : { detail: scrubInlineDetail(reportOptions.detail) }),
          ...(code === undefined ? {} : { code }),
        })
      } catch (_reportError) {
        runtime.metrics.countTelemetryDrop('log_sample', 1)
      }
    },
    recordOperation(input) {
      try {
        if (!planeSet.has(input.plane) || !outcomeSet.has(input.outcome)) {
          runtime.metrics.countTelemetryDrop('log_sample', 1)
          return
        }
        if (input.segment !== undefined && typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs) && input.latencyMs >= 0) {
          if (segmentSet.has(input.segment)) {
            runtime.metrics.observe('obs_segment_latency_ms', input.latencyMs, { segment: input.segment })
          } else {
            runtime.metrics.countTelemetryDrop('metric', 1)
          }
        }
        let safeCode: ObsErrorCode | undefined
        if (input.code !== undefined && !errorCodeSet.has(input.code)) {
          runtime.metrics.countTelemetryDrop('log_sample', 1)
          safeCode = input.outcome === 'failed' || input.outcome === 'degraded'
            ? defaultCodeForPlane(input.plane)
            : undefined
        } else {
          safeCode = input.outcome === 'failed' || input.outcome === 'degraded'
            ? input.code ?? defaultCodeForPlane(input.plane)
            : undefined
        }
        const run = (): void => {
          runtime.reportOutcome(input.plane, input.outcome, safeCode === undefined ? {} : { code: safeCode })
          if (input.detail !== undefined && input.detail.length > 0) {
            runtime.emit(
              input.outcome === 'failed' ? 'error' : input.outcome === 'degraded' ? 'warn' : 'info',
              scrubInlineDetail(input.detail),
              safeCode === undefined ? {} : { code: safeCode },
            )
          }
        }
        if (input.operationRef !== undefined) {
          runtime.scope({ operationRef: input.operationRef }, run)
        } else {
          run()
        }
      } catch (_recordError) {
        runtime.metrics.countTelemetryDrop('log_sample', 1)
      }
    },
    healthReport() {
      const telemetry = runtime.telemetryHealth()
      const snapshot: ObsReadiness = runtime.health.readiness()
      const planes = Object.fromEntries(
        OBS_HEALTH_PLANES.map(plane => [plane, sanitizePlaneReport(snapshot.planes[plane])]),
      ) as Record<ObsHealthPlane, ObsPlaneHealth>
      const heldBack = snapshot.heldBack.map(sanitizePlaneReport)
      const transitions = runtime.health.transitions().slice(-20).map(item => ({
        ...item,
        detail: scrubInlineDetail(item.detail),
      }))
      const ready = snapshot.ready && !telemetry.degraded
      return {
        methodVersion: OBSERVABILITY_METHOD_VERSION,
        ready,
        status: ready ? 'ok' : 'degraded',
        planes,
        heldBack,
        transitions,
        telemetry: {
          degraded: telemetry.degraded,
          totalDrops: telemetry.totalDrops,
        },
      }
    },
    diagnosticExport(exportOptions = {}) {
      return runtime.exportDiagnostic(exportOptions).json
    },
  }
}

/**
 * Host plugin body: validates config, creates the bounded observability
 * service, and provides `spatialObservability` on the Cordis root context.
 * @param ctx - host context receiving the service.
 * @param config - optional validated plugin settings.
 * @returns initialized observability service.
 */
export function apply(
  ctx: ObservabilityHostContext,
  config: SpatialObservabilityPluginConfig = {},
): SpatialObservabilityService {
  const service = createSpatialObservabilityService(config)
  service.reportPlane('process', 'ready', { detail: 'observability initialized' })
  ctx.effect(function* () {
    yield ctx.reflect.provide(SPATIAL_OBSERVABILITY_SERVICE, service)
  }, '@map-harness/spatial-observability: service')
  return service
}
