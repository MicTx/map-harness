import type { Context } from '@deepseek-ai/cordis'
import { ARCGIS_MCP_SERVICE } from '@map-harness/map-tools'
import { registerMcpAppsRoute, type McpAppsRouteHost } from './mcp-apps.ts'
import { createArcgisMcpRuntime } from './runtime.ts'

/** Optional deployment config for the `@map-harness/arcgis-mcp` host plugin. */
export interface ArcgisMcpPluginConfig {
  /** Enable or disable read-only MCP App resource registration and HTTP serving (`true` by default). */
  readonly mcpAppsEnabled?: boolean
}

/** Function-plugin name under the Loader. */
export const name = '@map-harness/arcgis-mcp'

/** The in-process provider has no host service prerequisites. */
export const inject: string[] = []

/**
 * Initialize the MCP client/server pair and provide it to agent-scoped map tools.
 * @param ctx - host context receiving the provider service.
 * @param config - optional plugin configuration.
 */
export async function apply(ctx: Context, config: ArcgisMcpPluginConfig = {}): Promise<void> {
  const obs = (): {
    reportPlane?: (plane: 'provider', status: 'ready' | 'degraded', options?: { readonly detail?: string }) => void
    recordOperation?: (entry: {
      readonly plane: 'provider'
      readonly outcome: 'succeeded' | 'failed'
      readonly segment: 'mcp'
      readonly latencyMs: number
      readonly code?: 'INTERNAL_FAILURE'
    }) => void
  } | undefined => ctx.get('spatialObservability', false) as {
    reportPlane?: (plane: 'provider', status: 'ready' | 'degraded', options?: { readonly detail?: string }) => void
    recordOperation?: (entry: {
      readonly plane: 'provider'
      readonly outcome: 'succeeded' | 'failed'
      readonly segment: 'mcp'
      readonly latencyMs: number
      readonly code?: 'INTERNAL_FAILURE'
    }) => void
  } | undefined

  const mcpAppsEnabled = config?.mcpAppsEnabled ?? true
  const runtime = await createArcgisMcpRuntime({
    mcpAppsEnabled,
    onCallTelemetry(event) {
      try {
        obs()?.recordOperation?.({
          plane: 'provider',
          outcome: event.outcome,
          segment: 'mcp',
          latencyMs: event.latencyMs,
        })
      } catch {
        // Telemetry never blocks MCP provider calls.
      }
    },
  })
  try {
    const reportReady = (): void => {
      try {
        obs()?.reportPlane?.('provider', 'ready', { detail: 'arcgis-mcp ready' })
      } catch {
        // Telemetry failures never fail plugin mount.
      }
    }
    reportReady()
    let unregisterMcpAppsRoute = registerMcpAppsRoute(ctx.get('connection', false) as McpAppsRouteHost | undefined, { enabled: mcpAppsEnabled })
    const offServices = ctx.on('internal/service', (serviceName: string, value: unknown) => {
      if (serviceName === 'spatialObservability' && value !== undefined) reportReady()
      if (serviceName === 'connection') {
        void unregisterMcpAppsRoute()
        unregisterMcpAppsRoute = registerMcpAppsRoute(value as McpAppsRouteHost | undefined, { enabled: mcpAppsEnabled })
      }
    })
    ctx.effect(() => {
      const unprovide = ctx.reflect.provide(ARCGIS_MCP_SERVICE, runtime.service)
      return async () => {
        offServices()
        await unregisterMcpAppsRoute()
        void unprovide()
        await runtime.dispose()
      }
    }, '@map-harness/arcgis-mcp: provider')
  } catch (error: unknown) {
    await runtime.dispose()
    throw error
  }
}
