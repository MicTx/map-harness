/**
 * Accessibility-tree projection of a plain-JSON map snapshot: an indented
 * outline a model can read, and an element index that element actions bind to.
 * Element ids are opaque, stable within and across snapshots of the same
 * content, and never contain the ids of the map objects they stand for.
 * @module @map-harness/map-cua/tree
 */
import { MapCuaError } from './actions.ts'
import { MAP_APP_NAME, MAP_WINDOW_ID } from './surface.ts'

/** JSON value accepted as a performAction argument. */
export type MapJsonValue = string | number | boolean | null | readonly MapJsonValue[]
  | { readonly [key: string]: MapJsonValue }

/** Whether a wire value is JSON and so a valid action argument; an absent argument is not a value to check. */
export function isMapJsonValue(value: unknown): value is MapJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isMapJsonValue)
  if (typeof value === 'object') return Object.values(value).every(isMapJsonValue)
  return false
}

/** Selected feature ids the outline lists before it summarizes the rest. */
export const MAP_SELECTION_LIST_LIMIT = 20

/** Plain-JSON map snapshot the host port supplies; every field but the revision is optional. */
export interface MapTreeSource {
  /** Map revision the snapshot depicts; it identifies the snapshot. */
  readonly revision: number | string
  readonly camera?: {
    readonly center?: readonly [number, number] | undefined
    readonly zoom?: number | undefined
  } | undefined
  readonly basemap?: { readonly id: string; readonly title?: string | undefined } | undefined
  readonly layers: readonly {
    readonly id: string
    readonly title: string
    readonly visible: boolean
    readonly kind?: string | undefined
    readonly featureCount?: number | undefined
  }[]
  readonly annotations: readonly {
    readonly id: string
    readonly title?: string | undefined
    readonly kind?: string | undefined
  }[]
  readonly selectedFeatureIds?: readonly string[] | undefined
}

/** Traversal options as a getState request carries them; the map ignores includeMenus because it has no menus. */
export interface MapTreeOptions {
  readonly includeMenus?: boolean | undefined
  readonly details?: boolean | undefined
  readonly showDiff?: boolean | undefined
  readonly maxElements?: number | undefined
  readonly maxDepth?: number | undefined
}

/** Traversal options with every limit resolved. */
export interface ResolvedMapTreeOptions {
  readonly details: boolean
  readonly maxElements: number
  readonly maxDepth: number
}

/** Limits applied when a read omits maxElements or maxDepth. */
export interface MapTreeDefaults {
  readonly maxElements: number
  readonly maxDepth: number
}

/**
 * Resolve one read's options against the provider limits.
 * @param options - Options as requested.
 * @param defaults - Limits for an omitted maxElements or maxDepth.
 * @returns Options with every limit set.
 */
export function resolveMapTreeOptions(options: MapTreeOptions, defaults: MapTreeDefaults): ResolvedMapTreeOptions {
  return {
    details: options.details === true,
    maxElements: options.maxElements ?? defaults.maxElements,
    maxDepth: options.maxDepth ?? defaults.maxDepth,
  }
}

/** Kinds of map objects the outline exposes as elements. */
export type MapTreeElementKind = 'window' | 'basemap' | 'layer' | 'annotation'

/** One addressable map object in a snapshot. */
export interface MapElement {
  /** Opaque id valid for the elements of this snapshot and later snapshots that still contain the object. */
  readonly elementId: string
  readonly kind: MapTreeElementKind
  /** Id of the map object the element stands for: the layer, annotation, or basemap id; the window id for the window. */
  readonly ref: string
  readonly label: string
  /** Actions performAction accepts on this element, in invoke order. */
  readonly actions: readonly string[]
}

/** One projection: the readable outline and the element index of a snapshot. */
export interface MapTreeProjection {
  /** Identity of the observed revision; performAction and invoke must cite it. */
  readonly snapshotId: string
  /** Map revision the snapshot depicts, as the host port reported it; element actions cite it as their expected revision. */
  readonly revision: MapTreeSource['revision']
  readonly tree: string
  readonly elements: ReadonlyMap<string, MapElement>
  /** True when maxElements or maxDepth left map objects or outline lines out. */
  readonly truncated: boolean
}

/** An element action dispatched to the host port. */
export interface MapElementAction {
  readonly kind: 'element'
  readonly elementId: string
  readonly ref: string
  readonly action: string
  /** New visibility of a toggle-visibility action; omitted or null flips the current one. */
  readonly argument?: boolean | null
  /** Revision of the snapshot the element came from; the host refuses it once the map has moved on. */
  readonly revision: MapTreeSource['revision']
}

/** Actions each element kind advertises; the first is the action invoke performs. */
export const MAP_ELEMENT_ACTIONS: Readonly<Record<MapTreeElementKind, readonly string[]>> = Object.freeze({
  window: Object.freeze(['zoom-in', 'zoom-out']),
  basemap: Object.freeze(['select']),
  layer: Object.freeze(['toggle-visibility', 'zoom-to']),
  annotation: Object.freeze(['zoom-to', 'delete']),
})

/** JSON Schema of one action's `{ argument }` parameters, as getActionSchema returns it. */
export interface MapActionSchema {
  readonly type: 'object'
  readonly properties: { readonly argument: Readonly<Record<string, MapJsonValue>> }
  readonly required: readonly []
  readonly additionalProperties: false
}

/** The one action whose argument carries a value. */
const ARGUMENT_ACTION = 'toggle-visibility'
/** Actions whose argument must be omitted or null. */
const NO_ARGUMENT_ACTIONS: ReadonlySet<string> = new Set([
  ...MAP_ELEMENT_ACTIONS.window, ...MAP_ELEMENT_ACTIONS.basemap,
  ...MAP_ELEMENT_ACTIONS.layer, ...MAP_ELEMENT_ACTIONS.annotation,
].filter(action => action !== ARGUMENT_ACTION))

function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/**
 * Derive the element id of one map object.
 * @param kind - Element kind.
 * @param ref - Id of the map object.
 * @param salt - Disambiguator the projection raises until the id is unique within its snapshot.
 * @returns `el-` followed by the base36 FNV-1a hash of kind, ref, and salt.
 */
export function mapElementIdOf(kind: MapTreeElementKind, ref: string, salt = 0): string {
  const key = salt === 0 ? `${kind}:${ref}` : `${kind}:${ref}#${salt}`
  return `el-${fnv1a(key).toString(36)}`
}

/**
 * Project one map snapshot into an outline and an element index.
 * @param source - Snapshot from the host port.
 * @param options - Resolved traversal options.
 * @returns The snapshot id, the outline, the elements, and whether limits cut anything.
 */
export function projectMapTree(source: MapTreeSource, options: ResolvedMapTreeOptions): MapTreeProjection {
  const snapshotId = `map-snapshot:${String(source.revision)}`
  const elements = new Map<string, MapElement>()
  const used = new Set<string>()
  const kinds = new Map<string, string>()
  const lines: string[] = []
  let visited = 0
  let cutByElements = 0
  let cutByDepth = 0

  const elementAt = (kind: MapTreeElementKind, ref: string, label: string, depth: number, detail?: string): MapElement | undefined => {
    if (depth > options.maxDepth) {
      cutByDepth += 1
      return undefined
    }
    if (visited >= options.maxElements) {
      cutByElements += 1
      return undefined
    }
    visited += 1
    let elementId = mapElementIdOf(kind, ref)
    for (let salt = 1; used.has(elementId); salt++) elementId = mapElementIdOf(kind, ref, salt)
    used.add(elementId)
    if (detail !== undefined) kinds.set(elementId, detail)
    const element: MapElement = { elementId, kind, ref, label, actions: MAP_ELEMENT_ACTIONS[kind] }
    elements.set(elementId, element)
    return element
  }
  const lineAt = (depth: number, text: string): void => {
    if (depth > options.maxDepth) {
      cutByDepth += 1
      return
    }
    lines.push(`${'  '.repeat(depth - 1)}${text}`)
  }
  const describe = (element: MapElement, state: string): string => {
    const base = `${element.kind} "${element.label}" [${element.elementId}]${state === '' ? '' : ` ${state}`}`
    if (!options.details) return base
    const detail = kinds.get(element.elementId)
    return `${base} (id ${element.ref}${detail === undefined ? '' : `, ${detail}`}; actions ${element.actions.join(', ')})`
  }
  const count = (total: number, noun: string): string => `${total} ${noun}${total === 1 ? '' : 's'}`

  const window = elementAt('window', MAP_WINDOW_ID, MAP_APP_NAME, 1, 'window')
  if (window !== undefined) lineAt(1, describe(window, ''))
  if (source.camera !== undefined) {
    const { center, zoom } = source.camera
    const at = center !== undefined && center.length === 2 ? ` center ${center[0]}, ${center[1]}` : ''
    lineAt(2, `camera${at}${zoom === undefined ? '' : ` zoom ${zoom}`}`)
  }
  if (source.basemap !== undefined) {
    const basemap = elementAt('basemap', source.basemap.id, source.basemap.title ?? source.basemap.id, 2, 'basemap')
    if (basemap !== undefined) lineAt(2, describe(basemap, ''))
  }
  lineAt(2, `layers (${source.layers.length})`)
  for (const layer of source.layers) {
    const element = elementAt('layer', layer.id, layer.title, 3, layer.kind)
    if (element === undefined) continue
    const state = layer.visible ? `visible${layer.featureCount === undefined ? '' : `, ${layer.featureCount} features`}` : 'hidden'
    lineAt(3, describe(element, state))
  }
  lineAt(2, `annotations (${source.annotations.length})`)
  for (const annotation of source.annotations) {
    const element = elementAt('annotation', annotation.id, annotation.title ?? annotation.id, 3, annotation.kind)
    if (element !== undefined) lineAt(3, describe(element, ''))
  }
  const selected = source.selectedFeatureIds ?? []
  if (selected.length === 0) {
    lineAt(2, 'selection none')
  } else if (selected.length <= MAP_SELECTION_LIST_LIMIT) {
    lineAt(2, `selection ${count(selected.length, 'feature')}: ${selected.join(', ')}`)
  } else {
    const shown = selected.slice(0, MAP_SELECTION_LIST_LIMIT)
    lineAt(2, `selection ${count(selected.length, 'feature')}: ${shown.join(', ')}, ${selected.length - shown.length} more`)
  }
  if (cutByElements > 0) lines.push(`… ${count(cutByElements, 'element')} not shown (maxElements ${options.maxElements})`)
  if (cutByDepth > 0) lines.push(`… ${count(cutByDepth, 'node')} not shown (maxDepth ${options.maxDepth})`)
  return {
    snapshotId, revision: source.revision, tree: lines.join('\n'), elements, truncated: cutByElements > 0 || cutByDepth > 0,
  }
}

/**
 * Describe how one outline differs from the previous one, for a showDiff read.
 * @param previous - Outline of the previous read.
 * @param current - Outline of the current read.
 * @returns Added lines prefixed `+`, removed lines prefixed `-`, unchanged lines omitted.
 */
export function diffOutline(previous: string, current: string): string {
  if (previous === current) return 'no changes since the previous read'
  const before = previous.split('\n')
  const after = current.split('\n')
  const beforeSet = new Set(before)
  const afterSet = new Set(after)
  const removed = before.filter(line => !afterSet.has(line))
  const added = after.filter(line => !beforeSet.has(line))
  if (removed.length === 0 && added.length === 0) return 'no changes since the previous read'
  return [
    'changes since the previous read (+ added, - removed; unchanged lines omitted)',
    ...removed.map(line => `-${line}`),
    ...added.map(line => `+${line}`),
  ].join('\n')
}

/**
 * List the actions an element advertises.
 * @param elements - Elements of the current snapshot.
 * @param elementId - Element id from the latest read.
 * @returns The element's action names.
 * @throws MapCuaError `STALE_SNAPSHOT` when the id names no element of the snapshot.
 */
export function listActionsOf(elements: ReadonlyMap<string, MapElement>, elementId: string): readonly string[] {
  return [ ...lookup(elements, elementId).actions ]
}

/**
 * Describe an action's `{ argument }` parameters without an element.
 * @param action - Action name as listActions returns it.
 * @returns JSON Schema of the parameters.
 * @throws MapCuaError `UNSUPPORTED_ACTION` when no map element advertises the action.
 */
export function actionSchemaOf(action: string): MapActionSchema {
  if (action === ARGUMENT_ACTION) {
    return {
      type: 'object',
      properties: { argument: { type: 'boolean', description: 'New layer visibility; omit or pass null to flip the current one.' } },
      required: [],
      additionalProperties: false,
    }
  }
  if (NO_ARGUMENT_ACTIONS.has(action)) {
    return {
      type: 'object',
      properties: { argument: { type: 'null', description: 'The action takes no argument; omit it or pass null.' } },
      required: [],
      additionalProperties: false,
    }
  }
  throw new MapCuaError('UNSUPPORTED_ACTION', `"${action}" is not an action of any map element; see listActions`)
}

/**
 * Bind one element action for dispatch.
 * @param elements - Elements of the current snapshot.
 * @param elementId - Element id from the latest read.
 * @param action - Exact action name from listActions.
 * @param argument - Direct argument; a boolean for toggle-visibility, omitted or null otherwise.
 * @param revision - Revision of the snapshot the elements came from, cited as the change's expected revision.
 * @returns The element action the host port receives.
 * @throws MapCuaError `STALE_SNAPSHOT` for an unknown element, `UNSUPPORTED_ACTION` for an action the
 *   element does not advertise, and `INVALID_ARGUMENT` for an argument of the wrong shape.
 */
export function describeElementAction(
  elements: ReadonlyMap<string, MapElement>, elementId: string, action: string, argument: MapJsonValue | undefined, revision: MapTreeSource['revision'],
): MapElementAction {
  const element = lookup(elements, elementId)
  if (!element.actions.includes(action)) {
    throw new MapCuaError('UNSUPPORTED_ACTION', `"${action}" is not an action of ${element.kind} "${element.label}"; see listActions`)
  }
  if (action !== ARGUMENT_ACTION) {
    if (argument !== undefined && argument !== null) {
      throw new MapCuaError('INVALID_ARGUMENT', `"${action}" takes no argument; omit it or pass null`)
    }
    return { kind: 'element', elementId, ref: element.ref, action, revision }
  }
  if (argument === undefined || argument === null) return { kind: 'element', elementId, ref: element.ref, action, revision }
  if (typeof argument !== 'boolean') {
    throw new MapCuaError('INVALID_ARGUMENT', 'toggle-visibility takes a boolean argument, or none to flip the current visibility')
  }
  return { kind: 'element', elementId, ref: element.ref, action, argument, revision }
}

function lookup(elements: ReadonlyMap<string, MapElement>, elementId: string): MapElement {
  const element = elements.get(elementId)
  if (element === undefined) {
    throw new MapCuaError('STALE_SNAPSHOT', `Element ${elementId} is not in the current map snapshot; read state again and use its element ids`)
  }
  return element
}
