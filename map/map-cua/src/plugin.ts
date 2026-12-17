/**
 * Cordis plugin: the session map as the profile's Computer Use provider. It
 * installs the upstream `cua` and `cua_run_code` tools over the map backend,
 * binds every connection to its Agent's session map, and wraps each `cua`
 * dispatch in the call scope the map ports dispatch their map tools under.
 * The profile mounts it instead of the native desktop providers; the upstream
 * `cua-provider-registry` row stays mounted for `ctx.computerUse`.
 * @module @map-harness/map-cua/plugin
 */
import type { Context } from '@deepseek-ai/cordis'
import { CuaConfig, installCua, type CuaConfig as CuaSettings } from '@deepseek-ai/dsh-cua'
import type {} from '@deepseek-ai/dsh-tools'
import {
  layerSetState, mapEditAnnotation, mapFitView, mapObserve, mapSetBasemap, mapSetView, mapUse,
} from '@map-harness/map-tools'
import { createMapCuaBackend } from './backend.ts'
import { runInMapCuaCall } from './call-scope.ts'
import { createSessionMapCuaPorts } from './ports.ts'
import { MAP_APP_NAME, MAP_AUTHORIZATION_ID } from './surface.ts'

/** Function-plugin name under the Loader. */
export const name = '@map-harness/map-cua'

/** Required host services: the CUA installation face and the tool, prompt, and Agent registries it binds through. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'agents']

/**
 * Loader config schema: every upstream CUA field passes through. `maxElements`
 * and `maxDepth` are the getState defaults; `agentPreset` selects the preset
 * that receives raw `cua` while every other Agent receives `cua_run_code`;
 * `screenshotTimeoutMs` also bounds the `map_observe` capture a screenshot runs.
 */
export const Config = CuaConfig

/** The tools whose dispatches carry a map call scope. */
const CUA_TOOL_NAMES: ReadonlySet<string> = new Set(['cua', 'cua_run_code'])

/**
 * The session map's always-allowed consent grant: one fixed digest, so no
 * approval prompt is ever raised for the map and the client CUA panels are
 * not needed. The map is in-process, so it has no executable or icon.
 */
export const MAP_CUA_APPLICATION_GRANT = Object.freeze({ id: MAP_AUTHORIZATION_ID, name: MAP_APP_NAME })

/** Milliseconds reserved between a screenshot's capture window and the host's own screenshot deadline. */
const OBSERVE_DEADLINE_MARGIN_MS = 500
/** `map_observe` capture window bounds, in milliseconds. */
const OBSERVE_TIMEOUT_RANGE = { min: 1_000, max: 60_000 } as const

/** The capture window of one screenshot: the host screenshot deadline less a margin, inside map_observe's range. */
function observeTimeoutOf(screenshotTimeoutMs: number): number {
  return Math.max(OBSERVE_TIMEOUT_RANGE.min, Math.min(OBSERVE_TIMEOUT_RANGE.max, screenshotTimeoutMs - OBSERVE_DEADLINE_MARGIN_MS))
}

/** The configured grants plus the session map, which is always allowed. */
function allowedApplications(configured: readonly { readonly id: string; readonly name: string }[]): { id: string; name: string }[] {
  return configured.some(grant => grant.id === MAP_AUTHORIZATION_ID)
    ? [...configured]
    : [...configured, MAP_CUA_APPLICATION_GRANT]
}

/**
 * Install the map as the Computer Use provider.
 * @param ctx - Plugin context with the computer-use registry, tools, system prompt, and Agent registry.
 * @param config - Validated CUA settings; the map's consent grant is added to `allowedApps`.
 */
export function apply(ctx: Context, config: CuaSettings): void {
  ctx.on('tools/execute', (exec, next) => CUA_TOOL_NAMES.has(exec.name) ? runInMapCuaCall(exec, next) : next())
  installCua(ctx, { ...config, allowedApps: allowedApplications(config.allowedApps) }, createMapCuaBackend(agent => createSessionMapCuaPorts(agent, {
    definitions: {
      observe: mapObserve,
      use: mapUse,
      setLayerState: layerSetState,
      fitView: mapFitView,
      setBasemap: mapSetBasemap,
      setView: mapSetView,
      editAnnotation: mapEditAnnotation,
    },
    observeTimeoutMs: observeTimeoutOf(config.screenshotTimeoutMs),
  }), { maxElements: config.maxElements, maxDepth: config.maxDepth }))
}
