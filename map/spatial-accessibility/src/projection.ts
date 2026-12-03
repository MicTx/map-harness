/**
 * The `spatialAccessibility` session projection: the pure fold that pairs a
 * `run_submit` call with its result, giving the run tool the durable
 * `sourceCallSeq` its `operationRef` must cite — the same trusted-binding
 * discipline the catalog publish tools apply. State is plain JSON (ordered
 * array, bounded) so the projection cache can checkpoint it, and results
 * without a pending entry change nothing.
 *
 * @module @map-harness/spatial-accessibility/projection
 */
import { z } from 'zod'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

/** Persisted-state generation of this unit; changing the shape bumps it. */
export const SPATIAL_ACCESSIBILITY_STATE_VERSION = 1

/** The tool whose calls create pending run-submit entries. */
export const RUN_SUBMIT_TOOL_NAME = 'run_submit'

/** Maximum pending run-submit calls retained (oldest evicted into a no-op). */
export const MAX_PENDING_RUN_CALLS = 64

/** One unsettled run-submit call between its `tool/call` and `tool/result`. */
export interface PendingRunCall {
  readonly callId: string
  /** Seq of the accepted `tool/call`; the trusted submit identity. */
  readonly callSeq: number
  readonly name: string
}

/** The plain-JSON persisted state of the `spatialAccessibility` projection. */
export interface SpatialAccessibilityProjectionState {
  readonly stateVersion: typeof SPATIAL_ACCESSIBILITY_STATE_VERSION
  readonly pendingCalls: readonly PendingRunCall[]
}

const stateSchema = z.object({
  stateVersion: z.literal(SPATIAL_ACCESSIBILITY_STATE_VERSION),
  pendingCalls: z.array(z.object({
    callId: z.string().min(1),
    callSeq: z.number().int().nonnegative(),
    name: z.string().min(1),
  }).strict()),
}).strict()

/**
 * The initial plain-JSON state for a fresh session.
 * @returns the initial spatial accessibility projection state.
 */
export function initialSpatialAccessibilityState(): SpatialAccessibilityProjectionState {
  return { stateVersion: SPATIAL_ACCESSIBILITY_STATE_VERSION, pendingCalls: [] }
}

/** Extract PTC sub-call identity from a `tool/ptc-dispatch-start` or `tool/ptc-dispatch` payload. */
function ptcSubCallOf(data: object): { readonly subCallId: string; readonly name?: string } | undefined {
  if (!('subCallId' in data) || typeof data.subCallId !== 'string' || data.subCallId.length === 0) return undefined
  if ('name' in data && typeof data.name === 'string') return { subCallId: data.subCallId, name: data.name }
  return { subCallId: data.subCallId }
}

/** Add one pending run-submit entry when `name` matches `RUN_SUBMIT_TOOL_NAME`. */
function appendPendingRun(state: SpatialAccessibilityProjectionState, callId: string, callSeq: number, name: string): SpatialAccessibilityProjectionState {
  if (name !== RUN_SUBMIT_TOOL_NAME) return state
  const entry: PendingRunCall = { callId, callSeq, name }
  const pendingCalls = state.pendingCalls.length >= MAX_PENDING_RUN_CALLS
    ? [...state.pendingCalls.slice(1), entry]
    : [...state.pendingCalls, entry]
  return { ...state, pendingCalls }
}

/** Consume one pending run-submit entry by `callId`, or keep state unchanged if unpaired. */
function clearPendingRun(state: SpatialAccessibilityProjectionState, callId: string | undefined): SpatialAccessibilityProjectionState {
  if (callId === undefined || !state.pendingCalls.some(pending => pending.callId === callId)) return state
  return { ...state, pendingCalls: state.pendingCalls.filter(pending => pending.callId !== callId) }
}

/** Fold PTC sub-dispatch events for `run_submit` into the pending-call set. */
function foldSpatialAccessibilityPtcEvent(
  state: SpatialAccessibilityProjectionState,
  event: { readonly type: string; readonly seq: number; readonly data: object },
): SpatialAccessibilityProjectionState {
  if (event.type === 'tool/ptc-dispatch-start') {
    const ptc = ptcSubCallOf(event.data)
    if (ptc === undefined || ptc.name === undefined) return state
    return appendPendingRun(state, ptc.subCallId, event.seq, ptc.name)
  }
  if (event.type === 'tool/ptc-dispatch') {
    const ptc = ptcSubCallOf(event.data)
    return ptc === undefined ? state : clearPendingRun(state, ptc.subCallId)
  }
  return state
}

/** Unwrap a proxied `spatial_tool_call` event to its target tool name for pending-run pairing. */
function unwrapSpatialToolName(name: string, rawArguments: unknown): string {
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

/** The `spatialAccessibility` projection unit registered on `ctx.sessionProjections`. */
export const spatialAccessibilityProjectionDefinition = {
  key: 'spatialAccessibility',
  stateVersion: SPATIAL_ACCESSIBILITY_STATE_VERSION,
  stateSchema: stateSchema as unknown as z.ZodType<SpatialAccessibilityProjectionState>,
  init: () => initialSpatialAccessibilityState(),
  apply: (state: SpatialAccessibilityProjectionState, event: SessionEvent): SpatialAccessibilityProjectionState => {
    if (event.type === 'tool/call') {
      return appendPendingRun(state, event.data.callId, event.seq, unwrapSpatialToolName(event.data.name, event.data.arguments))
    }
    if (event.type !== 'tool/result') return foldSpatialAccessibilityPtcEvent(state, event)
    return clearPendingRun(state, event.data.message.toolCallId)
  },
} satisfies ProjectionDefinition<'spatialAccessibility', SpatialAccessibilityProjectionState>
