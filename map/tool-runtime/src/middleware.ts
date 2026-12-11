/**
 * Execution middleware:
 * - `TOOL_NOT_ACTIVATED` self-healing interceptor guiding the model to `tool_activate`.
 * - Pluggable compact post-action map feedback hook (`additionalContexts`).
 * - {@link ToolTelemetryCollector} aggregating per-tool and batch metrics.
 * @module @map-harness/tool-runtime/middleware
 */
import { boundContextSummary, createUserMessage, type ContentBlock, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { PostToolDecision, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { SpatialToolSpec, ToolPackRegistry } from './pack.ts'
import type { HybridToolIndex } from './search-index.ts'
import { SPATIAL_PIPELINE_BATCH_META_KIND } from './pipeline-protocol.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Compact post-action map feedback attached after map-mutating tool results. */
    'tool-runtime-map-feedback': {
      kind: 'tool-runtime-map-feedback'
      readonly form: 'notice'
      readonly summary: string
    }
  }
}

/** Error class name recorded when a deferred tool is called before activation. */
export const TOOL_NOT_ACTIVATED_ERROR_NAME = 'ToolNotActivatedError'

/** Machine-routable error code recorded when a deferred tool is called before activation. */
export const TOOL_NOT_ACTIVATED_CODE = 'TOOL_NOT_ACTIVATED'

/** Build actionable self-healing error text for an unactivated deferred tool. */
export function buildNotActivatedGuidance(
  toolName: string,
  registry: ToolPackRegistry,
  index?: HybridToolIndex,
): { readonly message: string; readonly feedback: ContentBlock[] } | undefined {
  const spec = registry.getTool(toolName)
  if (spec !== undefined) {
    const pack = registry.packOfTool(toolName)
    const message = pack !== undefined
      ? `Tool "${toolName}" belongs to deferred pack "${pack.id}" (${pack.title}) and is not activated in this session. Activate it first with tool_activate({ packs: ["${pack.id}"] }) or tool_activate({ tools: ["${toolName}"] }), then retry.`
      : `Tool "${toolName}" is deferred and not activated in this session. Activate it first with tool_activate({ tools: ["${toolName}"] }), then retry.`
    return {
      message,
      feedback: [{ type: 'text', text: `Error: ${message}` }],
    }
  }
  if (index !== undefined) {
    const suggestions = index.search(toolName, { limit: 3 })
    if (suggestions.length > 0) {
      const list = suggestions
        .map(hit => `"${hit.tool.definition.name}" (pack "${hit.pack.id}")`)
        .join(', ')
      const message = `Unknown tool "${toolName}". Closest matching tools: ${list}. Use tool_search or tool_activate before retrying.`
      return {
        message,
        feedback: [{ type: 'text', text: `Error: ${message}` }],
      }
    }
  }
  return undefined
}

/**
 * Rewrite an `UNKNOWN_TOOL` failure result into `TOOL_NOT_ACTIVATED` when `toolName`
 * belongs to a registered deferred pack that has not been activated for the execution.
 * @param toolName - called tool name.
 * @param result - settled tool execution result.
 * @param options - registry, activation check, and optional search index.
 * @returns rewritten failure result when applicable, or `undefined` to leave unchanged.
 */
export function rewriteNotActivatedResult(
  toolName: string,
  result: Readonly<ToolExecutionResult>,
  options: {
    readonly registry: ToolPackRegistry
    readonly isToolActive: () => boolean
    readonly index?: HybridToolIndex
  },
): ToolExecutionResult | undefined {
  if (!result.isError) return undefined
  const code = result.error.info?.code
  if (code !== 'UNKNOWN_TOOL') return undefined
  if (options.registry.getTool(toolName) === undefined) return undefined
  if (options.isToolActive()) return undefined

  const guidance = buildNotActivatedGuidance(toolName, options.registry, options.index)
  if (guidance === undefined) return undefined

  return {
    isError: true,
    content: guidance.feedback,
    error: {
      message: guidance.message,
      info: {
        name: TOOL_NOT_ACTIVATED_ERROR_NAME,
        code: TOOL_NOT_ACTIVATED_CODE,
      },
    },
    ...(result.meta !== undefined ? { meta: result.meta } : {}),
    ...(result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {}),
  }
}

/**
 * Evaluate a `tools/post-execute` step and convert `UNKNOWN_TOOL` errors on
 * unactivated deferred tools into `TOOL_NOT_ACTIVATED` self-healing guidance.
 * @param exec - invocation metadata.
 * @param result - normalized execution outcome.
 * @param options - registry, session activation check, and optional search index.
 * @returns a blocking decision carrying `TOOL_NOT_ACTIVATED`, or `undefined` when unchanged.
 */
export function resolveNotActivatedPostDecision(
  exec: Readonly<ToolExecution>,
  result: Readonly<ToolExecutionResult>,
  options: {
    readonly registry: ToolPackRegistry
    readonly isToolActive: (exec: Readonly<ToolExecution>) => boolean
    readonly index?: HybridToolIndex
  },
): PostToolDecision | undefined {
  if (!result.isError || result.error.info?.code !== 'UNKNOWN_TOOL') return undefined
  if (options.registry.getTool(exec.name) === undefined) return undefined
  if (options.isToolActive(exec)) return undefined

  const guidance = buildNotActivatedGuidance(exec.name, options.registry, options.index)
  if (guidance === undefined) return undefined

  return {
    kind: 'block',
    feedback: guidance.feedback,
    info: {
      name: TOOL_NOT_ACTIVATED_ERROR_NAME,
      code: TOOL_NOT_ACTIVATED_CODE,
    },
  }
}

/** Input handed to a pluggable {@link MapFeedbackProvider}. */
export interface MapFeedbackContext {
  readonly exec: Readonly<ToolExecution>
  readonly result: Readonly<ToolExecutionResult>
  readonly spec?: SpatialToolSpec
}

/** Hook formatting compact post-action map feedback after successful mutations. */
export type MapFeedbackProvider = (context: MapFeedbackContext) => string | undefined

/** Default compact feedback formatter inspecting `map-mutation` or `spatial-pipeline-batch` metadata. */
export function defaultMapFeedbackFormatter(context: MapFeedbackContext): string | undefined {
  const { exec, result, spec } = context
  if (result.isError) return undefined

  const meta = result.meta
  if (meta !== null && typeof meta === 'object' && !Array.isArray(meta)) {
    const record = meta as Record<string, unknown>
    if (record['kind'] === SPATIAL_PIPELINE_BATCH_META_KIND) {
      const initialRev = typeof record['initialRevision'] === 'number' ? record['initialRevision'] : undefined
      const finalRev = typeof record['finalRevision'] === 'number' ? record['finalRevision'] : undefined
      const rolledBack = record['rolledBack'] === true
      if (rolledBack) {
        return `Map pipeline rolled back at revision ${String(initialRev ?? 0)}.`
      }
      if (initialRev !== undefined && finalRev !== undefined && finalRev > initialRev) {
        return `Map updated via spatial_pipeline (revision ${initialRev} -> ${finalRev}).`
      }
      return undefined
    }
    if (spec?.pipeline === 'map-mutation') {
      const rev = typeof record['revision'] === 'number'
        ? record['revision']
        : typeof record['targetRevision'] === 'number'
          ? record['targetRevision']
          : undefined
      if (rev !== undefined) {
        return `Map state updated by ${exec.name} (revision ${rev}).`
      }
    }
  }

  if (spec?.pipeline === 'map-mutation') {
    return `Map state updated by ${exec.name}.`
  }
  return undefined
}

/**
 * Create a durable {@link UserMessage} notice for compact post-action map feedback.
 * @param text - compact feedback text.
 * @returns frozen user message carrying `tool-runtime-map-feedback` source.
 */
export function createMapFeedbackMessage(text: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'tool-runtime-map-feedback',
      form: 'notice',
      summary: boundContextSummary(text),
    },
  })
}

/**
 * Build a `tools/post-execute` decision attaching compact map feedback when applicable.
 * @param context - completed tool execution, result, and optional pack spec.
 * @param provider - optional custom feedback formatter; defaults to {@link defaultMapFeedbackFormatter}.
 * @returns an `accept` decision with `additionalContexts` when feedback is produced, else `undefined`.
 */
export function resolveMapFeedbackPostDecision(
  context: MapFeedbackContext,
  provider?: MapFeedbackProvider,
): PostToolDecision | undefined {
  if (context.result.isError) return undefined
  const text = (provider !== undefined ? provider(context) : undefined)
    ?? defaultMapFeedbackFormatter(context)
  if (text === undefined || text.trim().length === 0) return undefined
  return {
    kind: 'accept',
    additionalContexts: [createMapFeedbackMessage(text.trim())],
  }
}

/** Per-tool aggregated telemetry counters. */
export interface ToolTelemetryEntry {
  readonly toolName: string
  readonly calls: number
  readonly succeeded: number
  readonly failed: number
  readonly notActivated: number
  readonly totalDurationMs: number
  readonly lastCalledAt: number
  readonly lastErrorCode?: string
}

/** Immutable snapshot returned by {@link ToolTelemetryCollector.snapshot}. */
export interface ToolTelemetrySnapshot {
  readonly totalCalls: number
  readonly succeededCalls: number
  readonly failedCalls: number
  readonly notActivatedCalls: number
  readonly totalDurationMs: number
  readonly tools: Readonly<Record<string, ToolTelemetryEntry>>
}

interface MutableTelemetryEntry {
  readonly toolName: string
  calls: number
  succeeded: number
  failed: number
  notActivated: number
  totalDurationMs: number
  lastCalledAt: number
  lastErrorCode?: string
}

/** Collects per-tool and aggregate runtime execution telemetry. */
export class ToolTelemetryCollector {
  private totalCalls = 0
  private succeededCalls = 0
  private failedCalls = 0
  private notActivatedCalls = 0
  private totalDurationMs = 0
  private readonly entries = new Map<string, MutableTelemetryEntry>()
  private readonly activeStarts = new Map<string, number>()

  /**
   * Mark the start timestamp of an invocation keyed by `callId`.
   * @param callId - correlation call identifier.
   */
  recordStart(callId: string): void {
    this.activeStarts.set(callId, performance.now())
  }

  /**
   * Record a settled tool outcome.
   * @param toolName - executed tool name.
   * @param outcome - success/failure status, optional duration (derived from `recordStart` if omitted), and error code.
   */
  recordOutcome(
    toolName: string,
    outcome: {
      readonly callId?: string
      readonly ok: boolean
      readonly durationMs?: number
      readonly errorCode?: string
    },
  ): void {
    let durationMs = outcome.durationMs
    if (durationMs === undefined && outcome.callId !== undefined) {
      const started = this.activeStarts.get(outcome.callId)
      if (started !== undefined) {
        this.activeStarts.delete(outcome.callId)
        durationMs = Math.max(0, Math.round((performance.now() - started) * 100) / 100)
      }
    }
    const elapsed = durationMs ?? 0

    this.totalCalls += 1
    this.totalDurationMs += elapsed
    if (outcome.ok) {
      this.succeededCalls += 1
    } else {
      this.failedCalls += 1
      if (outcome.errorCode === TOOL_NOT_ACTIVATED_CODE) {
        this.notActivatedCalls += 1
      }
    }

    let entry = this.entries.get(toolName)
    if (entry === undefined) {
      entry = {
        toolName,
        calls: 0,
        succeeded: 0,
        failed: 0,
        notActivated: 0,
        totalDurationMs: 0,
        lastCalledAt: 0,
      }
      this.entries.set(toolName, entry)
    }

    entry.calls += 1
    entry.totalDurationMs += elapsed
    entry.lastCalledAt = Date.now()
    if (outcome.ok) {
      entry.succeeded += 1
    } else {
      entry.failed += 1
      if (outcome.errorCode === TOOL_NOT_ACTIVATED_CODE) {
        entry.notActivated += 1
      }
      if (outcome.errorCode !== undefined) {
        entry.lastErrorCode = outcome.errorCode
      }
    }
  }

  /**
   * Read telemetry for a single tool name.
   * @param toolName - registered or called tool name.
   * @returns a detached telemetry entry, or `undefined` if never called.
   */
  getToolMetrics(toolName: string): ToolTelemetryEntry | undefined {
    const entry = this.entries.get(toolName)
    if (entry === undefined) return undefined
    return {
      toolName: entry.toolName,
      calls: entry.calls,
      succeeded: entry.succeeded,
      failed: entry.failed,
      notActivated: entry.notActivated,
      totalDurationMs: Math.round(entry.totalDurationMs * 100) / 100,
      lastCalledAt: entry.lastCalledAt,
      ...(entry.lastErrorCode !== undefined ? { lastErrorCode: entry.lastErrorCode } : {}),
    }
  }

  /**
   * Take an immutable snapshot of all collected telemetry metrics.
   * @returns aggregate and per-tool counters.
   */
  snapshot(): ToolTelemetrySnapshot {
    const tools: Record<string, ToolTelemetryEntry> = {}
    for (const [name] of this.entries) {
      const entry = this.getToolMetrics(name)
      if (entry !== undefined) {
        tools[name] = entry
      }
    }
    return {
      totalCalls: this.totalCalls,
      succeededCalls: this.succeededCalls,
      failedCalls: this.failedCalls,
      notActivatedCalls: this.notActivatedCalls,
      totalDurationMs: Math.round(this.totalDurationMs * 100) / 100,
      tools,
    }
  }

  /** Reset all collected telemetry counters. */
  reset(): void {
    this.totalCalls = 0
    this.succeededCalls = 0
    this.failedCalls = 0
    this.notActivatedCalls = 0
    this.totalDurationMs = 0
    this.entries.clear()
    this.activeStarts.clear()
  }
}
