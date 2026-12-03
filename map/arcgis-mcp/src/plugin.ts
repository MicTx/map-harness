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
      const target = obs()
      try {
        target?.recordOperation?.({
          plane: 'provider',
          outcome: event.outcome,
          segment: 'mcp',
          latencyMs: event.latencyMs,
        })
      } catch (_telemetryError: unknown) {
        // Telemetry never blocks MCP provider calls.
      }
    },
  })
  const reportReady = (): void => {
    const target = obs()
    try {
      target?.reportPlane?.('provider', 'ready', { detail: 'arcgis-mcp ready' })
    } catch (_reportError: unknown) {
      // Telemetry failures never fail plugin mount.
    }
  }
  let disposed = false
  let unregisterMcpAppsRoute: () => Promise<void> | void = () => {}
  let routeTransition: Promise<void> = Promise.resolve()
  const swapMcpAppsRoute = (host: McpAppsRouteHost | undefined): Promise<void> => {
    routeTransition = routeTransition
      .catch((_previousRouteError: unknown) => {
        // Keep the route-swap queue alive after a prior cleanup failure.
      })
      .then(async () => {
        const previousUnregister = unregisterMcpAppsRoute
        unregisterMcpAppsRoute = () => {}
        await previousUnregister()
        if (disposed) return
        unregisterMcpAppsRoute = registerMcpAppsRoute(host, { enabled: mcpAppsEnabled })
      })
    return routeTransition
  }
  let offServices: (() => void) | undefined
  try {
    reportReady()
    unregisterMcpAppsRoute = registerMcpAppsRoute(ctx.get('connection', false) as McpAppsRouteHost | undefined, { enabled: mcpAppsEnabled })
    offServices = ctx.on('internal/service', (serviceName: string, value: unknown) => {
      if (serviceName === 'spatialObservability' && value !== undefined) reportReady()
      if (serviceName === 'connection') {
        void swapMcpAppsRoute(value as McpAppsRouteHost | undefined)
      }
    })
    ctx.effect(() => {
      const unprovide = ctx.reflect.provide(ARCGIS_MCP_SERVICE, runtime.service)
      return async () => {
        disposed = true
        offServices?.()
        await routeTransition
        const currentUnregister = unregisterMcpAppsRoute
        unregisterMcpAppsRoute = () => {}
        await currentUnregister()
        await runtime.dispose()
        void unprovide()
      }
    }, '@map-harness/arcgis-mcp: provider')
  } catch (error: unknown) {
    disposed = true
    offServices?.()
    await routeTransition
    const currentUnregister = unregisterMcpAppsRoute
    unregisterMcpAppsRoute = () => {}
    await currentUnregister()
    await runtime.dispose()
    throw error
  }
}
