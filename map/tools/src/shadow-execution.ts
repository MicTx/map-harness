/**
 * Shadow execution override registry for `spatial_pipeline` map-mutation steps.
 * Direct tool calls never populate {@link shadowExecutionOverrides} and always
 * enforce the live session-log pairing and `mapContainer` projection checks.
 * @module @map-harness/map-tools/shadow-execution
 */
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {
  MapContainerService,
  MapPendingCall,
  MapPendingToolName,
  MapProjectionState,
} from '@map-harness/map-container'

/** Speculative map state and synthetic pending call bound to one pipeline mutation step. */
export interface ShadowExecutionOverride {
  readonly state: MapProjectionState
  readonly pendingCall: MapPendingCall
}

/** Custom error builders preserving each tool module's exact direct-call diagnostics. */
export interface PendingMutationErrorOptions {
  readonly nestedError?: () => Error
  readonly missingError?: () => Error
  readonly mismatchError?: (actual: string) => Error
  /** Set to `false` when the caller translates abort signals into a domain error code later. */
  readonly throwIfAborted?: boolean
}

/**
 * Step-scoped `ToolRunContext` override map populated only by `MapShadowAdapter`.
 * Direct tool executions never appear in this WeakMap.
 */
export const shadowExecutionOverrides = new WeakMap<ToolRunContext, ShadowExecutionOverride>()

/**
 * Read either the step's speculative shadow state or the session's live projection state.
 * @param exec - tool run context for the current invocation.
 * @param service - live `map` container service.
 * @param session - calling agent's session.
 * @returns the speculative shadow state when overridden, else `service.stateOf(session)`.
 */
export function resolveExecutionMapState(
  exec: ToolRunContext,
  service: MapContainerService,
  session: NonNullable<ToolRunContext['agent']>['session'],
): MapProjectionState {
  return shadowExecutionOverrides.get(exec)?.state ?? service.stateOf(session)
}

/**
 * Resolve the pending mutation call from a shadow execution override or the live session log.
 * Direct calls and PTC sub-dispatches without an override enforce session pairing checks.
 * @param exec - tool run context for the current invocation.
 * @param service - live `map` container service.
 * @param session - calling agent's session.
 * @param name - expected map-mutation tool name.
 * @param options - optional module-specific error factories.
 * @returns the paired pending call record.
 */
export function resolvePendingMapMutation<N extends MapPendingToolName>(
  exec: ToolRunContext,
  service: MapContainerService,
  session: NonNullable<ToolRunContext['agent']>['session'],
  name: N,
  options?: PendingMutationErrorOptions,
): MapPendingCall {
  if (options?.throwIfAborted !== false) {
    exec.signal.throwIfAborted()
  }
  const override = shadowExecutionOverrides.get(exec)
  if (override !== undefined) {
    if (override.pendingCall.name !== name) {
      throw options?.mismatchError?.(override.pendingCall.name)
        ?? new Error(`session call ${exec.callId} is paired with tool ${override.pendingCall.name}, not ${name}`)
    }
    return override.pendingCall
  }
  const pending = service.pendingCallOf(session, exec.callId)
  if (pending === undefined) {
    throw options?.missingError?.()
      ?? new Error(`${name} requires its accepted tool/call in the session log before execution`)
  }
  if (pending.name !== name) {
    throw options?.mismatchError?.(pending.name)
      ?? new Error(`session call ${exec.callId} is paired with tool ${pending.name}, not ${name}`)
  }
  return pending
}
