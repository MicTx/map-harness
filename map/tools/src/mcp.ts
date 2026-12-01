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
import { createSpatialMcpToolDefinitions } from './mcp-tools.ts'
import { ARCGIS_MCP_SERVICE } from './mcp-service.ts'
import { teammateMapWriteGuard } from './team-scope.ts'

/** Function-plugin name under the Loader. */
export const name = '@map-harness/map-tools/mcp'

/** Required agent services: the scoped tool registry. */
export const inject = ['tools']

/**
 * Register the MCP-backed spatial catalog and the teammate read-only guard.
 * @param ctx - agent context carrying the scoped tool registry.
 */
export function apply(ctx: Context): void {
  ctx.effect(function* () {
    const service = ctx.get(ARCGIS_MCP_SERVICE) ?? ctx[Context.root].get(ARCGIS_MCP_SERVICE)
    if (service === undefined) {
      throw new Error('ArcGIS MCP service unavailable; mount @map-harness/arcgis-mcp in the host profile')
    }
    const tools = createSpatialMcpToolDefinitions(ctx, service)
    for (const tool of tools) yield ctx.tools.register(tool)
    yield ctx.tools.guard(teammateMapWriteGuard)
  }, '@map-harness/map-tools/mcp: tools')
}

export { createSpatialMcpToolDefinitions } from './mcp-tools.ts'
