/**
 * Map surface identity and capabilities for the in-process CUA backend. The
 * session map is one application with one window; the builders return plain
 * JSON that satisfies the upstream result schemas without importing them.
 * @module @map-harness/map-cua/surface
 */
import { createHash } from 'node:crypto'
import type { CuaStartupCapabilities } from '@deepseek-ai/dsh-cua'

/** Application id the session map exposes through listApps, findApps, and getApp. */
export const MAP_APP_ID = 'map'
/** Display name of the session map application. */
export const MAP_APP_NAME = 'Session map'
/** The only window of the session map. */
export const MAP_WINDOW_ID = 'main'
/** Title of the session map window. */
export const MAP_WINDOW_TITLE = 'Session map'
/**
 * Consent identity of the session map application: a sha256 hex digest, as the
 * upstream authorization result requires, derived from a fixed string so one
 * always-allow decision covers the map in every session.
 */
export const MAP_AUTHORIZATION_ID: string = createHash('sha256').update('@map-harness/map-cua:session-map').digest('hex')

/** Operations the bridge serves on the request channel. */
export const MAP_CUA_METHODS = [
  'getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState',
  'listActions', 'getActionSchema', 'performAction', 'invoke',
  'click', 'drag', 'scroll', 'mouseMove', 'toggleMouse', 'pressKey', 'sendKeyEvent', 'screenshot',
] as const

/** One served operation name. */
export type MapCuaMethod = (typeof MAP_CUA_METHODS)[number]

/** Node limit of a getState read that omits maxElements; the upstream provider default. */
export const MAP_TREE_DEFAULT_MAX_ELEMENTS = 2000
/** Depth limit of a getState read that omits maxDepth; the upstream provider default. */
export const MAP_TREE_DEFAULT_MAX_DEPTH = 25
/** Largest maxElements the upstream native protocol admits. */
export const MAP_TREE_MAX_ELEMENTS = 10_000
/** Largest maxDepth the upstream native protocol admits. */
export const MAP_TREE_MAX_DEPTH = 100

/** Capabilities fixed when the backend is installed; the host merges them into getCapabilities. */
export const MAP_CUA_CAPABILITIES: CuaStartupCapabilities = {
  platform: 'map',
  methods: [...MAP_CUA_METHODS],
  appLevelAccessibility: true,
  systemInput: false,
  keyboard: ['window'],
  browser: false,
  coordinateSpace: 'screenshot-pixels',
}

/** Window geometry in the provider's units; the map uses screenshot-local pixels with a zero origin. */
export interface MapCuaBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Bounds reported before the connection's first screenshot: the viewport size is unknown until captured. */
export const MAP_WINDOW_BOUNDS_UNCAPTURED: MapCuaBounds = Object.freeze({ x: 0, y: 0, width: 0, height: 0 })

/** One listApps/findApps record: the map is always running and has no distinguishing selector. */
export interface MapCuaAppRecord {
  readonly isRunning: true
  readonly id: string
  readonly identity: null
  readonly displayName: string
}

/** One getApp result; `authorization` is the consent identity the upstream host stores on selection. */
export interface MapCuaAppResult {
  readonly appHandle: string
  readonly name: string
  readonly running: true
  readonly authorization: {
    readonly id: string
    readonly name: string
  }
}

/** One listWindows record for the map window. */
export interface MapCuaWindowRecord {
  readonly windowId: string
  readonly appName: string
  readonly title: string
  readonly bounds: MapCuaBounds
  readonly isOnScreen: boolean
  /** Space membership does not apply to the session map. */
  readonly onCurrentSpace: null
}

/** Reported permissions and operations; the map needs no system permission and has no desktop session to lock. */
export interface MapCuaCapabilitiesResult {
  readonly platform: 'map'
  readonly permissions: { readonly accessibility: true; readonly screenRecording: true }
  readonly appLevelAccessibility: true
  readonly systemInput: false
  readonly keyboard: readonly ['window']
  readonly sessionLocked: false
  readonly methods: readonly string[]
  readonly coordinateSpace: 'screenshot-pixels'
  readonly browser: false
}

/**
 * List the one application the bridge exposes.
 * @returns A single running record whose id `getApp` accepts.
 */
export function listAppsResult(): MapCuaAppRecord[] {
  return [{ isRunning: true, id: MAP_APP_ID, identity: null, displayName: MAP_APP_NAME }]
}

/**
 * Find the map application by a partial, case-insensitive match on its id or display name.
 * @param query - Already-validated search string; null or an empty string lists every application.
 * @returns The matching records, empty when the query names nothing.
 */
export function findAppsResult(query: string | null): MapCuaAppRecord[] {
  const apps = listAppsResult()
  if (query === null || query === '') return apps
  const needle = query.toLowerCase()
  return apps.filter(app => app.id.toLowerCase().includes(needle) || app.displayName.toLowerCase().includes(needle))
}

/**
 * Build the getApp result for one connection's handle.
 * @param appHandle - Handle minted for the connection, `map:<nonce>`.
 * @returns The selected application, running, with its consent identity.
 */
export function getAppResult(appHandle: string): MapCuaAppResult {
  return {
    appHandle,
    name: MAP_APP_NAME,
    running: true,
    authorization: { id: MAP_AUTHORIZATION_ID, name: MAP_APP_NAME },
  }
}

/**
 * Build the listWindows result for the map window.
 * @param bounds - Current window geometry, from the latest screenshot or the uncaptured placeholder.
 * @returns One window record.
 */
export function listWindowsResult(bounds: MapCuaBounds): MapCuaWindowRecord[] {
  return [{
    windowId: MAP_WINDOW_ID,
    appName: MAP_APP_NAME,
    title: MAP_WINDOW_TITLE,
    bounds,
    isOnScreen: true,
    onCurrentSpace: null,
  }]
}

/**
 * Build the runtime capabilities report.
 * @returns Permissions, keyboard scope, served operations, and the coordinate space.
 */
export function capabilitiesResult(): MapCuaCapabilitiesResult {
  return {
    platform: 'map',
    permissions: { accessibility: true, screenRecording: true },
    appLevelAccessibility: true,
    systemInput: false,
    keyboard: ['window'],
    sessionLocked: false,
    methods: [...MAP_CUA_METHODS],
    coordinateSpace: 'screenshot-pixels',
    browser: false,
  }
}
