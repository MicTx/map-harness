/** Runtime credential resolution: keys stored after activation reach the next run submission. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'
import { ensureMapTestSessionData } from '../../tests/support/sessions.mjs'
import * as accessibilityPlugin from '../src/plugin.ts'
import { CONTROLLED_NETWORK_ID, TIANDITU_NETWORK_ID, TIANDITU_SDK_NETWORK_ID, ACCESSIBILITY_METHOD_VERSION } from '../src/index.ts'

const EXTENT = { bbox: [116.3, 39.9, 116.31, 39.91] }

function spec(networkRef) {
  return {
    goalRevision: 1,
    studyArea: EXTENT,
    retrievalExtent: EXTENT,
    analysisSupportExtent: EXTENT,
    observationWindow: { from: '2026-06-01T00:00:00Z', to: '2026-06-30T00:00:00Z' },
    impedance: { travelMode: 'drive', maxMinutes: 10 },
    timeSlices: ['midday'],
    populationRef: 'res-population@v1',
    populationField: 'population',
    facilityRefs: ['res-facility@v1'],
    networkRef,
    methodVersion: ACCESSIBILITY_METHOD_VERSION,
  }
}

async function mount(t, provider, transport) {
  const dir = mkdtempSync(join(tmpdir(), 'map-accessibility-credential-'))
  const stored = new Map()
  const ctx = new Context()
  await ensureMapTestSessionData(ctx)
  await ctx.plugin(SessionProjectionRegistry)
  const disposeCredentials = ctx.reflect.provide('credentials', {
    resolve: async (ref) => {
      const value = stored.get(ref)
      return value === undefined ? undefined : { value }
    },
  })
  t.after(async () => {
    disposeCredentials()
    await ctx.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => '<result><distance>1</distance><duration>60</duration><routelatlon>116.3,39.9;116.31,39.91</routelatlon></result>',
  })
  const sdkBridge = {
    open: async () => ({
      evaluate: async () => ({ ok: true, seconds: 60, kilometres: 1, polyline: [[116.3, 39.9], [116.31, 39.91]] }),
      close: async () => {},
    }),
    close: async () => {},
  }
  await ctx.plugin(accessibilityPlugin, {
    root: join(dir, 'runs'),
    provider,
    tianditu: { spacingDeg: 0.02 },
    fetchImpl: transport ?? fetchImpl,
    sdkBridge,
  })
  return { service: ctx.get('spatialAccessibility'), stored }
}

for (const [provider, ref] of [
  [TIANDITU_NETWORK_ID, 'TIANDITU_API_KEY'],
  [TIANDITU_SDK_NETWORK_ID, 'TIANDITU_SDK_KEY'],
]) {
  test(`${provider} resolves a key stored after activation on the next submit`, async t => {
    let calls = 0
    const { service, stored } = await mount(t, provider)
    const submit = () => service.submit({
      operationRef: `op-${++calls}`,
      spec: spec(''),
      data: { population: [], facilities: [] },
    })

    await assert.rejects(submit(), /resolved to no key/)
    stored.set(ref, provider === TIANDITU_SDK_NETWORK_ID ? 'sdk-key' : 'rest-key')
    const first = await submit()
    assert.equal(first.status, 'queued')
    assert.equal(service.get(first.runId).spec.networkRef.includes('rest-key'), false)
    assert.equal(service.get(first.runId).spec.networkRef.includes('sdk-key'), false)

    stored.set(ref, 'rotated-key')
    const second = await submit()
    assert.equal(second.status, 'queued')
    await service.quiesce()
    stored.delete(ref)
    await assert.rejects(submit(), /resolved to no key/)
  })
}

test('a stored comparison and the coverage headline use one baseline even on vendor quota loss', async t => {
  let reads = 0
  const { service, stored } = await mount(t, TIANDITU_NETWORK_ID, async () => {
    reads++
    return new Response('', { status: 429 })
  })
  stored.set('TIANDITU_API_KEY', 'fixture-key')
  const door = [116.305, 39.905]
  const first = await service.submit({
    operationRef: 'op-comparison',
    spec: {
      ...spec(''),
      weights: { coverage: 1, equity: 0, cost: 0 },
      candidates: [{ id: 'expanded', label: 'Expanded', cost: 1, addFacilities: [{ id: 'new', coordinates: door, entrance: door }] }],
    },
    data: {
      population: [{ id: 'u', coordinates: door, population: 7 }],
      facilities: [{ id: 'existing', coordinates: door, entrance: door }],
    },
  })
  await service.quiesce()
  const record = service.get(first.runId)
  assert.equal(record.status, 'partial')
  assert.equal(reads, 1)
  assert.deepEqual(record.result.comparison.baseline.evidence, record.result.evidence)
  const candidate = record.result.comparison.candidates[0]
  assert.equal(candidate.evidence.outcome, 'partial')
  assert.deepEqual(candidate.evidence.diagnostics.map(row => row.facilityId), ['existing', 'new'])
})

test('run cancellation reaches an in-flight vendor request before quiescence', { timeout: 30_000 }, async t => {
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const { service, stored } = await mount(t, TIANDITU_NETWORK_ID, async (_url, { signal }) => {
    started.resolve(signal)
    return gate.promise
  })
  stored.set('TIANDITU_API_KEY', 'fixture-key')
  const door = [116.305, 39.905]
  const run = await service.submit({
    operationRef: 'op-stop-vendor',
    spec: spec(''),
    data: {
      population: [{ id: 'u', coordinates: door, population: 7 }],
      facilities: [{ id: 'existing', coordinates: door, entrance: door }],
    },
  })
  try {
    const signal = await started.promise
    assert.equal(signal.aborted, false)
    service.cancel(run.runId)
    assert.equal(signal.aborted, true)
  } finally {
    gate.resolve(new Response('', { status: 429 }))
    await service.quiesce()
  }
  const record = service.get(run.runId)
  assert.equal(record.status, 'cancelled')
  assert.equal(record.result, null)
})

test('a missing candidate entrance makes the run partial without changing complete baseline evidence', async t => {
  const { service } = await mount(t, CONTROLLED_NETWORK_ID)
  const door = [116.305, 39.905]
  const submitted = await service.submit({
    operationRef: 'op-incomplete-option',
    spec: {
      ...spec(''),
      weights: { coverage: 1, equity: 0, cost: 0 },
      candidates: [{ id: 'extra', label: 'Extra', cost: 1, addFacilities: [{ id: 'other', coordinates: door }] }],
    },
    data: {
      population: [{ id: 'u', coordinates: door, population: 7 }],
      facilities: [{ id: 'existing', coordinates: door, entrance: door }],
    },
  })
  await service.quiesce()
  const record = service.get(submitted.runId)
  assert.equal(record.status, 'partial')
  assert.equal(record.result.evidence.outcome, 'complete')
  assert.deepEqual(record.result.comparison.baseline.evidence, record.result.evidence)
  assert.equal(record.result.comparison.candidates[0].evidence.outcome, 'partial')
})
