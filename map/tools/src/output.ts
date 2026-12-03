/**
 * Shared tool output shapes and render helpers: every map tool returns one
 * JSON value matching its declared schema and renders it as plain text the
 * model reads directly.
 */
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { Feature, GeoJsonProperties, Geometry, Position } from 'geojson'
import { SpatialError } from './spatial-errors.ts'

/** One layer summary mirrored into tool results. */
export type LayerSummary = {
  readonly id: string
  readonly name: string
  readonly featureCount: number
  readonly sourceCrs: string
  readonly visible: boolean
}

/** Axis-aligned bounding box in WGS84: `[minLon, minLat, maxLon, maxLat]`. */
export type Bbox = [number, number, number, number]

/**
 * Compute the bbox over every numeric coordinate tuple in the collection.
 * @param data - a WGS84 GeoJSON FeatureCollection.
 * @returns `[minLon, minLat, maxLon, maxLat]`, or `undefined` for no coordinates.
 */
export function bboxOf(data: {
  features: ReadonlyArray<{
    geometry: { readonly coordinates?: unknown; readonly geometries?: readonly unknown[] } | null
  }>
}): Bbox | undefined {
  let minLon = Number.POSITIVE_INFINITY
  let minLat = Number.POSITIVE_INFINITY
  let maxLon = Number.NEGATIVE_INFINITY
  let maxLat = Number.NEGATIVE_INFINITY
  const walkCoords = (coords: unknown): void => {
    if (!Array.isArray(coords)) return
    const lon = coords[0]
    const lat = coords[1]
    if (coords.length >= 2 && typeof lon === 'number' && typeof lat === 'number') {
      if (lon < minLon) minLon = lon
      if (lat < minLat) minLat = lat
      if (lon > maxLon) maxLon = lon
      if (lat > maxLat) maxLat = lat
      return
    }
    coords.forEach(walkCoords)
  }
  const walkGeometry = (geometry: { readonly coordinates?: unknown; readonly geometries?: readonly unknown[] } | null): void => {
    if (geometry === null) return
    walkCoords(geometry.coordinates)
    if (Array.isArray(geometry.geometries)) {
      for (const child of geometry.geometries) {
        if (typeof child === 'object' && child !== null) {
          walkGeometry(child as { readonly coordinates?: unknown; readonly geometries?: readonly unknown[] })
        }
      }
    }
  }
  for (const feature of data.features) walkGeometry(feature.geometry)
  if (minLon === Number.POSITIVE_INFINITY) return undefined
  return [minLon, minLat, maxLon, maxLat]
}

/**
 * Convert a plain object graph (for example domain summary records with
 * readonly arrays or interfaces) into a `JsonValue` object without assertions.
 * @param record - plain summary fields.
 * @returns a mutable JSON-compatible record with `undefined` properties omitted.
 */
export function toJsonRecord(record: Record<string, unknown>): { [key: string]: JsonValue } {
  const out: { [key: string]: JsonValue } = {}
  for (const [key, entry] of Object.entries(record)) {
    if (entry !== undefined) out[key] = toJsonEntry(entry)
  }
  return out
}

function toJsonEntry(value: unknown): JsonValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.map(toJsonEntry)
  if (typeof value === 'object') {
    const out: { [key: string]: JsonValue } = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) out[key] = toJsonEntry(entry)
    }
    return out
  }
  return null
}

/**
 * Extract `[lon, lat]` coordinates from a Point geometry object when present and finite.
 * @param geometry - raw GeoJSON geometry value.
 * @returns `[lon, lat]` tuple, or `undefined` when not a numeric Point.
 */
export function pointCoordinatesOf(
  geometry: { readonly type?: string; readonly coordinates?: unknown } | null | undefined,
): [number, number] | undefined {
  if (geometry?.type !== 'Point') return undefined
  const coordinates = geometry.coordinates
  if (!Array.isArray(coordinates) || typeof coordinates[0] !== 'number' || typeof coordinates[1] !== 'number') {
    return undefined
  }
  return [coordinates[0], coordinates[1]]
}

function isPosition(value: unknown): value is Position {
  return Array.isArray(value) && value.length >= 2 && typeof value[0] === 'number' && typeof value[1] === 'number'
}

function isPositionArray(value: unknown): value is Position[] {
  return Array.isArray(value) && value.every(isPosition)
}

function isPositionRingArray(value: unknown): value is Position[][] {
  return Array.isArray(value) && value.every(isPositionArray)
}

function isPositionMultiRingArray(value: unknown): value is Position[][][] {
  return Array.isArray(value) && value.every(isPositionRingArray)
}

/**
 * Validate and narrow one raw GeoJSON feature with geometry into a typed Turf-compatible feature.
 * @param feature - admitted GeoJSON feature record.
 * @param context - label used in `GEOMETRY_UNSUPPORTED` error messages.
 * @returns a typed GeoJSON feature carrying one of the supported geometry variants.
 * @throws {SpatialError} with `GEOMETRY_UNSUPPORTED` if geometry is absent or malformed.
 */
export function toTurfFeature(
  feature: {
    readonly id?: string | number
    readonly geometry: { readonly type: string; readonly coordinates?: unknown } | null
    readonly properties?: Record<string, unknown> | null
  },
  context = 'feature',
): Feature<Geometry, GeoJsonProperties> {
  const raw = feature.geometry
  if (raw === null) {
    throw new SpatialError('GEOMETRY_UNSUPPORTED', `${context} has no geometry`)
  }
  const properties: GeoJsonProperties = feature.properties ?? null
  let geometry: Geometry
  switch (raw.type) {
    case 'Point':
      if (!isPosition(raw.coordinates)) throw new SpatialError('GEOMETRY_UNSUPPORTED', `${context} has invalid Point coordinates`)
      geometry = { type: 'Point', coordinates: raw.coordinates }
      break
    case 'MultiPoint':
      if (!isPositionArray(raw.coordinates)) throw new SpatialError('GEOMETRY_UNSUPPORTED', `${context} has invalid MultiPoint coordinates`)
      geometry = { type: 'MultiPoint', coordinates: raw.coordinates }
      break
    case 'LineString':
      if (!isPositionArray(raw.coordinates)) throw new SpatialError('GEOMETRY_UNSUPPORTED', `${context} has invalid LineString coordinates`)
      geometry = { type: 'LineString', coordinates: raw.coordinates }
      break
    case 'MultiLineString':
      if (!isPositionRingArray(raw.coordinates)) throw new SpatialError('GEOMETRY_UNSUPPORTED', `${context} has invalid MultiLineString coordinates`)
      geometry = { type: 'MultiLineString', coordinates: raw.coordinates }
      break
    case 'Polygon':
      if (!isPositionRingArray(raw.coordinates)) throw new SpatialError('GEOMETRY_UNSUPPORTED', `${context} has invalid Polygon coordinates`)
      geometry = { type: 'Polygon', coordinates: raw.coordinates }
      break
    case 'MultiPolygon':
      if (!isPositionMultiRingArray(raw.coordinates)) throw new SpatialError('GEOMETRY_UNSUPPORTED', `${context} has invalid MultiPolygon coordinates`)
      geometry = { type: 'MultiPolygon', coordinates: raw.coordinates }
      break
    default:
      throw new SpatialError('GEOMETRY_UNSUPPORTED', `${context} uses unsupported geometry type "${raw.type}"`)
  }
  return {
    type: 'Feature',
    ...(feature.id === undefined ? {} : { id: feature.id }),
    geometry,
    properties,
  }
}

/**
 * Round coordinates to six decimals for stable, readable tool output.
 * @param value - raw numeric coordinate or scalar value.
 * @returns value rounded to six decimal places.
 */
export function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

/**
 * Render a JSON value as one text content block.
 * @param value - the tool's canonical output.
 * @returns the model-facing content.
 */
export function renderJson(value: unknown): ContentBlock[] {
  return [{ type: 'text', text: JSON.stringify(value) }]
}
