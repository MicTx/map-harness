/**
 * On-demand programmatic spatial tool execution (`map_run_code`): wraps
 * `@deepseek-ai/dsh-tool-executor-ptc/run-code` over the fixed spatial tool
 * catalog so native sessions and teammates can batch reads and compute calls
 * with `Promise.all` without replacing direct map tools.
 * @module @map-harness/map-tools/ptc-tool
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import { createRunCodeTool } from '@deepseek-ai/dsh-tool-executor-ptc/run-code'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** Model-facing tool name for on-demand programmatic spatial tool execution. */
export const MAP_RUN_CODE_TOOL_NAME = 'map_run_code'

/**
 * Create the `map_run_code` tool definition bound to the provided PTC runtime
 * and spatial tool definitions. Nested calls preserve ToolRuntime guards,
 * `tool/ptc-dispatch-start`/`tool/ptc-dispatch` pairing, and presentation
 * metadata.
 * @param ctx - host or plugin context owning the registration.
 * @param runtime - TypeScript PTC runtime provider.
 * @param spatialTools - spatial tool definitions bound as `tools.<name>`.
 * @returns unregistered `map_run_code` tool definition.
 */
export function createMapRunCodeTool(
  ctx: Context,
  runtime: PtcRuntime,
  spatialTools: readonly ToolDefinition[],
): ToolDefinition {
  return createRunCodeTool(ctx, {
    name: MAP_RUN_CODE_TOOL_NAME,
    description:
      'Execute a TypeScript program that calls spatial tools in your active tool list via `await tools.<name>(args)`. '
      + 'Use `Promise.all(...)` for concurrent read or compute calls and `inspect(...)` for output. '
      + 'Prefer direct tool calls for single actions and interactive `map_observe` or `map_use`.',
    runtime,
    tools: spatialTools,
  })
}
