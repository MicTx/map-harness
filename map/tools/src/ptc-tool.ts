/**
 * On-demand programmatic spatial tool execution (`map_run_code`): wraps
 * `PtcToolRegistry` over the fixed spatial tool
 * catalog so native sessions and teammates can batch reads and compute calls
 * with `Promise.all` without replacing direct map tools.
 * @module @map-harness/map-tools/ptc-tool
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ToolDefinition, ToolRegistry } from '@deepseek-ai/dsh-tools'

/**
 * Offer the Map program in native scopes; the PTC preset already exposes its own program.
 * @param ctx - context owning the program and Agent preset lookup.
 * @param program - Map program definition.
 * @returns the registry view supplied to the current tool scope.
 */
export function mapRunCodeRegistry(ctx: Context, program: ToolDefinition): Pick<ToolRegistry, 'get' | 'getAll'> {
  const visible = (scope: object | undefined): boolean => {
    const agent = ctx.get('agents')?.list().find(candidate => candidate === scope)
    return agent === undefined || ctx.get('agentPresets')?.composedPreset(agent.ctx) !== 'ptc'
  }
  return {
    get: (name, scope) => name === program.name && visible(scope) ? program : undefined,
    getAll: scope => visible(scope) ? [program] : [],
  }
}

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
  const registry = new PtcToolRegistry(ctx, {
    name: MAP_RUN_CODE_TOOL_NAME,
    description:
      'Execute a TypeScript program that calls spatial tools in your active tool list via `await tools.<name>(args)`. '
      + 'Use `Promise.all(...)` for concurrent read or compute calls and `inspect(...)` for output. '
      + 'Prefer direct tool calls for single actions and interactive `map_observe` or `map_use`.',
    runtime,
  })
  for (const tool of spatialTools) registry.register(tool)
  const program = registry.get(MAP_RUN_CODE_TOOL_NAME)
  if (program === undefined) throw new Error('map_run_code program registry has no entry')
  return program
}
