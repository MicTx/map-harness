/**
 * Candidate validation, digest computation, geometry invariants, undo target
 * verification, and durable meta construction for the `mapContainer` protocol.
 *
 * @module @map-harness/map-container/protocol/validation
 */
import { isSupportedDisplayWkid, validateGeoJsonValue } from '@map-harness/spatial-catalog'
import { createBasemapSelection, overridesVersionOf, type BasemapSelection } from '@map-harness/map-layers'
import { featureIdOf } from '@map-harness/spatial-viz'
import { stableDigestOf } from '../stable-digest.ts'
import { waybackReleaseOf } from '../wayback.ts'
import {
  ANNOTATION_FEATURE_ID,
  ANNOTATION_TIMESTAMP,
  DISPLAY_GEOMETRY_SET,
  MAP_META_KIND,
  MAP_META_SCHEMA_VERSION,
  MAX_ANNOTATION_FEATURE_COORDINATES,
  MAX_ANNOTATION_FEATURES,
  MAX_ANNOTATION_LAYER_BYTES,
  MAX_ANNOTATION_TOTAL_COORDINATES,
  MAX_CHANGE_META_BYTES,
  MAX_MAP_LAYERS,
  MAX_PROJECTION_STATE_BYTES,
  MAX_STYLE_BYTES,
  USER_ANNOTATION_LAYER_ID,
  VISUAL_PROPOSAL_LAYER_ID,
  utf8ByteLength,
  type MapPendingToolName,
} from './constants.ts'
import {
  MapChangeValidationError,
  type AnnotationGeometry,
  type ImageryDisplayState,
  type MapAoi,
  type MapChange,
  type MapChangeIdentity,
  type MapChangeMeta,
  type MapProjectedLayer,
  type MapProjectionState,
} from './types.ts'

export { stableDigestOf }

/**
 * Derive the collaboration-plane layer identity digest (`displayDigest` when present,
 * else `dataRef.digest`, inline `data`, or `imagery`).
 * @param layer - layer record fields contributing to content identity.
 * @returns deterministic hex digest string.
 */
export function layerDigestOf(layer: Pick<MapProjectedLayer, 'displayDigest' | 'data' | 'dataRef' | 'imagery'>): string {
  if (layer.displayDigest !== undefined) return layer.displayDigest
  if (layer.dataRef !== undefined) return layer.dataRef.digest
  return stableDigestOf(layer.data !== undefined ? layer.data : layer.imagery)
}

/**
 * Compute the AOI identity digest compared by collaboration preconditions.
 * @param aoi - active study AOI or `null`.
 * @returns digest string or `null` when absent.
 */
export function aoiDigestOf(aoi: MapAoi | null): string | null {
  return aoi === null ? null : stableDigestOf(aoi)
}

/**
 * Determine whether every feature of one data layer is a Point (the heatmap requirement;
 * externalized `dataRef` layers are checked tool-side).
 * @param layer - layer carrying inline `data` or externalized `dataRef`.
 * @returns `true` when all features are Point (or deferred for externalized `dataRef`).
 */
export function isAllPointLayer(layer: Pick<MapProjectedLayer, 'data' | 'dataRef'>): boolean {
  if (layer.data === undefined && layer.dataRef !== undefined) return true
  const features = (layer.data as { features?: { geometry?: { type?: string } | null }[] } | undefined)?.features
  if (features === undefined) return false
  return features.every(feature => feature.geometry?.type === 'Point')
}

function annotationTextOf(value: unknown, maximum: number): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) return undefined
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return undefined
  }
  return value
}

/**
 * Derive the stable feature-id set of a data layer using `featureIdOf` semantics.
 * @param layer - projected layer with inline GeoJSON features.
 * @returns set of string feature identifiers.
 */
export function featureIdsOf(layer: Pick<MapProjectedLayer, 'data'>): Set<string> {
  const features = (layer.data as { features?: readonly { id?: unknown }[] } | undefined)?.features ?? []
  const ids = new Set<string>()
  for (const [index, feature] of features.entries()) {
    ids.add(featureIdOf(feature, index))
  }
  return ids
}

/**
 * Validate the host-authored user annotation layer invariant.
 * @param layer - candidate annotation layer record.
 * @returns descriptive issue message when invalid, or `null` when valid.
 */
export function annotationLayerIssue(layer: MapProjectedLayer): string | null {
  if (layer.id !== USER_ANNOTATION_LAYER_ID || layer.sourceCrs !== 'EPSG:4326'
    || layer.opacity !== 1 || !layer.visible || layer.sourceCallSeq !== 0
    || layer.artifactRef !== undefined || layer.resourceRef !== undefined) {
    return 'the protected annotation layer has fixed identity and presentation fields'
  }
  const features = layer.data?.features
  if (features === undefined || features.length === 0 || features.length > MAX_ANNOTATION_FEATURES) {
    return 'the annotation layer carries 1..300 features'
  }
  const ids = new Set<string>()
  let coordinates = 0
  for (const feature of features) {
    if (typeof feature.id !== 'string' || !ANNOTATION_FEATURE_ID.test(feature.id) || ids.has(feature.id)) {
      return 'annotation feature ids are stable and unique'
    }
    ids.add(feature.id)
    const geometry = feature.geometry
    if (geometry?.type === 'Point') coordinates += 1
    else if (geometry?.type === 'LineString' && Array.isArray(geometry.coordinates)) coordinates += geometry.coordinates.length
    else if (geometry?.type === 'Polygon' && Array.isArray(geometry.coordinates)) coordinates += geometry.coordinates[0]?.length ?? 0
    else return 'annotations support Point, LineString, and Polygon'
    const properties = feature.properties
    if (typeof properties !== 'object' || properties === null) return 'each annotation carries host-authored properties'
    const keys = Object.keys(properties).sort()
    const required = ['dshAuthor', 'dshCreateOperationId', 'dshCreatedAt', 'dshRole', 'dshSource', 'dshUpdateOperationId', 'dshUpdatedAt', 'description', 'name'].sort()
    const mandatory = required.filter(key => key !== 'description')
    if (keys.some(key => !required.includes(key)) || !mandatory.every(key => keys.includes(key))
      || annotationTextOf(properties.name, 96) === undefined
      || (Object.hasOwn(properties, 'description') && properties.description !== '' && annotationTextOf(properties.description, 512) === undefined)
      || properties.dshRole !== 'user-annotation'
      || !(properties.dshAuthor === 'user' && properties.dshSource === 'manual'
        || properties.dshAuthor === 'agent' && (properties.dshSource === 'visual-proposal' || properties.dshSource === 'visual-change'))
      || typeof properties.dshCreateOperationId !== 'string' || properties.dshCreateOperationId.length === 0 || properties.dshCreateOperationId.length > 96
      || typeof properties.dshUpdateOperationId !== 'string' || properties.dshUpdateOperationId.length === 0 || properties.dshUpdateOperationId.length > 96
      || typeof properties.dshCreatedAt !== 'string' || !ANNOTATION_TIMESTAMP.test(properties.dshCreatedAt)
      || typeof properties.dshUpdatedAt !== 'string' || !ANNOTATION_TIMESTAMP.test(properties.dshUpdatedAt)) {
      return 'annotation properties are the fixed host-authored vocabulary'
    }
  }
  if (coordinates > MAX_ANNOTATION_TOTAL_COORDINATES) return 'annotation coordinates exceed the total budget'
  if (layer.overrides !== undefined) {
    const known = featureIdsOf(layer)
    if (layer.overrides.entries.length > 16) return 'at most sixteen annotation style overrides are retained'
    for (const entry of layer.overrides.entries) {
      if (entry.featureIds.some(id => !known.has(id))) return 'annotation style overrides name existing features'
    }
  }
  if (layer.displayDigest !== stableDigestOf(layer.data)) return 'the annotation display digest must match its data'
  if (utf8ByteLength(layer) > MAX_ANNOTATION_LAYER_BYTES) return 'the annotation layer exceeds its byte budget'
  return null
}

function annotationPointOf(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined
  const [lon, lat] = value
  if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)
    || lon < -180 || lon > 180 || lat < -90 || lat > 90) return undefined
  return [lon, lat]
}

function pointsOf(value: unknown): readonly [number, number][] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ANNOTATION_FEATURE_COORDINATES) return undefined
  const points: [number, number][] = []
  for (const entry of value) {
    const point = annotationPointOf(entry)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

function orientation(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function onSegment(a: readonly [number, number], b: readonly [number, number], point: readonly [number, number]): boolean {
  return point[0] >= Math.min(a[0], b[0]) && point[0] <= Math.max(a[0], b[0])
    && point[1] >= Math.min(a[1], b[1]) && point[1] <= Math.max(a[1], b[1])
}

function segmentsIntersect(
  left: readonly [readonly [number, number], readonly [number, number]],
  right: readonly [readonly [number, number], readonly [number, number]],
): boolean {
  const [a, b] = left
  const [c, d] = right
  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)
    || (o1 === 0 && onSegment(a, b, c))
    || (o2 === 0 && onSegment(a, b, d))
    || (o3 === 0 && onSegment(c, d, a))
    || (o4 === 0 && onSegment(c, d, b))
}

/**
 * Validate one annotation geometry and return its coordinate count.
 * @param geometry - untrusted browser input.
 * @returns the finite WGS84 coordinate count, or throws a typed refusal.
 */
export function validateAnnotationGeometry(geometry: AnnotationGeometry): number {
  if (geometry.type === 'Point') {
    if (pointsOf([geometry.coordinates]) === undefined) throw new MapChangeValidationError('geometry-invalid', 'annotation coordinates must be finite WGS84 lon/lat')
    return 1
  }
  if (geometry.type === 'LineString') {
    const points = pointsOf(geometry.coordinates)
    if (points === undefined || points.length < 2) throw new MapChangeValidationError('geometry-invalid', 'an annotation line needs 2..1024 finite coordinates')
    if (points.some((point, at) => at > 0 && point[0] === points[at - 1]![0] && point[1] === points[at - 1]![1])) {
      throw new MapChangeValidationError('geometry-invalid', 'adjacent annotation line vertices must differ')
    }
    return points.length
  }
  const rings = geometry.coordinates
  if (!Array.isArray(rings) || rings.length !== 1) throw new MapChangeValidationError('geometry-invalid', 'first-version annotations carry exactly one polygon ring')
  const ring = pointsOf(rings[0])
  if (ring === undefined || ring.length < 4) throw new MapChangeValidationError('geometry-invalid', 'an annotation polygon needs three distinct vertices and a closed ring')
  const first = ring[0]!
  const last = ring[ring.length - 1]!
  if (first[0] !== last[0] || first[1] !== last[1]) throw new MapChangeValidationError('geometry-invalid', 'an annotation polygon ring must be closed')
  if (ring.some((point, at) => at > 0 && point[0] === ring[at - 1]![0] && point[1] === ring[at - 1]![1])) {
    throw new MapChangeValidationError('geometry-invalid', 'adjacent annotation polygon vertices must differ')
  }
  const segments = ring.slice(0, -1).map((start, at) => [start, ring[at + 1]!] as const)
  for (let left = 0; left < segments.length; left += 1) {
    for (let right = left + 2; right < segments.length; right += 1) {
      if (left === 0 && right === segments.length - 1) continue
      if (segmentsIntersect(segments[left]!, segments[right]!)) {
        throw new MapChangeValidationError('geometry-invalid', 'annotation polygon rings may not self-intersect')
      }
    }
  }
  return ring.length
}

/**
 * Check whether a model change touches the protected annotation or visual-proposal layer.
 * @param change - candidate map change.
 * @returns protected layer family tag or `false`.
 */
export function namesProtectedAnnotationLayer(change: MapChange): 'annotation' | 'visual-proposal' | false {
  const proposalLayer = (id: string): boolean => id === VISUAL_PROPOSAL_LAYER_ID
  const annotation = (() => {
    if (change.op === 'add-layer') return change.layer.id === USER_ANNOTATION_LAYER_ID || change.layer.role === 'user-annotation'
    if (change.op === 'remove-layer') return change.layerId === USER_ANNOTATION_LAYER_ID
    if (change.op === 'set-style') return change.styles.some(entry => entry.layerId === USER_ANNOTATION_LAYER_ID)
    if (change.op === 'set-layer-state') return change.states.some(entry => entry.layerId === USER_ANNOTATION_LAYER_ID)
    if (change.op === 'set-symbol-style') return change.entries.some(entry => entry.layerId === USER_ANNOTATION_LAYER_ID)
    if (change.op === 'set-feature-overrides') return change.entries.some(entry => entry.layerId === USER_ANNOTATION_LAYER_ID)
    if (change.op === 'reorder-layers') return change.layerIds.includes(USER_ANNOTATION_LAYER_ID)
    return false
  })()
  if (annotation) return 'annotation'
  const proposal = change.op === 'add-layer' ? change.layer.id === VISUAL_PROPOSAL_LAYER_ID || change.layer.role === 'visual-proposal'
    : change.op === 'remove-layer' ? proposalLayer(change.layerId)
      : change.op === 'set-style' ? change.styles.some(entry => proposalLayer(entry.layerId))
        : change.op === 'set-layer-state' ? change.states.some(entry => proposalLayer(entry.layerId))
          : change.op === 'set-symbol-style' || change.op === 'set-feature-overrides' ? change.entries.some(entry => proposalLayer(entry.layerId))
            : change.op === 'reorder-layers' ? change.layerIds.some(proposalLayer) : false
  return proposal ? 'visual-proposal' : false
}

/**
 * Purely apply one admitted change to the projection's layers, view, mode, basemap, imagery display, or AOI.
 * @param state - prior accepted state.
 * @param change - admitted map change.
 * @returns next projection state without mutating `state`.
 */
export function applyChangeLayers(state: MapProjectionState, change: MapChange): MapProjectionState {
  switch (change.op) {
    case 'add-layer': {
      const layers = state.layers.filter(layer => layer.id !== change.layer.id)
      layers.push(change.layer)
      return { ...state, layers }
    }
    case 'remove-layer':
      return { ...state, layers: state.layers.filter(layer => layer.id !== change.layerId) }
    case 'set-view':
      return { ...state, view: change.view }
    case 'set-mode':
      return { ...state, mode: change.mode }
    case 'set-basemap':
      return { ...state, basemap: change.selection }
    case 'set-imagery-display':
      return { ...state, imageryDisplay: change.display }
    case 'set-style':
      return {
        ...state,
        layers: state.layers.map(layer => {
          const entry = change.styles.find(candidate => candidate.layerId === layer.id)
          if (entry === undefined) return layer
          if (entry.style === null) {
            const { style: _cleared, ...rest } = layer
            return rest
          }
          return { ...layer, style: entry.style }
        }),
      }
    case 'reorder-layers':
      return {
        ...state,
        layers: [
          ...state.layers.filter(layer => layer.role === 'user-annotation'),
          ...change.layerIds.map(id => {
            const layer = state.layers.find(candidate => candidate.id === id)
            if (layer === undefined) throw new Error(`fold reorder lost layer ${id}`)
            return layer
          }),
        ],
      }
    case 'set-aoi':
      return { ...state, aoi: change.aoi }
    case 'set-layer-state':
      return {
        ...state,
        layers: state.layers.map(layer => {
          const entry = change.states.find(candidate => candidate.layerId === layer.id)
          if (entry === undefined) return layer
          const { group: existingGroup, ...rest } = layer
          const nextGroup = entry.group === undefined ? existingGroup : entry.group
          return {
            ...rest,
            visible: entry.visible ?? layer.visible,
            opacity: entry.opacity ?? layer.opacity,
            ...(nextGroup === null || nextGroup === undefined ? {} : { group: nextGroup }),
          }
        }),
      }
    case 'set-symbol-style':
      return {
        ...state,
        layers: state.layers.map(layer => {
          const entry = change.entries.find(candidate => candidate.layerId === layer.id)
          if (entry === undefined) return layer
          const { symbol: _cleared, ...withoutSymbol } = layer
          if (entry.symbol === null) return withoutSymbol
          return { ...layer, symbol: entry.symbol }
        }),
      }
    case 'set-feature-overrides':
      return {
        ...state,
        layers: state.layers.map(layer => {
          const entry = change.entries.find(candidate => candidate.layerId === layer.id)
          if (entry === undefined) return layer
          const { overrides: _cleared, ...withoutOverrides } = layer
          if (entry.overrides === null) return withoutOverrides
          return { ...layer, overrides: { overridesVersion: overridesVersionOf(entry.overrides), entries: entry.overrides } }
        }),
      }
    case 'patch': {
      let working = state
      for (const nested of change.changes) {
        working = applyChangeLayers(working, nested)
      }
      return working
    }
  }
}

function validatePatchBudget(change: Extract<MapChange, { op: 'patch' }>, working: MapProjectionState): void {
  if (utf8ByteLength(change) > MAX_CHANGE_META_BYTES) {
    throw new MapChangeValidationError(
      'oversized-meta',
      `map change metadata exceeds the ${MAX_CHANGE_META_BYTES} byte limit`,
    )
  }
  if (utf8ByteLength(working) > MAX_PROJECTION_STATE_BYTES) {
    throw new MapChangeValidationError(
      'oversized-meta',
      `map projection would exceed the ${MAX_PROJECTION_STATE_BYTES} byte budget; shrink the patch before applying it`,
    )
  }
}

/**
 * Validate one candidate change against the accepted state before returning it.
 * @param state - the accepted projection state the candidate was computed against.
 * @param change - the pure candidate the successful result will carry.
 * @returns the `targetRevision` the durable meta must cite.
 * @throws {MapChangeValidationError} when capacity, payload, or cumulative bounds refuse the change.
 */
export function validateMapChangeCandidate(state: MapProjectionState, change: MapChange): number {
  if (utf8ByteLength(change) > MAX_CHANGE_META_BYTES) {
    throw new MapChangeValidationError(
      'oversized-meta',
      `map change metadata exceeds the ${MAX_CHANGE_META_BYTES} byte limit`,
    )
  }
  if (change.op === 'patch') {
    let working = state
    for (const nested of change.changes) {
      validateMapChangeCandidate(working, nested)
      working = applyChangeLayers(working, nested)
    }
    validatePatchBudget(change, working)
    return state.revision
  }
  const protectedLayer = namesProtectedAnnotationLayer(change)
  if (protectedLayer === 'annotation') {
    throw new MapChangeValidationError('annotation-protected', 'user annotations change only through the confirmed user path')
  }
  if (protectedLayer === 'visual-proposal') {
    throw new MapChangeValidationError('visual-proposal-protected', 'visual proposals change only through their versioned candidate records')
  }
  if (change.op === 'add-layer') {
    if (change.layer.data !== undefined) {
      try {
        validateGeoJsonValue(change.layer.data, {
          enforceWgs84Range: true,
          allowedGeometryTypes: DISPLAY_GEOMETRY_SET,
        })
      } catch (error) {
        throw new MapChangeValidationError(
          'invalid-meta',
          error instanceof Error ? error.message : 'layer data failed GeoJSON admission',
        )
      }
    }
    if (change.layer.symbol !== undefined && change.layer.symbol.presentation === 'heatmap') {
      if (change.layer.style !== undefined) {
        throw new MapChangeValidationError(
          'invalid-meta',
          'a heatmap presentation cannot coexist with a classification style',
        )
      }
      if (!isAllPointLayer(change.layer)) {
        throw new MapChangeValidationError(
          'invalid-meta',
          'a heatmap presentation requires an all-Point layer',
        )
      }
    }
    const replacing = state.layers.some(layer => layer.id === change.layer.id)
    if (!replacing && state.layers.length >= MAX_MAP_LAYERS) {
      throw new MapChangeValidationError(
        'capacity',
        `map container accepts at most ${MAX_MAP_LAYERS} layers; this add would exceed the limit`,
      )
    }
  }
  if (change.op === 'remove-layer' && !state.layers.some(layer => layer.id === change.layerId)) {
    throw new MapChangeValidationError(
      'layer-unknown',
      `remove-layer targets unknown layer ${change.layerId}; remove an existing layer`,
    )
  }
  if (change.op === 'set-view') {
    const [lon, lat] = change.view.center
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90
      || !Number.isFinite(change.view.zoom) || change.view.zoom < 0 || change.view.zoom > 24
      || !isSupportedDisplayWkid(change.view.wkid)) {
      throw new MapChangeValidationError('invalid-view', `set-view contains an unsupported or invalid view (WKID ${change.view.wkid})`)
    }
  }
  if (change.op === 'set-basemap' && change.selection !== null) {
    const selection = createBasemapSelection(change.selection.basemap, change.selection.labels)
    if (!selection.ok) {
      throw new MapChangeValidationError('invalid-meta', 'set-basemap carries an incompatible or unavailable selection')
    }
  }
  if (change.op === 'set-imagery-display') {
    const display = change.display
    if (!Number.isFinite(display.recentOpacity) || display.recentOpacity < 0 || display.recentOpacity > 1) {
      throw new MapChangeValidationError('invalid-meta', 'recent imagery opacity must be finite in [0, 1]')
    }
    if (display.earlySource !== null && waybackReleaseOf(display.earlySource) === null) {
      throw new MapChangeValidationError('invalid-meta', 'early imagery requires a fixed World Imagery Wayback release')
    }
    if (display.earlyVisible && display.earlySource === null) {
      throw new MapChangeValidationError('invalid-meta', 'visible early imagery requires a fixed release')
    }
  }
  if (change.op === 'set-style') {
    for (const entry of change.styles) {
      if (!state.layers.some(layer => layer.id === entry.layerId)) {
        throw new MapChangeValidationError(
          'style-layer-unknown',
          `set-style targets unknown layer ${entry.layerId}; classify an existing layer`,
        )
      }
      if (utf8ByteLength(entry.style) > MAX_STYLE_BYTES) {
        throw new MapChangeValidationError(
          'oversized-meta',
          `style for layer ${entry.layerId} exceeds the ${MAX_STYLE_BYTES} byte limit`,
        )
      }
    }
  }
  if (change.op === 'set-layer-state') {
    for (const entry of change.states) {
      if (!state.layers.some(layer => layer.id === entry.layerId)) {
        throw new MapChangeValidationError(
          'layer-unknown',
          `set-layer-state targets unknown layer ${entry.layerId}; read map_get_state for the current layer ids`,
        )
      }
    }
  }
  if (change.op === 'set-symbol-style') {
    for (const entry of change.entries) {
      const layer = state.layers.find(candidate => candidate.id === entry.layerId)
      if (layer === undefined) {
        throw new MapChangeValidationError(
          'layer-unknown',
          `set-symbol-style targets unknown layer ${entry.layerId}; read map_get_state for the current layer ids`,
        )
      }
      if (entry.symbol !== null && utf8ByteLength(entry.symbol) > MAX_STYLE_BYTES) {
        throw new MapChangeValidationError(
          'oversized-meta',
          `symbol for layer ${entry.layerId} exceeds the ${MAX_STYLE_BYTES} byte limit`,
        )
      }
      if (entry.symbol !== null && entry.symbol.presentation === 'heatmap') {
        if (layer.style !== undefined) {
          throw new MapChangeValidationError(
            'invalid-meta',
            `layer ${entry.layerId} carries a classification style; a heatmap presentation is exclusive with it`,
          )
        }
        if (!isAllPointLayer(layer)) {
          throw new MapChangeValidationError(
            'invalid-meta',
            `layer ${entry.layerId} is not all-Point; a heatmap presentation requires point features`,
          )
        }
      }
    }
  }
  if (change.op === 'set-feature-overrides') {
    for (const entry of change.entries) {
      const layer = state.layers.find(candidate => candidate.id === entry.layerId)
      if (layer === undefined) {
        throw new MapChangeValidationError(
          'layer-unknown',
          `set-feature-overrides targets unknown layer ${entry.layerId}; read map_get_state for the current layer ids`,
        )
      }
      if (entry.overrides === null) continue
      if (utf8ByteLength(entry.overrides) > MAX_STYLE_BYTES) {
        throw new MapChangeValidationError(
          'oversized-meta',
          `overrides for layer ${entry.layerId} exceed the ${MAX_STYLE_BYTES} byte limit`,
        )
      }
      if (layer.data !== undefined || layer.dataRef === undefined) {
        const known = featureIdsOf(layer)
        for (const override of entry.overrides) {
          for (const id of override.featureIds) {
            if (!known.has(id)) {
              throw new MapChangeValidationError(
                'feature-unknown',
                `overrides name unknown feature id ${id} on layer ${entry.layerId}; read the layer's feature ids first`,
              )
            }
          }
        }
      }
    }
  }
  if (change.op === 'reorder-layers') {
    const ordinary = state.layers.filter(layer => layer.role !== 'user-annotation').map(layer => layer.id).sort().join('|')
    const current = state.layers.some(layer => layer.role === 'user-annotation')
      ? ordinary
      : state.layers.map(layer => layer.id).sort().join('|')
    const proposed = [...change.layerIds].sort().join('|')
    if (current !== proposed) {
      throw new MapChangeValidationError(
        'style-layer-unknown',
        'reorder must name exactly the current layer set',
      )
    }
  }
  const projected = applyChangeLayers(state, change)
  if (utf8ByteLength(projected) > MAX_PROJECTION_STATE_BYTES) {
    throw new MapChangeValidationError(
      'oversized-meta',
      `map projection would exceed the ${MAX_PROJECTION_STATE_BYTES} byte budget; drop a layer before adding more data`,
    )
  }
  return state.revision
}

/**
 * Build the durable meta record for one validated candidate.
 * @param sourceCallSeq - seq of this session's `tool/call` the candidate belongs to.
 * @param targetRevision - the revision {@link validateMapChangeCandidate} returned.
 * @param change - the validated pure candidate.
 * @param identity - the optional collaboration identity fields (v4).
 * @returns the versioned `map-change` meta the tool returns.
 */
export function buildMapChangeMeta(
  sourceCallSeq: number,
  targetRevision: number,
  change: MapChange,
  identity: MapChangeIdentity = {},
): MapChangeMeta {
  const meta: MapChangeMeta = {
    schemaVersion: MAP_META_SCHEMA_VERSION,
    kind: MAP_META_KIND,
    sourceCallSeq,
    targetRevision,
    change,
    ...(identity.operationId === undefined ? {} : { operationId: identity.operationId }),
    ...(identity.undoOf === undefined ? {} : { undoOf: identity.undoOf }),
    ...(identity.writerId === undefined ? {} : { writerId: identity.writerId }),
  }
  if (utf8ByteLength(meta) > MAX_CHANGE_META_BYTES) {
    throw new MapChangeValidationError(
      'oversized-meta',
      `map change metadata exceeds the ${MAX_CHANGE_META_BYTES} byte limit`,
    )
  }
  return meta
}

/**
 * Determine whether one durable change vocabulary is legal for the tool that produced it.
 * @param name - pending mutation tool name.
 * @param change - decoded candidate change.
 * @returns `true` when the tool owns every operation in the candidate.
 */
export function mapChangeAllowedForTool(name: MapPendingToolName, change: MapChange): boolean {
  if (name === 'map_markup' || name === 'map_compare_views' || name === 'map_mark_changes' || name === 'map_edit_annotation') return false
  if (name === 'map_refine_aoi') return change.op === 'add-layer'
  if (name === 'map_apply_patch' || name === 'map_undo') return true
  if (change.op === 'patch') {
    return name === 'layer_set_style'
      && change.changes.every(nested => nested.op === 'set-symbol-style' || nested.op === 'set-feature-overrides')
  }
  switch (name) {
    case 'map_add_layer':
    case 'map_draw':
    case 'terrain_add_layer':
    case 'stream_open':
    case 'stream_advance':
    case 'stream_pause':
    case 'stream_resume':
    case 'stream_materialize':
      return change.op === 'add-layer'
    case 'map_remove_layer':
      return change.op === 'remove-layer'
    case 'map_set_view':
    case 'map_fit_view':
    case 'map_use':
      return change.op === 'set-view'
    case 'map_set_mode':
      return change.op === 'set-mode'
    case 'map_set_basemap':
      return change.op === 'set-basemap'
    case 'map_set_imagery':
      return change.op === 'set-imagery-display'
    case 'viz_classify':
    case 'viz_compare':
      return change.op === 'set-style'
    case 'viz_aggregate':
      return change.op === 'add-layer'
    case 'layer_set_state':
      return change.op === 'set-layer-state'
    case 'layer_set_style':
      return change.op === 'set-symbol-style' || change.op === 'set-feature-overrides'
  }
}

/**
 * Verify every nested layer addition cites the outer call sequence.
 * @param change - candidate change.
 * @param sourceCallSeq - expected call seq.
 * @returns `true` when all additions match.
 */
export function sourceCallSeqMatches(change: MapChange, sourceCallSeq: number): boolean {
  if (change.op === 'add-layer') return change.layer.sourceCallSeq === sourceCallSeq
  if (change.op === 'patch') return change.changes.every(nested => sourceCallSeqMatches(nested, sourceCallSeq))
  return true
}

function undoComparisonValue(change: MapChange): unknown {
  if (change.op === 'add-layer') {
    return {
      ...change,
      layer: { ...change.layer, sourceCallSeq: 0 },
    }
  }
  if (change.op === 'patch') {
    return { ...change, changes: change.changes.map(undoComparisonValue) }
  }
  return change
}

function undoInverseMatches(change: MapChange, inverse: MapChange): boolean {
  const sameValue = (left: unknown, right: unknown): boolean => {
    if (Object.is(left, right)) return true
    if (Array.isArray(left) || Array.isArray(right)) {
      return Array.isArray(left) && Array.isArray(right)
        && left.length === right.length
        && left.every((value, at) => sameValue(value, right[at]))
    }
    if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) return false
    const leftRecord = left as Record<string, unknown>
    const rightRecord = right as Record<string, unknown>
    const leftKeys = Object.keys(leftRecord).sort()
    const rightKeys = Object.keys(rightRecord).sort()
    return leftKeys.length === rightKeys.length
      && leftKeys.every((key, at) => key === rightKeys[at] && sameValue(leftRecord[key], rightRecord[key]))
  }
  return sameValue(undoComparisonValue(change), undoComparisonValue(inverse))
}

/**
 * Canonical string identity for one basemap selection.
 * @param selection - selection or `null`.
 * @returns serialized selection or `null`.
 */
export function basemapIdentity(selection: BasemapSelection | null): string | null {
  return selection === null ? null : JSON.stringify(selection)
}

/**
 * Canonical string identity for one imagery display state.
 * @param display - display state object.
 * @returns serialized display state.
 */
export function imageryDisplayIdentity(display: ImageryDisplayState): string {
  return JSON.stringify(display)
}

/**
 * Enforce the fold-side identity of `map_undo` against its retained ledger target.
 * @param state - accepted state.
 * @param change - proposed compensating change.
 * @param undoOf - target operation index.
 * @param sourceCallSeq - call sequence of the `map_undo` call.
 * @returns `true` when the undo inverse matches cleanly.
 */
export function undoTargetMatches(
  state: MapProjectionState,
  change: MapChange,
  undoOf: number | undefined,
  sourceCallSeq: number,
): boolean {
  if (undoOf === undefined || !sourceCallSeqMatches(change, sourceCallSeq)) return false
  const target = state.operations.find(operation => operation.index === undoOf)
  return target?.inverse !== null
    && target?.inverse !== undefined
    && (target.post.basemapDigest === undefined
      || basemapIdentity(state.basemap) === target.post.basemapDigest)
    && (target.post.imageryDisplayDigest === undefined
      || imageryDisplayIdentity(state.imageryDisplay) === target.post.imageryDisplayDigest)
    && undoInverseMatches(change, target.inverse)
}
