/**
 * Team-scope isolation helpers for spatial tools: identify subagent callers,
 * resolve the Lead agent's root session for read-only map access, and deny
 * Lead-only visible map mutations from subagent teammates.
 * @module @map-harness/map-tools/team-scope
 */
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { MAP_MUTATION_TOOL_NAMES, MAP_PENDING_TOOL_NAMES } from '@map-harness/map-container'
import { serviceOf } from './service-context.ts'
import { SpatialError } from './spatial-errors.ts'
import type { SpatialToolName } from './spatial-catalog.ts'

function unwrapProxyTargetName(name: string, rawArguments: unknown): string {
  if (name !== 'spatial_tool_call') return name
  let parsed: unknown = rawArguments
  if (typeof rawArguments === 'string') {
    try {
      parsed = JSON.parse(rawArguments)
    } catch (malformedProxyArguments) {
      void malformedProxyArguments
      return name
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return name
  const target = (parsed as { readonly name?: unknown }).name
  return typeof target === 'string' && target.length > 0 ? target : name
}

/** Lead-only spatial tools denied to subagent teammates to keep visible map state Lead-owned. */
export const LEAD_ONLY_MAP_TOOL_NAMES: ReadonlySet<SpatialToolName> = new Set([
  ...MAP_MUTATION_TOOL_NAMES,
  ...MAP_PENDING_TOOL_NAMES,
  'map_observe',
  'map_save',
  'decision_update',
])

/**
 * Whether a tool name modifies or captures Lead-owned map or decision state.
 * @param name - candidate tool name.
 * @returns `true` when subagent callers must be denied.
 */
export function isLeadOnlyMapTool(name: string): boolean {
  return (LEAD_ONLY_MAP_TOOL_NAMES as ReadonlySet<string>).has(name)
}

/** The live session object owned by an agent tool execution. */
export type MapToolSession = NonNullable<ToolExecution['agent']>['session']

/** Denial message returned when a subagent teammate calls a Lead-only map tool. */
export const TEAMMATE_MAP_WRITE_DENIAL =
  'teammates have read-only access to the lead map; return artifacts or geometry to the lead agent to update the visible map'

/** Check whether an error is a SubagentError with `UNAUTHORIZED` code without cross-bundle instanceof fragility. */
function isUnauthorizedSubagentError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const record = error as { readonly name?: unknown; readonly code?: unknown }
  return record.name === 'SubagentError' && record.code === 'UNAUTHORIZED'
}

/**
 * Determine whether a tool execution originates from a subagent caller.
 * @param exec - tool execution metadata carrying the optional calling agent.
 * @returns `true` when the calling agent's session origin is `'subagent'`.
 */
export function isSubagentCaller(exec: Pick<ToolExecution, 'agent'>): boolean {
  const session = exec.agent?.session as { readonly header?: { readonly origin?: unknown } } | undefined
  return session?.header?.origin === 'subagent'
}

/**
 * Resolve the session to read map container state from. Subagent callers resolve
 * the Lead root agent's session through `ctx.subagents.rootOf(...)` (falling
 * back to their own session if unauthorized or if the subagent service is
 * absent); root callers use their own session.
 * @param exec - tool execution carrying the calling agent.
 * @returns the readable session whose map projection should be queried.
 * @throws {SpatialError} when no valid agent session caller is present.
 */
export function resolveMapReadSession(exec: Pick<ToolExecution, 'agent'>): MapToolSession {
  const agent = exec.agent
  const session = agent?.session
  if (agent === undefined || session === undefined || typeof session.id !== 'string') {
    throw new SpatialError('INVALID_ARGUMENT', 'map tools require an agent session caller')
  }
  if (!isSubagentCaller(exec)) return session
  const subagents = serviceOf<Pick<SubagentRuntime, 'rootOf'>>(exec, 'subagents')
  if (subagents === undefined) return session
  try {
    return subagents.rootOf(agent).session
  } catch (error: unknown) {
    if (isUnauthorizedSubagentError(error)) return session
    throw error
  }
}

/**
 * ToolRuntime guard enforcing teammate read-only access to the Lead's visible
 * map: subagent callers are denied on {@link LEAD_ONLY_MAP_TOOL_NAMES} while
 * keeping read, compute, catalog, and `map_run_code` tools available. Mixed
 * `spatial_pipeline` batches are reserved for the Lead.
 * @param exec - pending tool execution metadata.
 * @returns denial message for Lead-only tools called by a subagent, or `undefined`.
 */
export function teammateMapWriteGuard(exec: Pick<ToolExecution, 'agent' | 'name' | 'arguments'>): string | undefined {
  const targetName = unwrapProxyTargetName(exec.name, exec.arguments)
  if (isSubagentCaller(exec) && (targetName === 'spatial_pipeline' || isLeadOnlyMapTool(targetName))) {
    return TEAMMATE_MAP_WRITE_DENIAL
  }
  return undefined
}
