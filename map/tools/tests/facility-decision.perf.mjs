/**
 * Built CPU diagnostics for facility decisions. Run from the checkout being
 * measured. Each case owns a fresh process, inputs and controlled network.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const workloads = {
  small: () => allocation('greedy', 12, 3),
  greedy: () => allocation('greedy', 512, 16),
  global: () => allocation('global', 256, 8),
  comparison,
  capacity: () => allocation('greedy', 5000, 64, true),
  exhaustive: () => allocation('global', 5000, 12, true),
}

function allocation(mode, count, siteCount, dense = false) {
  const columns = dense ? 75 : 32
  const gap = dense ? 0.001 : 0.003
  const siteColumns = dense ? 8 : 4
  const rows = Array.from({ length: count }, (_, i) => ({
    id: 'id' + i, coordinates: [116 + (i % columns) * gap, 39 + Math.floor(i / columns) * gap],
    demand: 1 + i % 13, group: 'g' + (i % (dense ? 13 : 7)),
  }))
  const sites = Array.from({ length: siteCount }, (_, i) => ({
    id: 's' + i,
    lon: dense ? 116 + (i % siteColumns) * 0.01 : 116.005 + (i % siteColumns) * 0.025,
    lat: (dense ? 39 : 39.005) + Math.floor(i / siteColumns) * 0.01,
    cost: dense ? 0 : 1 + i % 5, capacity: dense ? 500 : 240,
  }))
  const spec = {
    goalRevision: 1, resourceRef: 'res-demand@v1', demandField: 'demand', groupField: 'group',
    sites, mode, coverageRadiusMeters: dense ? 4000 : 2300, methodVersion: decision.DECISION_METHOD_VERSION,
    ...(dense ? { weights: { coverage: 0.95, equity: 0.05, cost: 0 } } : {}),
  }
  assert.deepEqual(decision.validateLocationAllocateSpec(spec), [])
  const tables = []
  return async () => {
    const evidence = await decision.allocateLocations(rows, spec, async (label, bytes) => {
      tables.push(bytes)
      return { ref: 'art-' + label + '@v1' }
    })
    return { evidence, tables, counts: { rows: count, sites: siteCount, subsets: evidence.enumeration.evaluatedSubsets } }
  }
}

function comparison() {
  const bbox = [116, 39, 116.2, 39.2]
  const network = accessibility.createControlledNetworkProvider({ bbox, spacingDeg: 0.005 })
  const counts = { serviceAreas: 0, snaps: 0 }
  const provider = {
    ...network,
    serviceArea(...args) {
      counts.serviceAreas++
      return network.serviceArea(...args)
    },
    snapPoint(...args) {
      counts.snaps++
      return network.snapPoint(...args)
    },
  }
  const site = i => {
    const coordinates = [116.05 + i * 0.01, 39.1]
    return { id: 'f' + i, coordinates, entrance: coordinates, capacity: 5000 }
  }
  const spec = {
    goalRevision: 1, studyArea: { bbox }, analysisSupportExtent: { bbox }, retrievalExtent: { bbox },
    observationWindow: { from: '2026-05-01T00:00:00Z', to: '2026-05-02T00:00:00Z' },
    impedance: { travelMode: 'walk', maxMinutes: 25 }, timeSlices: ['midday', 'morning-peak'],
    populationRef: 'res-pop@v1', populationField: 'population', facilityRefs: ['res-fac@v1'],
    methodVersion: accessibility.ACCESSIBILITY_METHOD_VERSION, networkRef: network.networkRef,
    candidates: [4, 5, 6, 7].map(i => ({ id: 'opt' + i, label: 'L' + i, cost: 1, addFacilities: [site(i)] })),
    weights: { coverage: 1, equity: 0, cost: 0 },
  }
  assert.deepEqual(accessibility.validateAccessibilitySpec(spec), [])
  const population = Array.from({ length: 1000 }, (_, i) => ({
    id: 'u' + i, coordinates: [116.03 + (i % 32) * 0.004, 39.03 + Math.floor(i / 32) * 0.004], population: 20,
  }))
  const tables = []
  const input = {
    spec, provider, population, facilities: [0, 1, 2, 3].map(site),
    async publishArtifact(label, bytes) {
      tables.push(bytes)
      return { ref: 'art-' + label + '@v1' }
    },
  }
  return async () => {
    const result = await accessibility.evaluateComparison({ throwIfCancelled() {} }, input)
    const projection = accessibility.projectComparison(result, spec.goalRevision)
    return { evidence: { result, projection }, tables, counts }
  }
}

async function measure(name) {
  const run = workloads[name]()
  global.gc()
  const before = process.memoryUsage().heapUsed
  const cpu = process.cpuUsage()
  const start = performance.now()
  const result = await run()
  const ms = performance.now() - start
  const used = process.cpuUsage(cpu)
  global.gc()
  const retainedBytes = process.memoryUsage().heapUsed - before
  assert.equal(result.tables.length, name === 'comparison' ? 5 : 1)
  const hash = createHash('sha256').update(JSON.stringify(result.evidence))
  for (const bytes of result.tables) hash.update(bytes)
  return { ms, cpuMs: (used.user + used.system) / 1000, retainedBytes, digest: hash.digest('hex'), counts: result.counts }
}

function median(samples) {
  return [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]
}

function sample(workload, cwd) {
  const child = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--case', workload], {
    cwd, encoding: 'utf8', timeout: 120_000,
  })
  if (child.error) throw child.error
  assert.equal(child.status, 0, child.stderr)
  return JSON.parse(child.stdout)
}

const { values: { case: name, reference, stress } } = parseArgs({
  options: { case: { type: 'string' }, reference: { type: 'string' }, stress: { type: 'boolean' } },
})
if (reference !== undefined) {
  assert.ok(reference.trim(), 'provide a built reference checkout')
  assert.notEqual(realpathSync(reference), realpathSync('.'), 'use a different reference checkout')
}
const built = folder => import(pathToFileURL(resolve('map', folder, 'lib/index.js')).href)
const decision = name ? await built('spatial-decision') : undefined
const accessibility = name ? await built('spatial-accessibility') : undefined
if (name) {
  assert.ok(Object.hasOwn(workloads, name))
  const { digest, counts } = await measure(name)
  const warmups = 3
  const samples = []
  for (let iteration = 1; iteration < warmups + 9; iteration++) {
    const entry = await measure(name)
    assert.equal(entry.digest, digest)
    assert.deepEqual(entry.counts, counts)
    if (iteration >= warmups) samples.push(entry)
  }
  const ms = samples.map(sample => +sample.ms.toFixed(3))
  const cpuMs = samples.map(sample => sample.cpuMs)
  const retainedBytes = samples.map(sample => sample.retainedBytes)
  console.log(JSON.stringify({ name, counts, digest, ms, medianMs: median(ms), cpuMs, retainedBytes, peakRssKiB: process.resourceUsage().maxRSS }))
} else {
  for (const workload of Object.keys(workloads)) {
    const stressOnly = workload === 'capacity' || workload === 'exhaustive'
    if (stressOnly && !stress) continue
    const baseline = reference && !stressOnly ? sample(workload, resolve(reference)) : undefined
    const current = sample(workload, process.cwd())
    if (baseline) assert.equal(current.digest, baseline.digest, workload + ' evidence or artifact bytes changed')
    if (workload === 'comparison') assert.deepEqual(current.counts, { serviceAreas: 16, snaps: 1000 })
    if (workload === 'exhaustive') assert.equal(current.counts.subsets, 4096)
    console.log(JSON.stringify({ workload, baseline, current }))
  }
}
