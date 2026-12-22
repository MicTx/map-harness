import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import * as lbsKeyringPlugin from '../src/index.ts'
import { implicitPool, normalizeDocument, poolOf, slotRef } from '../src/contract.ts'
import { createLbsKeyring } from '../src/service.ts'

/** Scripted Host faces: settings document, credential values and a fixed clock. */
function bench(options = {}) {
  const stored = { ...(options.stored ?? {}) }
  const writes = []
  const resolved = []
  const described = []
  let document = { vendors: { ...(options.vendors ?? {}) } }
  const service = createLbsKeyring({
    cooldownScale: options.cooldownScale ?? 1,
    clock: { now: () => options.now ?? 1000, random: () => options.random ?? 0 },
    settings: {
      read: () => document,
      async write(vendors) {
        if (options.beforeWrite !== undefined) await options.beforeWrite()
        writes.push(vendors)
        document = { vendors: { ...document.vendors, ...vendors } }
      },
    },
    credentials: {
      async describe(refs) {
        described.push([...refs])
        const entries = refs.map(ref => [ref, { configured: options.describedRefs?.has(ref) ?? (stored[ref] !== undefined) }])
        return Object.fromEntries(entries)
      },
      async resolve(ref) {
        resolved.push(ref)
        if (options.beforeResolve !== undefined) await options.beforeResolve(ref)
        return stored[ref]
      },
    },
  })
  return { service, writes, resolved, described, state: () => document, stored }
}

/** A two-slot Tianditu pool with both keys configured. */
function twoKeys(mode = 'priority') {
  return {
    tianditu: {
      mode, cursor: 0,
      slots: [
        { id: 't0', ref: slotRef('tianditu', 0), label: '主', enabled: true },
        { id: 't1', ref: slotRef('tianditu', 1), label: '备', enabled: true },
      ],
      health: {},
    },
  }
}

test('catalog activation can read a key during a settings write without consuming another slot', { timeout: 2000 }, async () => {
  const b = bench({
    vendors: twoKeys('round-robin'),
    stored: { TIANDITU_API_KEY: 'first', TIANDITU_API_KEY_2: 'second' },
    beforeWrite: async () => {
      assert.equal((await b.service.select('tianditu', 'catalog')).slot.id, 't0')
    },
  })
  assert.equal((await b.service.select('tianditu', 'catalog')).slot.id, 't0')
  assert.equal(b.writes.length, 0)
  assert.equal((await b.service.select('tianditu')).slot.id, 't0')
  assert.equal(b.writes.length, 1)
  assert.equal((await b.service.select('tianditu', 'catalog')).slot.id, 't1')
  assert.equal(b.writes.length, 1)
})

test('priority selects the first configured key and resolves its value', async () => {
  const b = bench({
    vendors: twoKeys('priority'),
    stored: { TIANDITU_API_KEY: 'primary-secret', TIANDITU_API_KEY_2: 'backup-secret' },
  })
  const selection = await b.service.select('tianditu')
  assert.equal(selection.slot.ref, 'TIANDITU_API_KEY')
  assert.equal(selection.value, 'primary-secret')
  assert.equal(selection.vendorId, 'tianditu')
  assert.deepEqual(b.described[0], ['TIANDITU_API_KEY', 'TIANDITU_API_KEY_2'])
  assert.deepEqual(b.resolved, ['TIANDITU_API_KEY'])
})

test('round-robin selections alternate and persist the cursor to the settings document', async () => {
  const b = bench({
    vendors: twoKeys('round-robin'),
    stored: { TIANDITU_API_KEY: 'k1', TIANDITU_API_KEY_2: 'k2' },
  })
  assert.equal((await b.service.select('tianditu')).slot.ref, 'TIANDITU_API_KEY')
  assert.equal((await b.service.select('tianditu')).slot.ref, 'TIANDITU_API_KEY_2')
  assert.equal((await b.service.select('tianditu')).slot.ref, 'TIANDITU_API_KEY')
  assert.equal(b.writes.length, 3)
  assert.equal(b.writes[0].tianditu.cursor, 1)
  assert.equal(b.writes[1].tianditu.cursor, 0)
})

test('unconfigured and disabled slots are skipped; an empty pool yields no selection', async () => {
  const vendors = twoKeys('priority')
  vendors.tianditu.slots[0].enabled = false
  const b = bench({ vendors, stored: { TIANDITU_API_KEY: 'k1', TIANDITU_API_KEY_2: 'k2' } })
  assert.equal((await b.service.select('tianditu')).slot.ref, 'TIANDITU_API_KEY_2')
  const empty = bench({ stored: {} })
  assert.equal(await empty.service.select('amap'), undefined)
  assert.deepEqual(empty.writes, [])
})

test('a legacy single-key deployment uses the implicit base reference', async () => {
  const b = bench({ stored: { TIANDITU_API_KEY: 'legacy-secret' } })
  const selection = await b.service.select('tianditu')
  assert.equal(selection.slot.ref, 'TIANDITU_API_KEY')
  assert.equal(selection.value, 'legacy-secret')
  assert.equal(poolOf(normalizeDocument(null), 'tianditu').slots.length, 1)
})

test('a described key that vanished before resolve falls back to remaining slots or writes nothing', async () => {
  const failover = bench({
    vendors: twoKeys('priority'),
    describedRefs: new Set(['TIANDITU_API_KEY', 'TIANDITU_API_KEY_2']),
    stored: { TIANDITU_API_KEY_2: 'backup-secret' },
  })
  const selection = await failover.service.select('tianditu')
  assert.equal(selection?.slot.ref, 'TIANDITU_API_KEY_2')
  assert.equal(selection?.value, 'backup-secret')
  assert.deepEqual(failover.resolved, ['TIANDITU_API_KEY', 'TIANDITU_API_KEY_2'])
  assert.equal(failover.writes.length, 1)

  const stale = bench({
    vendors: twoKeys('priority'),
    describedRefs: new Set(['TIANDITU_API_KEY']),
    stored: {},
  })
  assert.equal(await stale.service.select('tianditu'), undefined)
  assert.deepEqual(stale.resolved, ['TIANDITU_API_KEY'])
  assert.deepEqual(stale.writes, [])
})

test('select records useCount and lastUsedAt without forging lastOutcome and paired report avoids double counting', async () => {
  const b = bench({ vendors: twoKeys(), stored: { TIANDITU_API_KEY: 'super-secret', TIANDITU_API_KEY_2: 'k2' }, now: 4321 })
  const selection = await b.service.select('tianditu')
  assert.ok(selection)
  const afterSelect = b.writes[0].tianditu.health.t0
  assert.equal(afterSelect.useCount, 1)
  assert.equal(afterSelect.lastUsedAt, 4321)
  assert.equal(afterSelect.lastOutcome, undefined)
  assert.equal(JSON.stringify(b.state()).includes('super-secret'), false)
  assert.equal(JSON.stringify(b.writes).includes('super-secret'), false)

  await b.service.report({ vendorId: 'tianditu', slotId: selection.slot.id, outcome: 'success' })
  assert.equal(b.writes[1].tianditu.health.t0.useCount, 1)
  assert.equal(b.writes[1].tianditu.health.t0.lastOutcome, 'success')

  // Standalone report without prior select still increments useCount.
  await b.service.report({ vendorId: 'tianditu', slotId: 't1', outcome: 'unavailable' })
  assert.equal(b.writes[2].tianditu.health.t1.useCount, 1)
})

test('report applies a classified cooldown that later selections skip and supports live cooldownScale', async () => {
  let scale = 2
  const b = bench({
    vendors: twoKeys('priority'),
    stored: { TIANDITU_API_KEY: 'k1', TIANDITU_API_KEY_2: 'k2' },
    now: 1000,
    cooldownScale: () => scale,
  })
  await b.service.report({ vendorId: 'tianditu', slotId: 't0', outcome: 'rate-limited' })
  assert.equal(b.writes[0].tianditu.health.t0.cooldownUntil, 121_000)
  assert.equal((await b.service.select('tianditu')).slot.ref, 'TIANDITU_API_KEY_2')
  assert.equal(JSON.stringify(b.writes).includes('rate-limited'), true)

  scale = 0.5
  await b.service.report({ vendorId: 'tianditu', slotId: 't1', outcome: 'rate-limited' })
  assert.equal(b.writes[2].tianditu.health.t1.cooldownUntil, 31_000)
})

test('report on a success clears the cooldown', async () => {
  const pool = twoKeys('priority').tianditu
  const b = bench({
    vendors: { tianditu: { ...pool, health: { t0: { lastOutcome: 'rate-limited', cooldownUntil: 9999, useCount: 2, lastUsedAt: 1 } } } },
    stored: { TIANDITU_API_KEY: 'k1', TIANDITU_API_KEY_2: 'k2' },
    now: 2000,
  })
  await b.service.report({ vendorId: 'tianditu', slotId: 't0', outcome: 'success' })
  assert.equal(b.writes[0].tianditu.health.t0.cooldownUntil, undefined)
})

test('concurrent select and report serialize per vendor without losing either mutation', async () => {
  const b = bench({
    vendors: twoKeys('round-robin'),
    stored: { TIANDITU_API_KEY: 'k1', TIANDITU_API_KEY_2: 'k2' },
    beforeResolve: async () => { await new Promise(resolve => setTimeout(resolve, 10)) },
    beforeWrite: async () => { await new Promise(resolve => setTimeout(resolve, 5)) },
  })
  const [s1, s2] = await Promise.all([
    b.service.select('tianditu'),
    b.service.select('tianditu'),
  ])
  assert.equal(s1?.slot.ref, 'TIANDITU_API_KEY')
  assert.equal(s2?.slot.ref, 'TIANDITU_API_KEY_2')
  assert.equal(b.state().vendors.tianditu.cursor, 0)
  assert.equal(b.state().vendors.tianditu.health.t0.useCount, 1)
  assert.equal(b.state().vendors.tianditu.health.t1.useCount, 1)

  await Promise.all([
    b.service.report({ vendorId: 'tianditu', slotId: 't0', outcome: 'rate-limited' }),
    b.service.select('tianditu'),
  ])
  assert.equal(b.state().vendors.tianditu.health.t0.lastOutcome, 'rate-limited')
  assert.equal(b.state().vendors.tianditu.health.t1.useCount, 2)
})

test('document() validates at the durable boundary and rejects a malformed settings document', async () => {
  const b = bench()
  assert.equal(b.service.document().vendors.tianditu.slots.length, 1)
  const bad = createLbsKeyring({
    cooldownScale: 1,
    clock: { now: () => 0, random: () => 0 },
    settings: { read: () => ({ vendors: { tianditu: { mode: 'chaos' } } }), write: async () => {} },
    credentials: { describe: async () => ({}), resolve: async () => undefined },
  })
  assert.throws(() => bad.document(), /unknown LBS key mode/)
})

test('implicit pool returns a fresh non-aliased copy per call', () => {
  const first = implicitPool('baidu')
  assert.equal(first.slots[0].ref, 'BAIDU_API_KEY')
  first.slots[0].enabled = false
  const second = implicitPool('baidu')
  assert.notEqual(second, first)
  assert.equal(second.slots[0].enabled, true)
})

test('Cordis plugin mounts optionally without settings/credentials, tracks live config, and awaits disposal', async () => {
  assert.deepEqual(lbsKeyringPlugin.inject, [])
  const ctx = new Context()
  let currentVendors = twoKeys('priority')
  let currentScale = 3
  lbsKeyringPlugin.apply(ctx, {
    vendors: { get: () => currentVendors },
    cooldownScale: { get: () => currentScale },
  })
  const service = ctx.get('lbsKeyring')
  assert.ok(service !== undefined)
  assert.equal(await service.select('tianditu'), undefined)

  const stored = new Map([['TIANDITU_API_KEY', 'late-secret']])
  const mutations = []
  const disposeCreds = ctx.reflect.provide('credentials', {
    describe: async ref => ({ ref, configured: stored.has(ref), writable: true }),
    resolve: async ref => (stored.has(ref) ? { ref, value: stored.get(ref) } : undefined),
  })
  const disposeSettings = ctx.reflect.provide('settings', {
    mutate: async (ns, ops) => {
      mutations.push({ ns, ops })
      for (const op of ops) {
        if (op.op === 'set' && op.path[0] === 'vendors') currentVendors = { ...currentVendors, [op.path[1]]: op.value }
      }
    },
  })

  const selected = await service.select('tianditu')
  assert.equal(selected?.value, 'late-secret')
  assert.equal(mutations.length, 1)

  currentScale = 0.25
  await service.report({ vendorId: 'tianditu', slotId: 't0', outcome: 'unavailable' })
  assert.equal(currentVendors.tianditu.health.t0.cooldownUntil !== undefined, true)
  const coolWindow = currentVendors.tianditu.health.t0.cooldownUntil - currentVendors.tianditu.health.t0.lastUsedAt
  assert.equal(coolWindow, 2500)

  await ctx.fiber.dispose()
  assert.equal(ctx.get('lbsKeyring'), undefined)
  disposeCreds()
  disposeSettings()
})

test('select fails over cleanly when the chosen slot is deleted mid-flight without writing orphan health', async () => {
  let failover
  failover = bench({
    vendors: twoKeys('priority'),
    stored: { TIANDITU_API_KEY: 'primary-secret', TIANDITU_API_KEY_2: 'backup-secret' },
    beforeResolve: async (ref) => {
      if (ref === 'TIANDITU_API_KEY') {
        const current = failover.state().vendors.tianditu
        failover.state().vendors.tianditu = {
          ...current,
          slots: [current.slots[1]],
        }
      }
    },
  })
  const selection = await failover.service.select('tianditu')
  assert.equal(selection?.slot.id, 't1')
  assert.equal(selection?.slot.ref, 'TIANDITU_API_KEY_2')
  assert.equal(selection?.value, 'backup-secret')
  assert.deepEqual(failover.resolved, ['TIANDITU_API_KEY', 'TIANDITU_API_KEY_2'])
  assert.equal(failover.state().vendors.tianditu.health.t0, undefined)
  assert.equal(failover.state().vendors.tianditu.health.t1.useCount, 1)
})

test('select returns undefined without writes when the sole eligible slot is deleted or disabled mid-flight', async () => {
  const disabledVendors = twoKeys('priority')
  disabledVendors.tianditu.slots[1].enabled = false
  let disabledBench
  disabledBench = bench({
    vendors: disabledVendors,
    stored: { TIANDITU_API_KEY: 'primary-secret', TIANDITU_API_KEY_2: 'backup-secret' },
    beforeResolve: async (ref) => {
      if (ref === 'TIANDITU_API_KEY') {
        const current = disabledBench.state().vendors.tianditu
        disabledBench.state().vendors.tianditu = {
          ...current,
          slots: [
            { ...current.slots[0], enabled: false },
            current.slots[1],
          ],
        }
      }
    },
  })
  assert.equal(await disabledBench.service.select('tianditu'), undefined)
  assert.deepEqual(disabledBench.resolved, ['TIANDITU_API_KEY'])
  assert.deepEqual(disabledBench.writes, [])

  const deletedVendors = twoKeys('priority')
  deletedVendors.tianditu.slots[1].enabled = false
  let deletedBench
  deletedBench = bench({
    vendors: deletedVendors,
    stored: { TIANDITU_API_KEY: 'primary-secret', TIANDITU_API_KEY_2: 'backup-secret' },
    beforeResolve: async (ref) => {
      if (ref === 'TIANDITU_API_KEY') {
        const current = deletedBench.state().vendors.tianditu
        deletedBench.state().vendors.tianditu = {
          ...current,
          slots: [current.slots[1]],
        }
      }
    },
  })
  assert.equal(await deletedBench.service.select('tianditu'), undefined)
  assert.deepEqual(deletedBench.resolved, ['TIANDITU_API_KEY'])
  assert.deepEqual(deletedBench.writes, [])
})

test('round-robin recomputes nextCursor from latest.slots when an earlier slot is deleted mid-flight', async () => {
  const vendors = {
    tianditu: {
      mode: 'round-robin',
      cursor: 1,
      slots: [
        { id: 't0', ref: slotRef('tianditu', 0), label: '主', enabled: true },
        { id: 't1', ref: slotRef('tianditu', 1), label: '备1', enabled: true },
        { id: 't2', ref: slotRef('tianditu', 2), label: '备2', enabled: true },
      ],
      health: {},
    },
  }
  let b
  b = bench({
    vendors,
    stored: { TIANDITU_API_KEY: 'k1', TIANDITU_API_KEY_2: 'k2', TIANDITU_API_KEY_3: 'k3' },
    beforeResolve: async (ref) => {
      if (ref === 'TIANDITU_API_KEY_2') {
        const current = b.state().vendors.tianditu
        b.state().vendors.tianditu = {
          ...current,
          slots: current.slots.slice(1),
        }
      }
    },
  })
  const first = await b.service.select('tianditu')
  assert.equal(first?.slot.id, 't1')
  assert.equal(first?.nextCursor, 1)
  assert.equal(b.writes[0].tianditu.cursor, 1)

  const second = await b.service.select('tianditu')
  assert.equal(second?.slot.id, 't2')
})

test('late report on a deleted slotId makes no write and creates no orphan health entry', async () => {
  const b = bench({
    vendors: twoKeys('priority'),
    stored: { TIANDITU_API_KEY: 'k1', TIANDITU_API_KEY_2: 'k2' },
  })
  await b.service.report({ vendorId: 'tianditu', slotId: 'deleted-slot', outcome: 'rate-limited' })
  assert.deepEqual(b.writes, [])
  assert.equal(b.state().vendors.tianditu.health['deleted-slot'], undefined)
})
