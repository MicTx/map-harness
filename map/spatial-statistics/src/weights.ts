/**
 * The weight matrix for the weighted statistics: binary great-circle
 * distance-band neighbors over the admitted units, optional row
 * standardization, the islands the band leaves unconnected, and the
 * randomization-hypothesis sums (S0, S1, S2) the closed-form Moran variance
 * needs. The matrix is built once per computation and consumed as a sparse
 * neighbor list, so permutation redraws never rebuild it.
 *
 * Uses an exact spherical latitude/longitude cell spatial index to avoid
 * $O(N^2)$ pair scans on large unit sets while producing bit-identical neighbor
 * lists, islands, and randomization sums.
 *
 * @module @map-harness/spatial-statistics/weights
 */
import type { Standardization, WeightSpec } from './contract.ts'

/** One WGS84 coordinate pair the great-circle kernel consumes. */
export type LonLat = readonly [number, number]

/** Mean Earth radius in meters (IUGG mean radius, the same sphere Turf declares). */
export const EARTH_RADIUS_METERS = 6371008.8

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

/**
 * Great-circle distance in meters on the mean-radius sphere.
 * @param a - `[longitude, latitude]` of the first point.
 * @param b - `[longitude, latitude]` of the second point.
 * @returns the spherical distance in meters.
 */
export function haversineMeters(a: LonLat, b: LonLat): number {
  const lat1 = a[1] * DEG_TO_RAD
  const lat2 = b[1] * DEG_TO_RAD
  const dLat = lat2 - lat1
  const dLon = (b[0] - a[0]) * DEG_TO_RAD
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** One directed weighted edge `i → j` of the sparse matrix. */
export interface WeightEdge {
  readonly j: number
  readonly w: number
}

/** The built weight matrix over `n` admitted units. */
export interface WeightMatrix {
  readonly n: number
  /** Directed neighbor lists; `neighbors[i]` holds every `i → j` edge. */
  readonly neighbors: readonly (readonly WeightEdge[])[]
  /** ΣΣ w_ij over both directions (standardized weights included). */
  readonly s0: number
  /** ½ ΣΣ (w_ij + w_ji)² — the connectivity sum the closed-form variance uses. */
  readonly s1: number
  /** Σᵢ (w_i· + w_·i)² — the row/column sum squares the closed-form variance uses. */
  readonly s2: number
  /** Admitted units the band left without any neighbor (excluded with diagnostics). */
  readonly islandIndexes: readonly number[]
}

function normalizeLonDeg(lon: number): number {
  const wrapped = ((lon + 180) % 360 + 360) % 360 - 180
  return wrapped
}

function populateSpatialGrid(
  coordinates: readonly LonLat[],
  bandMeters: number,
  raw: WeightEdge[][],
): void {
  const n = coordinates.length
  const angularRadiusRad = bandMeters / EARTH_RADIUS_METERS
  // Full-sphere band edge case collapses directly cleanly without grid overflow.
  if (angularRadiusRad >= Math.PI / 2) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (haversineMeters(coordinates[i] as LonLat, coordinates[j] as LonLat) <= bandMeters) {
          raw[i]?.push({ j, w: 1 })
          raw[j]?.push({ j: i, w: 1 })
        }
      }
    }
    return
  }

  const latStepDeg = Math.max(angularRadiusRad * RAD_TO_DEG, 1e-9)
  const numLatRows = Math.max(1, Math.ceil(180 / latStepDeg))

  const rowIndexOfLat = (lat: number): number => {
    const rawRow = Math.floor((lat + 90) / latStepDeg)
    return Math.min(numLatRows - 1, Math.max(0, rawRow))
  }

  const lonColsForRow = (row: number): number => {
    const rowMinLat = -90 + row * latStepDeg
    const rowMaxLat = Math.min(90, rowMinLat + latStepDeg)
    const maxAbsLat = Math.max(Math.abs(rowMinLat), Math.abs(rowMaxLat))
    if (maxAbsLat >= 89.5) return 1
    const cosLat = Math.cos(maxAbsLat * DEG_TO_RAD)
    if (cosLat <= 1e-6) return 1
    const lonStepDeg = Math.min(360, latStepDeg / cosLat)
    return Math.max(1, Math.floor(360 / lonStepDeg))
  }

  // Bucket points per latitude row → Map<col, number[]>
  const rows = new Map<number, { readonly cols: number; readonly buckets: Map<number, number[]> }>()
  const unitRows = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const coord = coordinates[i] as LonLat
    const r = rowIndexOfLat(coord[1])
    unitRows[i] = r
    let entry = rows.get(r)
    if (entry === undefined) {
      entry = { cols: lonColsForRow(r), buckets: new Map() }
      rows.set(r, entry)
    }
    const u = (normalizeLonDeg(coord[0]) + 180) / 360
    const c = Math.min(entry.cols - 1, Math.max(0, Math.floor(u * entry.cols)))
    let list = entry.buckets.get(c)
    if (list === undefined) {
      list = []
      entry.buckets.set(c, list)
    }
    list.push(i)
  }

  const maxSinHalfRadius = Math.sin(angularRadiusRad / 2)
  const sinHalfLatCache = new Float64Array(n)
  const cosLatCache = new Float64Array(n)
  const latRadCache = new Float64Array(n)
  const lonRadCache = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const coord = coordinates[i] as LonLat
    latRadCache[i] = coord[1] * DEG_TO_RAD
    lonRadCache[i] = coord[0] * DEG_TO_RAD
    cosLatCache[i] = Math.cos(latRadCache[i] as number)
    sinHalfLatCache[i] = Math.sin(latRadCache[i] as number)
  }

  const seenStamp = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const stamp = i + 1
    const coordI = coordinates[i] as LonLat
    const rI = unitRows[i] as number
    const uLonI = (normalizeLonDeg(coordI[0]) + 180) / 360

    const minRow = Math.max(0, rI - 1)
    const maxRow = Math.min(numLatRows - 1, rI + 1)
    for (let rJ = minRow; rJ <= maxRow; rJ++) {
      const targetRow = rows.get(rJ)
      if (targetRow === undefined) continue
      const cols = targetRow.cols
      if (cols === 1) {
        const list = targetRow.buckets.get(0)
        if (list === undefined) continue
        for (const j of list) {
          if (j <= i) continue
          if (haversineMeters(coordI, coordinates[j] as LonLat) <= bandMeters) {
            raw[i]?.push({ j, w: 1 })
            raw[j]?.push({ j: i, w: 1 })
          }
        }
        continue
      }

      const rowMinLat = -90 + rJ * latStepDeg
      const rowMaxLat = Math.min(90, rowMinLat + latStepDeg)
      const maxAbsLat = Math.max(Math.abs(coordI[1]), Math.abs(rowMinLat), Math.abs(rowMaxLat))
      const cosBound = Math.cos(Math.min(89.9, maxAbsLat) * DEG_TO_RAD)
      const ratio = maxSinHalfRadius / Math.max(1e-9, cosBound)
      const reachLonDeg = ratio >= 1 ? 180 : 2 * Math.asin(ratio) * RAD_TO_DEG
      const centerCol = Math.min(cols - 1, Math.max(0, Math.floor(uLonI * cols)))
      const cellDeg = 360 / cols
      const span = Math.min(Math.floor(cols / 2), Math.ceil(reachLonDeg / cellDeg) + 1)
      if (span * 2 + 1 >= cols) {
        for (const list of targetRow.buckets.values()) {
          for (const j of list) {
            if (j <= i) continue
            if (haversineMeters(coordI, coordinates[j] as LonLat) <= bandMeters) {
              raw[i]?.push({ j, w: 1 })
              raw[j]?.push({ j: i, w: 1 })
            }
          }
        }
        continue
      }

      for (let dc = -span; dc <= span; dc++) {
        const cJ = ((centerCol + dc) % cols + cols) % cols
        const list = targetRow.buckets.get(cJ)
        if (list === undefined) continue
        for (const j of list) {
          if (j <= i || seenStamp[j] === stamp) continue
          seenStamp[j] = stamp
          if (haversineMeters(coordI, coordinates[j] as LonLat) <= bandMeters) {
            raw[i]?.push({ j, w: 1 })
            raw[j]?.push({ j: i, w: 1 })
          }
        }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const edges = raw[i]
    if (edges !== undefined && edges.length > 1) edges.sort((a, b) => a.j - b.j)
  }
}

/**
 * Build the distance-band weight matrix over the given coordinates.
 * @param coordinates - one `[longitude, latitude]` pair per admitted unit.
 * @param spec - the band definition and standardization the spec declared.
 * @returns the sparse matrix with its randomization sums.
 */
export function buildWeightMatrix(coordinates: readonly LonLat[], spec: { weights: WeightSpec; standardization: Standardization }): WeightMatrix {
  const n = coordinates.length
  const raw: WeightEdge[][] = Array.from({ length: n }, () => [])
  if (n > 1) {
    populateSpatialGrid(coordinates, spec.weights.bandMeters, raw)
  }
  let neighbors: WeightEdge[][] = raw
  if (spec.standardization === 'row') {
    neighbors = raw.map(row => {
      const total = row.reduce((sum, edge) => sum + edge.w, 0)
      return total === 0 ? row : row.map(edge => ({ j: edge.j, w: edge.w / total }))
    })
  }
  const islandIndexes: number[] = []
  let s0 = 0
  let s1 = 0
  let s2 = 0
  for (let i = 0; i < n; i++) {
    const row = neighbors[i] ?? []
    let rowSum = 0
    let rowSquared = 0
    for (const edge of row) {
      rowSum += edge.w
      rowSquared += edge.w * edge.w
    }
    if (rowSum === 0) islandIndexes.push(i)
    s0 += rowSum
    s1 += 2 * rowSquared
    s2 += (2 * rowSum) ** 2
  }
  return { n, neighbors, s0, s1, s2, islandIndexes }
}

/**
 * Sparse dot product Σ_j w_ij v_j for one row of the matrix.
 * @param row - sparse weighted neighbor edges for one unit.
 * @param v - vector aligned with unit indexes.
 * @returns weighted sum over `row`.
 */
export function lagOf(row: readonly WeightEdge[], v: readonly number[]): number {
  let sum = 0
  for (const edge of row) sum += edge.w * (v[edge.j] ?? 0)
  return sum
}
