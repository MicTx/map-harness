/**
 * `@map-harness/map-cua`: an in-process CUA backend that lets the upstream
 * `cua` and `cua_run_code` tools observe and operate the live session map the
 * way they observe and operate a desktop application. The root module is the
 * Cordis plugin that installs the upstream tools over the backend; the
 * backend implements the upstream `CuaBackend` contract over session-bound
 * host ports, and every module besides the channel and handler is pure.
 * @module @map-harness/map-cua
 */
export {
  MAP_CUA_HELPER_PATH, createMapCuaBackend, type MapCuaConfig, type MapCuaPortFactory,
} from './backend.ts'
export { currentMapCuaCall, dispatchMapTool, runInMapCuaCall } from './call-scope.ts'
export { MAP_CUA_APPLICATION_GRANT, Config, apply, inject, name } from './plugin.ts'
export {
  MAP_CUA_ANNOTATION_FOCUS_ZOOM, MAP_CUA_SCROLL_LINES_PER_ZOOM_LEVEL, MAP_CUA_SCROLL_PX_PER_LINE, createSessionMapCuaPorts,
  type MapCuaPortOptions, type MapCuaToolDefinitions,
} from './ports.ts'
export { MapCuaError, MAP_KEY_BINDINGS, MAP_KEY_PAN_STEP_PX, MAP_KEY_ZOOM_STEP, translateOperation, translateTreeOptions } from './actions.ts'
export type {
  MapAction, MapCuaErrorCode, MapClickAction, MapDragAction, MapElementAction, MapKeyBinding, MapKeyDirection, MapMouseButton,
  MapMoveAction, MapScrollAction, MapScreenshotAction, MapToggleMouseAction, MapTranslationContext, MapTreeAction, MapTreeOptions,
} from './actions.ts'
export { createMapChannel } from './channel.ts'
export type { MapChannel, MapChannelHandler, MapChannelLimits } from './channel.ts'
export { createMapHandler } from './handler.ts'
export type { MapCuaPorts, MapCuaScreenshot, MapHandlerLimits } from './handler.ts'
export { mapGuidance } from './guidance.ts'
export {
  MAP_APP_ID, MAP_APP_NAME, MAP_AUTHORIZATION_ID, MAP_CUA_CAPABILITIES, MAP_CUA_METHODS, MAP_TREE_DEFAULT_MAX_DEPTH,
  MAP_TREE_DEFAULT_MAX_ELEMENTS, MAP_TREE_MAX_DEPTH, MAP_TREE_MAX_ELEMENTS, MAP_WINDOW_BOUNDS_UNCAPTURED, MAP_WINDOW_ID,
  MAP_WINDOW_TITLE, capabilitiesResult, findAppsResult, getAppResult, listAppsResult, listWindowsResult,
} from './surface.ts'
export type { MapCuaAppRecord, MapCuaAppResult, MapCuaBounds, MapCuaCapabilitiesResult, MapCuaMethod, MapCuaWindowRecord } from './surface.ts'
export {
  MAP_ELEMENT_ACTIONS, MAP_SELECTION_LIST_LIMIT, actionSchemaOf, describeElementAction, diffOutline, isMapJsonValue, listActionsOf,
  mapElementIdOf, projectMapTree, resolveMapTreeOptions,
} from './tree.ts'
export type {
  MapActionSchema, MapElement, MapJsonValue, MapTreeDefaults, MapTreeElementKind, MapTreeProjection, MapTreeSource,
} from './tree.ts'
