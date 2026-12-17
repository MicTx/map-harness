/**
 * The enclosing `cua` tool call of one map operation, and the nested map-tool
 * dispatch that runs under it. The upstream host reaches the backend's ports
 * without the tool execution in progress, so the plugin wraps every `cua` and
 * `cua_run_code` dispatch in a call scope the ports read. A nested map tool
 * (`map_observe`, `map_use`, a change op) runs as a logged sub-dispatch of that
 * call: the map projection folds the same `tool/ptc-dispatch-start` and
 * `tool/ptc-dispatch` events it folds for program sub-calls, the UI nests the
 * map tool under the `cua` call, and the sub-call never re-enters model
 * context as a separate message.
 * @module @map-harness/map-cua/call-scope
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {
  ToolDefinition, ToolDispatchExecution, ToolExecutionSuccess, ToolFailure,
} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-tool-registry-ptc/types'
import type {} from '@deepseek-ai/dsh-session/types'
import { MapCuaError } from './actions.ts'

/** One enclosing `cua` call plus its sub-dispatch counter. */
interface MapCuaCallScope {
  readonly exec: ToolDispatchExecution
  subCalls: number
}

const scope = new AsyncLocalStorage<MapCuaCallScope>()

/** Identity shared by one sub-dispatch's start and settle events. */
export interface MapSubDispatchStart {
  readonly rootCallId: ToolCallId
  readonly parentCallId: ToolCallId
  readonly subCallId: ToolCallId
  readonly name: string
  readonly arguments: unknown
}

/** The settled outcome of a nested map-tool sub-dispatch, in `tool/result`'s vocabulary. */
export type MapSubDispatchOutcome =
  | { readonly ok: true; readonly result: ToolExecutionSuccess }
  | { readonly ok: false; readonly error: ToolFailure }

/**
 * Run `run` as the body of one `cua` tool call so the map ports the call
 * reaches dispatch their map tools under it.
 * @param exec - The dispatching `cua` or `cua_run_code` call.
 * @param run - The dispatch body.
 * @returns Whatever `run` resolves to.
 */
export function runInMapCuaCall<T>(exec: ToolDispatchExecution, run: () => T): T {
  return scope.run({ exec, subCalls: 0 }, run)
}

/** The `cua` call the current async context runs under, or undefined outside one. */
export function currentMapCuaCall(): ToolDispatchExecution | undefined {
  return scope.getStore()?.exec
}

/**
 * Start one nested map-tool sub-dispatch under the current `cua` call. The
 * start event is appended before the tool body runs and carries the tool's
 * arguments, which the map projection parses into the interaction request
 * before the tool reads its own pending entry. The returned identity settles
 * the call with {@link settleMapSubDispatch}.
 * @param definition - The map tool definition.
 * @param rawArguments - The tool's arguments as the port sends them.
 * @param agent - The owning Agent whose session logs the sub-dispatch.
 * @returns The identity shared by the start and settle events.
 * @throws MapCuaError `MAP_ACTION_REFUSED` when no `cua` call encloses the dispatch.
 */
export function startMapSubDispatch(definition: ToolDefinition, rawArguments: unknown, agent: Agent): MapSubDispatchStart {
  const store = scope.getStore()
  if (store === undefined) {
    throw new MapCuaError('MAP_ACTION_REFUSED', 'map tools dispatch only inside a cua call')
  }
  const outer = store.exec
  const subCallId = brandString<ToolCallId>(`${String(outer.callId)}:cua:${(store.subCalls += 1)}`)
  const start: MapSubDispatchStart = {
    rootCallId: outer.rootCallId,
    parentCallId: outer.callId,
    subCallId,
    name: definition.name,
    arguments: rawArguments,
  }
  agent.session.append('tool/ptc-dispatch-start', start)
  return start
}

/**
 * Append the settle event of one started sub-dispatch. The settle event
 * carries the sub-call's complete outcome in the vocabulary of `tool/result`
 * — including the presentation meta the map projections fold — so replay and
 * the UI render the sub-call through the native path.
 * @param start - The identity fields the start event recorded.
 * @param outcome - The tool's canonical success or failure.
 * @param agent - The owning Agent whose session logs the sub-dispatch.
 */
export function settleMapSubDispatch(start: MapSubDispatchStart, outcome: MapSubDispatchOutcome, agent: Agent): void {
  if (outcome.ok) {
    const { result } = outcome
    agent.session.append('tool/ptc-dispatch', {
      ...start,
      isError: false,
      content: result.content,
      ...(result.meta === undefined ? {} : { meta: result.meta }),
    })
    return
  }
  const { error } = outcome
  agent.session.append('tool/ptc-dispatch', {
    ...start,
    isError: true,
    content: [{ type: 'text', text: `${start.name} failed: ${error.message}` }],
    ...(error.info === undefined ? {} : { error: error.info }),
  })
}

/**
 * Run one map tool through the registry's batch execute under the current
 * `cua` call, so pre-execute policy, guards, the map tool's own call pairing,
 * and the output policies all behave as they do for a model call. The
 * sub-dispatch logs its own start and settle events through
 * {@link startMapSubDispatch} and {@link settleMapSubDispatch}; the registry
 * appends no root `tool/call` or `tool/result` for a batch without `log`.
 * @param agent - The owning Agent whose registry resolves and runs the tool.
 * @param definition - The map tool definition to run.
 * @param args - The tool's arguments as the port sends them.
 * @param signal - Cancellation of the sub-call, fused with the enclosing `cua` call's.
 * @param subCallId - The sub-call id the start event announced.
 * @returns The registry's canonical result: its value, content, meta, or failure.
 * @throws Whatever the tool batch rejects with, including `ToolBatchExecutionError`.
 */
export async function dispatchMapTool(
  agent: Agent,
  definition: ToolDefinition,
  args: Record<string, unknown>,
  signal: AbortSignal,
  subCallId: ToolCallId,
): Promise<MapSubDispatchOutcome> {
  const outer = scope.getStore()?.exec
  const cancellation = outer === undefined ? signal : AbortSignal.any([signal, outer.signal])
  const execution = await agent.ctx.tools.execute({
    agent,
    calls: [{ id: subCallId, type: 'tool-call', name: definition.name, arguments: JSON.stringify(args) }],
    signal: cancellation,
  })
  const settled = execution.results[0]
  if (settled === undefined) {
    return { ok: false, error: { message: `${definition.name} did not run` } }
  }
  return settled.result.isError
    ? { ok: false, error: settled.result.error }
    : { ok: true, result: settled.result }
}