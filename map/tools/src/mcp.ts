/**
 * Agent-scoped MCP consumer entry for map-analyst. It registers the fixed
 * spatial catalog — the ArcGIS-backed `map_*` container tools and spatial
 * analysis tools — discovered from the host provider, so every spatial tool
 * the model can call traverses the standard MCP `tools/list`/`tools/call` path
 * with trusted execution binding. A monotonic ToolRuntime guard enforces
 * read-only map access for subagent teammates.
 * @module @map-harness/map-tools/mcp
 */
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
import type {} from '@map-harness/tool-runtime'
import { z } from 'zod'
import { createSpatialMcpToolDefinitions } from './mcp-tools.ts'
import { ARCGIS_MCP_SERVICE } from './mcp-service.ts'
import { createSpatialToolPacks } from './packs.ts'
import { createMapFeedbackProvider, createMapShadowAdapter } from './shadow-adapter.ts'
import { createMapRunCodeTool, mapRunCodeRegistry } from './ptc-tool.ts'
import type { SpatialToolName } from './spatial-catalog.ts'
import { teammateMapWriteGuard } from './team-scope.ts'
import { withSpatialToolTelemetry } from './telemetry.ts'
import {
  CORE_SPATIAL_TOOL_SET,
  createSpatialToolCallTool,
  createSpatialToolSearchTool,
  type ToolSurfaceMode,
} from './tool-discovery.ts'

/** Function-plugin name under the Loader. */
export const name = '@map-harness/map-tools/mcp'

/** Deployment-varying configuration for `@map-harness/map-tools/mcp`. */
export interface MapToolsConfig {
  /** Top-level spatial tool surface strategy (`full` by default for MCP consumer compatibility; `compact` exposes core tools + discovery). */
  readonly toolSurface?: ToolSurfaceMode
}

/** Loader config schema accepting omitted config (defaults to `'full'`) and rejecting invalid modes. */
export const Config = z.object({
  toolSurface: z.enum(['compact', 'full']).optional(),
}).optional()

/** Required agent services: the scoped tool registry. */
export const inject = ['tools']

/**
 * Register the MCP-backed spatial catalog and the teammate read-only guard.
 * Supports `toolSurface` (`full` default for backward compatibility, or `compact`),
 * best-effort telemetry, and `map_run_code` when `ptcRuntime` is mounted.
 * @param ctx - agent context carrying the scoped tool registry.
 * @param config - optional plugin configuration selecting `toolSurface`.
 */
export function apply(ctx: Context, config: MapToolsConfig = {}): void {
  const parsed = Config.parse(config)
  const toolSurface: ToolSurfaceMode = parsed?.toolSurface ?? 'full'
  const service = ctx.get(ARCGIS_MCP_SERVICE) ?? ctx[Context.root].get(ARCGIS_MCP_SERVICE)
  if (service === undefined) {
    throw new Error('ArcGIS MCP service unavailable; mount @map-harness/arcgis-mcp in the host profile')
  }
  const spatialTools = createSpatialMcpToolDefinitions(ctx, service).map(tool => withSpatialToolTelemetry(ctx, tool))
  const exposedTools = toolSurface === 'full'
    ? spatialTools
    : [
      ...spatialTools.filter(tool => CORE_SPATIAL_TOOL_SET.has(tool.name as SpatialToolName)),
      createSpatialToolSearchTool(spatialTools),
      createSpatialToolCallTool(spatialTools),
    ]
  ctx.effect(function* () {
    const runtime = ctx.get('toolRuntime') ?? ctx[Context.root].get('toolRuntime')
    if (runtime === undefined) {
      for (const tool of exposedTools) yield ctx.tools.register(tool)
    } else {
      const byName = Object.fromEntries(spatialTools.map(tool => [tool.name, tool]))
      let registered = false
      for (const pack of createSpatialToolPacks(byName)) {
        if (runtime.registry.getPack(pack.id) !== undefined) continue
        const tools = pack.tools.map(spec =>
          toolSurface === 'full' || CORE_SPATIAL_TOOL_SET.has(spec.definition.name as SpatialToolName)
            ? { ...spec, exposure: 'core' as const }
            : spec,
        )
        yield runtime.registerPack({ ...pack, tools })
        registered = true
      }
      if (registered) {
        yield runtime.setMapShadowAdapter(createMapShadowAdapter(ctx))
        yield runtime.setMapFeedbackProvider(createMapFeedbackProvider())
        if (toolSurface === 'compact') {
          yield ctx.tools.register(createSpatialToolSearchTool(spatialTools))
          yield ctx.tools.register(createSpatialToolCallTool(spatialTools))
        }
      }
    }
    yield ctx.tools.guard(teammateMapWriteGuard)
  }, '@map-harness/map-tools/mcp: tools')
  ctx.inject(['ptcRuntime'], (ptcCtx) => {
    ptcCtx.effect(function* () {
      const mapRunCode = createMapRunCodeTool(ptcCtx, ptcCtx.ptcRuntime, spatialTools)
      yield ptcCtx.tools.include(mapRunCodeRegistry(ptcCtx, mapRunCode))
    }, '@map-harness/map-tools/mcp: map_run_code')
  })
}

export { createSpatialMcpToolDefinitions } from './mcp-tools.ts'
