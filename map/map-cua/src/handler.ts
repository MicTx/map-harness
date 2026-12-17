/**
 * Map operation handler: routes each request to the surface builders, the tree
 * projection, or the operation translation over injected host ports, and keeps
 * the per-connection screenshot and snapshot that input and element actions
 * bind to. The connection also tracks its pointer: a hover only places it, a
 * button press records its origin, and the release after movement is the drag
 * between the two.
 * @module @map-harness/map-cua/handler
 */
import { randomUUID } from 'node:crypto'
import { MapCuaError, translateOperation, translateTreeOptions, type MapAction, type MapDragAction, type MapMouseButton, type MapToggleMouseAction } from './actions.ts'
import type { MapChannelHandler } from './channel.ts'
import {
  MAP_APP_ID, MAP_APP_NAME, MAP_WINDOW_BOUNDS_UNCAPTURED, MAP_WINDOW_ID,
  capabilitiesResult, findAppsResult, getAppResult, listAppsResult, listWindowsResult, type MapCuaBounds,
} from './surface.ts'
import {
  actionSchemaOf, describeElementAction, diffOutline, isMapJsonValue, listActionsOf, projectMapTree, resolveMapTreeOptions,
  type MapJsonValue, type MapTreeProjection, type MapTreeSource,
} from './tree.ts'

type Params = Record<string, unknown>

/** One viewport capture from the host port: a canonical base64 PNG of exactly width × height pixels. */
export interface MapCuaScreenshot {
  readonly data: string
  readonly width: number
  readonly height: number
  readonly bounds: MapCuaBounds
}

/** Host services the bridge operates through; every port may reject to refuse an operation. */
export interface MapCuaPorts {
  /**
   * Capture the live session map viewport.
   * @param signal - Cancelled when the host cancels the request or the owning tool call.
   */
  readonly screenshot: (signal: AbortSignal) => Promise<MapCuaScreenshot>
  /**
   * Dispatch one map action.
   * @param action - The translated pointer, keyboard, or element action.
   * @param signal - Cancelled when the host cancels the request or the owning tool call.
   */
  readonly act: (action: MapAction, signal: AbortSignal) => Promise<unknown>
  /**
   * Read the current plain-JSON map snapshot.
   * @param signal - Cancelled when the host cancels the request or the owning tool call.
   */
  readonly snapshot: (signal: AbortSignal) => Promise<MapTreeSource>
}

/** Limits applied when a getState request omits maxElements or maxDepth. */
export interface MapHandlerLimits {
  readonly maxElements: number
  readonly maxDepth: number
}

/** Pointer and keyboard actions the handler dispatches; tree, screenshot, and element actions take other paths. */
type MapInputAction = Exclude<MapAction, { kind: 'tree' } | { kind: 'screenshot' } | { kind: 'element' }>

/** The connection's last known pointer position in screenshot pixels, when a pointer operation placed it. */
interface Pointer {
  readonly xPx: number
  readonly yPx: number
}

/** A button pressed at a known pointer position, released by a later toggleMouse up. */
interface Press extends Pointer {
  readonly button: MapMouseButton
}

function invalid(message: string): never {
  throw new MapCuaError('INVALID_ARGUMENT', message)
}

function samePoint(a: Pointer, b: Pointer): boolean {
  return a.xPx === b.xPx && a.yPx === b.yPx
}

/**
 * Create the request handler of one connection.
 * @param ports - Host ports for capture, dispatch, and snapshot reads.
 * @param limits - Defaults for a getState read that omits its traversal limits.
 * @returns The handler for `createMapChannel`.
 */
export function createMapHandler(ports: MapCuaPorts, limits: MapHandlerLimits): MapChannelHandler {
  const appHandle = `map:${randomUUID()}`
  let screenshot: MapCuaScreenshot | null = null
  let current: MapTreeProjection | null = null
  let pointer: Pointer | null = null
  let press: Press | null = null

  const bounds = (): MapCuaBounds => screenshot?.bounds ?? MAP_WINDOW_BOUNDS_UNCAPTURED
  const context = (): { screenshot: { width: number; height: number } | null } =>
    ({ screenshot: screenshot === null ? null : { width: screenshot.width, height: screenshot.height } })

  /** Require this connection's application handle, and the map window for window-scoped operations. */
  function requireScope(params: Params, needWindow: boolean): void {
    const handle = params.appHandle
    if (typeof handle !== 'string' || handle.length === 0) {
      invalid('appHandle is required; select the session map with getApp first')
    }
    if (handle !== appHandle) {
      invalid(`appHandle "${handle}" was not issued to this connection; select the session map again with getApp`)
    }
    const windowId = params.windowId
    if ((windowId !== undefined && windowId !== MAP_WINDOW_ID) || (needWindow && windowId === undefined)) {
      invalid(`windowId must be "${MAP_WINDOW_ID}"; the session map has one window`)
    }
  }

  /** Require a snapshot scope that still matches the latest read; returns its elements, the element id, and the snapshot revision. */
  function requireElement(params: Params): { elements: MapTreeProjection['elements']; elementId: string; revision: MapTreeProjection['revision'] } {
    requireScope(params, false)
    const snapshotId = params.snapshotId
    if (current === null || snapshotId !== current.snapshotId) {
      throw new MapCuaError('STALE_SNAPSHOT', 'The map snapshot was never read or has changed; call getState again and use the element ids it returns')
    }
    const elementId = params.elementId
    if (typeof elementId !== 'string' || elementId.length === 0) {
      invalid('elementId must be a non-empty string from the latest getState')
    }
    return { elements: current.elements, elementId, revision: current.revision }
  }

  function requireAction(params: Params): string {
    const action = params.action
    if (typeof action !== 'string' || action.length === 0) invalid('action must be a non-empty action name from listActions')
    return action
  }

  /** Require a JSON argument when the request carries one. */
  function argumentOf(params: Params): MapJsonValue | undefined {
    const argument = params.argument
    if (argument !== undefined && !isMapJsonValue(argument)) invalid('argument must be a JSON value')
    return argument
  }

  async function dispatchElement(
    scope: { elements: MapTreeProjection['elements']; elementId: string; revision: MapTreeProjection['revision'] }, action: string,
    argument: MapJsonValue | undefined, signal: AbortSignal,
  ): Promise<{ dispatched: true }> {
    const elementAction = describeElementAction(scope.elements, scope.elementId, action, argument, scope.revision)
    signal.throwIfAborted()
    await ports.act(elementAction, signal)
    return { dispatched: true }
  }

  async function readState(params: Params, signal: AbortSignal): Promise<unknown> {
    const requested = translateTreeOptions(params)
    const options = resolveMapTreeOptions(requested, limits)
    signal.throwIfAborted()
    const projection = projectMapTree(await ports.snapshot(signal), options)
    const tree = requested.showDiff === true && current !== null ? diffOutline(current.tree, projection.tree) : projection.tree
    current = projection
    return {
      appHandle,
      windowId: typeof params.windowId === 'string' ? params.windowId : null,
      snapshotId: projection.snapshotId,
      tree,
      windows: listWindowsResult(bounds()),
      truncated: projection.truncated,
    }
  }

  async function capture(params: Params, signal: AbortSignal): Promise<unknown> {
    requireScope(params, true)
    signal.throwIfAborted()
    const shot = await ports.screenshot(signal)
    screenshot = shot
    return {
      mimeType: 'image/png', data: shot.data, pixelWidth: shot.width, pixelHeight: shot.height,
      windowId: MAP_WINDOW_ID, bounds: shot.bounds, coordinateSpace: 'window-pixels',
    }
  }

  function inputActionOf(method: string, params: Params): MapInputAction {
    const action = translateOperation(method, params, context())
    switch (action.kind) {
      case 'tree':
      case 'screenshot':
      case 'element':
        throw new MapCuaError('UNSUPPORTED_METHOD', `${method} is not a map input operation`)
      default:
        return action
    }
  }

  /**
   * Track where the pointer stands after a pointer operation: clicks, scrolls, and moves place it, a drag
   * leaves it at its end point, and a button press or release keeps it where it was.
   */
  function trackPointer(action: MapInputAction): void {
    switch (action.kind) {
      case 'click':
      case 'scroll':
      case 'move':
        pointer = { xPx: action.xPx, yPx: action.yPx }
        return
      case 'drag':
        pointer = { xPx: action.toXPx, yPx: action.toYPx }
        return
      default:
    }
  }

  /**
   * Apply a button press or release to the connection's press state and return the action it stands
   * for: a press only records its origin, a release without movement does nothing, and a release after
   * movement is the drag from the recorded origin to the current pointer.
   */
  function toggleMouseAction(action: MapToggleMouseAction): MapDragAction | null {
    if (action.direction === 'down') {
      if (press !== null) throw new MapCuaError('INVALID_ARGUMENT', `${press.button} is already pressed; release it before pressing ${action.button}`)
      if (pointer === null) throw new MapCuaError('INVALID_ARGUMENT', 'no pointer position is known; move or click before pressing a button')
      press = { ...pointer, button: action.button }
      return null
    }
    if (press === null) throw new MapCuaError('INVALID_ARGUMENT', `${action.button} is not pressed`)
    const origin = press
    press = null
    if (origin.button !== action.button) throw new MapCuaError('INVALID_ARGUMENT', `${origin.button} is pressed, not ${action.button}`)
    if (pointer === null || samePoint(origin, pointer)) return null
    return {
      kind: 'drag', fromXPx: origin.xPx, fromYPx: origin.yPx, toXPx: pointer.xPx, toYPx: pointer.yPx,
      button: origin.button, modifiers: [],
    }
  }

  async function dispatchInput(method: string, params: Params, signal: AbortSignal): Promise<unknown> {
    const action = inputActionOf(method, params)
    signal.throwIfAborted()
    trackPointer(action)
    let dispatched: MapInputAction | null = action
    switch (action.kind) {
      case 'move':
        // A hover reads nothing and writes nothing on the session map; it only places the pointer.
        dispatched = null
        break
      case 'toggleMouse':
        dispatched = toggleMouseAction(action)
        break
      case 'key':
        if (action.direction !== undefined) {
          throw new MapCuaError('UNSUPPORTED_ACTION', 'the session map binds keys as whole presses; use pressKey')
        }
        break
      default:
    }
    if (dispatched !== null) await ports.act(dispatched, signal)
    return action.kind === 'move'
      ? { dispatched: true, hoverRoute: 'window-message', systemPointerMoved: false }
      : { dispatched: true }
  }

  function findAppsQuery(params: Params): string | null {
    const query = params.query
    if (query !== null && typeof query !== 'string') invalid('findApps requires a string query or null')
    if (typeof query === 'string' && query !== '' && query.trim() === '') {
      invalid('A whitespace-only query matches nothing; pass an empty string or null to list every application')
    }
    return query
  }

  function getAppSelector(params: Params): string {
    const selector = params.selector
    if (typeof selector !== 'string' || selector.length === 0) invalid('getApp requires a non-empty selector string')
    if (selector !== MAP_APP_ID && selector !== MAP_APP_NAME) {
      invalid(`"${selector}" does not name the session map; use "${MAP_APP_ID}"`)
    }
    return selector
  }

  return async function handle(method: string, params: Params, signal: AbortSignal): Promise<unknown> {
    switch (method) {
      case 'getCapabilities': return capabilitiesResult()
      case 'listApps': return listAppsResult()
      case 'findApps': return findAppsResult(findAppsQuery(params))
      case 'getApp': {
        getAppSelector(params)
        return getAppResult(appHandle)
      }
      case 'listWindows': {
        requireScope(params, false)
        return listWindowsResult(bounds())
      }
      case 'getState': return readState(params, signal)
      case 'listActions': {
        const scope = requireElement(params)
        return [...listActionsOf(scope.elements, scope.elementId)]
      }
      case 'getActionSchema': return actionSchemaOf(requireAction(params))
      case 'performAction': {
        const scope = requireElement(params)
        return dispatchElement(scope, requireAction(params), argumentOf(params), signal)
      }
      case 'invoke': {
        const scope = requireElement(params)
        const [first] = listActionsOf(scope.elements, scope.elementId)
        return first === undefined ? { dispatched: false } : dispatchElement(scope, first, undefined, signal)
      }
      case 'screenshot': return capture(params, signal)
      default: return dispatchInput(method, params, signal)
    }
  }
}
