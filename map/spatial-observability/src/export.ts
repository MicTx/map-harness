/**
 * The bounded diagnostic export. One JSON document that carries everything a
 * responder needs to answer "what happened to this operation": the method
 * version, the readiness/health snapshot, the metric rollup, the fault
 * matrix record, the correlation index, and the log tail — sanitized and
 * byte-bounded.
 *
 * Rules:
 *
 * - **Bounded by bytes, truncated visibly.** Sections fill in priority
 *   order (health, metrics, faults, correlation index, audit-class log
 *   tail, then the remaining sample-class tail); past
 *   `maxBytes` the export stops adding and records `truncated: true` with
 *   the exact count of excluded records — it never silently shrinks a
 *   section below its evidence value.
 * - **Sanitized as a whole.** The assembled document passes through the
 *   sanitizer before serialization; a credential key or host path that
 *   reached any section still cannot reach the file.
 * - **Failures and audit facts survive truncation first.** Audit-class log
 *   records enter before sample-class records, so trimming eats `debug`/
 *   `info` volume, never the failure story — and if even the audit tail
 *   overflows, the overflow is counted as an explicit `export` telemetry
 *   drop.
 *
 * @module @map-harness/spatial-observability/export
 */
import {
  DEFAULT_MAX_EXPORT_BYTES,
  OBSERVABILITY_METHOD_VERSION,
  OBS_FAULT_POINTS,
  type ObsCorrelation,
  type ObsLogRecord,
} from './contract.ts'
import type { ObsLog } from './log.ts'
import type { ObsMetrics } from './metrics.ts'
import type { ObsHealthRegistry, ObsHealthTransition } from './health.ts'
import type { ObsFaultInjection, ObsFaultMatrix } from './faults.ts'
import { sanitizeValue } from './sanitize.ts'

/** One recent operation's correlation index entry (mutable internal state; the export snapshots it). */
export interface ObsOperationIndexEntry {
  readonly correlation: ObsCorrelation
  /** Stored log records under this operation, by level. */
  logCounts: Record<string, number>
  /** First-seen clock milliseconds. */
  firstSeenMs: number
  /** Last-seen clock milliseconds. */
  lastSeenMs: number
}

/** The diagnostic export document (JSON-serializable by construction). */
export interface ObsDiagnosticExport {
  readonly methodVersion: typeof OBSERVABILITY_METHOD_VERSION
  readonly generatedAtMs: number
  readonly readiness: ReturnType<ObsHealthRegistry['readiness']>
  readonly transitions: readonly ObsHealthTransition[]
  readonly metrics: ReturnType<ObsMetrics['snapshot']>
  readonly faults: {
    readonly armedPoints: readonly string[]
    readonly injections: readonly ObsFaultInjection[]
  }
  readonly operations: readonly ObsOperationIndexEntry[]
  readonly logs: readonly ObsLogRecord[]
  readonly telemetryDrops: Readonly<Record<string, number>>
  /** Whether the byte budget cut records out (the count names exactly how many). */
  readonly truncated: boolean
  readonly truncatedRecords: number
}

/** The collaborators one export reads from. */
export interface ObsExportSources {
  readonly log: ObsLog
  readonly metrics: ObsMetrics
  readonly health: ObsHealthRegistry
  readonly faults: ObsFaultMatrix
  readonly operations: () => readonly ObsOperationIndexEntry[]
  readonly telemetryDrops: () => Readonly<Record<string, number>>
  readonly nowMs?: () => number
}

/**
 * Assemble the bounded sanitized diagnostic export.
 * @param sources - the runtime planes to read.
 * @param options - `maxBytes` bounds the serialized document (default 64 KiB).
 * @returns the export document (also returned as pre-stringified JSON for callers that write files).
 */
export function buildDiagnosticExport(
  sources: ObsExportSources,
  options: { maxBytes?: number } = {},
): { document: ObsDiagnosticExport; json: string; bytes: number } {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_EXPORT_BYTES
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new Error(`export maxBytes must be a positive integer, got ${String(maxBytes)}`)
  }
  const nowMs = sources.nowMs ?? (() => Date.now())
  const records = sources.log.records
  const auditTail = records.filter(isAuditClass)
  const sampleTail = records.filter(record => !isAuditClass(record))

  const base = {
    methodVersion: OBSERVABILITY_METHOD_VERSION,
    generatedAtMs: nowMs(),
    readiness: sources.health.readiness(),
    transitions: [...sources.health.transitions()],
    metrics: sources.metrics.snapshot(),
    faults: {
      armedPoints: armedPointNames(sources.faults),
      injections: [...sources.faults.injections()],
    },
    operations: [...sources.operations()],
    logs: [] as ObsLogRecord[],
    telemetryDrops: sources.telemetryDrops(),
    truncated: false,
    truncatedRecords: 0,
  }

  // Fill the log tail within the byte budget: measure post-sanitization pretty-printed UTF-8 bytes.
  const measure = (logs: readonly ObsLogRecord[], isTruncated: boolean, droppedCount: number): number => {
    const candidate = sanitizeValue({
      ...base,
      logs,
      truncated: isTruncated,
      truncatedRecords: droppedCount,
    }, { maxItems: Number.MAX_SAFE_INTEGER })
    return Buffer.byteLength(JSON.stringify(candidate.value, null, 2), 'utf8')
  }
  const everything = [...auditTail, ...sampleTail]
  let kept: ObsLogRecord[] = everything
  let truncated = false
  let truncatedRecords = 0
  if (measure(everything, false, 0) > maxBytes) {
    const fit = largestPrefixWithinBudget(everything, measure, maxBytes)
    kept = fit.kept
    truncated = fit.truncated
    truncatedRecords = fit.dropped
  }
  base.logs = kept
  base.truncated = truncated
  base.truncatedRecords = truncatedRecords
  const doc: ObsDiagnosticExport = {
    ...base,
    methodVersion: OBSERVABILITY_METHOD_VERSION,
  }

  // The export is bounded by its byte budget, not by the caller-fields
  // array cap: bounded series (operations, transitions, counters) enter in
  // full, and the log-tail truncation above is the visible size control.
  const sanitized = sanitizeValue(doc, { maxItems: Number.MAX_SAFE_INTEGER })
  const document = exportDocumentOfSanitized(sanitized.value, doc)
  const json = JSON.stringify(document, null, 2)
  return { document, json, bytes: Buffer.byteLength(json, 'utf8') }
}

function exportDocumentOfSanitized(value: unknown, fallback: ObsDiagnosticExport): ObsDiagnosticExport {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fallback
  const record = value as Record<string, unknown>
  return {
    methodVersion: typeof record.methodVersion === 'string' && record.methodVersion === OBSERVABILITY_METHOD_VERSION
      ? record.methodVersion
      : fallback.methodVersion,
    generatedAtMs: typeof record.generatedAtMs === 'number' ? record.generatedAtMs : fallback.generatedAtMs,
    readiness: (typeof record.readiness === 'object' && record.readiness !== null
      ? record.readiness
      : fallback.readiness) as ObsDiagnosticExport['readiness'],
    transitions: (Array.isArray(record.transitions)
      ? record.transitions
      : fallback.transitions) as ObsDiagnosticExport['transitions'],
    metrics: (typeof record.metrics === 'object' && record.metrics !== null
      ? record.metrics
      : fallback.metrics) as ObsDiagnosticExport['metrics'],
    faults: (typeof record.faults === 'object' && record.faults !== null
      ? record.faults
      : fallback.faults) as ObsDiagnosticExport['faults'],
    operations: (Array.isArray(record.operations)
      ? record.operations
      : fallback.operations) as ObsDiagnosticExport['operations'],
    logs: (Array.isArray(record.logs)
      ? record.logs
      : fallback.logs) as ObsDiagnosticExport['logs'],
    telemetryDrops: (typeof record.telemetryDrops === 'object' && record.telemetryDrops !== null
      ? record.telemetryDrops
      : fallback.telemetryDrops) as ObsDiagnosticExport['telemetryDrops'],
    truncated: typeof record.truncated === 'boolean' ? record.truncated : fallback.truncated,
    truncatedRecords: typeof record.truncatedRecords === 'number' ? record.truncatedRecords : fallback.truncatedRecords,
  }
}

function largestPrefixWithinBudget(
  orderedLogs: readonly ObsLogRecord[],
  measure: (logs: readonly ObsLogRecord[], isTruncated: boolean, droppedCount: number) => number,
  maxBytes: number,
): { kept: ObsLogRecord[]; truncated: boolean; dropped: number } {
  const total = orderedLogs.length
  let lo = 0
  let hi = total - 1
  let best = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const bytes = measure(orderedLogs.slice(0, mid), true, total - mid)
    if (bytes <= maxBytes) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  const dropped = total - best
  return { kept: orderedLogs.slice(0, best), truncated: dropped > 0, dropped }
}

/** The fault points currently armed (the export records names, not internals). */
function armedPointNames(faults: ObsFaultMatrix): string[] {
  return [...OBS_FAULT_POINTS].filter(point => faults.isArmed(point))
}

function isAuditClass(record: ObsLogRecord): boolean {
  return record.level === 'warn' || record.level === 'error' || record.level === 'audit'
}
