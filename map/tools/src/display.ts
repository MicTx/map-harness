/**
 * Display-copy assembly for catalog-backed layers: the map adapter reads an
 * authorized resource or artifact version's immutable bytes, converges them
 * to WGS84 with the version's own recorded CRS (never a per-call guess),
 * digests the bounded display copy, and refuses geometry types the browser
 * occurrence cannot render. The display copy is a derived view — the catalog
 * bytes stay the computational authority.
 */
import { SpatialError } from './spatial-errors.ts'
import { DISPLAY_GEOMETRY_TYPES, type GeoJsonFeatureCollection, type MapLayerLegend } from '@map-harness/map-container'
import { sha256BytesHex } from '@map-harness/spatial-catalog'
import { autoColorOf } from '@map-harness/map-layers'
import { loadGeoJsonString } from './geo-source.ts'

/** Minimal single-symbol style a versioned layer carries (deterministic palette, protocol constants). */
export const DEFAULT_SYMBOL: Readonly<{ color: string; outline: string }> = {
  color: '#1f77b4',
  outline: '#14405e',
}

/**
 * Compute the deterministic auto-palette legend pair derived by a layer id (`map-layers` `autoColorOf`).
 * @param layerId - projected layer identifier used to seed the palette.
 * @param title - human-readable legend title.
 * @returns map layer legend carrying title and derived symbol colors.
 */
export function legendForLayer(layerId: string, title: string): MapLayerLegend {
  const { color, outline } = autoColorOf(layerId)
  return { title, symbol: { color, outline } }
}

/**
 * Digest one WGS84 display copy — the rendered-identity token the browser
 * caches per layer, so a same-id, same-featureCount update still redraws.
 * @param data - the WGS84 display collection.
 * @returns the display digest (sha256 hex of the canonical JSON).
 */
export function displayDigestOf(data: GeoJsonFeatureCollection): string {
  return sha256BytesHex(Buffer.from(JSON.stringify(data), 'utf8'))
}

/**
 * Check every feature's geometry against the display-supported types.
 * @param data - the WGS84 display collection.
 * @throws {SpatialError} `GEOMETRY_UNSUPPORTED` when a geometry type would
 *   otherwise render as an invisible empty layer.
 */
export function assertDisplaySupported(data: GeoJsonFeatureCollection): void {
  for (const feature of data.features) {
    const type = feature.geometry?.type
    if (type !== undefined && !(DISPLAY_GEOMETRY_TYPES as readonly string[]).includes(type)) {
      throw new SpatialError('GEOMETRY_UNSUPPORTED', `"${type}" geometries are not display-supported; register Point/LineString/Polygon data for the map`)
    }
  }
}

/**
 * Build the bounded WGS84 display copy from one catalog version's immutable
 * bytes, converging with the version's recorded native CRS.
 * @param bytes - the exact stored bytes of the resource or artifact version.
 * @param nativeCrs - the CRS the stored coordinates are in.
 * @returns the display copy and its digest.
 * @throws {SpatialError} with a stable code for malformed bytes, unknown CRS,
 *   unsupported geometry, or range violations.
 */
export function buildDisplayCopy(bytes: Uint8Array, nativeCrs: string): { data: GeoJsonFeatureCollection; displayDigest: string } {
  const parsed = loadGeoJsonString(bytes, nativeCrs)
  assertDisplaySupported(parsed)
  return { data: parsed, displayDigest: displayDigestOf(parsed) }
}

/**
 * Build a minimal legend entry for one versioned layer.
 * @param title - human-readable legend title.
 * @returns map layer legend using {@link DEFAULT_SYMBOL}.
 */
export function legendOf(title: string): MapLayerLegend {
  return { title, symbol: { ...DEFAULT_SYMBOL } }
}
