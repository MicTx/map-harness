/** Annotation geometry contract shared by host admission and the browser draft host. */
export type AnnotationGeometry =
  | { readonly type: 'Point'; readonly coordinates: readonly [number, number] }
  | { readonly type: 'LineString'; readonly coordinates: readonly (readonly [number, number])[] }
  | { readonly type: 'Polygon'; readonly coordinates: readonly (readonly (readonly [number, number])[])[] }

/**
 * Structurally validate one annotation geometry without importing host protocol code.
 * Polygons are restricted to a single outer ring with 1..1024 finite lon/lat vertices.
 * @param geometry - annotation geometry candidate to check.
 * @returns true when the geometry satisfies type, ring-count, and lon/lat bounds.
 */
export function isValidAnnotationGeometry(geometry: AnnotationGeometry): boolean {
  if (typeof geometry !== 'object' || geometry === null) return false
  const point = (value: unknown): value is [number, number] => Array.isArray(value) && value.length === 2
    && [0, 1].every(index => typeof value[index] === 'number' && Number.isFinite(value[index])
      && value[index] >= (index === 0 ? -180 : -90) && value[index] <= (index === 0 ? 180 : 90))
  if (geometry.type === 'Point') return point(geometry.coordinates)
  if (!Array.isArray(geometry.coordinates)) return false
  if (geometry.type === 'LineString') {
    const points: unknown = geometry.coordinates
    return Array.isArray(points) && points.length > 0 && points.length <= 1024 && points.every(point)
  }
  if (geometry.type === 'Polygon') {
    if (geometry.coordinates.length !== 1) return false
    const ring: unknown = geometry.coordinates[0]
    return Array.isArray(ring) && ring.length > 0 && ring.length <= 1024 && ring.every(point)
  }
  return false
}
