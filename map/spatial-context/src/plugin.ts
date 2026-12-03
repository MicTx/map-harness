/**
 * Node-half Cordis plugin (host plane): registers the authoritative
 * `decisionFrame` session projection and provides the `spatialContext`
 * service for frame reads, task budgets, and snapshot admission.
 *
 * The agent-plane pre-step listener lives on the `./agent` entry and mounts
 * through the map-analyst preset; this host row mounts through the map-web
 * profile patch. Neither face duplicates the other.
 *
 * @module @map-harness/spatial-context
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { resolveBudgetConfig, type BudgetConfig } from './budget.ts'
import { SPATIAL_CONTEXT_PLUGIN_NAME, type SpatialContextState } from './protocol.ts'
import { spatialContextProjectionDefinition } from './projection.ts'
import type { Session } from '@deepseek-ai/dsh-session'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { createSnapshotAdmission } from './admission.ts'

/** Loader config schema: validated task-budget overrides. */
export interface SpatialContextPluginConfig {
  /** Task budget overrides; every field is optional over the defaults. */
  budget?: Partial<BudgetConfig>
}

/** Loader config; validation failures fail the plugin at load. */
export const Config: z<SpatialContextPluginConfig> = z.object({
  budget: z.object({
    maxModelSteps: z.number(),
    maxMetaBytes: z.number(),
    maxContextBytes: z.number(),
    maxScanFeatures: z.number(),
    maxElapsedMs: z.number(),
    maxGapRetries: z.number(),
  }) as unknown as z<Partial<BudgetConfig>>,
})

/** Function-plugin name under the Loader. */
export const name = SPATIAL_CONTEXT_PLUGIN_NAME

/** Required host services: the session-projection registry this unit joins. */
export const inject: string[] = ['sessionProjections']

/** Cordis service name for the spatial-context host face. */
export const SPATIAL_CONTEXT_SERVICE = 'spatialContext'

/**
 * The `ctx.spatialContext` service provides the tool-facing frame and budget
 * and admission against one Session's committed model surface.
 */
export interface SpatialContextService {
  /** The resolved task budget (validated overrides over the defaults). */
  readonly budget: BudgetConfig
  /**
   * Read one session's authoritative DecisionFrame state.
   * @param session - the live session whose accepted events are folded.
   * @returns the state, or `undefined` when the projection is not mounted.
   */
  frameOf(session: Session): SpatialContextState | undefined
  /**
   * Compute snapshot admission without committing a message.
   * @param session - live Session whose frame and visible history are read.
   * @param claimed - claimed user messages, used only for provisional goals.
   * @param budget - resolved budget of the listener that owns the step.
   * @param mapSession - optional Session whose map and viewport state are read; defaults to `session` (subagents pass the Lead root session).
   * @returns snapshot or budget notice text, or undefined for no injection.
   * A catalog lookup makes the result asynchronous and propagates lookup failures.
   */
  admitSnapshot(session: Session, claimed: readonly UserMessage[], budget: BudgetConfig, mapSession?: Session): string | undefined | Promise<string | undefined>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Map-owned frame, task budget and snapshot admission. */
    spatialContext: SpatialContextService
  }
}

/**
 * Host plugin body: register the projection and provide the service for the
 * process lifetime.
 * @param ctx - the host root context receiving the service.
 * @param config - validated plugin config.
 * @returns when the projection and frame service are ready.
 */
export async function apply(ctx: Context, config: SpatialContextPluginConfig = {}): Promise<void> {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new TypeError('spatial-context config must be a plain object')
  }
  const budget = resolveBudgetConfig(config.budget)
  const projection = await ctx.sessionProjections.register(spatialContextProjectionDefinition)
  const frameOf = (session: Session) => projection.stateOf(session)
  const service: SpatialContextService = {
    budget,
    frameOf,
    admitSnapshot: createSnapshotAdmission(ctx, frameOf),
  }
  ctx.effect(() => ctx.reflect.provide(SPATIAL_CONTEXT_SERVICE, service), '@map-harness/spatial-context: service')
}
