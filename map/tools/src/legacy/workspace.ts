/**
 * Adapt AI-Map points and MapX WorkspaceStateV2 without loading their runtimes.
 * The caller owns bounded reads, CRS conversion, canonical validation and publication.
 * MapX selectors adapted from packages/workspace-core (MIT, see ../../legacy-notices.txt).
 */
import { SpatialError } from '../spatial-errors.ts'
import { MAX_IMPORT_FEATURES, MAX_IMPORT_FILE_BYTES } from '../import-format/limits.ts'

type Row = Record<string, unknown>

function invalid(reason: string): never {
  throw new SpatialError('IMPORT_FORMAT_INVALID', reason)
}

function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('expected a JSON object')
  return value as Row
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) invalid('expected a JSON array')
  if (value.length > MAX_IMPORT_FEATURES) throw new SpatialError('RESOURCE_TOO_LARGE', 'legacy array exceeds import limit')
  return value
}

function key(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) invalid('expected a non-empty MapX identifier')
  return value
}

function aiMapPoint(input: unknown) {
  const { longitude, latitude, lng, lat, ...properties } = row(input)
  if ((longitude !== undefined && lng !== undefined && longitude !== lng)
    || (latitude !== undefined && lat !== undefined && latitude !== lat)) invalid('conflicting point coordinates')
  const x = longitude ?? lng
  const y = latitude ?? lat
  if (!Number.isFinite(x) || !Number.isFinite(y)) invalid('expected numeric longitude/latitude or lng/lat')
  const id = properties.id
  if (id !== undefined && typeof id !== 'string' && !Number.isFinite(id)) invalid('invalid AI-Map point id')
  return {
    type: 'Feature',
    ...(id === undefined ? {} : { id }),
    properties,
    geometry: { type: 'Point', coordinates: [x, y] },
  }
}

function ownedRows(input: unknown, workspace: string) {
  const result = new Map<string, Row>()
  for (const value of list(input)) {
    const item = row(value)
    const id = key(item.id)
    if (item.workspaceId !== workspace || result.has(id)) invalid('foreign or duplicate MapX record')
    result.set(id, item)
  }
  return result
}

function mapxFeatures(input: unknown, datasetId: string | undefined, selectionLayer: string | undefined) {
  const envelope = row(input)
  const state = 'state' in envelope ? row(envelope.state) : envelope
  if (state.schemaVersion !== 2 || !Number.isSafeInteger(state.revision) || Number(state.revision) < 0) {
    invalid('expected a MapX v2 workspace snapshot with a non-negative revision')
  }
  const workspace = key(state.workspaceId)
  const datasets = ownedRows(state.datasets, workspace)
  const features = ownedRows(state.features, workspace)
  let dataset = datasetId ?? state.activeDatasetId
  let selection: Set<string> | undefined
  if (selectionLayer !== undefined) {
    const layer = ownedRows(state.layers, workspace).get(key(selectionLayer))
    if (!layer) invalid('MapX selection layer not found')
    dataset = layer.datasetId
    selection = new Set<string>()
    for (const item of list(state.selections).map(row)) {
      if (item.layerId !== selectionLayer) continue
      for (const id of list(item.featureIds)) selection.add(key(id))
    }
    if (!selection.size) invalid('no selected MapX features on this layer')
  }
  if (dataset === undefined && datasets.size === 1) dataset = datasets.keys().next().value
  const target = datasets.get(key(dataset))
  if (!target) invalid('MapX dataset not found; set mapx_dataset to an existing dataset ID')
  const ids = new Set(list(target.featureIds).map(key))
  if (selection) {
    for (const id of selection) if (!ids.has(id)) invalid('MapX selection is outside its dataset')
  }
  // Match MapX deterministic ordering but never silently drop unresolved foreign keys.
  return [...(selection ?? ids)].sort().map(id => {
    const feature = features.get(id)
    if (!feature || feature.datasetId !== dataset) invalid('MapX feature missing or belongs to another dataset')
    return { type: 'Feature', id, geometry: row(feature.geometry), properties: row(feature.properties) }
  })
}

/** Convert one bounded legacy JSON source to bytes for canonical GeoJSON admission. */
export function legacyGeoJson(bytes: Uint8Array, source: 'ai-map' | 'mapx', dataset?: string, selectionLayer?: string) {
  let input: unknown
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    invalid('expected UTF-8 JSON for legacy map data')
  }
  const features = source === 'mapx' ? mapxFeatures(input, dataset, selectionLayer) : list(input).map(aiMapPoint)
  if (!features.length) invalid('legacy map dataset has no inline features')
  let converted: Uint8Array
  try {
    converted = new TextEncoder().encode(JSON.stringify({ type: 'FeatureCollection', features }))
  } catch {
    invalid('legacy map data cannot be represented as GeoJSON')
  }
  if (converted.byteLength > MAX_IMPORT_FILE_BYTES) throw new SpatialError('RESOURCE_TOO_LARGE', 'legacy GeoJSON exceeds import limit')
  return converted
}
