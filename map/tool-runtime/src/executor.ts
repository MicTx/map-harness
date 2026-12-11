/**
 * Pluggable {@link ExecutionStrategy} interface, default {@link EnhancedNativeStrategy}
 * wrapping `dsh-tools/pipeline` & `dsh-tool-registry-native` semantics, and
 * {@link OrchestratedToolExecutor} implementing `ToolExecutor`.
 * @module @map-harness/tool-runtime/executor
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import type {
  ToolBatchInput,
  ToolBatchResult,
  ToolCallResult,
  ToolDefinition,
  ToolBatchWrapper,
} from '@deepseek-ai/dsh-tools'
import { executeToolBatch, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import type { ToolPackRegistry } from './pack.ts'
import type { HybridToolIndex } from './search-index.ts'
import { rewriteNotActivatedResult, type ToolTelemetryCollector } from './middleware.ts'

/** Model-facing native tool schemas produced by a Map execution strategy. */
export interface ToolModelInput {
  readonly schemas: readonly ToolSchema[]
}

/** Callback for one batch through the selected host registry and its accepted declarations. */
export type RunToolBatch = Parameters<ToolBatchWrapper>[1]

/** Strategy plugin interface governing tool schema projection and batch execution. */
export interface ExecutionStrategy {
  /** Unique strategy identifier (for example `'enhanced-native'`). */
  readonly id: string
  /** Project visible capability definitions onto model-facing schemas. */
  describe(tools: readonly ToolDefinition[]): ToolModelInput
  /** Execute a batch of raw model calls and return settled results in model order. */
  execute(input: ToolBatchInput, run?: RunToolBatch): Promise<ToolBatchResult>
}

/**
 * Default execution strategy wrapping `@deepseek-ai/dsh-tools/pipeline`
 * and `@deepseek-ai/dsh-tool-registry-native`.
 */
export class EnhancedNativeStrategy implements ExecutionStrategy {
  readonly id = 'enhanced-native'
  private readonly pipeline: ToolExecutionPipeline
  private readonly maxParallel: () => number

  /**
   * @param ctx - Cordis context owning `tools` and execution policy waterfalls.
   * @param maxParallel - dynamic concurrency limit getter (defaults to 10).
   */
  constructor(
    ctx: Context,
    maxParallel: () => number = () => 10,
  ) {
    this.maxParallel = maxParallel
    this.pipeline = new ToolExecutionPipeline(ctx, {
      get: (name, scope, step) => {
        const definition = ctx.tools.get(name, scope)
        return definition !== undefined && (step?.declares(definition) ?? true) ? definition : undefined
      },
    })
  }

  /**
   * Project visible tool definitions onto model schemas without detaching parameters.
   * @param tools - visible tool definitions for this assembly.
   * @returns model-facing tool schemas.
   */
  describe(tools: readonly ToolDefinition[]): ToolModelInput {
    return { schemas: tools.map(tool => projectToolSchema(tool, false)) }
  }

  /**
   * Execute a raw tool-call batch through the shared `dsh-tools/pipeline` scheduler.
   * @param input - raw model calls, signal, optional agent, step admission, and logging metadata.
   * @param run - shared batch pipeline for a selected root, when installed.
   * @returns settled results, deferred context messages, and turn-conclusion flag.
   */
  execute(input: ToolBatchInput, run?: RunToolBatch): Promise<ToolBatchResult> {
    const maxParallelToolCalls = this.maxParallel()
    return run === undefined
      ? executeToolBatch({ ...input, maxParallelToolCalls }, this.pipeline)
      : run(maxParallelToolCalls)
  }
}

/** Configuration options for {@link OrchestratedToolExecutor}. */
export interface OrchestratedExecutorOptions {
  /** Pack registry used for deferred-tool `TOOL_NOT_ACTIVATED` enrichment. */
  readonly registry: ToolPackRegistry
  /** Optional search index used to suggest alternatives on unknown-tool errors. */
  readonly index?: HybridToolIndex
  /** Optional telemetry collector recording per-call outcomes. */
  readonly telemetry?: ToolTelemetryCollector
  /** Optional predicate determining whether a registered tool is active for an input batch. */
  readonly isToolActive?: (toolName: string, input: ToolBatchInput) => boolean
  /** Dynamic concurrency cap for parallel calls (defaults to 10). */
  readonly maxParallel?: () => number
  /** Initial active strategy id (defaults to `'enhanced-native'`). */
  readonly initialStrategyId?: string
  /** Additional strategies registered at construction time. */
  readonly strategies?: readonly ExecutionStrategy[]
}

/**
 * Pluggable `ToolExecutor` orchestrating registered {@link ExecutionStrategy}
 * implementations with unactivated-tool self-healing and telemetry collection.
 */
export class OrchestratedToolExecutor {
  private readonly strategies = new Map<string, ExecutionStrategy>()
  private currentStrategyId: string
  private readonly registry: ToolPackRegistry
  private readonly index?: HybridToolIndex
  private readonly telemetry?: ToolTelemetryCollector
  private readonly isToolActive?: (toolName: string, input: ToolBatchInput) => boolean

  /**
   * @param ctx - Cordis context owning `tools` and policy waterfalls.
   * @param options - registry, telemetry, active-check callback, and strategy configuration.
   */
  constructor(ctx: Context, options: OrchestratedExecutorOptions) {
    this.registry = options.registry
    if (options.index !== undefined) this.index = options.index
    if (options.telemetry !== undefined) this.telemetry = options.telemetry
    if (options.isToolActive !== undefined) this.isToolActive = options.isToolActive

    const nativeStrategy = new EnhancedNativeStrategy(ctx, options.maxParallel)
    this.strategies.set(nativeStrategy.id, nativeStrategy)
    for (const extra of options.strategies ?? []) {
      this.strategies.set(extra.id, extra)
    }

    const requestedId = options.initialStrategyId ?? nativeStrategy.id
    if (!this.strategies.has(requestedId)) {
      throw new Error(`unknown execution strategy "${requestedId}"`)
    }
    this.currentStrategyId = requestedId
  }

  /**
   * Register an additional {@link ExecutionStrategy}. Rejects duplicate strategy ids.
   * @param strategy - strategy implementation to register.
   * @returns a reversible disposer that removes this strategy (falling back to `'enhanced-native'` if active).
   */
  registerStrategy(strategy: ExecutionStrategy): () => void {
    if (this.strategies.has(strategy.id)) {
      throw new Error(`execution strategy "${strategy.id}" is already registered`)
    }
    this.strategies.set(strategy.id, strategy)
    return () => {
      if (this.strategies.get(strategy.id) !== strategy) return
      this.strategies.delete(strategy.id)
      if (this.currentStrategyId === strategy.id) {
        this.currentStrategyId = 'enhanced-native'
      }
    }
  }

  /**
   * Switch the active execution strategy by id.
   * @param id - identifier of a registered strategy.
   */
  selectStrategy(id: string): void {
    if (!this.strategies.has(id)) {
      throw new Error(`unknown execution strategy "${id}"`)
    }
    this.currentStrategyId = id
  }

  /**
   * Return the currently selected {@link ExecutionStrategy}.
   * @returns the active execution strategy instance.
   */
  activeStrategy(): ExecutionStrategy {
    const strategy = this.strategies.get(this.currentStrategyId)
    if (strategy === undefined) {
      throw new Error(`active execution strategy "${this.currentStrategyId}" is unavailable`)
    }
    return strategy
  }

  /**
   * Project visible tool definitions through the active strategy.
   * @param tools - visible tool definitions.
   * @returns model-facing tool schemas.
   */
  describe(tools: readonly ToolDefinition[]): ToolModelInput {
    return this.activeStrategy().describe(tools)
  }

  /**
   * Execute a raw tool-call batch through the active strategy, normalizing unactivated
   * tool failures and recording telemetry.
   * @param input - raw model call batch and execution metadata.
   * @param run - shared batch pipeline for a selected root, when installed.
   * @returns settled results, deferred contexts, and turn-conclusion flag.
   */
  async execute(input: ToolBatchInput, run?: RunToolBatch): Promise<ToolBatchResult> {
    const strategy = this.activeStrategy()
    const batchStart = performance.now()
    for (const call of input.calls) {
      this.telemetry?.recordStart(call.id)
    }

    const rawBatch = await strategy.execute(input, run)
    const callById = new Map(input.calls.map(call => [call.id, call]))
    let modified = false

    const normalizedResults: ToolCallResult[] = rawBatch.results.map((entry) => {
      const call = callById.get(entry.callId)
      const toolName = call?.name ?? ''
      let result = entry.result

      if (toolName.length > 0 && result.isError) {
        const rewritten = rewriteNotActivatedResult(toolName, result, {
          registry: this.registry,
          isToolActive: () => this.isToolActive?.(toolName, input) ?? false,
          ...(this.index !== undefined ? { index: this.index } : {}),
        })
        if (rewritten !== undefined) {
          result = rewritten
          modified = true
        }
      }

      if (this.telemetry !== undefined && toolName.length > 0) {
        const durationMs = Math.max(0, Math.round((performance.now() - batchStart) * 100) / 100)
        this.telemetry.recordOutcome(toolName, {
          callId: entry.callId,
          ok: !result.isError,
          durationMs,
          ...(result.isError && result.error.info?.code !== undefined
            ? { errorCode: result.error.info.code }
            : {}),
        })
      }

      return result === entry.result ? entry : { callId: entry.callId, result }
    })

    if (!modified) return rawBatch
    return {
      results: normalizedResults,
      additionalContexts: rawBatch.additionalContexts,
      concluded: rawBatch.concluded,
    }
  }
}

export { projectToolSchema }
