/** Scoped pre-step listener that delegates snapshot admission to the spatial-context host. */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from './plugin.ts'
import z from '@deepseek-ai/schemastery'
import { resolveBudgetConfig, type BudgetConfig } from './budget.ts'
import {
  DEFAULT_MAX_RETAINED_OBSERVATIONS,
  createObservationPruningTracker,
  pruneSupersededObservationImages,
  resolveObservationPruningConfig,
  type ObservationPruningConfig,
  type ObservationPruningSummary,
  type ObservationPruningTracker,
  type ResolvedObservationPruningConfig,
} from './observation-pruning.ts'
import { SPATIAL_CONTEXT_PLUGIN_NAME } from './protocol.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Spatial-context snapshot producer. */
    'spatial-context': {
      kind: 'spatial-context'
      plugin: string
      form: 'snapshot'
      sections: readonly { readonly name: string; readonly text: string }[]
    }
  }
}

// Scoped and fallback listeners may load from separate module instances.
const SPATIAL_ADMISSION = Symbol.for('@map-harness/spatial-context/admission')

/** Loader config schema: validated task-budget and observation-pruning overrides. */
export interface SpatialContextAgentConfig {
  /** Task budget overrides; every field is optional over the defaults. */
  budget?: Partial<BudgetConfig>
  /** Deterministic `map_observe` screenshot pruning settings. */
  observationPruning?: ObservationPruningConfig
}

/** Loader config; validation failures fail the plugin at load. */
export const Config: z<SpatialContextAgentConfig> = z.object({
  budget: z.object({
    maxModelSteps: z.number(),
    maxMetaBytes: z.number(),
    maxContextBytes: z.number(),
    maxScanFeatures: z.number(),
    maxElapsedMs: z.number(),
    maxGapRetries: z.number(),
  }) as unknown as z<Partial<BudgetConfig>>,
  observationPruning: z.object({
    enabled: z.boolean(),
    maxRetainedObservations: z.number().min(1).step(1),
  }).hidden(),
}) as z<SpatialContextAgentConfig>

/** Function-plugin name under the Loader. */
export const name = `${SPATIAL_CONTEXT_PLUGIN_NAME}/agent`

/** Required host admission service. */
export const inject: string[] = ['spatialContext']

/**
 * Register the listener. The innermost listener owns admission even when
 * its budget refuses a snapshot. The ownership marker stays off the log.
 * @param ctx - the host fallback or preset scope receiving the listener.
 * @param config - validated plugin config.
 */
export function apply(ctx: Context, config: SpatialContextAgentConfig = {}): void {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new TypeError('spatial-context/agent config must be a plain object')
  }
  const budget = resolveBudgetConfig(config.budget)
  const observationPruning = resolveObservationPruningConfig(config.observationPruning)
  const tracker = createObservationPruningTracker()
  ctx.effect(() => () => {
    tracker.clear()
  }, '@map-harness/spatial-context/agent: pruning-tracker')
  ctx.on('agent/pre-step', async ({ agent, messages, step, signal }, next): Promise<PreStepDecision> => {
    const downstream = await next()
    if (SPATIAL_ADMISSION in downstream) return downstream
    const decision = { ...downstream, [SPATIAL_ADMISSION]: true }
    if (decision.kind === 'reject' || (step === 1 && decision.messages.length === 0)) return decision
    signal.throwIfAborted()
    const frame = ctx.spatialContext.frameOf(agent.session)
    if (frame === undefined || frame.hasObservedMap) {
      pruneSupersededObservationImages(agent.session, observationPruning, tracker)
    }
    if (decision.messages.some(message => message.source.kind === 'spatial-context'
      && message.source.plugin === SPATIAL_CONTEXT_PLUGIN_NAME)) return decision

    const mapSession = resolveMapSession(ctx, agent)
    const admitted = ctx.spatialContext.admitSnapshot(agent.session, messages, budget, mapSession)
    const text = typeof admitted === 'string' || admitted === undefined ? admitted : await admitted
    signal.throwIfAborted()
    if (text === undefined) return decision
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: {
        kind: 'spatial-context',
        plugin: SPATIAL_CONTEXT_PLUGIN_NAME,
        form: 'snapshot',
        sections: [{ name: 'spatial-context', text }],
      },
    })
    const lastClaimedIndex = decision.messages.findLastIndex(message => messages.includes(message))
    return { ...decision, messages: decision.messages.toSpliced(lastClaimedIndex + 1, 0, message) }
  })
}

/**
 * The structural face of the subagent tree service; read by service name so
 * the context unit does not import the subagent package.
 */
interface SubagentTreeService {
  rootOf(caller: unknown): { readonly session: Session } | undefined
}

/**
 * Resolve the session whose map and viewport state should be read for snapshots:
 * delegated subagents read their Lead's root session (falling back to
 * `agent.session` when `subagents` is unmounted, returns no root, or throws
 * `UNAUTHORIZED`), while keeping `decisionFrame` and budget scoped to `agent.session`.
 */
function resolveMapSession(ctx: Context, agent: { readonly session: Session }): Session {
  if (agent.session.header.origin !== 'subagent') return agent.session
  const subagents = (ctx as { get(name: string, strict?: boolean): unknown }).get('subagents', false) as SubagentTreeService | undefined
  if (subagents === undefined) return agent.session
  try {
    return subagents.rootOf(agent)?.session ?? agent.session
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'UNAUTHORIZED') {
      return agent.session
    }
    throw error
  }
}

export {
  DEFAULT_MAX_RETAINED_OBSERVATIONS,
  createObservationPruningTracker,
  pruneSupersededObservationImages,
  resolveObservationPruningConfig,
  type ObservationPruningConfig,
  type ObservationPruningSummary,
  type ObservationPruningTracker,
  type ResolvedObservationPruningConfig,
}
