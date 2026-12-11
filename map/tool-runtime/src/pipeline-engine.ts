/**
 * Static validator, Kahn's topological wave scheduler, MapShadowAdapter hook,
 * and execution engine for `spatial_pipeline` batches.
 * @module @map-harness/tool-runtime/pipeline-engine
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import type { PipelineCapability, SpatialToolSpec, ToolPackRegistry } from './pack.ts'
import type { HybridToolIndex } from './search-index.ts'
import {
  MAX_PIPELINE_STEPS,
  SPATIAL_PIPELINE_BATCH_META_KIND,
  SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
  STEP_ID_PATTERN,
  extractStepRefs,
  resolveStepArgs,
  type PipelineAtomicity,
  type PipelineStepInput,
  type PipelineStepMetaEntry,
  type PipelineStepStatus,
  type SpatialPipelineBatchMeta,
  type SpatialPipelineInput,
} from './pipeline-protocol.ts'

/** Reserved name of the pipeline meta-tool (rejected recursively inside pipelines). */
export const SPATIAL_PIPELINE_TOOL_NAME = 'spatial_pipeline'

/** Structured pipeline validation/execution error code. */
export type PipelineErrorCode =
  | 'PIPELINE_EMPTY_BATCH'
  | 'PIPELINE_MAX_STEPS_EXCEEDED'
  | 'PIPELINE_DUPLICATE_STEP_ID'
  | 'PIPELINE_INVALID_STEP'
  | 'PIPELINE_RECURSIVE_CALL'
  | 'PIPELINE_UNSUPPORTED_TOOL'
  | 'PIPELINE_UNKNOWN_DEPENDENCY'
  | 'PIPELINE_INVALID_REF'
  | 'PIPELINE_CYCLE'
  | 'TOOL_NOT_ACTIVATED'
  | 'UNKNOWN_TOOL'

/** Typed validation failure thrown when a `spatial_pipeline` batch fails static validation. */
export class PipelineValidationError extends HarnessError {
  constructor(message: string, code: PipelineErrorCode) {
    super(message, code)
    this.name = 'PipelineValidationError'
  }
}

/** Mutable or immutable shadow map state passed across sequential `map-mutation` steps. */
export interface MapShadowContext {
  /** Adapter-owned in-memory shadow state. */
  readonly state: unknown
  /** Current shadow revision (increments monotonically with each applied mutation). */
  readonly revision: number
  /** Outer `spatial_pipeline` `tool/call` sequence number in the Session log, when logged. */
  readonly outerCallSeq?: number
}

/** Outcome produced by {@link MapShadowAdapter.executeMutation}. */
export interface MapShadowStepOutcome {
  /** Canonical JSON output of the mutation step (validated against tool output schema). */
  readonly output: JsonValue
  /** Optional durable metadata (for example `map-change`) emitted by the step. */
  readonly meta?: JsonValue
  /** Updated in-memory shadow state handed to the next mutation step. */
  readonly nextState: unknown
  /** Updated shadow revision after applying this step. */
  readonly nextRevision: number
}

/** Pluggable hook evaluating sequential `'map-mutation'` steps against in-memory shadow state. */
export interface MapShadowAdapter {
  /** Initialize shadow state at the beginning of a pipeline execution. */
  createShadow(context: {
    readonly session?: Session
    readonly outerCallSeq?: number
    readonly agent?: Agent
  }): Promise<MapShadowContext> | MapShadowContext
  /** Execute one `'map-mutation'` step against current shadow state, advancing revision. */
  executeMutation(input: {
    readonly step: PipelineStepInput
    readonly spec: SpatialToolSpec
    readonly resolvedArgs: Record<string, unknown>
    readonly shadow: MapShadowContext
    readonly signal: AbortSignal
    readonly exec: ToolRunContext
  }): Promise<MapShadowStepOutcome>
  /** Roll back uncommitted shadow mutations when an `'atomic'` batch fails. */
  rollback?(shadow: MapShadowContext): Promise<void> | void
  /** Commit accumulated shadow mutations when an `'atomic'` batch succeeds. */
  commit?(
    shadow: MapShadowContext,
    outcomes: readonly MapShadowStepOutcome[],
  ): Promise<JsonValue | undefined> | JsonValue | undefined
}

/** One validated step paired with its resolved spec and full dependency list. */
export interface ValidatedPipelineStep {
  readonly step: PipelineStepInput
  readonly spec: SpatialToolSpec
  readonly dependencies: readonly string[]
  readonly wave: number
}

/** Validated DAG plan ready for wave-based execution. */
export interface ValidatedPipelinePlan {
  readonly atomicity: PipelineAtomicity
  readonly steps: readonly ValidatedPipelineStep[]
  readonly waves: readonly (readonly ValidatedPipelineStep[])[]
  readonly stepById: ReadonlyMap<string, ValidatedPipelineStep>
}

/** Options accepted by {@link validatePipelineBatch}. */
export interface ValidatePipelineOptions {
  /** Pack registry owning tool definitions and capabilities. */
  readonly registry: ToolPackRegistry
  /** Predicate returning whether a registered tool is active for the current session. */
  readonly isToolActive: (toolName: string) => boolean
  /** Maximum permitted steps (defaults to {@link MAX_PIPELINE_STEPS}). */
  readonly maxSteps?: number
  /** Optional index used to enrich unknown-tool diagnostics with close matches. */
  readonly searchIndex?: HybridToolIndex
}

/** Options accepted by {@link executePipelineBatch}. */
export interface ExecutePipelineOptions {
  /** Pack registry owning tool definitions and concurrency policies. */
  readonly registry: ToolPackRegistry
  /** Enclosing ToolRunContext of the `spatial_pipeline` call. */
  readonly exec: ToolRunContext
  /** Maximum parallel `'read'` steps per wave (defaults to 10). */
  readonly maxParallel?: number
  /** Optional shadow adapter for `'map-mutation'` steps; defaults to in-memory revision tracker. */
  readonly mapShadowAdapter?: MapShadowAdapter
  /** Outer `spatial_pipeline` `tool/call` sequence number in the Session log, if logged. */
  readonly outerCallSeq?: number
}

/** Per-step execution record returned inside {@link SpatialPipelineExecutionResult}. */
export interface PipelineStepExecutionRecord {
  readonly id: string
  readonly tool: string
  readonly capability: PipelineCapability
  readonly wave: number
  readonly status: PipelineStepStatus
  readonly durationMs: number
  readonly output?: JsonValue
  readonly meta?: JsonValue
  readonly error?: string
}

/** Complete execution result returned by {@link executePipelineBatch}. */
export interface SpatialPipelineExecutionResult {
  readonly ok: boolean
  readonly atomicity: PipelineAtomicity
  readonly rolledBack: boolean
  readonly initialRevision: number
  readonly finalRevision: number
  readonly stepCount: number
  readonly succeededCount: number
  readonly failedCount: number
  readonly skippedCount: number
  readonly committedMeta?: JsonValue
  readonly steps: readonly PipelineStepExecutionRecord[]
  readonly batchMeta: SpatialPipelineBatchMeta
}

/** Snapshot a tool output value as lossless JSON, or throw a step diagnostic. */
function snapshotStepOutput(stepId: string, toolName: string, rawOutput: unknown): JsonValue {
  const detached = snapshotJsonValue(rawOutput)
  if (detached === undefined) {
    throw new Error(`pipeline step "${stepId}" (${toolName}) returned non-JSON output`)
  }
  return detached as JsonValue
}

/** Default in-memory MapShadowAdapter used when no external map container adapter is attached. */
export function createDefaultMapShadowAdapter(): MapShadowAdapter {
  return {
    createShadow({ outerCallSeq }): MapShadowContext {
      return {
        state: { appliedStepIds: [] as string[] },
        revision: 0,
        ...(outerCallSeq !== undefined ? { outerCallSeq } : {}),
      }
    },
    async executeMutation({ step, spec, resolvedArgs, shadow, signal, exec }): Promise<MapShadowStepOutcome> {
      const stepExec = createStepRunContext(exec, resolvedArgs, signal)
      const rawOutput = await spec.definition.execute(resolvedArgs, stepExec)
      const detached = snapshotStepOutput(step.id, step.tool, rawOutput)
      const nextRevision = shadow.revision + 1
      const prevState = shadow.state !== null && typeof shadow.state === 'object'
        ? shadow.state as { appliedStepIds?: string[] }
        : {}
      const nextState = {
        appliedStepIds: [...(prevState.appliedStepIds ?? []), step.id],
        lastStepId: step.id,
        revision: nextRevision,
        ...(shadow.outerCallSeq !== undefined ? { outerCallSeq: shadow.outerCallSeq } : {}),
      }
      const meta = spec.definition.output.presentationMeta?.(resolvedArgs, detached)
      return {
        output: detached,
        ...(meta !== undefined ? { meta } : {}),
        nextState,
        nextRevision,
      }
    },
  }
}

/** Derive a child {@link ToolRunContext} preserving parent identity and step-scoped signal. */
function createStepRunContext(
  outerExec: ToolRunContext,
  resolvedArgs: Record<string, unknown>,
  signal: AbortSignal,
): ToolRunContext {
  return {
    callId: outerExec.callId,
    rootCallId: outerExec.rootCallId,
    name: outerExec.name,
    arguments: resolvedArgs,
    token: outerExec.token,
    parent: { token: outerExec.token, environment: outerExec.environment },
    signal,
    ...(outerExec.agent !== undefined ? { agent: outerExec.agent } : {}),
    ...(outerExec.toolStep !== undefined ? { toolStep: outerExec.toolStep } : {}),
    deferContext: context => outerExec.deferContext(context),
    concludeTurn: () => outerExec.concludeTurn(),
  }
}

/**
 * Statically validate a `spatial_pipeline` batch and compute its Kahn's topological wave schedule.
 * Rejects invalid sizes, duplicate step ids, recursive `spatial_pipeline` calls, `'unsupported'`
 * tools, unactivated deferred tools (`TOOL_NOT_ACTIVATED`), unknown tools, invalid `$ref` paths,
 * missing dependencies, and dependency cycles before any step executes.
 * @param input - raw pipeline batch input.
 * @param options - registry, activation check, max steps, and optional search index.
 * @returns validated plan partitioned into topological waves.
 */
export function validatePipelineBatch(
  input: SpatialPipelineInput,
  options: ValidatePipelineOptions,
): ValidatedPipelinePlan {
  const maxSteps = options.maxSteps ?? MAX_PIPELINE_STEPS
  const atomicity: PipelineAtomicity = input.atomicity ?? 'atomic'
  const steps = input.steps

  if (!Array.isArray(steps) || steps.length === 0) {
    throw new PipelineValidationError('spatial_pipeline requires at least one step', 'PIPELINE_EMPTY_BATCH')
  }
  if (steps.length > maxSteps) {
    throw new PipelineValidationError(
      `spatial_pipeline received ${steps.length} steps, exceeding maxPipelineSteps (${maxSteps})`,
      'PIPELINE_MAX_STEPS_EXCEEDED',
    )
  }

  const seenIds = new Set<string>()
  const specsByStepId = new Map<string, SpatialToolSpec>()
  const depsByStepId = new Map<string, string[]>()

  for (const step of steps) {
    if (typeof step.id !== 'string' || step.id.length === 0 || !STEP_ID_PATTERN.test(step.id)) {
      throw new PipelineValidationError(
        `pipeline step id "${String(step.id)}" must match ${String(STEP_ID_PATTERN)}`,
        'PIPELINE_INVALID_STEP',
      )
    }
    if (seenIds.has(step.id)) {
      throw new PipelineValidationError(
        `duplicate pipeline step id "${step.id}"`,
        'PIPELINE_DUPLICATE_STEP_ID',
      )
    }
    seenIds.add(step.id)

    if (step.tool === SPATIAL_PIPELINE_TOOL_NAME) {
      throw new PipelineValidationError(
        `step "${step.id}" cannot invoke "${SPATIAL_PIPELINE_TOOL_NAME}" recursively`,
        'PIPELINE_RECURSIVE_CALL',
      )
    }

    const spec = options.registry.getTool(step.tool)
    if (spec === undefined) {
      const suggestions = options.searchIndex?.search(step.tool, { limit: 3 }) ?? []
      const hint = suggestions.length > 0
        ? ` Did you mean: ${suggestions.map(hit => `"${hit.tool.definition.name}" (pack "${hit.pack.id}")`).join(', ')}?`
        : ''
      throw new PipelineValidationError(
        `unknown tool "${step.tool}" in pipeline step "${step.id}".${hint}`,
        'UNKNOWN_TOOL',
      )
    }

    if (!options.isToolActive(step.tool)) {
      const pack = options.registry.packOfTool(step.tool)
      const packHint = pack !== undefined
        ? ` Call tool_activate({ packs: ["${pack.id}"] }) or tool_activate({ tools: ["${step.tool}"] }) before running spatial_pipeline.`
        : ` Call tool_activate({ tools: ["${step.tool}"] }) first.`
      throw new PipelineValidationError(
        `tool "${step.tool}" in pipeline step "${step.id}" is not activated (TOOL_NOT_ACTIVATED).${packHint}`,
        'TOOL_NOT_ACTIVATED',
      )
    }

    if (spec.pipeline === 'unsupported') {
      throw new PipelineValidationError(
        `tool "${step.tool}" in pipeline step "${step.id}" has pipeline capability "unsupported" and cannot run inside spatial_pipeline`,
        'PIPELINE_UNSUPPORTED_TOOL',
      )
    }

    if (step.args === null || typeof step.args !== 'object' || Array.isArray(step.args)) {
      throw new PipelineValidationError(
        `pipeline step "${step.id}" args must be a plain object`,
        'PIPELINE_INVALID_STEP',
      )
    }

    specsByStepId.set(step.id, spec)
  }

  // Build dependency edges from explicit dependsOn and recursive $ref extraction.
  const dependents = new Map<string, string[]>()
  const inDegree = new Map<string, number>()
  for (const step of steps) {
    dependents.set(step.id, [])
    inDegree.set(step.id, 0)
  }

  for (const step of steps) {
    const depSet = new Set<string>()
    for (const explicitDep of step.dependsOn ?? []) {
      if (!seenIds.has(explicitDep)) {
        throw new PipelineValidationError(
          `pipeline step "${step.id}" dependsOn unknown step "${explicitDep}"`,
          'PIPELINE_UNKNOWN_DEPENDENCY',
        )
      }
      if (explicitDep === step.id) {
        throw new PipelineValidationError(
          `pipeline step "${step.id}" cannot depend on itself`,
          'PIPELINE_CYCLE',
        )
      }
      depSet.add(explicitDep)
    }

    const { refs, invalidRefs } = extractStepRefs(step.args)
    if (invalidRefs.length > 0) {
      throw new PipelineValidationError(
        `pipeline step "${step.id}" has invalid $ref "${invalidRefs[0]}" (expected "steps.<stepId>.output" or "steps.<stepId>.output.<path>")`,
        'PIPELINE_INVALID_REF',
      )
    }
    for (const ref of refs) {
      if (!seenIds.has(ref.stepId)) {
        throw new PipelineValidationError(
          `pipeline step "${step.id}" references unknown step "${ref.stepId}" via "${ref.raw}"`,
          'PIPELINE_UNKNOWN_DEPENDENCY',
        )
      }
      if (ref.stepId === step.id) {
        throw new PipelineValidationError(
          `pipeline step "${step.id}" cannot reference its own output via "${ref.raw}"`,
          'PIPELINE_CYCLE',
        )
      }
      depSet.add(ref.stepId)
    }

    const orderedDeps = [...depSet]
    depsByStepId.set(step.id, orderedDeps)
    inDegree.set(step.id, orderedDeps.length)
    for (const dep of orderedDeps) {
      dependents.get(dep)?.push(step.id)
    }
  }

  // Kahn's topological sort grouped by wave (BFS level).
  const stepOrderIndex = new Map<string, number>(steps.map((s, idx) => [s.id, idx]))
  const stepInputById = new Map<string, PipelineStepInput>(steps.map(s => [s.id, s]))

  let currentQueue: string[] = []
  for (const step of steps) {
    if ((inDegree.get(step.id) ?? 0) === 0) {
      currentQueue.push(step.id)
    }
  }

  const waves: ValidatedPipelineStep[][] = []
  const flatSteps: ValidatedPipelineStep[] = []
  const stepById = new Map<string, ValidatedPipelineStep>()
  let processed = 0
  let waveIndex = 0

  while (currentQueue.length > 0) {
    const waveSteps: ValidatedPipelineStep[] = []
    const nextQueue: string[] = []

    for (const stepId of currentQueue) {
      const step = stepInputById.get(stepId)
      const spec = specsByStepId.get(stepId)
      const dependencies = depsByStepId.get(stepId)
      if (step === undefined || spec === undefined || dependencies === undefined) continue

      const validated: ValidatedPipelineStep = {
        step,
        spec,
        dependencies,
        wave: waveIndex,
      }
      waveSteps.push(validated)
      flatSteps.push(validated)
      stepById.set(stepId, validated)
      processed += 1

      for (const childId of dependents.get(stepId) ?? []) {
        const nextDeg = (inDegree.get(childId) ?? 0) - 1
        inDegree.set(childId, nextDeg)
        if (nextDeg === 0) {
          nextQueue.push(childId)
        }
      }
    }

    waves.push(waveSteps)
    nextQueue.sort((a, b) => (stepOrderIndex.get(a) ?? 0) - (stepOrderIndex.get(b) ?? 0))
    currentQueue = nextQueue
    waveIndex += 1
  }

  if (processed !== steps.length) {
    const cycleNodes = steps
      .filter(s => (inDegree.get(s.id) ?? 0) > 0)
      .map(s => s.id)
    throw new PipelineValidationError(
      `spatial_pipeline dependency graph contains a cycle involving: ${cycleNodes.join(', ')}`,
      'PIPELINE_CYCLE',
    )
  }

  return {
    atomicity,
    steps: flatSteps,
    waves,
    stepById,
  }
}

/** Run async tasks concurrently up to `maxParallel`, collecting settled outcomes in input order. */
async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  maxParallel: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const poolSize = Math.max(1, Math.min(maxParallel, items.length))

  const runner = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      const item = items[current]
      if (item === undefined) continue
      results[current] = await worker(item)
    }
  }

  await Promise.all(Array.from({ length: poolSize }, () => runner()))
  return results
}

/**
 * Execute a validated {@link ValidatedPipelinePlan} across topological waves:
 * - `'read'` + concurrency-safe steps in the same wave run in parallel (bounded by `maxParallel`).
 * - `'map-mutation'` steps run sequentially against {@link MapShadowAdapter} advancing shadow revision.
 * - `'publish'` or concurrency-exclusive steps run sequentially.
 * @param plan - statically validated topological wave plan.
 * @param options - runtime registry, outer execution context, concurrency bound, and shadow adapter.
 * @returns structured batch outcome and durable `spatial-pipeline-batch` metadata.
 */
export async function executePipelineBatch(
  plan: ValidatedPipelinePlan,
  options: ExecutePipelineOptions,
): Promise<SpatialPipelineExecutionResult> {
  const maxParallel = Math.max(1, options.maxParallel ?? 10)
  const shadowAdapter = options.mapShadowAdapter ?? createDefaultMapShadowAdapter()
  const signal = options.exec.signal

  let shadow = await shadowAdapter.createShadow({
    ...(options.exec.agent !== undefined ? { agent: options.exec.agent } : {}),
    ...(options.exec.agent?.session !== undefined ? { session: options.exec.agent.session } : {}),
    ...(options.outerCallSeq !== undefined ? { outerCallSeq: options.outerCallSeq } : {}),
  })
  const initialRevision = shadow.revision

  const completedOutputs = new Map<string, JsonValue>()
  const recordsById = new Map<string, PipelineStepExecutionRecord>()
  const mutationOutcomes: MapShadowStepOutcome[] = []
  let atomicAborted = false

  for (const wave of plan.waves) {
    if (atomicAborted || signal.aborted) {
      for (const entry of wave) {
        recordsById.set(entry.step.id, {
          id: entry.step.id,
          tool: entry.step.tool,
          capability: entry.spec.pipeline,
          wave: entry.wave,
          status: 'skipped',
          durationMs: 0,
          error: signal.aborted ? 'Aborted before dispatch' : 'Skipped due to earlier failure in atomic pipeline',
        })
      }
      continue
    }

    // Prepare steps in this wave: check dependency status and resolve $ref arguments.
    interface ReadyStep {
      readonly entry: ValidatedPipelineStep
      readonly resolvedArgs: Record<string, unknown>
    }
    const parallelReads: ReadyStep[] = []
    const sequentialSteps: ReadyStep[] = []

    for (const entry of wave) {
      const failedDep = entry.dependencies.find(depId => recordsById.get(depId)?.status !== 'succeeded')
      if (failedDep !== undefined) {
        recordsById.set(entry.step.id, {
          id: entry.step.id,
          tool: entry.step.tool,
          capability: entry.spec.pipeline,
          wave: entry.wave,
          status: 'skipped',
          durationMs: 0,
          error: `Skipped because dependency "${failedDep}" did not succeed`,
        })
        continue
      }

      let resolvedArgs: Record<string, unknown>
      try {
        resolvedArgs = resolveStepArgs(entry.step.args, completedOutputs)
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        recordsById.set(entry.step.id, {
          id: entry.step.id,
          tool: entry.step.tool,
          capability: entry.spec.pipeline,
          wave: entry.wave,
          status: 'failed',
          durationMs: 0,
          error: message,
        })
        if (plan.atomicity === 'atomic') {
          atomicAborted = true
        }
        continue
      }

      if (atomicAborted) {
        recordsById.set(entry.step.id, {
          id: entry.step.id,
          tool: entry.step.tool,
          capability: entry.spec.pipeline,
          wave: entry.wave,
          status: 'skipped',
          durationMs: 0,
          error: 'Skipped due to earlier failure in atomic pipeline',
        })
        continue
      }

      const isParallelRead = entry.spec.pipeline === 'read'
        && options.registry.resolveConcurrency(entry.spec, resolvedArgs)
      if (isParallelRead) {
        parallelReads.push({ entry, resolvedArgs })
      } else {
        sequentialSteps.push({ entry, resolvedArgs })
      }
    }

    // 1. Run all concurrency-safe `'read'` steps in parallel up to maxParallel.
    if (parallelReads.length > 0 && !atomicAborted) {
      const outcomes = await runWithConcurrencyLimit(
        parallelReads,
        maxParallel,
        async ({ entry, resolvedArgs }): Promise<PipelineStepExecutionRecord> => {
          const startedAt = performance.now()
          try {
            signal.throwIfAborted()
            const stepExec = createStepRunContext(options.exec, resolvedArgs, signal)
            const rawOutput = await entry.spec.definition.execute(resolvedArgs, stepExec)
            const detached = snapshotStepOutput(entry.step.id, entry.step.tool, rawOutput)
            const meta = entry.spec.definition.output.presentationMeta?.(resolvedArgs, detached)
            return {
              id: entry.step.id,
              tool: entry.step.tool,
              capability: entry.spec.pipeline,
              wave: entry.wave,
              status: 'succeeded',
              durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
              output: detached,
              ...(meta !== undefined ? { meta } : {}),
            }
          } catch (error: unknown) {
            return {
              id: entry.step.id,
              tool: entry.step.tool,
              capability: entry.spec.pipeline,
              wave: entry.wave,
              status: 'failed',
              durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
              error: error instanceof Error ? error.message : String(error),
            }
          }
        },
      )

      for (const record of outcomes) {
        recordsById.set(record.id, record)
        if (record.status === 'succeeded' && record.output !== undefined) {
          completedOutputs.set(record.id, record.output)
        } else if (record.status === 'failed' && plan.atomicity === 'atomic') {
          atomicAborted = true
        }
      }
    }

    // 2. Run `'map-mutation'`, `'publish'`, and exclusive `'read'` steps sequentially.
    for (const { entry, resolvedArgs } of sequentialSteps) {
      if (atomicAborted || signal.aborted) {
        recordsById.set(entry.step.id, {
          id: entry.step.id,
          tool: entry.step.tool,
          capability: entry.spec.pipeline,
          wave: entry.wave,
          status: 'skipped',
          durationMs: 0,
          error: signal.aborted ? 'Aborted before dispatch' : 'Skipped due to earlier failure in atomic pipeline',
        })
        continue
      }

      const startedAt = performance.now()
      try {
        signal.throwIfAborted()
        if (entry.spec.pipeline === 'map-mutation') {
          const outcome = await shadowAdapter.executeMutation({
            step: entry.step,
            spec: entry.spec,
            resolvedArgs,
            shadow,
            signal,
            exec: options.exec,
          })
          shadow = {
            state: outcome.nextState,
            revision: outcome.nextRevision,
            ...(shadow.outerCallSeq !== undefined ? { outerCallSeq: shadow.outerCallSeq } : {}),
          }
          mutationOutcomes.push(outcome)
          completedOutputs.set(entry.step.id, outcome.output)
          recordsById.set(entry.step.id, {
            id: entry.step.id,
            tool: entry.step.tool,
            capability: entry.spec.pipeline,
            wave: entry.wave,
            status: 'succeeded',
            durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
            output: outcome.output,
            ...(outcome.meta !== undefined ? { meta: outcome.meta } : {}),
          })
        } else {
          const stepExec = createStepRunContext(options.exec, resolvedArgs, signal)
          const rawOutput = await entry.spec.definition.execute(resolvedArgs, stepExec)
          const detached = snapshotStepOutput(entry.step.id, entry.step.tool, rawOutput)
          const meta = entry.spec.definition.output.presentationMeta?.(resolvedArgs, detached)
          completedOutputs.set(entry.step.id, detached)
          recordsById.set(entry.step.id, {
            id: entry.step.id,
            tool: entry.step.tool,
            capability: entry.spec.pipeline,
            wave: entry.wave,
            status: 'succeeded',
            durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
            output: detached,
            ...(meta !== undefined ? { meta } : {}),
          })
        }
      } catch (error: unknown) {
        recordsById.set(entry.step.id, {
          id: entry.step.id,
          tool: entry.step.tool,
          capability: entry.spec.pipeline,
          wave: entry.wave,
          status: 'failed',
          durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
          error: error instanceof Error ? error.message : String(error),
        })
        if (plan.atomicity === 'atomic') {
          atomicAborted = true
        }
      }
    }
  }

  const orderedRecords = plan.steps.map((entry) => {
    const rec = recordsById.get(entry.step.id)
    if (rec !== undefined) return rec
    return {
      id: entry.step.id,
      tool: entry.step.tool,
      capability: entry.spec.pipeline,
      wave: entry.wave,
      status: 'skipped' as const,
      durationMs: 0,
      error: 'Step did not run',
    }
  })

  const succeededCount = orderedRecords.filter(r => r.status === 'succeeded').length
  const failedCount = orderedRecords.filter(r => r.status === 'failed').length
  const skippedCount = orderedRecords.filter(r => r.status === 'skipped').length
  const allSucceeded = failedCount === 0 && skippedCount === 0

  let rolledBack = false
  let finalRevision = shadow.revision
  let committedMeta: JsonValue | undefined

  if (plan.atomicity === 'atomic' && !allSucceeded) {
    await shadowAdapter.rollback?.(shadow)
    rolledBack = true
    finalRevision = initialRevision
  } else if (mutationOutcomes.length > 0 || allSucceeded) {
    committedMeta = await shadowAdapter.commit?.(shadow, mutationOutcomes)
  }

  const metaSteps: PipelineStepMetaEntry[] = orderedRecords.map((rec) => ({
    id: rec.id,
    tool: rec.tool,
    capability: rec.capability,
    wave: rec.wave,
    status: rec.status,
    durationMs: rec.durationMs,
    ...(rec.meta !== undefined ? { meta: rec.meta } : {}),
    ...(rec.error !== undefined ? { error: rec.error } : {}),
  }))

  const batchMeta: SpatialPipelineBatchMeta = {
    kind: SPATIAL_PIPELINE_BATCH_META_KIND,
    schemaVersion: SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
    ...(options.outerCallSeq !== undefined ? { outerCallSeq: options.outerCallSeq } : {}),
    atomicity: plan.atomicity,
    ok: allSucceeded,
    rolledBack,
    initialRevision,
    finalRevision,
    steps: metaSteps,
  }

  return {
    ok: allSucceeded,
    atomicity: plan.atomicity,
    rolledBack,
    initialRevision,
    finalRevision,
    stepCount: orderedRecords.length,
    succeededCount,
    failedCount,
    skippedCount,
    ...(committedMeta !== undefined ? { committedMeta } : {}),
    steps: orderedRecords,
    batchMeta,
  }
}
