/** Pure turn accounting embedded in the authoritative mapContainer projection. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types'
import { MAP_USE_REQUEST_TTL_MS, initialMapInteractionState, type MapInteractionState } from './interaction-protocol.ts'
import { parseMapUseArguments } from './map-use.ts'

/** Normalize native JSON string or PTC object arguments into a JSON string. */
function serializeArguments(raw: unknown): string {
  if (typeof raw === 'string') return raw
  try {
    return JSON.stringify(raw) ?? ''
  } catch (nonSerializableArgs) {
    void nonSerializableArgs
    return ''
  }
}

/**
 * Account attempts only within an explicitly opened trusted turn.
 * @param state - current turn accounting.
 * @param event - committed Session event.
 * @returns immutable accounting without runtime effects.
 */
export function applyMapInteractionEvent(state: MapInteractionState, event: SessionEvent): MapInteractionState {
  if (event.type === 'turn/start') {
    if (event.data.turn <= state.turn) return state
    return { ...initialMapInteractionState(), lastResult: state.lastResult, turn: event.data.turn, turnStartSeq: event.seq, open: true, startedAt: event.time, observedAt: event.time }
  }
  if (event.type === 'turn/end') return state.turn !== event.data.turn ? state : { ...state, open: false, request: null }
  if (event.type === 'tool/ptc-dispatch') {
    return state.open && event.time > state.observedAt ? { ...state, observedAt: event.time } : state
  }
  if ((event.type === 'tool/result' || event.type === 'step/end') && state.open && event.data.turn === state.turn) {
    return event.time > state.observedAt ? { ...state, observedAt: event.time } : state
  }
  if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch-start') return state
  if (!state.open || state.turnStartSeq === null || event.seq <= state.lastCallSeq) return state
  if (event.type === 'tool/call' && event.data.turn !== state.turn) return state
  const callId = event.type === 'tool/call' ? event.data.callId : event.data.subCallId
  const name = event.data.name
  if (name !== 'map_use' && name !== 'map_observe') return state
  const current = { ...state, lastCallSeq: event.seq, observedAt: Math.max(state.observedAt, event.time) }
  if (name === 'map_observe') return { ...current, observations: state.observations + 1 }
  const rawArguments = serializeArguments(event.data.arguments)
  const action = rawArguments.length > 4096 ? null : parseMapUseArguments(rawArguments)
  const charged = { ...current, actions: state.actions + (action?.action === 'finish' ? 0 : 1) }
  if (action === null) return charged
  if (state.request !== null || (state.stopped !== null && action.action !== 'finish')) return charged
  return {
    ...charged,
    request: {
      callId, requestSeq: event.seq, turn: state.turn,
      turnStartSeq: state.turnStartSeq, controlEpoch: state.controlEpoch,
      observationId: action.observationId ?? '', action: action.action,
      arguments: rawArguments,
      ...(action.action === 'click' ? { xPx: action.xPx, yPx: action.yPx } : {}),
      expiresAtMs: event.time + MAP_USE_REQUEST_TTL_MS,
    },
  }
}
