/**
 * Transparent GeoJSON payload resolution for projected map layers:
 * returns inline `layer.data` when present or loads and decodes an
 * externalized catalog `dataRef` version via the caller's session catalog.
 *
 * @module @map-harness/map-tools/layer-data
 */
import type { GeoJsonFeatureCollection, MapLayerDataRef } from '@map-harness/map-container'
import { MAX_REGISTER_BYTES, parseCatalogRef, type SessionSpatialCatalog } from '@map-harness/spatial-catalog'
import { buildDisplayCopy } from './display.ts'

/** Minimal layer fields needed to resolve GeoJSON feature data transparently. */
export interface ResolvableLayerData {
  readonly id?: string
  readonly sourceCrs?: string
  readonly data?: GeoJsonFeatureCollection
  readonly dataRef?: MapLayerDataRef
}

/**
 * Resolve one layer's WGS84 GeoJSON FeatureCollection whether it was stored
 * inline on `layer.data` or externalized via `layer.dataRef`.
 * @param layer - projected layer record.
 * @param catalog - optional session catalog for loading externalized `dataRef` layers.
 * @returns the resolved GeoJSON FeatureCollection, or `undefined` when unavailable.
 */
export async function resolveLayerFeatureCollection(
  layer: ResolvableLayerData,
  catalog?: Pick<SessionSpatialCatalog, 'deploymentDomain' | 'readArtifactBytes' | 'readResourceBytes'>,
): Promise<GeoJsonFeatureCollection | undefined> {
  if (layer.data !== undefined) return layer.data
  if (layer.dataRef === undefined || catalog === undefined) return undefined
  const parsed = parseCatalogRef(layer.dataRef.ref)
  const domain = catalog.deploymentDomain()
  const identity = parsed.kind === 'artifact'
    ? await catalog.readArtifactBytes(layer.dataRef.ref, domain)
    : await catalog.readResourceBytes(layer.dataRef.ref, domain, MAX_REGISTER_BYTES)
  const nativeCrs = 'artifact' in identity ? identity.artifact.analysisCrs : identity.resource.nativeCrs
  return buildDisplayCopy(identity.bytes, nativeCrs || layer.sourceCrs || 'EPSG:4326').data
}
