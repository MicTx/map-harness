/**
 * The observability runtime: one facade that binds the correlation scope,
 * structured log, metrics, health, and fault matrix into the single entry
 * point consumers (tools, providers, the catalog, run services, the render
 * plane) adopt.
 *
 * - **The ambient scope carries correlation.** `runtime.scope(correlation, …)`
 *   propagates `operationRef`/`runId`/`goalRevision`/`traceId` through async
 *   continuations (`AsyncLocalStorage`), so every record, metric, and audit
 *   fact emitted inside the scope correlates without threading parameters —
 *   and the same operation reads as one chain across tool, artifact, Session,
 *   and render planes.
 * - **Telemetry failure never blocks the main result.** The sink is guarded;
 *   dropped records and observations are counted on the
 *   `obs_telemetry_dropped_total{kind}` series; telemetry self-health is a
 *   queryable fact (`telemetryHealth()`), not an exception.
 * - **Contract misuse fails loud.** A payload value in a label, a bad level,
 *   an out-of-vocabulary code: those are code bugs and throw at the call
 *   site — the boundary between "the telemetry is degraded" (counted) and
 *   "the caller misused the contract" (refused) is deliberate.
 *
 * @module @map-harness/spatial-observability/runtime
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  assertInVocabulary,
  DEFAULT_OBS_CAPACITY,
  newTraceId,
  OBSERVABILITY_METHOD_VERSION,
  OBS_DROP_KINDS,
  OBS_ERROR_CODE_LIST,
  OBS_FAULT_POINTS,
  OBS_FAULT_POINT_CODES,
  OBS_FAULT_POINT_PLANES,
  OBS_SEGMENTS,
  operationRefOf,
  validateCorrelation,
  type ObsCorrelation,
  type ObsErrorCode,
  type ObsFaultPoint,
  type ObsHealthPlane,
  type ObsLogLevel,
  type ObsLogRecord,
  type ObsOutcome,
  type ObsSegment,
} from './contract.ts'
import { ObsLog } from './log.ts'
import { ObsMetrics } from './metrics.ts'
import { ObsHealthRegistry, type ObsPlaneHealth } from './health.ts'
import { ObsFaultMatrix } from './faults.ts'
import { buildDiagnosticExport, type ObsDiagnosticExport, type ObsOperationIndexEntry } from './export.ts'

/** The correlation scope input: canonical parts, or a prebuilt operationRef. */
export interface ObsScopeInput {
  /** Authorization domain (used with `sessionId` + `sourceCallSeq` to build the operationRef). */
  readonly domain?: string
  /** Session the operation runs in. */
  readonly sessionId?: string
  /** The originating `tool/call` seq. */
  readonly sourceCallSeq?: number
  /** A prebuilt canonical operationRef (overrides the parts form). */
  readonly operationRef?: string
  /** Durable run identifier, when present. */
  readonly runId?: string
  /** Decision-frame goal revision, when present. */
  readonly goalRevision?: number
  /** Explicit trace id; inherits the enclosing scope's, else a fresh one. */
  readonly traceId?: string
}

/** Runtime construction options; every bound is capped by default. */
export interface ObservabilityRuntimeOptions {
  /** Log record buffer capacity (default 1024). */
  readonly logCapacity?: number
  /** Keep 1-in-N `debug`/`info` records; failures/audit facts are never sampled (default 1). */
  readonly sampleEvery?: number
  /** Guarded log sink (console, OTLP adapter, …); a throw is counted, never propagated. */
  readonly sink?: (record: ObsLogRecord) => void
  /** Total metric series capacity (default 1024). */
  readonly metricCapacity?: number
  /** Diagnostic export byte budget (default 64 KiB). */
  readonly maxExportBytes?: number
  /** Clock override (milliseconds); tests inject deterministic time. */
  readonly clock?: () => number
}

/** The correlation-index capacity (bounded, oldest evicted). */
const OPERATION_INDEX_CAPACITY = 256

/**
 * One observability runtime. Owns the ambient correlation scope and the four
 * telemetry planes; consumers hold one instance per process or per plane
 * scope.
 */
export class ObservabilityRuntime {
  /** The structured log (correlation attached from the ambient scope). */
  readonly log: ObsLog
  /** The low-cardinality metrics registry. */
  readonly metrics: ObsMetrics
  /** The per-plane health registry (transitions audited through the log). */
  readonly health: ObsHealthRegistry
  /** The deterministic fault-injection matrix (injections audited through the log). */
  readonly faults: ObsFaultMatrix

  private readonly als = new AsyncLocalStorage<ObsCorrelation>()
  private readonly maxExportBytes: number
  private readonly clock: () => number
  private readonly operations = new Map<string, ObsOperationIndexEntry>()
  private reportingTelemetryHealth = false

  constructor(options: ObservabilityRuntimeOptions = {}) {
    this.clock = options.clock ?? (() => Date.now())
    const maxExportBytes = options.maxExportBytes ?? 64 * 1024
    if (!Number.isInteger(maxExportBytes) || maxExportBytes < 1) {
      throw new Error(`maxExportBytes must be a positive integer, got ${String(options.maxExportBytes)}`)
    }
    this.maxExportBytes = maxExportBytes
    this.log = new ObsLog({
      capacity: options.logCapacity ?? DEFAULT_OBS_CAPACITY,
      sampleEvery: options.sampleEvery ?? 1,
      clock: this.clock,
      ...(options.sink === undefined ? {} : { sink: options.sink }),
    })
    this.metrics = new ObsMetrics({ capacity: options.metricCapacity ?? DEFAULT_OBS_CAPACITY })
    this.health = new ObsHealthRegistry({
      clock: this.clock,
      onTransition: transition => {
        if (this.reportingTelemetryHealth) return
        // Fixed-template audit fact; the transition detail is a short
        // operator-facing string already bounded by the health registry.
        this.emit(transition.to === 'ready' ? 'info' : 'warn', `health plane "${transition.plane}" ${transition.from} -> ${transition.to}`, {
          ...(transition.code === undefined ? {} : { code: transition.code }),
          fields: { plane: transition.plane, detail: transition.detail },
        })
      },
    })
    this.faults = new ObsFaultMatrix({
      clock: this.clock,
      onInjection: injection => {
        if (injection.correlation !== undefined) this.touchOperation(injection.correlation)
        this.emit('audit', `fault injected at "${injection.point}" (${injection.code})`, {
          code: injection.code,
          ...(injection.correlation === undefined ? {} : { correlation: injection.correlation }),
          fields: { remaining: injection.remaining },
        })
      },
    })
  }

  /**
   * Enter one operation's correlation scope for the duration of `body`
   * (sync or async). Nested scopes inherit the parent's `traceId` unless an
   * explicit one is given — one trace follows an operation across planes.
   * @param input - the correlation parts (or a prebuilt `operationRef`).
   * @param body - the scoped function.
   * @returns the body's result.
   */
  scope<T>(input: ObsScopeInput, body: () => T): T {
    return this.als.run(this.resolveCorrelation(input), body)
  }

  /**
   * The active ambient correlation, or `undefined` outside any scope.
   * @returns the active {@link ObsCorrelation}, or `undefined`.
   */
  current(): ObsCorrelation | undefined {
    return this.als.getStore()
  }

  /**
   * Emit one log record under the ambient correlation (explicit `correlation`
   * overrides).
   * @param level - the closed log level.
   * @param message - short static fact message.
   * @param options - optional code, correlation override, caller fields, and `forceKeep`.
   * @returns the stored record, or `undefined` when sampling or capacity dropped it.
   */
  emit(
    level: ObsLogLevel,
    message: string,
    options: { code?: ObsErrorCode; correlation?: ObsCorrelation; fields?: Record<string, unknown>; forceKeep?: boolean } = {},
  ): ObsLogRecord | undefined {
    const correlation = options.correlation ?? this.current()
    const record = this.log.emit(level, message, {
      ...options,
      ...(correlation === undefined ? {} : { correlation }),
    })
    if (record !== undefined && record.correlation !== undefined) {
      this.countIndexedRecord(record.correlation.operationRef, record.level)
    }
    return record
  }

  /**
   * Observe one async segment's wall-clock cost around a promise-returning function:
   * the latency series records the settled duration (rejection records too, then rethrows).
   * @param segment - the closed segment name.
   * @param body - the measured function returning a thenable.
   * @returns a promise resolving to the function's settled result.
   */
  measure<T>(segment: ObsSegment, body: () => PromiseLike<T>): Promise<T>
  /**
   * Observe one synchronous segment's wall-clock cost around one function: the latency
   * series records the observation (a throw records it too, then rethrows
   * the original error — a slow failure is still a measured segment).
   * @param segment - the closed segment name.
   * @param body - the measured function.
   * @returns the function's result.
   */
  measure<T>(segment: ObsSegment, body: () => T): T
  measure<T>(segment: ObsSegment, body: () => T | PromiseLike<T>): T | Promise<T> {
    assertInVocabulary(segment, OBS_SEGMENTS, 'segment')
    const startedAt = process.hrtime.bigint()
    const record = (): void => {
      const wallMs = Number(process.hrtime.bigint() - startedAt) / 1e6
      this.metrics.observe('obs_segment_latency_ms', wallMs, { segment })
    }
    let result: T | PromiseLike<T>
    try {
      result = body()
    } catch (error) {
      record()
      throw error
    }
    if (isPromiseLike(result)) {
      return Promise.resolve(result).then(
        value => {
          record()
          return value
        },
        error => {
          record()
          throw error
        },
      )
    }
    record()
    return result
  }

  /**
   * Record one operation's settled outcome: the operations counter, the
   * audit trail for non-success outcomes, and the bounded correlation index.
   * A `failed`/`degraded` settlement carries its closed code onto the audit
   * log; outcomes never guess — the unclassifiable settles as
   * `outcome_unknown` with no code.
   * @param plane - the plane the operation ran on.
   * @param outcome - the closed outcome.
   * @param options - `code` (required for `failed`/`degraded`), `correlation` (ambient default).
   */
  reportOutcome(
    plane: ObsHealthPlane,
    outcome: ObsOutcome,
    options: { code?: ObsErrorCode; correlation?: ObsCorrelation } = {},
  ): void {
    this.metrics.countOperation(plane, outcome)
    const correlation = options.correlation ?? this.current()
    if (correlation !== undefined) this.touchOperation(correlation)
    if (outcome === 'failed' || outcome === 'degraded') {
      if (options.code === undefined) {
        throw new Error(`a ${outcome} settlement must carry a closed error code`)
      }
      this.emit(outcome === 'failed' ? 'error' : 'warn', `operation on plane "${plane}" settled ${outcome}`, {
        code: options.code,
        ...(correlation === undefined ? {} : { correlation }),
        fields: { plane },
      })
    }
  }

  /**
   * Route one call through its fault point under the ambient correlation:
   * the injection record and audit fact carry the active scope's identity
   * automatically (the bare matrix has no ambient access; call sites that
   * need correlation route through here).
   * @param point - the closed fault point.
   * @param invoke - the real call.
   * @returns the real call's result.
   * @throws the matrix's coded fault error when armed.
   */
  hit<T>(point: ObsFaultPoint, invoke: () => T): T {
    const correlation = this.current()
    return this.faults.hit(point, invoke, correlation === undefined ? {} : { correlation })
  }

  /**
   * Record one injected-fault hit: the injection counter plus the coded
   * error fact. The operation's *settlement* classification stays with
   * {@link reportOutcome} — a caller counts the failed operation exactly
   * once, choosing `failed` or `outcome_unknown` as the record supports.
   * @param point - the fault point that fired.
   * @param correlationOrOptions - optional ambient correlation override or `{ code, correlation }` options.
   * @param options - optional `{ code }` override when passing `correlation` as the second argument.
   */
  reportFault(
    point: ObsFaultPoint,
    correlationOrOptions?: ObsCorrelation | { readonly code?: ObsErrorCode; readonly correlation?: ObsCorrelation },
    options?: { readonly code?: ObsErrorCode },
  ): void {
    assertInVocabulary(point, OBS_FAULT_POINTS, 'fault point')
    const explicitCorrelation = isObsCorrelation(correlationOrOptions)
      ? correlationOrOptions
      : correlationOrOptions?.correlation
    const requestedCode = isObsCorrelation(correlationOrOptions)
      ? options?.code
      : correlationOrOptions?.code ?? options?.code
    const code = requestedCode ?? OBS_FAULT_POINT_CODES[point]
    assertInVocabulary(code, OBS_ERROR_CODE_LIST, 'fault code')
    const resolved = explicitCorrelation ?? this.current()
    if (resolved !== undefined) this.touchOperation(resolved)
    this.metrics.counter('obs_fault_injections_total', { code })
    this.emit('error', `fault point "${point}" fired (${code})`, {
      code,
      ...(resolved === undefined ? {} : { correlation: resolved }),
      fields: { plane: OBS_FAULT_POINT_PLANES[point] },
    })
  }

  /**
   * The telemetry plane's own health: whether any log/metric drop or sink
   * failure happened, with the exact per-kind counts. Never throws;
   * degraded telemetry is a recorded fact, not an error path.
   * @returns degradation flag, per-kind drop counts, and total drops.
   */
  telemetryHealth(): { degraded: boolean; drops: Readonly<Record<string, number>>; totalDrops: number } {
    const logDrops = this.log.dropCounts()
    const metricDrops = this.metrics.droppedObservations
    const drops: Record<string, number> = Object.fromEntries(OBS_DROP_KINDS.map(kind => [
      kind,
      (logDrops[kind] ?? 0) + this.metrics.counterValue('obs_telemetry_dropped_total', { kind }),
    ]))
    drops.metric = (drops.metric ?? 0) + metricDrops
    const totalDrops = Object.values(drops).reduce((sum, value) => sum + value, 0)
    return { degraded: totalDrops > 0, drops, totalDrops }
  }

  /**
   * Fold the telemetry plane's own health into the `process` health plane:
   * any drop marks the process `degraded` with the telemetry code and the
   * exact drop counts (cumulative for the run — a degradation that happened
   * stays reported), a clean run reports `ready`. The main spatial result is
   * never touched either way.
   * @returns the process plane's resulting health.
   */
  reportTelemetryHealth(): ObsPlaneHealth {
    const health = this.telemetryHealth()
    this.reportingTelemetryHealth = true
    try {
      if (!health.degraded) {
        return this.health.report('process', 'ready', { detail: 'telemetry clean' })
      }
      const detail = `telemetry dropped: ${Object.entries(health.drops)
        .filter(([, count]) => count > 0)
        .map(([kind, count]) => `${kind}=${count}`)
        .join(', ')}`
      return this.health.report('process', 'degraded', { detail, code: 'TELEMETRY_DEGRADED' })
    } finally {
      this.reportingTelemetryHealth = false
    }
  }

  /**
   * Assemble the bounded sanitized diagnostic export.
   * @param options - `maxBytes` override for this one export.
   * @returns the export document, formatted JSON text, and UTF-8 byte length.
   */
  exportDiagnostic(options: { maxBytes?: number } = {}): { document: ObsDiagnosticExport; json: string; bytes: number } {
    const result = buildDiagnosticExport(
      {
        log: this.log,
        metrics: this.metrics,
        health: this.health,
        faults: this.faults,
        operations: () => [...this.operations.values()],
        telemetryDrops: () => this.telemetryHealth().drops,
        nowMs: this.clock,
      },
      { maxBytes: options.maxBytes ?? this.maxExportBytes },
    )
    if (result.document.truncated && result.document.truncatedRecords > 0) {
      // The export itself dropped records to fit the budget: that is a
      // counted telemetry drop, never a silent trim.
      this.metrics.countTelemetryDrop('export', result.document.truncatedRecords)
    }
    return result
  }

  /** The method version this runtime reports (pinned by the contract). */
  get methodVersion(): typeof OBSERVABILITY_METHOD_VERSION {
    return OBSERVABILITY_METHOD_VERSION
  }

  /** Canonicalize + validate one scope input, generating the trace id when absent. */
  private resolveCorrelation(input: ObsScopeInput): ObsCorrelation {
    const parent = this.als.getStore()
    const operationRef = input.operationRef ?? buildScopeOperationRef(input)
    const correlation: ObsCorrelation = {
      operationRef,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      ...(input.goalRevision === undefined ? {} : { goalRevision: input.goalRevision }),
      traceId: input.traceId ?? parent?.traceId ?? newTraceId(),
    }
    validateCorrelation(correlation)
    this.touchOperation(correlation)
    return correlation
  }

  /** Index/touch one operation (bounded LRU map; re-touch refreshes recency). */
  private touchOperation(correlation: ObsCorrelation): void {
    const existing = this.operations.get(correlation.operationRef)
    const now = this.clock()
    if (existing !== undefined) {
      existing.lastSeenMs = now
      this.operations.delete(correlation.operationRef)
      this.operations.set(correlation.operationRef, existing)
      return
    }
    if (this.operations.size + 1 > OPERATION_INDEX_CAPACITY) {
      const oldest = this.operations.keys().next().value
      if (oldest !== undefined) this.operations.delete(oldest)
    }
    this.operations.set(correlation.operationRef, {
      correlation,
      logCounts: {},
      firstSeenMs: now,
      lastSeenMs: now,
    })
  }

  /** Bump one indexed operation's stored-record level count. */
  private countIndexedRecord(operationRef: string, level: ObsLogLevel): void {
    const entry = this.operations.get(operationRef)
    if (entry === undefined) return
    entry.logCounts = { ...entry.logCounts, [level]: (entry.logCounts[level] ?? 0) + 1 }
  }
}

function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as { then?: unknown }).then === 'function'
}

function isObsCorrelation(value: unknown): value is ObsCorrelation {
  return typeof value === 'object' && value !== null && 'operationRef' in value && 'traceId' in value
}

/**
 * Build the operationRef from explicit scope parts. Missing parts refuse
 * loudly — the defaulting domain is the caller's explicit choice, never a
 * hidden `?? 'local'`.
 */
function buildScopeOperationRef(input: ObsScopeInput): string {
  if (input.domain === undefined || input.sessionId === undefined || input.sourceCallSeq === undefined) {
    throw new Error('a correlation scope needs either an explicit operationRef or all of domain/sessionId/sourceCallSeq')
  }
  return operationRefOf({ domain: input.domain, sessionId: input.sessionId, sourceCallSeq: input.sourceCallSeq })
}
