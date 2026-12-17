/**
 * Session-bound host ports for the map CUA backend: screenshots, pointer and
 * keyboard actions, element actions, and tree reads against the map container
 * bound to the connection's owning Agent. A screenshot dispatches `map_observe`
 * as a logged sub-call of the `cua` call and returns the published, revision-
 * bound PNG; pointer and keyboard actions cite the latest observation through
 * the `map_use` client fence; element actions run the container's change ops
 * with the snapshot revision as the expected revision; the tree read projects
 * the container state. Every refusal is a MapCuaError with a stable code.
 * @module @map-harness/map-cua/ports
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AttachmentId, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ToolDefinition, ToolErrorInfo, ToolFailure } from '@deepseek-ai/dsh-tools'
import {
  imagePointInMapContent, wgs84OfDisplayPoint,
  type GeoJsonFeatureCollection, type MapContainerService, type MapObservationRecord, type MapProjectionState,
} from '@map-harness/map-container'
import { MapCuaError, type MapAction, type MapClickAction, type MapDragAction, type MapElementAction, type MapKeyAction, type MapMouseButton, type MapScrollAction } from './actions.ts'
import { dispatchMapTool, settleMapSubDispatch, startMapSubDispatch, type MapSubDispatchOutcome } from './call-scope.ts'
import type { MapCuaPorts, MapCuaScreenshot } from './handler.ts'
import type { MapTreeSource } from './tree.ts'

/** The map tools a port dispatches; the plugin supplies the registered definitions. */
export interface MapCuaToolDefinitions {
  /** `map_observe`: captures the session map for one accepted call and publishes the observation record. */
  readonly observe: ToolDefinition
  /** `map_use`: one bounded pan, zoom, click, or finish bound to the cited observation. */
  readonly use: ToolDefinition
  /** `layer_set_state`: batch layer presentation changes as one revision. */
  readonly setLayerState: ToolDefinition
  /** `map_fit_view`: fits the view to a bbox, a layer extent, or the AOI. */
  readonly fitView: ToolDefinition
  /** `map_set_basemap`: selects a configured basemap. */
  readonly setBasemap: ToolDefinition
  /** `map_set_view`: moves the view to a WGS84 center and zoom. */
  readonly setView: ToolDefinition
  /** `map_edit_annotation`: revision-checked annotation changes. */
  readonly editAnnotation: ToolDefinition
}

/** Port settings the plugin resolves from its validated configuration. */
export interface MapCuaPortOptions {
  readonly definitions: MapCuaToolDefinitions
  /** Capture window of one screenshot in milliseconds, inside `map_observe`'s [1000, 60000] range. */
  readonly observeTimeoutMs: number
}

/** Scroll lines that make one zoom level: three lines, the usual one wheel notch, zoom one level. */
export const MAP_CUA_SCROLL_LINES_PER_ZOOM_LEVEL = 3
/** Screenshot pixels of map content one line of horizontal scroll moves. */
export const MAP_CUA_SCROLL_PX_PER_LINE = 40
/** Zoom level an annotation zoom-to lands at when the annotation has no area to fit. */
export const MAP_CUA_ANNOTATION_FOCUS_ZOOM = 14
/** Largest zoom delta `map_use` admits. */
const MAX_ZOOM_DELTA = 4
/** Largest zoom level the view accepts. */
const MAX_VIEW_ZOOM = 24

/** Denial for teammates: the session map's camera, observations, and visible state stay Lead-owned. */
const TEAMMATE_DENIAL = 'teammates have read-only access to the lead map; read it with map_get_state and return artifacts or geometry to the lead agent to operate the visible map'

/** A Cordis context and its loader parents, as service resolution walks them. */
type ServiceContext = { get(name: string): unknown; fiber?: { parent?: ServiceContext } }

/** One GeoJSON feature as the container stores it, enough to name, locate, and frame an annotation. */
type StoredFeature = { readonly id?: string | number; readonly geometry: { type: string; coordinates?: unknown } | null; readonly properties?: Record<string, unknown> | null }

/** One annotation of the snapshot, keyed the way `map_edit_annotation` addresses features. */
interface AnnotationEntry {
  readonly id: string
  readonly feature: StoredFeature
  readonly title?: string
  readonly kind?: string
}

/** Read one host service through an Agent scope and its Cordis context parents. */
function serviceOf<T>(agent: Agent, name: string): T | undefined {
  let context = agent.ctx as ServiceContext | undefined
  for (let depth = 0; context !== undefined && depth < 16; depth += 1) {
    const value = context.get(name) as T | undefined
    if (value !== undefined) return value
    context = context.fiber?.parent
  }
  return undefined
}

/** Whether the Agent runs as a subagent teammate, whose own session is not the Lead's map session. */
function isTeammate(agent: Agent): boolean {
  return agent.session.header.origin === 'subagent'
}

/** The error code of a tool failure or a thrown coded error, when it carries one. */
function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { readonly code?: unknown }).code
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

/** The message of a tool failure or a thrown error. */
function messageOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && typeof (error as { readonly message?: unknown }).message === 'string') {
    return (error as { readonly message: string }).message
  }
  return String(error)
}

/** Convert a map-tool refusal into the stable refusal the channel reports. */
function refused(code: string | undefined, message: string): MapCuaError {
  return new MapCuaError(code === 'STALE_OBSERVATION' || code === 'STALE_SNAPSHOT' ? 'STALE_SNAPSHOT' : 'MAP_ACTION_REFUSED', message)
}

/** The HarnessError-style identity of a thrown value, when it carries one. */
function infoOf(error: unknown): ToolErrorInfo | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const { name, code, reason } = error as { readonly name?: unknown; readonly code?: unknown; readonly reason?: unknown }
  if (typeof name !== 'string' || name.length === 0 || typeof code !== 'string' || code.length === 0) return undefined
  return { name, code, ...(typeof reason === 'string' ? { reason } : {}) }
}

/** A thrown dispatch failure as the canonical failure its settle event records. */
function failureOf(error: unknown): ToolFailure {
  const info = infoOf(error)
  return info === undefined ? { message: messageOf(error) } : { message: messageOf(error), info }
}

/** The structured JSON of one map tool result; the registered MCP-canonical tools carry it under `structuredContent`. */
function toolValueOf(value: JsonValue): JsonValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const structured = (value as { readonly structuredContent?: JsonValue }).structuredContent
  return structured === undefined ? value : structured
}

/** The latest observation a pointer action cites; there is none before the first screenshot of a session. */
function latestObservationOf(state: MapProjectionState, action: string): MapObservationRecord {
  const record = state.latestObservation
  if (record === null) {
    throw new MapCuaError('SCREENSHOT_REQUIRED', `The map has no current observation for a ${action}; take a screenshot first`)
  }
  return record
}

/** Require a point of the latest screenshot to lie inside the observation's map content, not its chrome. */
function requireInMapContent(record: MapObservationRecord, xPx: number, yPx: number, action: string): void {
  if (!imagePointInMapContent(record, xPx, yPx)) {
    throw new MapCuaError('OUTSIDE_SCREENSHOT', `Point (${xPx}, ${yPx}) lies outside the map content of the latest observation; the session map's panels take no pointer input (${action})`)
  }
}

/** Whether a pointer action uses the one button the map dispatches. */
function requireLeftButton(button: MapMouseButton, action: string): void {
  if (button !== 'left') {
    throw new MapCuaError('UNSUPPORTED_ACTION', `the session map dispatches ${action} with the left button only`)
  }
}

/** The annotation feature id rule of the layer selection: a string id, else `f-` with the number or the feature's position in its layer. */
function annotationIdOf(feature: StoredFeature, index: number): string {
  if (typeof feature.id === 'string' && feature.id.length > 0) return feature.id
  return `f-${typeof feature.id === 'number' ? feature.id : index + 1}`
}

/** Every annotation on the map, in layer order, keyed by the id `map_edit_annotation` deletes by. */
function annotationsOf(state: MapProjectionState): AnnotationEntry[] {
  return state.layers
    .filter(layer => layer.role === 'user-annotation')
    .flatMap(layer => ((layer.data as GeoJsonFeatureCollection | undefined)?.features ?? []).map((feature, index): AnnotationEntry => {
      const properties = (feature.properties ?? {}) as { name?: unknown; title?: unknown }
      const label = typeof properties.name === 'string' && properties.name.length > 0
        ? properties.name
        : typeof properties.title === 'string' && properties.title.length > 0 ? properties.title : undefined
      const id = annotationIdOf(feature, index)
      return {
        id,
        feature,
        ...(label === undefined ? (feature.id === undefined ? {} : { title: id }) : { title: label }),
        ...(feature.geometry === null ? {} : { kind: feature.geometry.type }),
      }
    }))
}

/** Every position of a GeoJSON geometry, flattened. */
function positionsOf(geometry: { type: string; coordinates?: unknown }): readonly (readonly [number, number])[] {
  const out: [number, number][] = []
  const walk = (value: unknown): void => {
    if (!Array.isArray(value)) return
    const [x, y] = value as [unknown, unknown]
    if (typeof x === 'number' && typeof y === 'number') {
      out.push([x, y])
      return
    }
    for (const item of value) walk(item)
  }
  walk(geometry.coordinates)
  return out
}

/** The WGS84 extent of a geometry with area, or undefined when it has none or collapses to a point. */
function areaExtentOf(geometry: { type: string; coordinates?: unknown }): [number, number, number, number] | undefined {
  const points = positionsOf(geometry)
  if (points.length === 0) return undefined
  const xs = points.map(point => point[0])
  const ys = points.map(point => point[1])
  const [west, east] = [Math.min(...xs), Math.max(...xs)]
  const [south, north] = [Math.min(...ys), Math.max(...ys)]
  return west === east || south === north ? undefined : [west, south, east, north]
}

/** The WGS84 center of every position of a geometry, or undefined when it has none. */
function centerOf(geometry: { type: string; coordinates?: unknown }): [number, number] | undefined {
  const points = positionsOf(geometry)
  if (points.length === 0) return undefined
  return [
    points.reduce((sum, point) => sum + point[0], 0) / points.length,
    points.reduce((sum, point) => sum + point[1], 0) / points.length,
  ]
}

/** The view center as WGS84 lon/lat for `map_set_view`; the stored center when its projection does not convert. */
function wgs84CenterOf(view: MapProjectionState['view']): [number, number] {
  const center = wgs84OfDisplayPoint(view.center, view.wkid)
  return typeof center === 'string' ? [view.center[0], view.center[1]] : [center[0], center[1]]
}

/** Rebuild one `map_observe` reply's observation identity and image from its JSON fields. */
function observationResultOf(value: JsonValue): { readonly observationId: string; readonly image: ImageAttachmentRef } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MapCuaError('MAP_ACTION_REFUSED', 'map_observe returned no observation record')
  }
  const record = value as { readonly observation_id?: unknown; readonly image?: unknown }
  const image = record.image
  if (typeof record.observation_id !== 'string' || typeof image !== 'object' || image === null || Array.isArray(image)) {
    throw new MapCuaError('MAP_ACTION_REFUSED', `map_observe returned no observation image; fields: ${Object.keys(record).join(', ')}`)
  }
  const ref = image as { readonly attachmentId?: unknown; readonly bytes?: unknown; readonly width?: unknown; readonly height?: unknown; readonly name?: unknown }
  if (typeof ref.attachmentId !== 'string' || typeof ref.bytes !== 'number' || typeof ref.width !== 'number' || typeof ref.height !== 'number') {
    throw new MapCuaError('MAP_ACTION_REFUSED', 'map_observe returned an incomplete image reference')
  }
  return {
    observationId: record.observation_id,
    image: {
      attachmentId: brandString<AttachmentId>(ref.attachmentId),
      mediaType: 'image/png',
      bytes: ref.bytes,
      width: ref.width,
      height: ref.height,
      ...(typeof ref.name === 'string' ? { name: ref.name } : {}),
    },
  }
}

/**
 * Create the host ports of one connection.
 * @param agent - The Agent owning the connection, whose session map the ports operate on; undefined for a connection without one.
 * @param options - The map tool definitions and the screenshot capture window.
 * @returns Ports for `createMapHandler`: screenshot, act, and snapshot.
 */
export function createSessionMapCuaPorts(agent: Agent | undefined, options: MapCuaPortOptions): MapCuaPorts {
  const { definitions, observeTimeoutMs } = options

  /** The Lead Agent owning the map; every operation needs one. */
  function requireLead(): Agent {
    if (agent === undefined) {
      throw new MapCuaError('MAP_ACTION_REFUSED', 'the session map is reached only through an agent-owned connection')
    }
    if (isTeammate(agent)) throw new MapCuaError('MAP_ACTION_REFUSED', TEAMMATE_DENIAL)
    return agent
  }

  function requireMap(owner: Agent): MapContainerService {
    const map = serviceOf<MapContainerService>(owner, 'map')
    if (map === undefined) {
      throw new MapCuaError('MAP_ACTION_REFUSED', 'the map container service is not mounted; this deployment has no session map')
    }
    return map
  }

  /**
   * Run one map tool as a sub-call of the enclosing `cua` call and return its structured value, or refuse.
   * The nested dispatch passes no log, so it appends no root `tool/call`; the `tool/ptc-dispatch-start`
   * and `tool/ptc-dispatch` events bracket it and the map projection folds that pair.
   */
  async function run(definition: ToolDefinition, args: Record<string, unknown>, owner: Agent, signal: AbortSignal): Promise<JsonValue> {
    const start = startMapSubDispatch(definition, args, owner)
    let outcome: MapSubDispatchOutcome
    try {
      outcome = await dispatchMapTool(owner, definition, args, signal, start.subCallId)
    } catch (error: unknown) {
      settleMapSubDispatch(start, { ok: false, error: failureOf(error) }, owner)
      throw refused(codeOf(error), messageOf(error))
    }
    settleMapSubDispatch(start, outcome, owner)
    if (!outcome.ok) throw refused(outcome.error.info?.code, outcome.error.message)
    return toolValueOf(outcome.result.value)
  }

  /** The Lead's current state; an action other than finish requires that the user has not taken control. */
  function stateForAction(owner: Agent, action: string): MapProjectionState {
    const map = requireMap(owner)
    const interaction = map.interactionOf(owner.session)
    if (interaction.stopped !== null && action !== 'finish') {
      throw new MapCuaError('MAP_ACTION_REFUSED', interaction.stopped === 'user-interrupted'
        ? 'The user took control of the map; wait for a new user request.'
        : 'Map use has stopped for this turn; wait for a new user request.')
    }
    return map.stateOf(owner.session)
  }

  async function screenshot(signal: AbortSignal): Promise<MapCuaScreenshot> {
    const owner = requireLead()
    requireMap(owner)
    const observed = observationResultOf(await run(definitions.observe, { timeout_ms: observeTimeoutMs }, owner, signal))
    const attachments = serviceOf<{ readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<{ data: Uint8Array }> }>(owner, 'attachments')
    if (attachments === undefined) {
      throw new MapCuaError('MAP_ACTION_REFUSED', 'the attachment service is unavailable; the map image could not be read')
    }
    const stored = await attachments.readImage(observed.image, signal)
    const { width, height } = observed.image
    return {
      data: Buffer.from(stored.data).toString('base64'),
      width,
      height,
      bounds: { x: 0, y: 0, width, height },
    }
  }

  async function click(action: MapClickAction, signal: AbortSignal): Promise<unknown> {
    const owner = requireLead()
    requireLeftButton(action.button, 'click')
    const state = stateForAction(owner, 'click')
    const record = latestObservationOf(state, 'click')
    requireInMapContent(record, action.xPx, action.yPx, 'click')
    const value = await run(definitions.use, { action: 'click', observation_id: record.observationId, x_px: action.xPx, y_px: action.yPx }, owner, signal) as { hit: boolean }
    return { dispatched: true, observationId: record.observationId, hit: value.hit, clicks: action.clickCount }
  }

  async function pan(dxPx: number, dyPx: number, owner: Agent, signal: AbortSignal): Promise<unknown> {
    if (dxPx === 0 && dyPx === 0) return { dispatched: true, moved: false }
    const observationId = latestObservationOf(stateForAction(owner, 'pan'), 'pan').observationId
    const value = await run(definitions.use, { action: 'pan', observation_id: observationId, dx_px: dxPx, dy_px: dyPx }, owner, signal) as {
      candidate_revision: number
    }
    return { dispatched: true, observationId, candidateRevision: value.candidate_revision }
  }

  async function drag(action: MapDragAction, signal: AbortSignal): Promise<unknown> {
    const owner = requireLead()
    requireLeftButton(action.button, 'drag')
    const record = latestObservationOf(stateForAction(owner, 'drag'), 'drag')
    requireInMapContent(record, action.fromXPx, action.fromYPx, 'drag start')
    requireInMapContent(record, action.toXPx, action.toYPx, 'drag end')
    return pan(action.toXPx - action.fromXPx, action.toYPx - action.fromYPx, owner, signal)
  }

  async function scroll(action: MapScrollAction, signal: AbortSignal): Promise<unknown> {
    const owner = requireLead()
    if (action.deltaLinesY === 0) {
      return pan(action.deltaLinesX * MAP_CUA_SCROLL_PX_PER_LINE, 0, owner, signal)
    }
    const record = latestObservationOf(stateForAction(owner, 'zoom'), 'zoom')
    requireInMapContent(record, action.xPx, action.yPx, 'scroll')
    const deltaZoom = Math.round(Math.max(-MAX_ZOOM_DELTA, Math.min(MAX_ZOOM_DELTA, -action.deltaLinesY / MAP_CUA_SCROLL_LINES_PER_ZOOM_LEVEL)) * 100) / 100
    const value = await run(definitions.use, {
      action: 'zoom', observation_id: record.observationId, delta_zoom: deltaZoom, anchor_x_px: action.xPx, anchor_y_px: action.yPx,
    }, owner, signal) as { candidate_revision: number }
    return { dispatched: true, observationId: record.observationId, candidateRevision: value.candidate_revision, deltaZoom }
  }

  async function zoomByKey(binding: { readonly deltaZoom: number }, owner: Agent, signal: AbortSignal): Promise<unknown> {
    const observationId = latestObservationOf(stateForAction(owner, 'zoom'), 'zoom').observationId
    const value = await run(definitions.use, { action: 'zoom', observation_id: observationId, delta_zoom: binding.deltaZoom }, owner, signal) as {
      candidate_revision: number
    }
    return { dispatched: true, observationId, candidateRevision: value.candidate_revision }
  }

  async function key(action: MapKeyAction, signal: AbortSignal): Promise<unknown> {
    const owner = requireLead()
    const binding = action.binding
    switch (binding.effect) {
      case 'finish':
        return run(definitions.use, { action: 'finish' }, owner, signal)
      case 'pan':
        return pan(binding.dxPx, binding.dyPx, owner, signal)
      case 'zoom':
        return zoomByKey(binding, owner, signal)
      default:
        return assertNeverBinding(binding)
    }
  }

  async function element(action: MapElementAction, signal: AbortSignal): Promise<unknown> {
    const owner = requireLead()
    const state = stateForAction(owner, action.action)
    if (state.revision !== action.revision) {
      throw new MapCuaError('STALE_SNAPSHOT', `The map moved from revision ${String(action.revision)} to ${state.revision}; call getState again and use its element ids`)
    }
    const revision = state.revision
    const layer = state.layers.find(candidate => candidate.id === action.ref)
    const annotation = layer === undefined ? annotationsOf(state).find(entry => entry.id === action.ref) : undefined
    switch (action.action) {
      case 'toggle-visibility': {
        if (layer === undefined) throw new MapCuaError('STALE_SNAPSHOT', `Layer ${action.ref} is no longer on the map; call getState again`)
        const visible = action.argument ?? !layer.visible
        return run(definitions.setLayerState, {
          states: [{ layer_id: action.ref, visible }], expected_revision: revision,
        }, owner, signal)
      }
      case 'zoom-to': {
        if (layer !== undefined) return run(definitions.fitView, { layer_id: action.ref }, owner, signal)
        if (annotation === undefined) throw new MapCuaError('STALE_SNAPSHOT', `Annotation ${action.ref} is no longer on the map; call getState again`)
        if (annotation.feature.geometry === null) throw new MapCuaError('UNSUPPORTED_ACTION', `Annotation ${action.ref} has no geometry to zoom to`)
        const extent = areaExtentOf(annotation.feature.geometry)
        if (extent === undefined) {
          const center = centerOf(annotation.feature.geometry)
          if (center === undefined) throw new MapCuaError('UNSUPPORTED_ACTION', `Annotation ${action.ref} has no position to zoom to`)
          return run(definitions.setView, { center, zoom: Math.max(state.view.zoom, MAP_CUA_ANNOTATION_FOCUS_ZOOM) }, owner, signal)
        }
        return run(definitions.fitView, { bbox: extent }, owner, signal)
      }
      case 'delete': {
        if (annotation === undefined) throw new MapCuaError('STALE_SNAPSHOT', `Annotation ${action.ref} is no longer on the map; call getState again`)
        return run(definitions.editAnnotation, {
          change: { op: 'annotation-delete', featureIds: [action.ref] }, expected_revision: revision,
        }, owner, signal)
      }
      case 'select':
        if (state.basemap === null || state.basemap.basemap.id !== action.ref) {
          throw new MapCuaError('STALE_SNAPSHOT', `Basemap ${action.ref} is no longer selected; call getState again`)
        }
        return run(definitions.setBasemap, { source_id: action.ref }, owner, signal)
      case 'zoom-in':
      case 'zoom-out': {
        const zoom = Math.max(0, Math.min(MAX_VIEW_ZOOM, state.view.zoom + (action.action === 'zoom-in' ? 1 : -1)))
        return run(definitions.setView, { center: wgs84CenterOf(state.view), zoom }, owner, signal)
      }
      default:
        throw new MapCuaError('UNSUPPORTED_ACTION', `"${action.action}" is not a map element action; see listActions`)
    }
  }

  async function act(action: MapAction, signal: AbortSignal): Promise<unknown> {
    switch (action.kind) {
      case 'click': return click(action, signal)
      case 'drag': return drag(action, signal)
      case 'scroll': return scroll(action, signal)
      case 'key': return key(action, signal)
      case 'element': return element(action, signal)
      case 'move':
        // A hover is a read-only pointer placement; the next observation shows any hover card it opened.
        return { dispatched: true }
      default:
        throw new MapCuaError('UNSUPPORTED_METHOD', `${action.kind} is served by the bridge, not by a host port`)
    }
  }

  async function snapshot(signal: AbortSignal): Promise<MapTreeSource> {
    const owner = requireLead()
    signal.throwIfAborted()
    const state = requireMap(owner).stateOf(owner.session)
    return {
      revision: state.revision,
      camera: { center: wgs84CenterOf(state.view), zoom: state.view.zoom },
      ...(state.basemap === null ? {} : { basemap: { id: state.basemap.basemap.id, title: state.basemap.basemap.title } }),
      layers: state.layers.map(layer => ({
        id: layer.id,
        title: layer.name,
        visible: layer.visible,
        kind: layer.role ?? (layer.imagery === undefined ? 'features' : 'imagery'),
        featureCount: layer.featureCount,
      })),
      annotations: annotationsOf(state).map(entry => ({
        id: entry.id,
        ...(entry.title === undefined ? {} : { title: entry.title }),
        ...(entry.kind === undefined ? {} : { kind: entry.kind }),
      })),
    }
  }

  return { screenshot, act, snapshot }
}

/** Every key binding maps to a map_use action; a new effect must be wired here. */
function assertNeverBinding(binding: never): never {
  throw new Error(`map key binding ${String(binding)} is not dispatched`)
}
