/**
 * Model-facing comparison of a completed accessibility run. Only the
 * submitted option IDs and aggregate measures leave the stored comparison.
 */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ACCESSIBILITY_METHOD_VERSION, MAX_CANDIDATES, TIME_SLICE_IDS, type AccessibilityRunRecord } from '@map-harness/spatial-accessibility'
import { z } from 'zod'

const amount = z.number().nonnegative()
const share = amount.max(1)
// IDs appear in the candidate table and both rankings. Never truncate identities into aliases.
const optionId = z.string().min(1).max(128)
const order = z.array(optionId).max(MAX_CANDIDATES + 1)
const weights = z.object({ coverage: amount, equity: amount, cost: amount })
const refs = z.object({ populationRef: z.string(), networkRef: z.string() })
const coverage = z.object({
  kind: z.literal('network-coverage'),
  methodVersion: z.literal(ACCESSIBILITY_METHOD_VERSION),
  inputRefs: refs,
  denominator: z.object({ totalPopulation: amount }),
  outcome: z.enum(['complete', 'partial', 'empty']),
  coveredPopulation: amount,
  coverageRatio: share,
  perSlice: z.array(z.object({ slice: z.enum(TIME_SLICE_IDS), coveredPopulation: amount })).max(TIME_SLICE_IDS.length),
  diagnostics: z.array(z.object({
    code: z.enum(['entrance-missing', 'entrance-off-network', 'outside-support', 'population-invalid', 'facility-unreachable', 'provider-read-partial']),
  })),
})
const feasible = z.object({
  optionId, cost: amount, feasible: z.literal(true),
  coveredPopulation: amount, coverageRatio: share, communityEquityShare: share,
  score: z.number(), evidence: coverage,
})
const candidate = z.discriminatedUnion('feasible', [
  feasible,
  z.object({
    optionId, cost: amount, feasible: z.literal(false),
    infeasibleReason: z.enum(['cost-over-budget', 'duplicate-facility-id', 'non-positive-capacity']),
  }),
])
const storedResult = z.object({
  kind: z.literal('coverage+comparison'),
  evidence: coverage,
  comparison: z.object({
    kind: z.literal('candidate-comparison'),
    comparisonDigest: z.string().regex(/^[0-9a-f]{64}$/),
    goalRevision: z.number().int().nonnegative(),
    inputVersions: refs.extend({ methodVersion: z.literal(ACCESSIBILITY_METHOD_VERSION) }),
    baseline: feasible,
    candidates: z.array(candidate).min(1).max(MAX_CANDIDATES),
    weights, ranking: order,
    sensitivity: z.object({ rankingBefore: order, rankingAfter: order, rankingStable: z.boolean() }),
  }),
})

type Evaluated = z.infer<typeof feasible>

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** Old runs can contain two independent baselines or incomplete candidates under a successful run status. */
function consistent(record: AccessibilityRunRecord, { evidence, comparison }: z.infer<typeof storedResult>): boolean {
  const { spec } = record
  const { baseline, candidates, ranking, sensitivity, weights, inputVersions } = comparison
  const expected = spec.candidates
  if (!expected || candidates.length !== expected.length || comparison.goalRevision !== record.goalRevision) return false
  if (weights.coverage !== spec.weights?.coverage || weights.equity !== spec.weights.equity || weights.cost !== spec.weights.cost) return false
  if (inputVersions.networkRef !== spec.networkRef || inputVersions.populationRef !== spec.populationRef) return false
  if (baseline.optionId !== 'baseline' || baseline.cost !== 0
    || baseline.coveredPopulation !== evidence.coveredPopulation || baseline.evidence.outcome !== evidence.outcome
    || evidence.inputRefs.networkRef !== spec.networkRef || evidence.inputRefs.populationRef !== spec.populationRef
    || baseline.coverageRatio !== evidence.coverageRatio) return false
  if (candidates.some((item, i) => item.optionId !== expected[i]?.id || item.cost !== expected[i]?.cost)) return false
  const all = [baseline, ...candidates]
  if (new Set(all.map(row => row.optionId)).size !== all.length) return false
  const measured = all.filter(row => row.feasible)
  const total = evidence.denominator.totalPopulation
  for (const row of measured) {
    const result = row.evidence
    if (result.denominator.totalPopulation !== total
      || result.inputRefs.networkRef !== spec.networkRef || result.inputRefs.populationRef !== spec.populationRef
      || result.coveredPopulation !== row.coveredPopulation || result.coverageRatio !== row.coverageRatio
      || row.coveredPopulation > total || (total > 0 && row.coverageRatio !== row.coveredPopulation / total)) return false
    if (result.outcome === 'complete' && (result.perSlice.length === 0
      || !sameOrder(result.perSlice.map(entry => entry.slice), spec.timeSlices)
      || result.perSlice.some(entry => entry.coveredPopulation > total)
      || Math.min(...result.perSlice.map(entry => entry.coveredPopulation)) !== row.coveredPopulation)) return false
  }
  const ids = measured.sort((a, b) => b.score - a.score).map(row => row.optionId)
  return sameOrder(ranking, ids) && sameOrder(ranking, sensitivity.rankingBefore)
    && sameOrder([...ranking].sort(), [...sensitivity.rankingAfter].sort())
    && sensitivity.rankingStable === sameOrder(ranking, sensitivity.rankingAfter)
}

function measuredSummary(option: Evaluated, baseline?: Evaluated): JsonValue {
  const { evidence } = option
  const identity = { id: option.optionId, feasible: true, cost: option.cost }
  if (evidence.denominator.totalPopulation === 0) return { ...identity, outcome: 'empty' }
  if (evidence.outcome !== 'complete') {
    const gaps = [...new Set(evidence.diagnostics.map(item => item.code))]
    return { ...identity, outcome: evidence.outcome, gaps }
  }
  const worst = evidence.perSlice.find(entry => entry.coveredPopulation === option.coveredPopulation)
  return {
    ...identity,
    outcome: evidence.outcome,
    covered_population: option.coveredPopulation,
    coverage_ratio: option.coverageRatio,
    community_equity_share: option.communityEquityShare,
    worst_slice: worst!.slice,
    score: option.score,
    ...(baseline?.evidence.outcome === 'complete'
      ? { net_covered_population: option.coveredPopulation - baseline.coveredPopulation }
      : {}),
  }
}

/**
 * Read a bounded comparison from durable results. Incomplete coverage
 * withholds a ranking. A malformed comparison supplies no option numbers.
 * @param record - Stored run, including its submitted spec.
 * @returns Comparison fields for a finished comparison, or nothing for an ordinary run.
 */
export function runComparisonSummary(record: AccessibilityRunRecord): JsonValue | undefined {
  if (record.status !== 'succeeded' && record.status !== 'partial') return undefined
  if (!record.spec.candidates?.length) return undefined
  const parsed = storedResult.safeParse(record.result)
  if (!parsed.success || !consistent(record, parsed.data)) {
    return { status: 'unavailable', reason: 'inconsistent-comparison' }
  }
  const { baseline, candidates, ranking, sensitivity, weights } = parsed.data.comparison
  const rows = candidates.map(option => {
    if (option.feasible) return measuredSummary(option, baseline)
    return { id: option.optionId, feasible: false, cost: option.cost, reason: option.infeasibleReason }
  })
  const measures = { weights, baseline: measuredSummary(baseline), candidates: rows }
  if (baseline.evidence.denominator.totalPopulation === 0) return { status: 'empty', ...measures }
  if (record.status === 'partial' || [baseline, ...candidates].some(row => row.feasible && row.evidence.outcome !== 'complete')) {
    return { status: 'partial', ...measures }
  }
  return {
    status: 'complete', ...measures, ranking,
    ranking_after_swap: sensitivity.rankingAfter,
    rank_stable: sensitivity.rankingStable,
  }
}
