/**
 * `@map-harness/arcgis-mcp` provides a standards-based in-process MCP server
 * for the five ArcGIS-backed map tools. Agent-scoped consumers bind each call
 * to the exact ToolRuntime execution; the MCP request schema never accepts a
 * session identity.
 * @module @map-harness/arcgis-mcp
 */
export { name, inject, apply, type ArcgisMcpPluginConfig } from './plugin.ts'
export {
  createArcgisMcpRuntime,
  EXECUTION_TOKEN_META_KEY,
  type ArcgisMcpRuntime,
  type ArcgisMcpRuntimeOptions,
  type ArcgisMcpTelemetryEvent,
} from './runtime.ts'
export {
  BUILT_IN_MCP_APPS,
  MAP_MCP_APPS_ROUTE,
  MAP_STATE_VIEWER_APP_URI,
  MCP_APP_CSP_HEADER,
  MCP_APP_MIME_TYPE,
  McpAppError,
  READ_ONLY_MCP_APP_TOOLS,
  buildMcpAppCspHeader,
  createReadOnlyMcpAppHost,
  isReadOnlyMcpAppTool,
  registerBuiltInMcpApps,
  registerMcpAppsRoute,
  renderMapStateViewerHtml,
  serveMcpAppsRequest,
  type McpAppDescriptor,
  type McpAppErrorCode,
  type McpAppToolInvoker,
  type McpAppsOptions,
  type McpAppsRouteHost,
  type McpAppsRouteRegistration,
  type ReadOnlyMcpAppHost,
} from './mcp-apps.ts'
