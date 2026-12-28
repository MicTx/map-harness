/**
 * The constrained scenario computations: `compare` (rank the caller's given
 * candidate schemes against the implicit status-quo zero point under explicit
 * coverage/equity/cost weights, keep every infeasible candidate with its
 * named reasons, and sweep the weight set for rank stability) and `allocate`
 * (open candidate sites under a budget by the documented greedy marginal-
 * objective rule with capacity-aware nearest-site assignment; `global` adds a
 * bounded exact search over the declared affordable sites). The weights are
 * explicit value inputs: an absent weight block selects one recorded default
 * scenario that the output flags `defaultScenario: true`. Comparison still
 * ranks only given candidates, while allocation names whether it used the
 * greedy rule or the declared-domain global search.
 *
 * @module @map-harness/spatial-decision/optimize
 */
import { haversineMeters, type LonLat } from '@map-harness/spatial-statistics'
import {
  DEFAULT_SCENARIO_WEIGHTS,
  MAX_COMBINATION_NODES,
  MAX_ANALYSIS_ROWS,
  SENSITIVITY_MULTIPLIERS,
  type AllocateSite,
  type LocationAllocateSpec,
  type ScenarioCandidate,
  type ScenarioCompareSpec,
  type ScenarioWeights,
} from './contract.ts'
import { DecisionError } from './errors.ts'
import { isFiniteNumber } from './linalg.ts'
import type { DecisionPublish } from './attribution.ts'

/** One ranked candidate row of a comparison. */
export interface ScenarioRankRow {
  readonly id: string
  readonly feasible: boolean
  readonly infeasibleReasons: readonly string[]
  readonly coverageShare: number
  readonly worstGroupShare: number | null
  readonly costNorm: number
  readonly objective: number
  readonly beatsStatusQuo: boolean
  /** Rank among the feasible candidates (1 = best); `null` for infeasible rows. */
  readonly rank: number | null
}

/** One sensitivity scenario: the perturbed weights and the top candidate they select. */
export interface ScenarioSensitivityRow {
  readonly label: string
  readonly weights: ScenarioWeights
  readonly topId: string | null
}

/** The comparison evidence. */
export interface ScenarioCompareEvidence {
  readonly status: 'succeeded' | 'not_applicable' | 'unknown'
  readonly notApplicableReason?: string | undefined
  readonly limitations: readonly string[]
  readonly artifacts: readonly { label: string; ref: string }[]
  readonly rows: readonly ScenarioRankRow[]
  readonly topId: string | null
  /** True when the resolved weights are the recorded default scenario, not caller-declared values. */
  readonly defaultScenario: boolean
  readonly sensitivity: readonly ScenarioSensitivityRow[]
  readonly rankStable: boolean
}

/** One allocation site row of an allocation result. */
export interface AllocateSiteRow {
  readonly id: string
  readonly opened: boolean
  readonly assignedDemand: number
  readonly cost: number
}

/** One equity group's coverage row. */
export interface AllocateGroupRow {
  readonly group: string
  readonly demand: number
  readonly covered: number
  readonly share: number
}

/** The allocation evidence. */
export interface LocationAllocateEvidence {
  readonly status: 'succeeded' | 'partial' | 'not_applicable' | 'unknown'
  readonly notApplicableReason?: string | undefined
  readonly limitations: readonly string[]
  readonly artifacts: readonly { label: string; ref: string }[]
  readonly accounting: { used: number; droppedByReason: Readonly<Record<string, number>> }
  readonly sites: readonly AllocateSiteRow[]
  readonly groups: readonly AllocateGroupRow[]
  readonly totalDemand: number
  readonly coveredDemand: number
  readonly uncoveredRows: number
  readonly capacityShortfall: number
  readonly objective: number
  readonly defaultScenario: boolean
  readonly sensitivity: readonly ScenarioSensitivityRow[]
  readonly rankStable: boolean
  readonly mode: 'greedy' | 'global'
  /** The selected site IDs in deterministic order. */
  readonly openedSiteIds: readonly string[]
  /** Greedy objective retained as a comparison even for the global mode. */
  readonly greedyObjective: number
  /** `objective - greedyObjective`; zero for greedy mode. */
  readonly objectiveDeltaVsGreedy: number
  readonly enumeration: {
    readonly domain: 'declared-affordable-sites'
    readonly candidateCount: number
    readonly totalSubsets: number
    readonly evaluatedSubsets: number
    readonly maxSubsets: number
  }
}

/** One prepared demand point the allocation consumes. */
export interface AllocateDemandRow {
  readonly id: string
  readonly coordinates: LonLat
  readonly demand: number
  readonly group: string
}

/** Normalize one weight vector by its sum (the contract guarantees sum > 0). */
function normalizedWeights(weights: ScenarioWeights): ScenarioWeights {
  const sum = weights.coverage + weights.equity + weights.cost
  return { coverage: weights.coverage / sum, equity: weights.equity / sum, cost: weights.cost / sum }
}

/** The fixed sensitivity scenario labels the sweep evaluates. */
const SENSITIVITY_KEYS = ['coverage', 'equity', 'cost'] as const

/** Each sensitivity scenario changes one normalized weight before normalizing again. */
function sensitivityWeights(base: ScenarioWeights) {
  return SENSITIVITY_KEYS.flatMap(key => SENSITIVITY_MULTIPLIERS.map(multiplier => ({
    label: `${key}×${multiplier}`,
    weights: normalizedWeights({ ...base, [key]: base[key] * multiplier }),
  })))
}

function normalizedCost(cost: number, budget: number | undefined, maxCost: number): number {
  if (budget === 0) return cost === 0 ? 0 : 1
  const divisor = budget ?? maxCost
  return divisor > 0 ? cost / divisor : 0
}

function compareIds(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

/** The candidate feasibility checks with their named reasons. */
function candidateFeasibility(
  candidate: ScenarioCandidate,
  demandOf: ReadonlyMap<string, number>,
  budget: number | undefined,
): { feasible: boolean; reasons: string[] } {
  const reasons: string[] = []
  let servedTotal = 0
  for (const [groupId, amount] of Object.entries(candidate.servedByGroup)) {
    const demand = demandOf.get(groupId)
    if (demand === undefined) {
      reasons.push(`unknown-group:${groupId}`)
      continue
    }
    if (amount > demand) reasons.push(`overpromise:${groupId}`)
    servedTotal += Math.max(0, Math.min(amount, demand))
  }
  if (candidate.capacity !== undefined && servedTotal > candidate.capacity) reasons.push('capacity-exceeded')
  if (budget !== undefined && candidate.cost > budget) reasons.push('over-budget')
  return { feasible: reasons.length === 0, reasons }
}

/** The objective of one candidate under normalized weights (the status quo is exactly 0). */
function objectiveOf(
  coverageShare: number,
  worstGroupShare: number | null,
  costNorm: number,
  weights: ScenarioWeights,
): number {
  return weights.coverage * coverageShare
    + weights.equity * (worstGroupShare ?? 0)
    - weights.cost * costNorm
}

/**
 * Rank the given candidates against the status quo. Every candidate stays in
 * the output; infeasible ones carry their named reasons and no rank. The
 * table is bounded (≤ 16 candidates), so `publish` may be `null`: the result
 * then carries no artifact and the full table stays model-visible.
 * @param spec - the validated comparison spec.
 * @param publish - the artifact seam, or `null` to publish nothing.
 * @returns the comparison evidence.
 */
export async function compareScenarios(
  spec: ScenarioCompareSpec,
  publish: DecisionPublish | null,
): Promise<ScenarioCompareEvidence> {
  const demandOf = new Map(spec.groups.map(group => [group.id, group.demand]))
  const totalDemand = spec.groups.reduce((s, group) => s + group.demand, 0)
  const limitations = [
    'the ranking orders the given candidates only; it is not a global optimum over possible schemes',
    'weights are explicit value inputs; a different weight set can rank differently and the sensitivity table shows the sweep',
    'the status quo is the implicit zero point: a candidate only beats it when its weighted benefit exceeds its weighted cost',
  ]
  const artifacts: { label: string; ref: string }[] = []
  if (totalDemand <= 0) {
    return {
      status: 'not_applicable',
      notApplicableReason: 'no-valid-observations',
      limitations,
      artifacts,
      rows: [],
      topId: null,
      defaultScenario: spec.weights === undefined,
      sensitivity: [],
      rankStable: true,
    }
  }
  const defaultScenario = spec.weights === undefined
  const baseWeights = normalizedWeights(spec.weights ?? DEFAULT_SCENARIO_WEIGHTS)
  const maxCost = Math.max(...spec.candidates.map(candidate => candidate.cost), 0)
  const evaluated = spec.candidates.map(candidate => {
    const { feasible, reasons } = candidateFeasibility(candidate, demandOf, spec.budget)
    let covered = 0
    let worst: number | null = null
    for (const group of spec.groups) {
      const served = Math.max(0, Math.min(candidate.servedByGroup[group.id] ?? 0, group.demand))
      covered += served
      if (group.demand > 0) {
        const share = served / group.demand
        worst = worst === null ? share : Math.min(worst, share)
      }
    }
    const coverageShare = covered / totalDemand
    const costNorm = normalizedCost(candidate.cost, spec.budget, maxCost)
    return {
      id: candidate.id,
      feasible,
      infeasibleReasons: reasons,
      coverageShare,
      worstGroupShare: worst,
      costNorm,
      objective: objectiveOf(coverageShare, worst, costNorm, baseWeights),
    }
  })
  const feasibleRanked = evaluated
    .filter(row => row.feasible)
    .sort((a, b) => b.objective - a.objective || compareIds(a.id, b.id))
  const rankOf = new Map(feasibleRanked.map((row, index) => [row.id, index + 1]))
  const rows: ScenarioRankRow[] = evaluated.map(row => ({
    ...row,
    beatsStatusQuo: row.feasible && row.objective > 0,
    rank: rankOf.get(row.id) ?? null,
  }))
  const topId = feasibleRanked[0]?.id ?? null
  const sensitivity = sensitivityWeights(baseWeights).map(({ label, weights }) => {
    let topId: string | null = null
    let best = Number.NEGATIVE_INFINITY
    for (const row of feasibleRanked) {
      const objective = objectiveOf(row.coverageShare, row.worstGroupShare, row.costNorm, weights)
      if (objective > best || (objective === best && topId !== null && row.id < topId)) {
        best = objective
        topId = row.id
      }
    }
    return { label, weights, topId }
  })
  const rankStable = sensitivity.every(row => row.topId === topId)
  if (publish !== null) {
    const table = { kind: 'scenario-compare', methodVersion: spec.methodVersion, rows, topId, sensitivity, rankStable }
    artifacts.push({ label: 'scenario-table', ref: (await publish('scenario-table', new TextEncoder().encode(JSON.stringify(table)))).ref })
  }
  return {
    status: 'succeeded',
    limitations,
    artifacts,
    rows,
    topId,
    defaultScenario,
    sensitivity,
    rankStable,
  }
}

/** A site's slot indexes per-assignment capacity. Only affordable sites have slots. */
interface RankedSite extends AllocateSite {
  readonly slot: number
}

interface AllocationProblem {
  readonly rows: readonly { demand: number; group: string; nearest: readonly number[] }[]
  readonly sites: readonly RankedSite[]
  readonly totalDemand: number
  readonly groupDemand: ReadonlyMap<string, number>
  readonly budget: number | undefined
  readonly maxCost: number
}

/** Prepare distances only after admission. Slots follow ID order, including for equal distances. */
function prepareRows(rows: AllocateDemandRow[], sites: readonly RankedSite[], radius: number): AllocationProblem['rows'] {
  rows.sort((a, b) => b.demand - a.demand || compareIds(a.id, b.id))
  return rows.map(({ coordinates, demand, group }) => {
    const nearest = sites
      .map(site => ({ slot: site.slot, distance: haversineMeters(coordinates, [site.lon, site.lat]) }))
      .filter(candidate => candidate.distance <= radius)
      .sort((a, b) => a.distance - b.distance || a.slot - b.slot)
      .map(candidate => candidate.slot)
    return { demand, group, nearest }
  })
}

/** Each row uses the nearest open site with capacity, even if that site serves only part of it. */
function assignDemand(problem: AllocationProblem, open: readonly RankedSite[], cost: number) {
  const remaining = new Float64Array(problem.sites.length)
  const assigned = new Float64Array(problem.sites.length)
  for (const site of open) remaining[site.slot] = site.capacity
  const coveredByGroup = new Map<string, number>()
  let uncovered = 0
  let coveredTotal = 0
  for (const row of problem.rows) {
    let placed = false
    for (const slot of row.nearest) {
      const capacity = remaining[slot]!
      if (capacity <= 0) continue
      const served = Math.min(row.demand, capacity)
      remaining[slot] = capacity - served
      assigned[slot] = assigned[slot]! + served
      coveredByGroup.set(row.group, (coveredByGroup.get(row.group) ?? 0) + served)
      coveredTotal += served
      placed = served === row.demand
      break
    }
    if (!placed) uncovered++
  }
  let worst: number | null = null
  for (const [group, demand] of problem.groupDemand) {
    if (demand <= 0) continue
    const share = (coveredByGroup.get(group) ?? 0) / demand
    worst = worst === null ? share : Math.min(worst, share)
  }
  return {
    assigned, coveredByGroup, uncovered, coveredTotal,
    coverageShare: coveredTotal / problem.totalDemand,
    worst,
    costNorm: normalizedCost(cost, problem.budget, problem.maxCost),
  }
}

type Assignment = ReturnType<typeof assignDemand>

function score(state: Assignment, weights: ScenarioWeights): number {
  return objectiveOf(state.coverageShare, state.worst, state.costNorm, weights)
}

interface Opening {
  readonly sites: readonly RankedSite[]
  readonly state: Assignment
  readonly objective: number
}

function openedKey(sites: readonly RankedSite[]): string {
  return sites.map(site => site.id).sort().join('+')
}

/** All weight vectors score the same assignment for a given budget-feasible subset. */
function globalOpen(problem: AllocationProblem, weights: ScenarioWeights, sweeps: readonly ScenarioWeights[]) {
  const open: RankedSite[] = []
  const empty = assignDemand(problem, open, 0)
  const best = [weights, ...sweeps].map(vector => ({
    vector, objective: score(empty, vector), key: '',
  }))
  let winner: Opening = { sites: [], state: empty, objective: best[0]!.objective }
  let evaluatedSubsets = 0
  const visit = (index: number, cost: number): void => {
    const site = problem.sites[index]
    if (site !== undefined) {
      visit(index + 1, cost)
      const nextCost = cost + site.cost
      if (problem.budget !== undefined && nextCost > problem.budget) return
      open.push(site)
      visit(index + 1, nextCost)
      open.pop()
      return
    }
    evaluatedSubsets++
    if (open.length === 0) return
    const state = assignDemand(problem, open, cost)
    const key = openedKey(open)
    for (const entry of best) {
      const objective = score(state, entry.vector)
      const better = objective > entry.objective + 1e-15
      const tie = Math.abs(objective - entry.objective) <= 1e-15 && key < entry.key
      if (!better && !tie) continue
      entry.objective = objective
      entry.key = key
      if (entry === best[0]) winner = { sites: [...open], state, objective }
    }
  }
  visit(0, 0)
  return { winner, evaluatedSubsets, tops: best.slice(1).map(entry => entry.key) }
}

/** Weight vectors share trials until they choose different sites. ID order breaks ties. */
function greedyOpen(problem: AllocationProblem, vectors: readonly ScenarioWeights[]): Opening[] {
  const empty: readonly RankedSite[] = []
  const initial = assignDemand(problem, empty, 0)
  const choices = vectors.map(weights => ({
    weights, sites: empty, state: initial, cost: 0, objective: score(initial, weights),
  }))

  function extend(open: readonly RankedSite[], group: typeof choices): void {
    const cost = group[0]!.cost
    for (const site of problem.sites) {
      if (open.includes(site)) continue
      const trialCost = cost + site.cost
      if (problem.budget !== undefined && trialCost > problem.budget) continue
      const sites = [...open, site]
      const state = assignDemand(problem, sites, trialCost)
      for (const choice of group) {
        const objective = score(state, choice.weights)
        if (objective > choice.objective + 1e-15) {
          choice.sites = sites
          choice.cost = trialCost
          choice.state = state
          choice.objective = objective
        }
      }
    }
    for (const [sites, branch] of Map.groupBy(group, choice => choice.sites)) {
      if (sites !== open) extend(sites, branch)
    }
  }
  extend(empty, choices)
  return choices
}

/**
 * Allocate demand by capacity and great-circle distance. The default greedy
 * strategy is the comparison point for bounded exhaustive search.
 * @param rows - the prepared demand rows.
 * @param spec - the validated allocation spec.
 * @param publish - the artifact seam the allocation table publishes through.
 * @returns the allocation evidence.
 */
export async function allocateLocations(
  rows: readonly AllocateDemandRow[],
  spec: LocationAllocateSpec,
  publish: DecisionPublish,
): Promise<LocationAllocateEvidence> {
  if (rows.length > MAX_ANALYSIS_ROWS) {
    throw new DecisionError('DECISION_INVALID_INPUT', `the demand table exceeds the ${MAX_ANALYSIS_ROWS}-row budget`)
  }
  const dropped: Record<string, number> = {}
  const demandRows: AllocateDemandRow[] = []
  for (const [index, row] of rows.entries()) {
    if (!isFiniteNumber(row.demand) || row.demand < 0) {
      dropped['invalid-demand'] = (dropped['invalid-demand'] ?? 0) + 1
      continue
    }
    if (!Array.isArray(row.coordinates) || !isFiniteNumber(row.coordinates[0]) || !isFiniteNumber(row.coordinates[1])) {
      dropped['invalid-coordinates'] = (dropped['invalid-coordinates'] ?? 0) + 1
      continue
    }
    demandRows.push({ ...row, id: row.id || `demand-${index + 1}` })
  }
  const totalDemand = demandRows.reduce((s, row) => s + row.demand, 0)
  const defaultScenario = spec.weights === undefined
  const weights = normalizedWeights(spec.weights ?? DEFAULT_SCENARIO_WEIGHTS)
  const groupDemand = new Map<string, number>()
  for (const row of demandRows) groupDemand.set(row.group, (groupDemand.get(row.group) ?? 0) + row.demand)
  const affordable = spec.sites
    .filter(site => spec.budget === undefined || site.cost <= spec.budget)
    .sort((a, b) => compareIds(a.id, b.id))
  const infeasibleSites = spec.sites
    .filter(site => spec.budget !== undefined && site.cost > spec.budget)
    .map(site => site.id)
  const mode = spec.mode ?? 'greedy'
  const limitations = [
    mode === 'global'
      ? 'the global result is optimal only over the declared affordable site set and the stated budget; it is not a continuous or mixed-integer optimum'
      : 'the greedy opening rule has no global-optimality guarantee; it is one deterministic search order over the declared sites',
    'weights are explicit value inputs; the sensitivity table shows how the opened set changes under the weight sweep',
    'coverage uses great-circle distance to the declared radius; it is not network travel coverage',
  ]
  const artifacts: { label: string; ref: string }[] = []
  const accounting = { used: demandRows.length, droppedByReason: dropped }
  if (totalDemand <= 0 || affordable.length === 0) {
    return {
      status: 'not_applicable',
      notApplicableReason: affordable.length === 0 ? 'no-feasible-candidate' : 'no-valid-observations',
      limitations,
      artifacts,
      accounting,
      sites: spec.sites.map(site => ({ id: site.id, opened: false, assignedDemand: 0, cost: site.cost })),
      groups: [],
      totalDemand,
      coveredDemand: 0,
      uncoveredRows: 0,
      capacityShortfall: 0,
      objective: 0,
      defaultScenario,
      sensitivity: [],
      rankStable: true,
      mode,
      openedSiteIds: [],
      greedyObjective: 0,
      objectiveDeltaVsGreedy: 0,
      enumeration: {
        domain: 'declared-affordable-sites',
        candidateCount: affordable.length,
        totalSubsets: affordable.length > 0 ? 2 ** affordable.length : 1,
        evaluatedSubsets: 0,
        maxSubsets: MAX_COMBINATION_NODES,
      },
    }
  }
  const totalSubsets = 2 ** affordable.length
  if (mode === 'global' && totalSubsets > MAX_COMBINATION_NODES) {
    return {
      status: 'not_applicable',
      notApplicableReason: 'combination-domain-too-large',
      limitations: [
        ...limitations,
        `the global search domain has ${totalSubsets} subsets, above the ${MAX_COMBINATION_NODES}-subset limit; use mode=greedy or partition the declared candidates`,
        ...(infeasibleSites.length > 0 ? [`sites above the budget stay closed and named: ${infeasibleSites.join(', ')}`] : []),
      ],
      artifacts,
      accounting,
      sites: spec.sites.map(site => ({ id: site.id, opened: false, assignedDemand: 0, cost: site.cost })),
      groups: [],
      totalDemand,
      coveredDemand: 0,
      uncoveredRows: 0,
      capacityShortfall: 0,
      objective: 0,
      defaultScenario,
      sensitivity: [],
      rankStable: true,
      mode,
      openedSiteIds: [],
      greedyObjective: 0,
      objectiveDeltaVsGreedy: 0,
      enumeration: {
        domain: 'declared-affordable-sites',
        candidateCount: affordable.length,
        totalSubsets,
        evaluatedSubsets: 0,
        maxSubsets: MAX_COMBINATION_NODES,
      },
    }
  }
  const sites = affordable.map((site, slot) => ({ ...site, slot }))
  const problem: AllocationProblem = {
    rows: prepareRows(demandRows, sites, spec.coverageRadiusMeters),
    sites,
    totalDemand,
    groupDemand,
    budget: spec.budget,
    maxCost: affordable.reduce((sum, site) => sum + site.cost, 0),
  }
  const sweeps = sensitivityWeights(weights)
  const vectors = sweeps.map(sweep => sweep.weights)
  const greedyWeights = mode === 'global' ? [weights] : [weights, ...vectors]
  const greedy = greedyOpen(problem, greedyWeights)
  const greedyObjective = greedy[0]!.objective
  const search = mode === 'global'
    ? globalOpen(problem, weights, vectors)
    : { winner: greedy[0]!, evaluatedSubsets: 0, tops: greedy.slice(1).map(choice => openedKey(choice.sites)) }
  const { sites: opened, state: currentState, objective: currentObjective } = search.winner
  const assignments = new Map(opened.map(site => [site.id, currentState.assigned[site.slot]!]))
  const capacityOfOpen = opened.reduce((sum, site) => sum + site.capacity, 0)
  const capacityShortfall = Math.max(0, totalDemand - capacityOfOpen)
  const groups: AllocateGroupRow[] = [...groupDemand.entries()]
    .sort(([a], [b]) => compareIds(a, b))
    .map(([group, demand]) => ({
      group,
      demand,
      covered: currentState.coveredByGroup.get(group) ?? 0,
      share: demand > 0 ? (currentState.coveredByGroup.get(group) ?? 0) / demand : 0,
    }))
  const siteRows: AllocateSiteRow[] = spec.sites.map(site => ({
    id: site.id,
    opened: assignments.has(site.id),
    assignedDemand: assignments.get(site.id) ?? 0,
    cost: site.cost,
  }))
  const sensitivity = sweeps.map((sweep, index) => ({ ...sweep, topId: search.tops[index] || null }))
  const baseSet = openedKey(opened) || null
  const rankStable = sensitivity.every(row => row.topId === baseSet)
  const enumeration = {
    domain: 'declared-affordable-sites' as const,
    candidateCount: affordable.length,
    totalSubsets,
    evaluatedSubsets: search.evaluatedSubsets,
    maxSubsets: MAX_COMBINATION_NODES,
  }
  const openedSiteIds = [...assignments.keys()].sort()
  const table = {
    kind: 'location-allocate',
    methodVersion: spec.methodVersion,
    mode,
    sites: siteRows,
    groups,
    sensitivity,
    rankStable,
    enumeration,
    greedyObjective,
    objectiveDeltaVsGreedy: currentObjective - greedyObjective,
  }
  artifacts.push({ label: 'allocation-table', ref: (await publish('allocation-table', new TextEncoder().encode(JSON.stringify(table)))).ref })
  return {
    status: capacityShortfall > 0 || currentState.uncovered > 0 ? 'partial' : 'succeeded',
    limitations: infeasibleSites.length > 0
      ? [...limitations, `sites above the budget stay closed and named: ${infeasibleSites.join(', ')}`]
      : limitations,
    artifacts,
    accounting,
    sites: siteRows,
    groups,
    totalDemand,
    coveredDemand: currentState.coveredTotal,
    uncoveredRows: currentState.uncovered,
    capacityShortfall,
    objective: currentObjective,
    defaultScenario,
    sensitivity,
    rankStable,
    mode,
    openedSiteIds,
    greedyObjective,
    objectiveDeltaVsGreedy: currentObjective - greedyObjective,
    enumeration,
  }
}
