/** Node-half Cordis plugin providing the opt-in `spatialPython` service (`enabled: false` by default). */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_PYTHON_MAX_PAYLOAD_BYTES,
  DEFAULT_PYTHON_MAX_STDOUT_BYTES,
  DEFAULT_PYTHON_TIMEOUT_MS,
  SPATIAL_PYTHON_SERVICE,
  createSpatialPythonService,
  type SpatialPythonService,
} from './service.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    [SPATIAL_PYTHON_SERVICE]: SpatialPythonService
  }
}

/** Validated deployment configuration for `@map-harness/spatial-python`. */
export interface SpatialPythonPluginConfig {
  readonly enabled: boolean
  readonly pythonBin: string
  readonly timeoutMs: number
  readonly maxPayloadBytes: number
  readonly maxStdoutBytes: number
}

/** Cordis plugin name matching package identity. */
export const name = '@map-harness/spatial-python'

/** Service injections required by `@map-harness/spatial-python` (none). */
export const inject: readonly string[] = []

/** Schemastery configuration validator keeping `enabled` opt-in (`false` by default). */
export const Config: z<SpatialPythonPluginConfig> = z.object({
  enabled: z.boolean().default(false),
  pythonBin: z.string().min(1).pattern(/\S/).default('python3'),
  timeoutMs: z.number().step(1).min(100).max(60_000).default(DEFAULT_PYTHON_TIMEOUT_MS),
  maxPayloadBytes: z.number().step(1).min(1024).max(16 * 1024 * 1024).default(DEFAULT_PYTHON_MAX_PAYLOAD_BYTES),
  maxStdoutBytes: z.number().step(1).min(1024).max(16 * 1024 * 1024).default(DEFAULT_PYTHON_MAX_STDOUT_BYTES),
})

/**
 * Mount the opt-in `spatialPython` service onto the Cordis context and terminate workers on unload.
 * @param ctx - Cordis plugin context.
 * @param config - validated deployment configuration.
 */
export function apply(ctx: Context, config: SpatialPythonPluginConfig): void {
  const service = createSpatialPythonService({
    enabled: config.enabled,
    pythonBin: config.pythonBin,
    timeoutMs: config.timeoutMs,
    maxPayloadBytes: config.maxPayloadBytes,
    maxStdoutBytes: config.maxStdoutBytes,
  })
  ctx.effect(function* () {
    yield async () => {
      await service.close()
    }
    yield ctx.reflect.provide(SPATIAL_PYTHON_SERVICE, service)
  }, '@map-harness/spatial-python: service')
}
