/**
 * Population-weighted network coverage: the server-side bounded computation a
 * run worker executes. Facilities snap to the network through their
 * entrances, serve within the impedance budget under the run's time slices
 * and barriers, and are capacity-capped; population units are assigned
 * nearest-first so every unit is counted exactly once (covered + uncovered =
 * denominator, always). Outcomes distinguish `complete`, `partial` (provider
 * reads interrupted), and `empty` (nothing to compute), refuse to run at all
 * when the network cannot price the requested mode, and publish coverage
 * artifacts through the caller's callback. A straight-line fallback lives in
 * the contract as a permanently marked exploration — never here.
 *
 * @module @map-harness/spatial-accessibility/metrics
 */
import {
  ACCESSIBILITY_METHOD_VERSION,
  BOUNDARY_RULE,
  type AccessibilitySpec,
  type LonLat,
  type TimeSliceId,
} from './contract.ts'
import { AccessibilityError } from './errors.ts'
import { createControlledNetworkProvider, type NetworkProvider, type ServiceArea } from './network.ts'
import type { RunCheckpoints } from './runs.ts'

/** One population unit with its declared denominator. */
export interface PopulationUnit {
  readonly id: string
  readonly coordinates: LonLat
  /** The population this unit carries; must be a finite non-negative number. */
  readonly population: number
  /** Optional community label for the equity/difference aggregates. */
  readonly community?: string
}

/** One facility point as resolved from its versioned resource. */
export interface FacilityPoint {
  readonly id: string
  readonly coordinates: LonLat
  readonly capacity?: number
  readonly entrance?: LonLat
}

/** The input one coverage computation consumes. */
export interface CoverageComputeInput {
  readonly spec: AccessibilitySpec
  /** The provider serving the network; defaults to the controlled lattice over the support extent. */
  readonly provider?: NetworkProvider
  readonly population: readonly PopulationUnit[]
  readonly facilities: readonly FacilityPoint[]
  /** Artifact publication seam; the run layer binds the catalog publication here. */
  readonly publishArtifact?: (label: string, bytes: Uint8Array) => Promise<{ ref: string }>
  /** Optional artifact label override (defaults to `'coverage'` or `'coverage-empty'`). */
  readonly artifactLabel?: string
}

/** One bounded diagnostic the computation reports. */
export interface CoverageDiagnostic {
  readonly code: 'entrance-missing' | 'entrance-off-network' | 'outside-support' | 'population-invalid' | 'facility-unreachable' | 'provider-read-partial'
  readonly facilityId?: string
  readonly unitId?: string
  readonly message: string
}

/** The coverage evidence record a completed run stores and publishes. */
export interface CoverageEvidence {
  readonly kind: 'network-coverage'
  readonly outcome: 'complete' | 'partial' | 'empty'
  readonly methodVersion: typeof ACCESSIBILITY_METHOD_VERSION
  /** Input identities the computation consumed (exact catalog + network versions). */
  readonly inputRefs: { readonly populationRef: string; readonly facilityRefs: readonly string[]; readonly networkRef: string }
  /** The declared denominator: which population, which window, which units counted. */
  readonly denominator: {
    readonly observationWindow: { readonly from: string; readonly to: string }
    readonly unitCount: number
    readonly totalPopulation: number
    readonly doubleCountingRule: 'assign-nearest-once'
    readonly invalidUnitCount: number
  }
  readonly coveredPopulation: number
  readonly uncoveredPopulation: number
  readonly coverageRatio: number
  readonly consumedFeatureCount: number
  /** Per-time-slice coverage; the overall figures use the worst slice. */
  readonly perSlice: readonly { readonly slice: string; readonly coveredPopulation: number; readonly coverageRatio: number }[]
  /** Per-community aggregates, bounded by the unit table. */
  readonly perCommunity: readonly { readonly community: string; readonly population: number; readonly covered: number }[]
  readonly diagnostics: readonly CoverageDiagnostic[]
  readonly limitations: readonly string[]
  readonly artifacts: readonly { readonly label: string; readonly ref: string }[]
}

/** Maximum population units one bounded computation accepts. */
export const MAX_POPULATION_UNITS = 20_000
/** Maximum facilities one bounded computation accepts. */
export const MAX_FACILITIES = 2_000

/** Truncate per-community rows so the evidence stays bounded. */
const MAX_COMMUNITY_ROWS = 256

/**
 * Build the default controlled provider for one spec (deterministic network over the support extent).
 * @param spec - the accessibility spec providing the support extent.
 * @returns the controlled network provider for that extent.
 */
export function providerForSpec(spec: AccessibilitySpec): NetworkProvider {
  return createControlledNetworkProvider({ bbox: spec.analysisSupportExtent.bbox })
}

/**
 * Compute population-weighted network coverage for one spec.
 * @param checkpoints - the run's cancel checkpoints; every phase ends in one.
 * @param input - spec, provider, population, facilities, and the artifact seam.
 * @returns the coverage evidence.
 * @throws {AccessibilityError} `METHOD_NOT_APPLICABLE` when the network does
 *   not price the requested travel mode; `ACCESS_INVALID_INPUT` when the unit
 *   or facility tables exceed the bounded limits.
 */
export async function computeCoverage(checkpoints: RunCheckpoints, input: CoverageComputeInput): Promise<CoverageResult> {
  const results = await computeCoverageBatch(checkpoints, input, [input])
  return results[0]!
}

type CoverageResult = { readonly outcome: CoverageEvidence['outcome']; readonly evidence: CoverageEvidence }
interface CoverageInputs {
  readonly spec: AccessibilitySpec
  readonly population: readonly PopulationUnit[]
  readonly provider?: CoverageComputeInput['provider']
  readonly publishArtifact?: CoverageComputeInput['publishArtifact']
}
type CoverageOption = Pick<CoverageComputeInput, 'facilities' | 'artifactLabel'>

interface ServingFacility {
  readonly id: string
  readonly servicePoint: LonLat
  readonly entranceKey: string
  readonly capacity: number
  readonly insideStudy: boolean
}

interface CoverageState {
  readonly option: CoverageOption
  readonly serving: readonly ServingFacility[]
  readonly diagnostics: CoverageDiagnostic[]
  readonly slices: Map<TimeSliceId, number>
  worst?: { population: number; communities: ReturnType<typeof boundedCommunities> }
}

function admitFacilities(spec: AccessibilitySpec, facilities: readonly FacilityPoint[], diagnostics: CoverageDiagnostic[]) {
  const specEntrances = new Map((spec.entrances ?? []).map(entrance => [entrance.facilityId, entrance.coordinates]))
  const serving: ServingFacility[] = []
  for (const facility of facilities) {
    const entrance = facility.entrance ?? specEntrances.get(facility.id)
    if (entrance === undefined) {
      diagnostics.push({ code: 'entrance-missing', facilityId: facility.id, message: 'the facility carries no entrance and cannot join the network' })
      continue
    }
    if (!pointInBbox(entrance, spec.analysisSupportExtent.bbox)) {
      diagnostics.push({ code: 'outside-support', facilityId: facility.id, message: 'the facility entrance lies outside the analysis support extent' })
      continue
    }
    const specCap = spec.capacity?.perFacility[facility.id]
    if (specCap !== undefined && (!Number.isFinite(specCap) || specCap < 0)) {
      throw new AccessibilityError('ACCESS_INVALID_INPUT', `spec capacity for facility "${facility.id}" must be a non-negative finite number`)
    }
    if (facility.capacity !== undefined && (!Number.isFinite(facility.capacity) || facility.capacity < 0)) {
      throw new AccessibilityError('ACCESS_INVALID_INPUT', `facility "${facility.id}" capacity must be a non-negative finite number`)
    }
    const capacity = Math.min(specCap ?? Number.POSITIVE_INFINITY, facility.capacity ?? Number.POSITIVE_INFINITY)
    serving.push({
      id: facility.id,
      servicePoint: entrance,
      capacity,
      entranceKey: entrance.join(','),
      insideStudy: pointInBbox(entrance, spec.studyArea.bbox),
    })
  }
  return serving
}

function admitPopulation(spec: AccessibilitySpec, population: readonly PopulationUnit[]) {
  const diagnostics: CoverageDiagnostic[] = []
  const units: { readonly id: string; readonly coordinates: LonLat; readonly population: number; readonly community: string | null }[] = []
  let invalidUnitCount = 0
  let excludedOutsideStudyCount = 0
  for (const unit of population) {
    if (!Number.isFinite(unit.population) || unit.population < 0
      || !Number.isFinite(unit.coordinates[0]) || !Number.isFinite(unit.coordinates[1])) {
      invalidUnitCount += 1
      diagnostics.push({ code: 'population-invalid', unitId: unit.id, message: 'the unit carries no usable population and is excluded from the denominator' })
      continue
    }
    if (!pointInBbox(unit.coordinates, spec.studyArea.bbox)) {
      excludedOutsideStudyCount += 1
      continue
    }
    units.push({ id: unit.id, coordinates: unit.coordinates, population: unit.population, community: unit.community ?? null })
  }
  const totalPopulation = units.reduce((sum, unit) => sum + unit.population, 0)

  return { units, diagnostics, invalidUnitCount, excludedOutsideStudyCount, totalPopulation }
}

type AreaRead = FacilityArea | 'RATE_LIMITED' | 'TEMPORARILY_UNAVAILABLE'

/** One outcome per entrance for this slice, including a missing service area. */
async function readArea(
  checkpoints: RunCheckpoints,
  provider: NetworkProvider,
  spec: AccessibilitySpec,
  slice: TimeSliceId,
  entrance: LonLat,
): Promise<AreaRead> {
  checkpoints.throwIfCancelled()
  try {
    const area = await provider.serviceArea(entrance, spec.impedance.maxMinutes, {
      mode: spec.impedance.travelMode,
      slice,
      ...(spec.barriers === undefined ? {} : { barriers: spec.barriers }),
      ...(checkpoints.signal === undefined ? {} : { signal: checkpoints.signal }),
    })
    checkpoints.throwIfCancelled()
    return { nodes: new Map(area.nodes.map(node => [node.id, node.minutes])), polygons: area.polygons ?? [] }
  } catch (error: unknown) {
    checkpoints.throwIfCancelled()
    if (error instanceof AccessibilityError && (error.code === 'RATE_LIMITED' || error.code === 'TEMPORARILY_UNAVAILABLE')) {
      return error.code
    }
    throw error
  }
}

/**
 * Compare facility tables against one population and network. Service areas
 * live for one time slice. Assignments and capacities belong to each table.
 * @param checkpoints - Cancellation for this operation and its provider reads.
 * @param input - Population, network settings, provider and optional publication.
 * @param options - Facility tables and their artifact labels in publication order.
 * @returns One coverage result per table in input order.
 */
export async function computeCoverageBatch(
  checkpoints: RunCheckpoints,
  input: CoverageInputs,
  options: readonly CoverageOption[],
): Promise<CoverageResult[]> {
  const { spec } = input
  if (input.population.length > MAX_POPULATION_UNITS) {
    throw new AccessibilityError('ACCESS_INVALID_INPUT', `population table exceeds the bounded limit of ${MAX_POPULATION_UNITS} units`)
  }
  if (options.some(option => option.facilities.length > MAX_FACILITIES)) {
    throw new AccessibilityError('ACCESS_INVALID_INPUT', `facility table exceeds the bounded limit of ${MAX_FACILITIES} facilities`)
  }
  checkpoints.throwIfCancelled()
  const provider = input.provider ?? providerForSpec(spec)
  if (!provider.pricesMode(spec.impedance.travelMode)) {
    throw new AccessibilityError('METHOD_NOT_APPLICABLE', `the network does not price mode ${spec.impedance.travelMode}; a walk/bike/drive target cannot be answered`)
  }

  const population = admitPopulation(spec, input.population)
  const { units, totalPopulation } = population
  const states: CoverageState[] = options.map(option => {
    const diagnostics: CoverageDiagnostic[] = []
    const serving = admitFacilities(spec, option.facilities, diagnostics)
    diagnostics.push(...population.diagnostics)
    return { option, serving, diagnostics, slices: new Map() }
  })
  const active = states.filter(state => state.serving.length > 0)
  const snaps = new Map<string, string>()
  if (active.length > 0) {
    for (const unit of units) {
      checkpoints.throwIfCancelled()
      snaps.set(unit.id, provider.snapPoint(unit.coordinates).node.id)
    }
  }

  for (const slice of new Set(spec.timeSlices)) {
    const reads = new Map<string, AreaRead>()
    for (const state of active) {
      checkpoints.throwIfCancelled()
      const areas = new Map<string, FacilityArea>()
      for (const facility of state.serving) {
        let read = reads.get(facility.entranceKey)
        if (read === undefined) {
          read = await readArea(checkpoints, provider, spec, slice, facility.servicePoint)
          reads.set(facility.entranceKey, read)
        }
        if (typeof read === 'string') {
          state.diagnostics.push({
            code: 'provider-read-partial', facilityId: facility.id,
            message: `${read}: the service area for this facility is missing from the slice`,
          })
        } else {
          areas.set(facility.id, read)
        }
      }
      const { covered } = assignUnits(checkpoints, units, state.serving, areas, snaps)
      const count = units.reduce((sum, unit) => sum + (covered.get(unit.id) ?? 0), 0)
      state.slices.set(slice, count)
      if (state.worst === undefined || count < state.worst.population) {
        state.worst = { population: count, communities: boundedCommunities(units, covered) }
      }
    }
  }

  const results: CoverageResult[] = []
  for (const state of states) {
    checkpoints.throwIfCancelled()
    const { serving, diagnostics, worst, option } = state
    const noFacilities = serving.length === 0
    const communities = worst?.communities ?? boundedCommunities(units, new Map())
    const coveredPopulation = worst?.population ?? 0
    const retained = serving.filter(facility => !facility.insideStudy).map(facility => facility.id)
    const outcome = coverageOutcome(noFacilities, units.length, diagnostics)
    const artifacts: { label: string; ref: string }[] = []
    const evidence: CoverageEvidence = {
      kind: 'network-coverage',
      outcome,
      methodVersion: ACCESSIBILITY_METHOD_VERSION,
      inputRefs: { populationRef: spec.populationRef, facilityRefs: [...spec.facilityRefs], networkRef: provider.networkRef },
      denominator: {
        observationWindow: { from: spec.observationWindow.from, to: spec.observationWindow.to },
        unitCount: units.length,
        totalPopulation,
        doubleCountingRule: 'assign-nearest-once',
        invalidUnitCount: population.invalidUnitCount,
      },
      coveredPopulation,
      uncoveredPopulation: totalPopulation - coveredPopulation,
      coverageRatio: totalPopulation === 0 ? 0 : coveredPopulation / totalPopulation,
      consumedFeatureCount: units.length + serving.length,
      perSlice: noFacilities ? [] : spec.timeSlices.map(slice => {
        const count = state.slices.get(slice)!
        return { slice, coveredPopulation: count, coverageRatio: totalPopulation === 0 ? 0 : count / totalPopulation }
      }),
      perCommunity: communities.rows,
      diagnostics: withBoundaryNote(diagnostics, retained),
      limitations: limitationsFor(spec, noFacilities, population.excludedOutsideStudyCount, communities.truncated),
      artifacts,
    }
    const defaultLabel = noFacilities ? 'coverage-empty' : 'coverage'
    await publishCoverageArtifact(input, evidence, artifacts, option.artifactLabel ?? defaultLabel)
    results.push({ outcome, evidence })
  }
  return results
}

function coverageOutcome(noFacilities: boolean, unitCount: number, diagnostics: readonly CoverageDiagnostic[]): CoverageEvidence['outcome'] {
  if (noFacilities) return diagnostics.length > 0 ? 'partial' : 'empty'
  if (unitCount === 0) return 'empty'
  return diagnostics.length > 0 ? 'partial' : 'complete'
}

/** Indexed service area for one facility (lattice nodes plus optional contour polygons). */
interface FacilityArea {
  readonly nodes: ReadonlyMap<string, number>
  readonly polygons: NonNullable<ServiceArea['polygons']>
}

/** Whether one point lies on a line segment within numerical tolerance. */
function pointOnSegment(point: LonLat, a: LonLat, b: LonLat): boolean {
  const [px, py] = point
  const [ax, ay] = a
  const [bx, by] = b
  const cross = (px - ax) * (by - ay) - (py - ay) * (bx - ax)
  if (Math.abs(cross) > 1e-12) return false
  const minX = Math.min(ax, bx) - 1e-12
  const maxX = Math.max(ax, bx) + 1e-12
  const minY = Math.min(ay, by) - 1e-12
  const maxY = Math.max(ay, by) + 1e-12
  return px >= minX && px <= maxX && py >= minY && py <= maxY
}

/** Whether one point lies inside or on the boundary of a closed ring (ray-casting). */
function pointInRing(point: LonLat, ring: readonly LonLat[]): boolean {
  if (ring.length < 3) return false
  const [px, py] = point
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j]!
    const b = ring[i]!
    if (pointOnSegment(point, a, b)) return true
    const [xi, yi] = b
    const [xj, yj] = a
    const intersects = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)
    if (intersects) inside = !inside
  }
  return inside
}

/** Whether one point lies inside a polygon exterior ring and outside all holes. */
function pointInPolygon(
  point: LonLat,
  polygon: { readonly ring: readonly LonLat[]; readonly holes?: readonly (readonly LonLat[])[]; readonly minutes: number },
): boolean {
  if (!pointInRing(point, polygon.ring)) return false
  if (polygon.holes !== undefined) {
    for (const hole of polygon.holes) {
      if (pointInRing(point, hole)) return false
    }
  }
  return true
}

/** Minimum contour travel time covering one point across service-area polygons, or `undefined`. */
function polygonMinutesFor(point: LonLat, polygons: NonNullable<ServiceArea['polygons']>): number | undefined {
  let best: number | undefined
  for (const polygon of polygons) {
    if (pointInPolygon(point, polygon) && (best === undefined || polygon.minutes < best)) {
      best = polygon.minutes
    }
  }
  return best
}

/** Whether one point lies inside a closed bbox. */
function pointInBbox(point: LonLat, bbox: readonly [number, number, number, number]): boolean {
  return point[0] >= bbox[0] && point[0] <= bbox[2] && point[1] >= bbox[1] && point[1] <= bbox[3]
}

/** Assign every unit to its nearest reachable facility once; conservation is structural. */
function assignUnits(
  checkpoints: RunCheckpoints,
  units: readonly { id: string; coordinates: LonLat; population: number; community: string | null }[],
  serving: readonly { readonly id: string; readonly servicePoint: LonLat; readonly capacity: number }[],
  areas: ReadonlyMap<string, FacilityArea>,
  unitSnaps: ReadonlyMap<string, string>,
): { covered: Map<string, number> } {
  const covered = new Map<string, number>()
  const remainingCapacity = new Map<string, number>(serving.map(facility => [facility.id, facility.capacity]))
  for (const unit of units) {
    checkpoints.throwIfCancelled()
    if (unit.population === 0) continue
    const unitNode = unitSnaps.get(unit.id)
    if (unitNode === undefined) continue
    let best: { facilityId: string; minutes: number } | undefined
    for (const facility of serving) {
      const remaining = remainingCapacity.get(facility.id) ?? 0
      // Capacity is a hard cap: a unit the facility cannot fit stays
      // uncovered — no overbooking beyond the submitted rule.
      if (remaining < unit.population) continue
      const area = areas.get(facility.id)
      if (area === undefined) continue
      const minutes = area.nodes.get(unitNode)
        ?? (area.polygons.length > 0 ? polygonMinutesFor(unit.coordinates, area.polygons) : undefined)
      if (minutes === undefined) continue
      if (best === undefined || minutes < best.minutes) best = { facilityId: facility.id, minutes }
    }
    if (best !== undefined) {
      remainingCapacity.set(best.facilityId, (remainingCapacity.get(best.facilityId) ?? 0) - unit.population)
      covered.set(unit.id, unit.population)
    }
  }
  return { covered }
}

/** Bounded per-community aggregation from one slice's covered set, conserving totals on overflow. */
function boundedCommunities(
  units: readonly { id: string; population: number; community: string | null }[],
  covered: ReadonlyMap<string, number>,
): { rows: { community: string; population: number; covered: number }[]; truncated: boolean } {
  const rows = new Map<string, { community: string; population: number; covered: number }>()
  for (const unit of units) {
    const key = unit.community ?? '—'
    const row = rows.get(key) ?? { community: key, population: 0, covered: 0 }
    row.population += unit.population
    row.covered += covered.get(unit.id) ?? 0
    rows.set(key, row)
  }
  const all = [...rows.values()]
  if (all.length <= MAX_COMMUNITY_ROWS) {
    return { rows: all, truncated: false }
  }
  const kept = all.slice(0, MAX_COMMUNITY_ROWS - 1)
  const overflow = all.slice(MAX_COMMUNITY_ROWS - 1).reduce(
    (acc, row) => ({ community: acc.community, population: acc.population + row.population, covered: acc.covered + row.covered }),
    { community: '[other]', population: 0, covered: 0 },
  )
  return { rows: [...kept, overflow], truncated: true }
}

/** Record the boundary note beside the diagnostics when cross-boundary facilities served. */
function withBoundaryNote(diagnostics: readonly CoverageDiagnostic[], retainedOutsideStudy: readonly string[]): readonly CoverageDiagnostic[] {
  if (retainedOutsideStudy.length === 0) return diagnostics
  return [
    ...diagnostics,
    {
      code: 'outside-support' as const,
      message: `${BOUNDARY_RULE.outsideStudyWithinSupport}: out-of-study facilities retained inside the support extent (${retainedOutsideStudy.join(', ')})`,
    },
  ]
}

/** The method limitations every coverage evidence carries. */
function limitationsFor(
  spec: AccessibilitySpec,
  noFacilities: boolean,
  excludedOutsideStudyCount = 0,
  communitiesTruncated = false,
): readonly string[] {
  const base = [
    `coverage is ${spec.impedance.travelMode} network impedance up to ${spec.impedance.maxMinutes} minutes; straight-line distance is never substituted`,
    'each population unit is assigned to exactly one facility (nearest-first); totals conserve by construction',
  ]
  if (noFacilities) base.push('no admissible facility remained after entrance and boundary admission')
  if (spec.capacity !== undefined) base.push('facility capacity is capped per the submitted capacity rule; overflow stays uncovered')
  if (excludedOutsideStudyCount > 0) base.push(`${excludedOutsideStudyCount} population unit(s) outside studyArea.bbox were excluded from the denominator`)
  if (communitiesTruncated) base.push(`more than ${MAX_COMMUNITY_ROWS} communities present; remaining communities are aggregated into "[other]" so totals conserve`)
  return base
}

/** Publish one coverage artifact through the caller's seam when present. */
async function publishCoverageArtifact(
  input: CoverageInputs,
  evidence: CoverageEvidence,
  artifacts: { label: string; ref: string }[],
  label: string,
): Promise<void> {
  if (input.publishArtifact === undefined) return
  const featureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          kind: evidence.kind,
          outcome: evidence.outcome,
          methodVersion: evidence.methodVersion,
          coveredPopulation: evidence.coveredPopulation,
          uncoveredPopulation: evidence.uncoveredPopulation,
          coverageRatio: evidence.coverageRatio,
          populationRef: evidence.inputRefs.populationRef,
          networkRef: evidence.inputRefs.networkRef,
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ringOf(input.spec.studyArea.bbox)],
        },
      },
    ],
  }
  const published = await input.publishArtifact(label, new TextEncoder().encode(JSON.stringify(featureCollection)))
  artifacts.push({ label, ref: published.ref })
}

/** A closed WGS84 ring for one bbox (study-area summary geometry). */
function ringOf(bbox: readonly [number, number, number, number]): LonLat[] {
  return [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[1]],
    [bbox[2], bbox[3]],
    [bbox[0], bbox[3]],
    [bbox[0], bbox[1]],
  ]
}
