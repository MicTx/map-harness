/**
 * Durable session-replayed tool activation projection and active-tool checks.
 * @module @map-harness/tool-runtime/activation-projection
 */
import { SessionId, type Session, type SessionEvent, type SessionStore } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { ToolPackRegistry } from './pack.ts'

/** Durable `tool/result.meta` kind written by `tool_activate`. */
export const TOOL_ACTIVATION_META_KIND = 'tool-activation'

/** Current wire schema version for {@link ToolActivationMeta}. */
export const TOOL_ACTIVATION_SCHEMA_VERSION = 1

/** Projection key registered on `ctx.sessionProjections`. */
export const TOOL_ACTIVATION_PROJECTION_KEY = 'toolActivation'

/** Exposure mode governing whether deferred tools require explicit activation. */
export type ToolExposureMode = 'progressive' | 'all'

/** Durable metadata payload emitted by `tool_activate` on `tool/result.meta`. */
export interface ToolActivationMeta {
  readonly kind: typeof TOOL_ACTIVATION_META_KIND
  readonly schemaVersion: typeof TOOL_ACTIVATION_SCHEMA_VERSION
  readonly activatedPacks: readonly string[]
  readonly activatedTools: readonly string[]
}

/** Monotonic ordered projection state of activated packs and tools for one Session. */
export interface ToolActivationState {
  readonly activatedPacks: readonly string[]
  readonly activatedTools: readonly string[]
}

/** Zod validator for durable `tool-activation` v1 result metadata. */
export const toolActivationMetaSchema: z.ZodType<ToolActivationMeta> = z.object({
  kind: z.literal(TOOL_ACTIVATION_META_KIND),
  schemaVersion: z.literal(TOOL_ACTIVATION_SCHEMA_VERSION),
  activatedPacks: z.array(z.string().min(1)).readonly(),
  activatedTools: z.array(z.string().min(1)).readonly(),
}).readonly()

/** Zod validator for persisted {@link ToolActivationState} projection checkpoints. */
export const toolActivationStateSchema: z.ZodType<ToolActivationState> = z.object({
  activatedPacks: z.array(z.string().min(1)).readonly(),
  activatedTools: z.array(z.string().min(1)).readonly(),
}).readonly()

/**
 * Decode and validate a candidate `tool/result.meta` value as `tool-activation` v1.
 * @param meta - untrusted metadata value from a tool result event.
 * @returns validated activation metadata, or `undefined` when absent or unrelated.
 */
export function parseToolActivationMeta(meta: unknown): ToolActivationMeta | undefined {
  const parsed = toolActivationMetaSchema.safeParse(meta)
  return parsed.success ? parsed.data : undefined
}

/** Merge new items monotonically into an ordered list; returns the original array when unchanged. */
function appendUniqueOrdered(existing: readonly string[], additions: readonly string[]): readonly string[] {
  if (additions.length === 0) return existing
  const seen = new Set(existing)
  const appended: string[] = []
  for (const item of additions) {
    if (!seen.has(item)) {
      seen.add(item)
      appended.push(item)
    }
  }
  if (appended.length === 0) return existing
  return [...existing, ...appended]
}

/** Initial empty activation state for a new Session. */
export function initialToolActivationState(): ToolActivationState {
  return { activatedPacks: [], activatedTools: [] }
}

/**
 * Pure transition folding one committed Session event into {@link ToolActivationState}.
 * Only non-error `tool/result` events carrying valid `tool-activation` v1 metadata advance state.
 * Unrelated or no-op events return the exact previous state reference (`Object.is`).
 * @param state - previous activation projection state.
 * @param event - next committed session event.
 * @returns next activation state, or the identical `state` reference when unchanged.
 */
export function applyToolActivationEvent(
  state: ToolActivationState,
  event: SessionEvent,
): ToolActivationState {
  if (event.type !== 'tool/result') return state
  if (event.data.message.isError === true || event.data.error !== undefined) return state
  const meta = parseToolActivationMeta(event.data.meta)
  if (meta === undefined) return state

  const nextPacks = appendUniqueOrdered(state.activatedPacks, meta.activatedPacks)
  const nextTools = appendUniqueOrdered(state.activatedTools, meta.activatedTools)
  if (nextPacks === state.activatedPacks && nextTools === state.activatedTools) {
    return state
  }
  return {
    activatedPacks: nextPacks,
    activatedTools: nextTools,
  }
}

/**
 * Host-only `dsh-session-projection` unit replaying tool/pack activations across
 * live turns, checkpoints, and session restarts.
 */
export const toolActivationProjectionDefinition: ProjectionDefinition<
  typeof TOOL_ACTIVATION_PROJECTION_KEY,
  ToolActivationState
> = {
  key: TOOL_ACTIVATION_PROJECTION_KEY,
  stateVersion: 1,
  stateSchema: toolActivationStateSchema,
  init: () => initialToolActivationState(),
  apply: applyToolActivationEvent,
}

/** Function resolving a session id to its current {@link ToolActivationState}. */
export type ToolActivationResolver = (sessionId: string) => ToolActivationState | undefined

/** Active fiber-owned resolvers registered by mounted {@link ToolRuntimeService} instances. */
const activeResolvers = new Set<ToolActivationResolver>()

/**
 * Register a session-id activation lookup for the lifetime of a caller-owned effect.
 * @param resolver - lookup returning the activation state for a live session id.
 * @returns an idempotent disposer that unregisters the lookup.
 */
export function registerActivationResolver(resolver: ToolActivationResolver): () => void {
  activeResolvers.add(resolver)
  return () => {
    activeResolvers.delete(resolver)
  }
}

/**
 * Create a {@link ToolActivationResolver} backed by a {@link SessionStore} and projection handle.
 * @param sessions - session store containing live sessions.
 * @param handle - registered projection handle for `toolActivation`.
 * @returns resolver reading the session's current activation projection state.
 */
export function createStoreActivationResolver(
  sessions: SessionStore,
  handle: ProjectionHandle<ToolActivationState>,
): ToolActivationResolver {
  return (sessionId: string) => {
    const session = sessions.get(SessionId(sessionId))
    return session === undefined ? undefined : handle.stateOf(session)
  }
}

/** Optional explicit state source accepted by {@link isToolActive}. */
export type ToolActivationSource =
  | ToolActivationState
  | ToolActivationResolver
  | { readonly session: Session; readonly handle: ProjectionHandle<ToolActivationState> }

function isActivationState(value: ToolActivationSource): value is ToolActivationState {
  return typeof value === 'object'
    && 'activatedPacks' in value
    && 'activatedTools' in value
}

function resolveActivationState(
  sessionId: string,
  source?: ToolActivationSource,
): ToolActivationState | undefined {
  if (source !== undefined) {
    if (typeof source === 'function') return source(sessionId)
    if (isActivationState(source)) return source
    return source.session.id === sessionId ? source.handle.stateOf(source.session) : undefined
  }
  for (const resolver of activeResolvers) {
    const state = resolver(sessionId)
    if (state !== undefined) return state
  }
  return undefined
}

/**
 * Determine whether a tool registered in `registry` is currently active for a session.
 * Core tools are always active; in `'all'` exposure mode, every registered tool is active;
 * in `'progressive'` mode, deferred tools require either the tool name or its owning pack id
 * to appear in the session's folded `toolActivation` state.
 * @param sessionId - target session identifier.
 * @param toolName - registered tool name to test.
 * @param registry - ToolPack registry owning the tool specification.
 * @param exposureMode - runtime exposure mode (`'progressive'` or `'all'`).
 * @param source - optional explicit activation state, resolver, or `{ session, handle }` pair.
 * @returns `true` if the tool is registered and active for the session.
 */
export function isToolActive(
  sessionId: SessionId | string,
  toolName: string,
  registry: ToolPackRegistry,
  exposureMode: ToolExposureMode,
  source?: ToolActivationSource,
): boolean {
  const spec = registry.getTool(toolName)
  if (spec === undefined) return false
  if (exposureMode === 'all') return true
  if (spec.exposure === 'core') return true

  const state = resolveActivationState(sessionId, source)
  if (state === undefined) return false
  if (state.activatedTools.includes(toolName)) return true
  const pack = registry.packOfTool(toolName)
  return pack !== undefined && state.activatedPacks.includes(pack.id)
}
