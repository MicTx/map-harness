/**
 * Candidate comparison gates: baseline and candidates re-evaluated on the
 * identical input versions, cost/feasibility screening with named reasons,
 * weight-perturbation sensitivity (an unstable ranking is exposed, not
 * hidden), the late-arriving old run that cannot override a newer goal, and
 * the deterministic fixed-revision export.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  evaluateComparison,
  projectComparison,
  createControlledNetworkProvider,
} from '../src/index.ts'

const BBOX = [116.0, 39.5, 116.2, 39.7]
const SPACING = 0.01
const NO_CHECKS = { throwIfCancelled() {} }

/** Grid node coordinate on the fixture lattice. */
function node(col, row) {
  return [116.0 + col * SPACING, 39.5 + row * SPACING]
}

/**
 * Comparison input over the analytic fixture. Communities: A=center (100,
 * covered by the baseline facility), B=east (200, only an eastern candidate
 * reaches it), C/E=north (90+80, only a northern candidate reaches them).
 */
function compareInput(overrides = {}) {
  return {
    spec: {
      goalRevision: 4,
      studyArea: { bbox: [116.05, 39.55, 116.15, 39.65] },
      retrievalExtent: { bbox: BBOX },
      analysisSupportExtent: { bbox: BBOX },
      observationWindow: { from: '2026-06-01T00:00:00Z', to: '2026-06-30T00:00:00Z' },
      impedance: { travelMode: 'walk', maxMinutes: 15 },
      timeSlices: ['midday'],
      populationRef: 'res-pop@v3',
      populationField: 'population',
      facilityRefs: ['res-fac@v2'],
      methodVersion: 'p1-network-coverage@1',
      candidates: [
        { id: 'opt-east', label: 'eastern site', addFacilities: [{ id: 'fac-new-east', coordinates: node(12, 10), entrance: node(12, 10), capacity: 1000 }], cost: 0.2 },
        { id: 'opt-north', label: 'northern site', addFacilities: [{ id: 'fac-new-north', coordinates: node(10, 12), entrance: node(10, 12), capacity: 1000 }], cost: 0.1 },
      ],
      weights: { coverage: 1, equity: 0, cost: 0 },
      costBudget: 10,
    },
    population: [
      { id: 'u-center', coordinates: node(10, 10), population: 100, community: 'A' },
      { id: 'u-far-east', coordinates: node(12, 10), population: 200, community: 'B' },
      { id: 'u-north', coordinates: node(10, 12), population: 90, community: 'C' },
      { id: 'u-north2', coordinates: node(10, 13), population: 80, community: 'E' },
    ],
    facilities: [{ id: 'fac-base', coordinates: node(10, 10), entrance: node(10, 10), capacity: 1000 }],
    provider: createControlledNetworkProvider({ bbox: BBOX, spacingDeg: SPACING }),
    ...overrides,
  }
}

test('every option is recomputed on the identical input versions with exact numbers', async () => {
  const outcome = await evaluateComparison(NO_CHECKS, compareInput())
  assert.equal(outcome.kind, 'candidate-comparison')
  // The baseline covers only the center unit; each candidate extends the
  // walk shed to its own communities.
  assert.equal(outcome.baseline.coveredPopulation, 100)
  assert.equal(outcome.baseline.coveredPopulation + outcome.baseline.uncoveredPopulation, 470)
  const east = outcome.candidates.find(option => option.optionId === 'opt-east')
  const north = outcome.candidates.find(option => option.optionId === 'opt-north')
  assert.equal(east.coveredPopulation, 300, 'the eastern site adds the 200-person eastern unit')
  assert.equal(north.coveredPopulation, 270, 'the northern site adds the 90+80 northern units')
  assert.equal(outcome.inputVersions.populationRef, 'res-pop@v3')
  assert.match(outcome.inputVersions.networkRef, /^controlled-lattice-[0-9a-f]{16}@1$/)
  assert.equal(outcome.inputVersions.methodVersion, 'p1-network-coverage@1')
  assert.equal(outcome.baseline.cost, 0, 'the status-quo anchor carries no cost')
})

test('the ranking follows the submitted weights', async () => {
  const coverage = await evaluateComparison(NO_CHECKS, compareInput({
    spec: { ...compareInput().spec, weights: { coverage: 1, equity: 0, cost: 0 } },
  }))
  assert.deepEqual(coverage.ranking, ['opt-east', 'opt-north', 'baseline'])

  const costConscious = await evaluateComparison(NO_CHECKS, compareInput({
    spec: { ...compareInput().spec, weights: { coverage: 0.04, equity: 0, cost: 1 } },
  }))
  // 0.04×(300/470) − 0.2 < 0.04×(270/470) − 0.1 < 0.04×(100/470): the
  // status quo wins once cost weighs against the candidates.
  assert.deepEqual(costConscious.ranking, ['baseline', 'opt-north', 'opt-east'])
})

test('an over-budget or invalid candidate is listed infeasible with its reason, never computed', async () => {
  const outcome = await evaluateComparison(NO_CHECKS, compareInput({
    spec: {
      ...compareInput().spec,
      costBudget: 4,
      candidates: [
        { id: 'opt-expensive', label: 'over budget', addFacilities: [{ id: 'fac-x', coordinates: node(12, 10) }], cost: 5 },
        { id: 'opt-zero-cap', label: 'dead capacity', addFacilities: [{ id: 'fac-y', coordinates: node(11, 10), capacity: 0 }], cost: 1 },
        { id: 'opt-cheap', label: 'within budget', addFacilities: [{ id: 'fac-z', coordinates: node(10, 12), entrance: node(10, 12) }], cost: 2 },
      ],
    },
  }))
  const expensive = outcome.candidates.find(option => option.optionId === 'opt-expensive')
  const zeroCap = outcome.candidates.find(option => option.optionId === 'opt-zero-cap')
  const cheap = outcome.candidates.find(option => option.optionId === 'opt-cheap')
  assert.equal(expensive.feasible, false)
  assert.equal(expensive.infeasibleReason, 'cost-over-budget')
  assert.equal(zeroCap.feasible, false)
  assert.equal(zeroCap.infeasibleReason, 'non-positive-capacity')
  assert.equal(zeroCap.evidence, null, 'an infeasible candidate is never computed')
  assert.equal(cheap.feasible, true)
  assert.equal(cheap.coveredPopulation, 270)
  assert.ok(!outcome.ranking.includes('opt-expensive'))
  assert.ok(!outcome.ranking.includes('opt-zero-cap'))
})

test('the weight perturbation exposes an unstable ranking instead of hiding it', async () => {
  // Coverage-heavy weights favor the eastern site; swapping coverage and
  // equity flips the ranking because the northern site serves more
  // communities: the comparison must report the instability.
  const outcome = await evaluateComparison(NO_CHECKS, compareInput({
    spec: {
      ...compareInput().spec,
      weights: { coverage: 2, equity: 0, cost: 1 },
    },
  }))
  assert.deepEqual(outcome.sensitivity.rankingBefore, ['opt-east', 'opt-north', 'baseline'])
  assert.deepEqual(outcome.sensitivity.rankingAfter, ['opt-north', 'opt-east', 'baseline'])
  assert.equal(outcome.sensitivity.rankingStable, false)
  assert.deepEqual(outcome.sensitivity.perturbedWeights, { coverage: 0, equity: 2, cost: 1 })
  assert.deepEqual(outcome.sensitivity.rankingBefore, outcome.ranking, 'the reported ranking keeps the submitted weights')

  // Equal coverage/equity weights keep the swap an identity: the ranking
  // holds and the comparison reports it stable.
  const stable = await evaluateComparison(NO_CHECKS, compareInput({
    spec: { ...compareInput().spec, weights: { coverage: 1, equity: 1, cost: 1 } },
  }))
  assert.deepEqual(stable.ranking, ['opt-north', 'opt-east', 'baseline'])
  assert.equal(stable.sensitivity.rankingStable, true)
})

test('a late-arriving old run cannot override the current goal revision', async () => {
  const outcome = await evaluateComparison(NO_CHECKS, compareInput())
  assert.equal(outcome.goalRevision, 4)
  const current = projectComparison(outcome, 4)
  assert.equal(current.applied, true)
  assert.equal(current.refusal, undefined)

  // The user changed the goal (revision 5) while the old run was in flight.
  const stale = projectComparison(outcome, 5)
  assert.equal(stale.applied, false)
  assert.equal(stale.refusal, 'goal-revision-stale')
  assert.equal(stale.projection, undefined, 'a stale comparison produces no applicable projection')
})

test('the export is a fixed revision: identical inputs re-export identical records', async () => {
  const outcomeA = await evaluateComparison(NO_CHECKS, compareInput())
  const outcomeB = await evaluateComparison(NO_CHECKS, compareInput())
  assert.equal(outcomeA.comparisonDigest, outcomeB.comparisonDigest, 'the comparison digest is deterministic over the same inputs')

  const exportA = projectComparison(outcomeA, 4).projection
  const exportB = projectComparison(outcomeB, 4).projection
  assert.deepEqual(exportB, exportA, 're-export of the same outcome is identical')
  assert.match(exportA.contentRevision, /^[0-9a-f]{24}$/)

  // The projection carries map layers in ranking order and the fixed report.
  assert.deepEqual(exportA.mapLayers.map(layer => layer.optionId), exportA.ranking)
  assert.equal(exportA.report.baselineOptionId, 'baseline')
  assert.ok(exportA.report.limitations.some(line => line.includes('not a global facility-location optimum')))
  assert.equal(exportA.report.sensitivityStable, outcomeA.sensitivity.rankingStable)
  const baselineLayer = exportA.mapLayers.find(layer => layer.optionId === 'baseline')
  assert.equal(baselineLayer.coveredPopulation, 100)

  // A different input (weights) yields a different fixed revision.
  const other = await evaluateComparison(NO_CHECKS, compareInput({
    spec: { ...compareInput().spec, weights: { coverage: 0.9, equity: 0.1, cost: 0 } },
  }))
  assert.notEqual(other.comparisonDigest, outcomeA.comparisonDigest)
  assert.notEqual(projectComparison(other, 4).projection.contentRevision, exportA.contentRevision)
})

test('comparison publishes distinct artifact labels per option and preserves immutable option scores', async () => {
  const labels = []
  const outcome = await evaluateComparison(NO_CHECKS, compareInput({
    publishArtifact: async (label) => {
      labels.push(label)
      return { ref: `art-${label}@v1` }
    },
  }))
  assert.deepEqual(labels, ['coverage-baseline', 'coverage-opt-east', 'coverage-opt-north'])
  assert.equal(outcome.baseline.artifacts?.[0]?.label ?? outcome.baseline.evidence.artifacts[0].label, 'coverage-baseline')
  assert.equal(outcome.candidates[0].evidence.artifacts[0].label, 'coverage-opt-east')
  assert.equal(outcome.candidates[1].evidence.artifacts[0].label, 'coverage-opt-north')
})

test('the same trip is read once per time slice and each population unit snaps once per comparison', async () => {
  const input = compareInput()
  const provider = input.provider
  const reads = []
  let snaps = 0
  input.provider = {
    ...provider,
    snapPoint(point) {
      snaps++
      return provider.snapPoint(point)
    },
    serviceArea(point, minutes, options) {
      reads.push([point, minutes, options.slice, options.barriers])
      return provider.serviceArea(point, minutes, options)
    },
  }
  const station = i => ({ id: 's' + i, coordinates: node(6 + i, 10), entrance: node(6 + i, 10) })
  input.facilities = [0, 1, 2, 3].map(station)
  input.spec.timeSlices = ['morning-peak', 'midday']
  input.spec.barriers = [{ from: node(9, 8), to: node(9, 12), kind: 'delay', delayMinutes: 5 }]
  input.spec.candidates = [4, 5, 6, 7].map(i => ({ id: 'opt' + i, label: 'option ' + i, addFacilities: [station(i)], cost: 1 }))
  const first = await evaluateComparison(NO_CHECKS, input)
  assert.equal(reads.length, 16)
  assert.equal(snaps, input.population.length)
  assert.equal(new Set(reads.map(read => JSON.stringify(read))).size, 16)
  for (const [, minutes, , barriers] of reads) {
    assert.equal(minutes, 15)
    assert.deepEqual(barriers, input.spec.barriers)
  }
  const again = await evaluateComparison(NO_CHECKS, input)
  assert.deepEqual(again, first)
  assert.equal(reads.length, 32, 'a new operation must consult its own provider')
  assert.equal(snaps, input.population.length * 2)
})

test('equal entrances share network facts without sharing capacity or overriding the baseline by ID', async () => {
  const input = compareInput()
  const [east] = input.spec.candidates
  const [site] = east.addFacilities
  const provider = input.provider
  const origins = []
  input.provider = {
    ...provider,
    serviceArea(point, ...args) {
      origins.push(point)
      return provider.serviceArea(point, ...args)
    },
  }
  input.spec.candidates = [
    { ...east, id: 'small', addFacilities: [{ ...site, id: 'small-door', capacity: 100 }] },
    { ...east, id: 'large', addFacilities: [{ ...site, id: 'large-door', entrance: [...site.entrance] }] },
    { ...east, id: 'collision', addFacilities: [{ ...site, id: 'fac-base' }] },
    { ...east, id: 'over-budget', cost: 11, addFacilities: [{ ...site, entrance: node(9, 9) }] },
  ]
  const outcome = await evaluateComparison(NO_CHECKS, input)
  assert.equal(outcome.baseline.coveredPopulation, 100)
  assert.deepEqual(outcome.candidates.map(option => option.coveredPopulation), [100, 300, 0, 0])
  assert.equal(outcome.candidates[2].infeasibleReason, 'duplicate-facility-id')
  assert.equal(outcome.candidates[3].infeasibleReason, 'cost-over-budget')
  assert.deepEqual(origins, [node(10, 10), node(12, 10)])
})

test('a rate-limited shared entrance stays missing for every dependent option and a new run may recover', async () => {
  const input = compareInput({
    provider: createControlledNetworkProvider({
      bbox: BBOX, spacingDeg: SPACING, faults: [{ op: 'serviceArea', nth: 1, code: 'RATE_LIMITED' }],
    }),
  })
  const first = await evaluateComparison(NO_CHECKS, input)
  for (const option of [first.baseline, ...first.candidates]) {
    assert.equal(option.evidence.outcome, 'partial')
    assert.equal(option.evidence.diagnostics[0].facilityId, 'fac-base')
    assert.equal(option.evidence.diagnostics[0].code, 'provider-read-partial')
  }
  assert.deepEqual(first.candidates.map(row => row.coveredPopulation), [200, 170])
  const recovered = await evaluateComparison(NO_CHECKS, input)
  assert.equal(recovered.baseline.evidence.outcome, 'complete')
  assert.deepEqual(recovered.candidates.map(row => row.coveredPopulation), [300, 270])
})
