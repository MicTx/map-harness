/**
 * Model-agnostic dynamic tool surface for `@map-harness/map-tools`:
 * registers a bounded compact set of high-frequency core spatial tools paired
 * with `spatial_tool_search` and `spatial_tool_call` so models discover and
 * execute long-tail spatial tools on demand without inflating every request
 * with all 75 top-level schemas.
 * @module @map-harness/map-tools/tool-discovery
 */
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolCallView, type ToolDefinition, type ToolResult, type ToolResultView } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { decodeJsonParam } from './json-param.ts'
import { renderJson } from './output.ts'
import { PRESENTATION_DICTIONARY, presentCallOf, presentResultOf } from './presentation/index.ts'
import {
  SPATIAL_MCP_TOOL_NAMES,
  SPATIAL_TOOL_CATALOG,
  isConcurrencySafeSpatialTool,
  isLeadOnlyMapTool,
  trySpatialToolOf,
  type SpatialToolName,
} from './spatial-catalog.ts'
import { SpatialError } from './spatial-errors.ts'
import { TEAMMATE_MAP_WRITE_DENIAL, isSubagentCaller } from './team-scope.ts'

/** Tool name for discovering long-tail spatial catalog capabilities on demand. */
export const SPATIAL_TOOL_SEARCH_NAME = 'spatial_tool_search'

/** Tool name for invoking any spatial catalog tool through the compact proxy. */
export const SPATIAL_TOOL_CALL_NAME = 'spatial_tool_call'

/** Configurable top-level spatial tool exposure strategy. */
export type ToolSurfaceMode = 'compact' | 'full'

/** Maximum number of catalog hits returned by a single `spatial_tool_search` call. */
export const MAX_TOOL_SEARCH_RESULTS = 15

const DEFAULT_TOOL_SEARCH_LIMIT = 10

/** High-frequency core spatial tools always exposed directly in `compact` mode. */
export const CORE_SPATIAL_TOOL_NAMES: readonly SpatialToolName[] = [
  'map_get_state',
  'map_set_view',
  'map_fit_view',
  'map_locate',
  'map_add_layer',
  'map_remove_layer',
  'map_draw',
  'map_set_basemap',
  'map_set_imagery',
  'map_set_mode',
  'map_observe',
  'map_use',
  'map_markup',
  'map_compare_views',
  'map_mark_changes',
  'map_save',
  'layer_set_state',
  'layer_set_style',
  'catalog_register',
  'catalog_resolve',
  'data_export',
]

/** Fast membership lookup for {@link CORE_SPATIAL_TOOL_NAMES}. */
export const CORE_SPATIAL_TOOL_SET: ReadonlySet<SpatialToolName> = new Set(CORE_SPATIAL_TOOL_NAMES)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveProxyValue(value: JsonValue): {
  readonly tool: string
  readonly args: unknown
  readonly result: JsonValue
} {
  if (!isPlainRecord(value) || typeof value.tool !== 'string') {
    throw new Error('spatial_tool_call result missing tool name')
  }
  return {
    tool: value.tool,
    args: value.args ?? {},
    result: value.result as JsonValue,
  }
}

function presentProxyFallbackCall(targetName: string): ToolCallView {
  return {
    card: 'generic',
    title: targetName ? `调用空间工具 · ${targetName}` : '调用空间工具',
    kind: 'other',
  }
}

function presentProxyFallbackResult(targetName: string, result: ToolResult): ToolResultView {
  const head = targetName ? `调用空间工具 · ${targetName}` : '调用空间工具'
  return {
    card: 'generic',
    title: result.isError ? `${head}（失败）` : head,
  }
}

/**
 * Unwrap a proxied `spatial_tool_call` invocation into the target spatial tool
 * name and arguments, returning the original pair unchanged for any other tool.
 * @param name - invoked tool name.
 * @param rawArguments - raw serialized JSON string or parsed tool arguments.
 * @returns resolved target tool name and inner arguments.
 */
export function unwrapSpatialToolCall(
  name: string,
  rawArguments: unknown,
): { readonly name: string; readonly arguments: unknown } {
  if (name !== SPATIAL_TOOL_CALL_NAME) return { name, arguments: rawArguments }
  let parsed: unknown = rawArguments
  if (typeof rawArguments === 'string') {
    try {
      parsed = JSON.parse(rawArguments)
    } catch (malformedProxyArguments) {
      void malformedProxyArguments
      return { name, arguments: rawArguments }
    }
  }
  if (!isPlainRecord(parsed) || typeof parsed.name !== 'string' || parsed.name.length === 0) {
    return { name, arguments: rawArguments }
  }
  return { name: parsed.name, arguments: parsed.arguments ?? {} }
}

/**
 * Resolve the target `{ name, arguments }` pair for a `spatial_tool_call`
 * invocation, returning the original inputs unchanged for any other tool.
 * @param name - invoked tool name.
 * @param rawArguments - raw serialized or parsed tool arguments.
 * @returns resolved target tool name and arguments.
 */
export function resolveProxiedSpatialToolCall(
  name: string,
  rawArguments: unknown,
): { readonly name: string; readonly arguments: unknown } {
  return unwrapSpatialToolCall(name, rawArguments)
}

/**
 * Create the `spatial_tool_search` tool definition for discovering spatial
 * catalog tools by keyword, capability family, or exact name.
 * @param spatialTools - full catalog tool definitions available for inspection.
 * @returns unregistered `spatial_tool_search` tool definition.
 */
export function createSpatialToolSearchTool(spatialTools: readonly ToolDefinition[]): ToolDefinition {
  const byName = new Map<string, ToolDefinition>(spatialTools.map(tool => [tool.name, tool]))
  return defineTool({
    name: SPATIAL_TOOL_SEARCH_NAME,
    description:
      'Search all spatial analysis, statistics, forecast, terrain, stream, scale, collab, and accessibility tools not pinned to the core surface. '
      + 'Call with `query`, `family`, or exact `names`, optionally with `include_schema: true` before invoking via `spatial_tool_call`.',
    isConcurrencySafe: () => true,
    parameters: {
      query: { type: 'string', description: 'Case-insensitive keyword or space-separated tokens matched against tool name, family, and description.' },
      family: { type: 'string', description: 'Optional exact spatial tool family filter (for example geo-analysis, stat-analysis, decision-model, terrain-analysis, viz-style, run-submit).' },
      names: { type: 'array', items: { type: 'string' }, description: 'Exact spatial tool names to look up with their parameter schemas.' },
      include_schema: { type: 'boolean', description: 'Include full JSON parameter schemas in results (defaults to true when `names` is passed).' },
      limit: { type: 'integer', description: `Maximum entries to return (1-${MAX_TOOL_SEARCH_RESULTS}, default ${DEFAULT_TOOL_SEARCH_LIMIT}).` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          totalCatalogTools: { type: 'integer', required: true },
          matched: { type: 'integer', required: true },
          tools: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                family: { type: 'string', required: true },
                description: { type: 'string', required: true },
                core: { type: 'boolean', required: true },
                leadOnly: { type: 'boolean', required: true },
                concurrencySafe: { type: 'boolean', required: true },
                parameters: { type: 'json' },
              },
            },
          },
        },
      },
      render: (_args, value) => renderJson(value),
    },
    presentCall(args): ToolCallView {
      const record = isPlainRecord(args) ? args : {}
      const label = typeof record.query === 'string' && record.query.trim().length > 0
        ? record.query.trim()
        : typeof record.family === 'string' && record.family.trim().length > 0
          ? record.family.trim()
          : Array.isArray(record.names) && record.names.length > 0
            ? String(record.names[0])
            : '目录检索'
      return { card: 'generic', title: `检索空间工具 · ${label}`, kind: 'search' }
    },
    presentResult(_args, result): ToolResultView {
      const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
      let matchedLabel = ''
      try {
        const parsed = JSON.parse(text) as { readonly matched?: unknown }
        if (typeof parsed.matched === 'number') matchedLabel = `（${parsed.matched} 项）`
      } catch (malformedSearchOutput) {
        void malformedSearchOutput
      }
      return { card: 'generic', title: result.isError ? '检索空间工具（失败）' : `检索空间工具${matchedLabel}` }
    },
    async execute(args) {
      const requestedNames = args.names !== undefined ? new Set(args.names) : undefined
      const familyFilter = args.family?.trim()
      const tokens = (args.query ?? '').trim().toLowerCase().split(/\s+/).filter(token => token.length > 0)
      const includeSchema = args.include_schema ?? (requestedNames !== undefined && requestedNames.size > 0)
      const rawLimit = args.limit ?? DEFAULT_TOOL_SEARCH_LIMIT
      if (!Number.isSafeInteger(rawLimit) || rawLimit < 1) {
        throw new SpatialError('INVALID_ARGUMENT', 'limit must be a positive integer')
      }
      const limit = Math.min(rawLimit, MAX_TOOL_SEARCH_RESULTS)

      const matches = SPATIAL_TOOL_CATALOG.filter((identity) => {
        if (requestedNames !== undefined && !requestedNames.has(identity.name)) return false
        if (familyFilter !== undefined && familyFilter.length > 0 && identity.family !== familyFilter) return false
        if (tokens.length === 0) return true
        const definition = byName.get(identity.name)
        const haystack = `${identity.name} ${identity.family} ${definition?.description ?? ''}`.toLowerCase()
        return tokens.every(token => haystack.includes(token))
      })

      const tools = matches.slice(0, limit).map((identity) => {
        const definition = byName.get(identity.name)
        const parameters = includeSchema && definition !== undefined
          ? (definition.parameters as JsonValue)
          : undefined
        return {
          name: identity.name,
          family: identity.family,
          description: definition?.description ?? '',
          core: CORE_SPATIAL_TOOL_SET.has(identity.name),
          leadOnly: isLeadOnlyMapTool(identity.name),
          concurrencySafe: isConcurrencySafeSpatialTool(identity.name),
          ...(parameters === undefined ? {} : { parameters }),
        }
      })

      return {
        totalCatalogTools: SPATIAL_MCP_TOOL_NAMES.length,
        matched: matches.length,
        tools,
      }
    },
  })
}

/**
 * Create the `spatial_tool_call` proxy tool definition that dispatches any
 * catalog tool in {@link SPATIAL_MCP_TOOL_NAMES} while preserving validation,
 * teammate guards, rendered model content, and durable `presentationMeta`.
 * @param spatialTools - full catalog tool definitions to dispatch into.
 * @returns unregistered `spatial_tool_call` tool definition.
 */
export function createSpatialToolCallTool(spatialTools: readonly ToolDefinition[]): ToolDefinition {
  const byName = new Map<string, ToolDefinition>(spatialTools.map(tool => [tool.name, tool]))
  return defineTool({
    name: SPATIAL_TOOL_CALL_NAME,
    description:
      'Execute any spatial catalog tool by exact `name` and JSON `arguments`. '
      + 'Discover non-core tool names and schemas with `spatial_tool_search` first.',
    isConcurrencySafe(args): boolean {
      const target = unwrapSpatialToolCall(SPATIAL_TOOL_CALL_NAME, args)
      return isConcurrencySafeSpatialTool(target.name)
    },
    parameters: {
      name: { type: 'string', required: true, description: 'Exact spatial catalog tool name (for example geo_buffer, viz_classify, stats_hotspot, map_apply_patch).' },
      arguments: { type: 'json', description: 'Arguments object (or JSON string) conforming to the target tool parameter schema.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tool: { type: 'string', required: true },
          args: { type: 'json', required: true },
          result: { type: 'json', required: true },
        },
      },
      render(_args, value): ContentBlock[] {
        const resolved = resolveProxyValue(value)
        const target = byName.get(resolved.tool)
        if (target === undefined) return renderJson(resolved.result)
        return target.output.render(resolved.args, resolved.result)
      },
      presentationMeta(_args, value): JsonValue {
        const resolved = resolveProxyValue(value)
        const target = byName.get(resolved.tool)
        if (target?.output.presentationMeta === undefined) return null
        return target.output.presentationMeta(resolved.args, resolved.result)
      },
    },
    presentCall(args): ToolCallView {
      const resolved = unwrapSpatialToolCall(SPATIAL_TOOL_CALL_NAME, args)
      const entry = Object.hasOwn(PRESENTATION_DICTIONARY, resolved.name)
        ? PRESENTATION_DICTIONARY[resolved.name as SpatialToolName]
        : undefined
      if (entry === undefined) return presentProxyFallbackCall(resolved.name === SPATIAL_TOOL_CALL_NAME ? '' : resolved.name)
      return presentCallOf(entry, resolved.arguments)
    },
    presentResult(args, result): ToolResultView {
      const resolved = unwrapSpatialToolCall(SPATIAL_TOOL_CALL_NAME, args)
      const entry = Object.hasOwn(PRESENTATION_DICTIONARY, resolved.name)
        ? PRESENTATION_DICTIONARY[resolved.name as SpatialToolName]
        : undefined
      if (entry === undefined) {
        return presentProxyFallbackResult(resolved.name === SPATIAL_TOOL_CALL_NAME ? '' : resolved.name, result)
      }
      return presentResultOf(entry, resolved.arguments, result)
    },
    async execute(args, exec) {
      const identity = trySpatialToolOf(args.name)
      const target = identity === undefined ? undefined : byName.get(identity.name)
      if (identity === undefined || target === undefined) {
        throw new SpatialError('INVALID_ARGUMENT', `unknown spatial tool "${args.name}"`)
      }
      if (isSubagentCaller(exec) && isLeadOnlyMapTool(identity.name)) {
        throw new Error(TEAMMATE_MAP_WRITE_DENIAL)
      }
      const decoded = args.arguments === undefined ? {} : decodeJsonParam(args.arguments, 'arguments')
      if (!isPlainRecord(decoded)) {
        throw new SpatialError('INVALID_ARGUMENT', `arguments for spatial tool "${identity.name}" must be a JSON object`)
      }
      const targetValue = await target.execute(decoded, {
        ...exec,
        name: identity.name,
        arguments: decoded,
      })
      return {
        tool: identity.name,
        args: decoded as JsonValue,
        result: targetValue as JsonValue,
      }
    },
  })
}
