/**
 * Pure translation of CUA operation parameters into map actions. Relative
 * coordinates become screenshot pixels, absolute pixels must lie inside the
 * latest screenshot, and keys resolve through the map key bindings; every
 * refusal is a MapCuaError with a stable code.
 * @module @map-harness/map-cua/actions
 */
import { MAP_TREE_MAX_DEPTH, MAP_TREE_MAX_ELEMENTS } from './surface.ts'
import type { MapElementAction, MapTreeOptions } from './tree.ts'

export type { MapElementAction, MapTreeOptions }

/** Stable refusal codes the channel reports as the native error code. */
export type MapCuaErrorCode =
  | 'INVALID_ARGUMENT'
  | 'UNSUPPORTED_METHOD'
  | 'UNSUPPORTED_KEY'
  | 'UNSUPPORTED_ACTION'
  | 'SCREENSHOT_REQUIRED'
  | 'OUTSIDE_SCREENSHOT'
  | 'STALE_SNAPSHOT'
  /** The map tool behind the operation refused it (budget, user control, stale observation, unavailable view). */
  | 'MAP_ACTION_REFUSED'

/** A refused map operation; `code` becomes the native reply's error code and `message` its diagnostic. */
export class MapCuaError extends Error {
  readonly code: MapCuaErrorCode
  /**
   * @param code - Stable refusal code the channel reports.
   * @param message - Actionable diagnostic without the code prefix.
   */
  constructor(code: MapCuaErrorCode, message: string) {
    super(message)
    this.name = 'MapCuaError'
    this.code = code
  }
}

const MOUSE_BUTTONS = ['left', 'right', 'middle'] as const
const KEY_DIRECTIONS = ['down', 'up'] as const

/** Mouse button of a pointer action; omitted means left. */
export type MapMouseButton = (typeof MOUSE_BUTTONS)[number]
/** Key or button event direction. */
export type MapKeyDirection = (typeof KEY_DIRECTIONS)[number]

/** What one bound key does on the map, in `map_use` pixel semantics: positive values move map content right or down. */
export type MapKeyBinding =
  | { readonly effect: 'pan'; readonly dxPx: number; readonly dyPx: number }
  | { readonly effect: 'zoom'; readonly deltaZoom: number }
  | { readonly effect: 'finish' }

/** Pixels of the latest screenshot that one arrow-key pan moves the map content. */
export const MAP_KEY_PAN_STEP_PX = 80
/** Zoom levels that one zoom key changes. */
export const MAP_KEY_ZOOM_STEP = 1

const pan = (dxPx: number, dyPx: number): MapKeyBinding => ({ effect: 'pan', dxPx, dyPx })
const zoom = (deltaZoom: number): MapKeyBinding => ({ effect: 'zoom', deltaZoom })

/**
 * Keys the map binds. Arrows move the viewport in the key direction, so the map content shifts the
 * opposite way; `+`, `=` and `ZoomIn` zoom in; `-`, `_` and `ZoomOut` zoom out; `Escape` finishes
 * continuous use. The session map has no selection to confirm, so `Enter` is unbound.
 */
export const MAP_KEY_BINDINGS: Readonly<Record<string, Readonly<MapKeyBinding>>> = Object.freeze({
  ArrowLeft: pan(MAP_KEY_PAN_STEP_PX, 0),
  ArrowRight: pan(-MAP_KEY_PAN_STEP_PX, 0),
  ArrowUp: pan(0, MAP_KEY_PAN_STEP_PX),
  ArrowDown: pan(0, -MAP_KEY_PAN_STEP_PX),
  '+': zoom(MAP_KEY_ZOOM_STEP),
  '=': zoom(MAP_KEY_ZOOM_STEP),
  ZoomIn: zoom(MAP_KEY_ZOOM_STEP),
  '-': zoom(-MAP_KEY_ZOOM_STEP),
  '_': zoom(-MAP_KEY_ZOOM_STEP),
  ZoomOut: zoom(-MAP_KEY_ZOOM_STEP),
  Escape: { effect: 'finish' },
})

/** One click at screenshot pixels; map clicks are read-only hit tests. */
export interface MapClickAction {
  readonly kind: 'click'
  readonly xPx: number
  readonly yPx: number
  readonly button: MapMouseButton
  readonly clickCount: 1 | 2
  readonly holdMs?: number
  readonly modifiers: readonly string[]
}

/** One press-move-release gesture between two screenshot points. */
export interface MapDragAction {
  readonly kind: 'drag'
  readonly fromXPx: number
  readonly fromYPx: number
  readonly toXPx: number
  readonly toYPx: number
  readonly button: MapMouseButton
  readonly modifiers: readonly string[]
  readonly durationMs?: number
  readonly steps?: number
}

/** One scroll at a screenshot point; positive line deltas reveal content above or to the left. */
export interface MapScrollAction {
  readonly kind: 'scroll'
  readonly xPx: number
  readonly yPx: number
  readonly deltaLinesX: number
  readonly deltaLinesY: number
}

/** One pointer move to a screenshot point without pressing a button. */
export interface MapMoveAction {
  readonly kind: 'move'
  readonly xPx: number
  readonly yPx: number
}

/** One button press or release at the current pointer position. */
export interface MapToggleMouseAction {
  readonly kind: 'toggleMouse'
  readonly button: MapMouseButton
  readonly direction: MapKeyDirection
}

/** One key press and release, or one key-down or key-up event. */
export interface MapKeyAction {
  readonly kind: 'key'
  readonly key: string
  readonly binding: MapKeyBinding
  readonly modifiers: readonly string[]
  readonly direction?: MapKeyDirection
}

/** One viewport capture. */
export interface MapScreenshotAction {
  readonly kind: 'screenshot'
}

/** One accessibility-tree read of the map snapshot. */
export interface MapTreeAction {
  readonly kind: 'tree'
  readonly options: MapTreeOptions
}

/** Everything the host port can be asked to do; `element` actions come from `./tree.ts`. */
export type MapAction =
  | MapClickAction
  | MapDragAction
  | MapScrollAction
  | MapMoveAction
  | MapToggleMouseAction
  | MapKeyAction
  | MapScreenshotAction
  | MapTreeAction
  | MapElementAction

type Params = Record<string, unknown>

/** What a translation binds to: the connection's latest screenshot, or null before the first capture. */
export interface MapTranslationContext {
  readonly screenshot: { readonly width: number; readonly height: number } | null
}

function invalid(message: string): never {
  throw new MapCuaError('INVALID_ARGUMENT', message)
}

function isRecord(value: unknown): value is Params {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredString(params: Params, key: string, min = 1): string {
  const value = params[key]
  if (typeof value !== 'string' || value.length < min) invalid(`${key} must be a string of at least ${min} character(s)`)
  return value
}

function optionalString(params: Params, key: string): string | undefined {
  return params[key] === undefined ? undefined : requiredString(params, key)
}

function requiredNumber(params: Params, key: string): number {
  const value = params[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid(`${key} must be a finite nonnegative number`)
  return value
}

function integerInRange(value: unknown, key: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    invalid(`${key} must be an integer from ${min} to ${max}`)
  }
  return value
}

function requiredInteger(params: Params, key: string, min: number, max: number): number {
  return integerInRange(params[key], key, min, max)
}

function optionalInteger(params: Params, key: string, min: number, max: number): number | undefined {
  const value = params[key]
  return value === undefined ? undefined : integerInRange(value, key, min, max)
}

function optionalBoolean(params: Params, key: string): boolean | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') invalid(`${key} must be true or false`)
  return value
}

function optionalEnum<T extends string>(params: Params, key: string, values: readonly T[]): T | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  return requiredEnum(params, key, values)
}

function requiredEnum<T extends string>(params: Params, key: string, values: readonly T[]): T {
  const value = params[key]
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) invalid(`${key} must be one of: ${values.join(', ')}`)
  return value as T
}

function optionalStringArray(params: Params, key: string): string[] | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) invalid(`${key} must be an array of strings`)
  return value as string[]
}

/** Require the application handle, and the window for window-scoped operations. */
function requireScope(params: Params, window: boolean): void {
  requiredString(params, 'appHandle')
  if (window) requiredString(params, 'windowId')
  else optionalString(params, 'windowId')
}

function rejectElementTarget(params: Params): void {
  if (params.elementId !== undefined) {
    invalid('Element targets are not supported for pointer input on the session map; use screenshot coordinates, or performAction and invoke on the element')
  }
}

function rejectSystemInput(params: Params): void {
  const value = params.useSystemInput
  if (value === undefined || value === false) return
  if (value === true) invalid('useSystemInput is not available on the session map, which dispatches no system input')
  invalid('useSystemInput must be true or false')
}

function relativeMode(params: Params): boolean {
  const value = params.relative
  if (value === undefined || value === false) return false
  if (value === true) return true
  invalid('relative must be true or false')
}

function mouseButton(params: Params): MapMouseButton {
  return optionalEnum(params, 'mouseButton', MOUSE_BUTTONS) ?? 'left'
}

/** Read one coordinate in the request's mode: integer thousandths when relative, screenshot pixels otherwise. */
function coordinate(params: Params, key: string, relative: boolean): number {
  return relative ? requiredInteger(params, key, 0, 999) : requiredNumber(params, key)
}

/** Convert one point to screenshot pixels; both modes need a screenshot to define the pixel space. */
function point(params: Params, context: MapTranslationContext, xKey: string, yKey: string): { xPx: number; yPx: number } {
  const relative = relativeMode(params)
  const x = coordinate(params, xKey, relative)
  const y = coordinate(params, yKey, relative)
  const shot = context.screenshot
  if (shot === null) {
    throw new MapCuaError('SCREENSHOT_REQUIRED', 'Take a screenshot before coordinate input; the map has no current viewport to map coordinates onto')
  }
  if (relative) {
    return {
      xPx: Math.min(Math.floor(x * shot.width / 1000), Math.max(0, shot.width - 1)),
      yPx: Math.min(Math.floor(y * shot.height / 1000), Math.max(0, shot.height - 1)),
    }
  }
  if (x >= shot.width || y >= shot.height) {
    throw new MapCuaError('OUTSIDE_SCREENSHOT', `Coordinate (${x}, ${y}) lies outside the latest screenshot of ${shot.width}x${shot.height} pixels`)
  }
  return { xPx: x, yPx: y }
}

function clickAction(params: Params, context: MapTranslationContext): MapClickAction {
  requireScope(params, true)
  rejectElementTarget(params)
  rejectSystemInput(params)
  const button = mouseButton(params)
  const clickCount = optionalInteger(params, 'clickCount', 1, 2)
  if (clickCount === 2 && button !== 'left') invalid('clickCount 2 is a double click of the left button; right and middle buttons click once')
  const holdMs = optionalInteger(params, 'holdMs', 0, Number.MAX_SAFE_INTEGER)
  const { xPx, yPx } = point(params, context, 'x', 'y')
  return {
    kind: 'click', xPx, yPx, button, clickCount: clickCount === 2 ? 2 : 1,
    modifiers: optionalStringArray(params, 'modifiers') ?? [],
    ...(holdMs !== undefined ? { holdMs } : {}),
  }
}

function dragAction(params: Params, context: MapTranslationContext): MapDragAction {
  requireScope(params, true)
  rejectElementTarget(params)
  rejectSystemInput(params)
  const from = point(params, context, 'fromX', 'fromY')
  const to = point(params, context, 'toX', 'toY')
  const durationMs = optionalInteger(params, 'durationMs', 1, 5000)
  const steps = optionalInteger(params, 'steps', 1, 240)
  return {
    kind: 'drag', fromXPx: from.xPx, fromYPx: from.yPx, toXPx: to.xPx, toYPx: to.yPx,
    button: mouseButton(params), modifiers: optionalStringArray(params, 'modifiers') ?? [],
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(steps !== undefined ? { steps } : {}),
  }
}

function scrollAction(params: Params, context: MapTranslationContext): MapScrollAction {
  requireScope(params, true)
  rejectElementTarget(params)
  const deltaLinesX = requiredInteger(params, 'deltaLinesX', -10, 10)
  const deltaLinesY = requiredInteger(params, 'deltaLinesY', -10, 10)
  if (deltaLinesX === 0 && deltaLinesY === 0) invalid('At least one of deltaLinesX and deltaLinesY must be nonzero')
  const { xPx, yPx } = point(params, context, 'x', 'y')
  return { kind: 'scroll', xPx, yPx, deltaLinesX, deltaLinesY }
}

function moveAction(params: Params, context: MapTranslationContext): MapMoveAction {
  requireScope(params, true)
  rejectElementTarget(params)
  rejectSystemInput(params)
  const { xPx, yPx } = point(params, context, 'x', 'y')
  return { kind: 'move', xPx, yPx }
}

function toggleMouseAction(params: Params): MapToggleMouseAction {
  requireScope(params, true)
  rejectSystemInput(params)
  return {
    kind: 'toggleMouse',
    button: requiredEnum(params, 'mouseButton', MOUSE_BUTTONS),
    direction: requiredEnum(params, 'direction', KEY_DIRECTIONS),
  }
}

function keyAction(params: Params, direction: MapKeyDirection | undefined): MapKeyAction {
  requireScope(params, false)
  rejectSystemInput(params)
  const key = requiredString(params, 'key')
  const binding = MAP_KEY_BINDINGS[key]
  if (binding === undefined) {
    throw new MapCuaError('UNSUPPORTED_KEY', `Key "${key}" has no map binding; bound keys: ${Object.keys(MAP_KEY_BINDINGS).join(', ')}`)
  }
  return {
    kind: 'key', key, binding, modifiers: optionalStringArray(params, 'modifiers') ?? [],
    ...(direction !== undefined ? { direction } : {}),
  }
}

function screenshotAction(params: Params): MapScreenshotAction {
  requireScope(params, true)
  return { kind: 'screenshot' }
}

/**
 * Validate the traversal options of a getState request as the upstream protocol admits them.
 * @param params - Operation parameters.
 * @returns The options present on the request, every one optional.
 * @throws MapCuaError `INVALID_ARGUMENT` for a wrong type or a limit outside the native protocol's range.
 */
export function translateTreeOptions(params: Params): MapTreeOptions {
  requireScope(params, false)
  const includeMenus = optionalBoolean(params, 'includeMenus')
  const details = optionalBoolean(params, 'details')
  const showDiff = optionalBoolean(params, 'showDiff')
  const maxElements = optionalInteger(params, 'maxElements', 1, MAP_TREE_MAX_ELEMENTS)
  const maxDepth = optionalInteger(params, 'maxDepth', 1, MAP_TREE_MAX_DEPTH)
  return {
    ...(includeMenus !== undefined ? { includeMenus } : {}),
    ...(details !== undefined ? { details } : {}),
    ...(showDiff !== undefined ? { showDiff } : {}),
    ...(maxElements !== undefined ? { maxElements } : {}),
    ...(maxDepth !== undefined ? { maxDepth } : {}),
  }
}

function treeAction(params: Params): MapTreeAction {
  return { kind: 'tree', options: translateTreeOptions(params) }
}

/**
 * Translate one CUA operation into the map action it dispatches.
 * @param method - Operation name; discovery and element operations are served elsewhere and translate to nothing.
 * @param params - Operation parameters as the request carried them, after host coordinate conversion when the
 *   upstream host applied it.
 * @param context - The connection's latest screenshot, which defines the pixel space of both coordinate modes.
 * @returns The map action for the host port.
 * @throws MapCuaError `INVALID_ARGUMENT` for parameters the upstream protocol would refuse, `UNSUPPORTED_METHOD`
 *   for an operation the map does not serve, `UNSUPPORTED_KEY` for an unbound key, `SCREENSHOT_REQUIRED` before
 *   the first screenshot, and `OUTSIDE_SCREENSHOT` for an absolute point beyond the latest screenshot.
 */
export function translateOperation(method: string, params: Params, context: MapTranslationContext): MapAction {
  if (!isRecord(params)) invalid('params must be a JSON object')
  switch (method) {
    case 'click': return clickAction(params, context)
    case 'drag': return dragAction(params, context)
    case 'scroll': return scrollAction(params, context)
    case 'mouseMove': return moveAction(params, context)
    case 'toggleMouse': return toggleMouseAction(params)
    case 'pressKey': return keyAction(params, undefined)
    case 'sendKeyEvent': return keyAction(params, requiredEnum(params, 'direction', KEY_DIRECTIONS))
    case 'screenshot': return screenshotAction(params)
    case 'getState': return treeAction(params)
    default: throw new MapCuaError('UNSUPPORTED_METHOD', `${method} is not served by the session map`)
  }
}
