/**
 * Best-effort telemetry wrapper for registered spatial tools. Telemetry errors
 * never interrupt or delay tool execution.
 * @module @map-harness/map-tools/telemetry
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

interface OptionalSpatialObservability {
  recordOperation?(input: {
    readonly plane: 'catalog' | 'run' | 'data' | 'render' | 'process' | 'provider'
    readonly outcome: 'succeeded' | 'failed'
    readonly segment?: 'compute' | 'scan' | 'commit' | 'render'
    readonly latencyMs?: number
    readonly code?: 'INTERNAL_FAILURE'
    readonly detail?: string
  }): void
}

function planeForTool(toolName: string): 'catalog' | 'run' | 'data' | 'render' | 'process' {
  if (toolName.startsWith('catalog_')) return 'catalog'
  if (toolName.startsWith('run_')) return 'run'
  if (toolName.startsWith('scale_') || toolName.startsWith('data_') || toolName.startsWith('stream_')) return 'data'
  if (toolName.startsWith('map_') || toolName.startsWith('layer_') || toolName.startsWith('viz_')) return 'render'
  return 'process'
}

/**
 * Record one best-effort spatial tool telemetry sample on `spatialObservability` when mounted.
 * @param ctx - Cordis context providing optional `spatialObservability`.
 * @param toolName - executed spatial tool name.
 * @param outcome - execution outcome (`succeeded` or `failed`).
 * @param latencyMs - measured execution latency in milliseconds.
 * @param detail - optional failure summary.
 */
export function recordSpatialToolTelemetry(
  ctx: Context,
  toolName: string,
  outcome: 'succeeded' | 'failed',
  latencyMs: number,
  detail?: string,
): void {
  const obs = ctx.get('spatialObservability', false) as OptionalSpatialObservability | undefined
  if (obs?.recordOperation === undefined) return
  const plane = planeForTool(toolName)
  const payload = {
    plane,
    outcome,
    segment: 'compute' as const,
    latencyMs,
    ...(detail === undefined ? {} : { detail }),
  }
  try {
    obs.recordOperation(payload)
  } catch (_telemetryError: unknown) {
    // Telemetry failure must never abort or delay a spatial tool call.
  }
}

/**
 * Wrap a spatial `ToolDefinition` with non-blocking latency and outcome telemetry.
 * @param ctx - Cordis context providing optional `spatialObservability`.
 * @param tool - target spatial tool definition.
 * @returns wrapped tool definition preserving all metadata and presentation hooks.
 */
export function withSpatialToolTelemetry(ctx: Context, tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    async execute(...callArgs: Parameters<ToolDefinition['execute']>) {
      const startedAt = process.hrtime.bigint()
      try {
        const result = await tool.execute(...callArgs)
        const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6
        const isError = typeof result === 'object' && result !== null && 'isError' in result
          && (result as { readonly isError?: unknown }).isError === true
        recordSpatialToolTelemetry(ctx, tool.name, isError ? 'failed' : 'succeeded', latencyMs)
        return result
      } catch (error: unknown) {
        const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6
        recordSpatialToolTelemetry(ctx, tool.name, 'failed', latencyMs, error instanceof Error ? error.message : 'tool failed')
        throw error
      }
    },
  }
}
