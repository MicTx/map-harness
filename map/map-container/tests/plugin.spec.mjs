/**
 * Host-plugin lifecycle fixtures for `@map-harness/map-container`: the
 * projection-derived `ctx.map` read face and the `mapContainer` session
 * projection mount and unmount with the plugin fiber, a reload starts from
 * fresh state (the HMR-safety contract every registry owes), and sibling
 * sessions stay isolated because the fold keys on the Session.
 */
import { createMapTestSession } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'
import { MemorySessionDataService } from '../../../packages/test-support/agent-loop-testkit/lib/index.js'
import { createToolResultMessage } from '../../../packages/llm/llm/lib/index.js'
import * as mapContainerPlugin from '../src/plugin.ts'

/** Mount the projection host the container plugin injects: the registry activates only behind a Session data provider. */
async function projectionContext() {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  return ctx
}

test('disabled Wayback does not resolve a cache path or start any catalog work at activation', async () => {
  const ctx = await projectionContext()
  const homePaths = []
  ctx.provide('dshHomePath', (...segments) => {
    homePaths.push(segments)
    throw new Error('disabled Wayback must not resolve its cache path')
  })
  try {
    await ctx.plugin(mapContainerPlugin, { sources: { presets: { 'esri-wayback': { enabled: false } } } })
    const sources = ctx.get('mapSourceService', false)
    await assert.rejects(sources.waybackCatalog(), { code: 'SOURCE_UNAVAILABLE' })
    assert.deepEqual(homePaths, [])
  } finally {
    await ctx.fiber.dispose()
  }
})

test('the plugin provides the ctx.map read face and registers the mapContainer projection', async () => {
  const ctx = await projectionContext()
  const fiber = await ctx.plugin(mapContainerPlugin)
  try {
    assert.equal(typeof ctx.map.stateOf, 'function', 'ctx.map must be provided')
    assert.equal(typeof ctx.map.pendingCallOf, 'function')

    const session = await createMapTestSession(ctx, SessionId('plugin-mount'))
    const projected = ctx.sessionProjections.stateOf(session, 'mapContainer')
    assert.ok(projected !== undefined, 'the mapContainer projection unit must be registered')
    assert.equal(projected.mode, 'map')
    assert.deepEqual(ctx.map.stateOf(session), projected, 'the read face returns the authoritative projection state')

    // The fold commits through accepted session events only: one paired
    // tool/call + successful tool/result with durable meta drives it.
    const callId = 'plugin-spec-call'
    const call = session.append('tool/call', { turn: 1, step: 1, callId, name: 'map_set_mode', arguments: JSON.stringify({ mode: 'scene' }) })
    session.append('tool/result', {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'scene' }], isError: false }),
      meta: {
        schemaVersion: 1, kind: 'map-change', sourceCallSeq: call.seq, targetRevision: 0,
        change: { op: 'set-mode', mode: 'scene' },
      },
    }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    assert.equal(ctx.map.stateOf(session).mode, 'scene', 'the projection folds the committed map mutation')
    assert.equal(ctx.map.stateOf(session).revision, 1)
    assert.deepEqual(
      ctx.map.pendingCallOf(session, callId),
      undefined,
      'a settled call leaves no pending entry',
    )
  } finally {
    await fiber.dispose()
    await ctx.fiber.dispose()
  }
})

test('a credentials/reference-updated event rebuilds the source activation in place', async () => {
  const ctx = await projectionContext()
  const stored = new Map()
  const disposeCredentials = ctx.reflect.provide('credentials', {
    resolve: async (ref) => {
      const value = stored.get(ref)
      return value === undefined ? undefined : { value }
    },
  })
  const config = {
    sources: { credentials: { tianditu: { type: 'query', parameter: 'tk', env: 'TIANDITU_API_KEY' } } },
  }
  const fiber = await ctx.plugin(mapContainerPlugin, config)
  try {
    const initial = ctx.get('mapSourceService', false)
    assert.ok(initial !== undefined, 'the source service must be published before a key is stored')
    const before = initial.catalog.list().sources.find(source => source.id === 'tianditu-img-w')
    assert.equal(before.availability.kind, 'unavailable')
    stored.set('TIANDITU_API_KEY', 'seam-key')
    const refreshed = Promise.withResolvers()
    const off = ctx.on('internal/service', (name, value) => {
      if (name === 'mapSourceService' && value !== undefined && value !== initial) {
        off()
        refreshed.resolve(value)
      }
    })
    ctx.emit('credentials/reference-updated', 'TIANDITU_API_KEY')
    const next = await refreshed.promise
    assert.ok(next !== undefined, 'the referenced credential must publish a rebuilt service')
    const after = next.catalog.list().sources.find(source => source.id === 'tianditu-img-w')
    assert.equal(after.availability.kind, 'configured')
    assert.equal(JSON.stringify(next.catalog.list()).includes('seam-key'), false)
  } finally {
    await fiber.dispose()
    disposeCredentials()
    await ctx.fiber.dispose()
  }
})

test('the read face resolves the accepted tool/call pairing for commit meta', async () => {
  const ctx = await projectionContext()
  const fiber = await ctx.plugin(mapContainerPlugin)
  try {
    const session = await createMapTestSession(ctx, SessionId('plugin-pending'))
    const call = session.append('tool/call', { turn: 1, step: 1, callId: 'pair-1', name: 'map_set_view', arguments: JSON.stringify({ center: [1, 2] }) })
    assert.deepEqual(ctx.map.pendingCallOf(session, 'pair-1'), { callId: 'pair-1', callSeq: call.seq, name: 'map_set_view' })
    assert.equal(ctx.map.pendingCallOf(session, 'missing'), undefined)
  } finally {
    await fiber.dispose()
    await ctx.fiber.dispose()
  }
})

test('unmount removes the service, and a reload mounts a fresh read face', async () => {
  const ctx = await projectionContext()
  const fiber = await ctx.plugin(mapContainerPlugin)
  const session = await createMapTestSession(ctx, SessionId('reload-session'))
  await fiber.dispose()
  assert.equal(ctx.get('map'), undefined, 'ctx.map must leave with the plugin fiber')

  const reloaded = await ctx.plugin(mapContainerPlugin)
  assert.equal(ctx.map.stateOf(session).mode, 'map', 'a reload starts from the initial state, not the disposed fold')
  await reloaded.dispose()
  await ctx.fiber.dispose()
})

test('sibling sessions fold independently through the same unit', async () => {
  const ctx = await projectionContext()
  const fiber = await ctx.plugin(mapContainerPlugin)
  try {
    const a = await createMapTestSession(ctx, SessionId('session-a'))
    const b = await createMapTestSession(ctx, SessionId('session-b'))
    for (const session of [a, b]) {
      const call = session.append('tool/call', { turn: 1, step: 1, callId: `mode-${session.id}`, name: 'map_set_mode', arguments: JSON.stringify({ mode: 'scene' }) })
      session.append('tool/result', {
        turn: 1, step: 1,
        message: createToolResultMessage({ callId: `mode-${session.id}`, content: [{ type: 'text', text: 'scene' }], isError: false }),
        meta: {
          schemaVersion: 1, kind: 'map-change', sourceCallSeq: call.seq, targetRevision: 0,
          change: { op: 'set-mode', mode: 'scene' },
        },
      }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    }
    assert.equal(ctx.map.stateOf(a).mode, 'scene')
    assert.equal(ctx.map.stateOf(b).mode, 'scene')
    assert.equal(ctx.map.stateOf(a).lastCallId, 'mode-session-a')
    assert.equal(ctx.map.stateOf(b).lastCallId, 'mode-session-b')
  } finally {
    await fiber.dispose()
    await ctx.fiber.dispose()
  }
})

test('fiber disposal awaits all HTTP route disposers before withdrawing services or disposing source/observation registries', async () => {
  const ctx = await projectionContext()
  const observationBarrier = Promise.withResolvers()
  const routeDisposers = []
  let observationDisposeEntered = false
  const disposeConn = ctx.reflect.provide('connection', {
    fetch: {
      register(route) {
        const record = { path: route.path, disposed: false }
        routeDisposers.push(record)
        return async () => {
          if (route.path === '/api/map/observation') {
            observationDisposeEntered = true
            await observationBarrier.promise
          }
          record.disposed = true
        }
      },
    },
  })
  const fiber = await ctx.plugin(mapContainerPlugin)
  try {
    const obsService = ctx.get('mapObservation', false)
    const sourceService = ctx.get('mapSourceService', false)
    let obsSettled = false
    const obsWait = obsService.waitFor({
      sessionId: 's-c2-001',
      callId: 'c-1',
      requestSeq: 1,
      revision: 0,
      expiresAtMs: Date.now() + 60_000,
      signal: new AbortController().signal,
      readCurrent: () => ({ request: { callId: 'c-1', requestSeq: 1, revision: 0 }, revision: 0, sources: [], captureAllowed: true }),
    }).then(outcome => {
      obsSettled = true
      return outcome
    })
    let disposeDone = false
    const disposing = fiber.dispose().then(() => { disposeDone = true })
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    assert.equal(observationDisposeEntered, true)
    assert.equal(disposeDone, false, 'fiber.dispose() must wait for blocked async route disposers')
    assert.equal(obsSettled, false, 'observation service must not dispose before route disposers settle')
    assert.equal(ctx.get('mapSourceService', false), sourceService, 'mapSourceService must stay provided until routes settle')
    observationBarrier.resolve()
    await disposing
    assert.equal((await obsWait).status, 'cancelled')
    assert.equal(ctx.get('mapSourceService', false), undefined)
    assert.equal(routeDisposers.every(entry => entry.disposed), true)
    await assert.rejects(sourceService.waybackCatalog(), { code: 'SOURCE_CANCELLED' })
  } finally {
    observationBarrier.resolve()
    disposeConn()
    await ctx.fiber.dispose()
  }
})

test('overlapping credential refreshes keep the newest activation and fiber.dispose mid-refresh leaks no routes', async () => {
  const ctx = await projectionContext()
  let registrations = 0
  const activeRoutes = new Set()
  const disposeConn = ctx.reflect.provide('connection', {
    fetch: {
      register(route) {
        registrations += 1
        activeRoutes.add(route.path)
        return async () => { activeRoutes.delete(route.path) }
      },
    },
  })
  let resolveCount = 0
  const firstEntered = Promise.withResolvers()
  const firstGate = Promise.withResolvers()
  const secondEntered = Promise.withResolvers()
  const secondGate = Promise.withResolvers()
  const thirdEntered = Promise.withResolvers()
  const thirdGate = Promise.withResolvers()
  const disposeCreds = ctx.reflect.provide('credentials', {
    resolve: async () => {
      resolveCount += 1
      const index = resolveCount
      if (index === 1) return undefined
      if (index === 2) {
        firstEntered.resolve()
        await firstGate.promise
        return { value: 'old-key' }
      }
      if (index === 3) {
        secondEntered.resolve()
        await secondGate.promise
        return { value: 'new-key' }
      }
      thirdEntered.resolve()
      await thirdGate.promise
      return { value: 'late-key' }
    },
  })
  const config = {
    sources: { credentials: { tianditu: { type: 'query', parameter: 'tk', env: 'TIANDITU_API_KEY' } } },
  }
  const fiber = await ctx.plugin(mapContainerPlugin, config)
  try {
    const initial = ctx.get('mapSourceService', false)
    const published = []
    const firstPublished = Promise.withResolvers()
    ctx.on('internal/service', (name, value) => {
      if (name === 'mapSourceService' && value !== undefined && value !== initial) {
        published.push(value)
        firstPublished.resolve(value)
      }
    })
    ctx.emit('credentials/reference-updated', 'TIANDITU_API_KEY')
    await firstEntered.promise
    ctx.emit('credentials/reference-updated', 'TIANDITU_API_KEY')
    await secondEntered.promise
    secondGate.resolve()
    const winner = await firstPublished.promise
    assert.notEqual(winner, initial)
    assert.equal(published.length, 1)
    firstGate.resolve()
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    assert.equal(ctx.get('mapSourceService', false), winner, 'stale slower refresh must not overwrite newer service')
    assert.equal(published.length, 1)

    // Mid-refresh disposal must wait for the in-flight refresh and register zero new routes.
    const registrationsBeforeDispose = registrations
    ctx.emit('credentials/reference-updated', 'TIANDITU_API_KEY')
    await thirdEntered.promise
    let disposeDone = false
    const disposing = fiber.dispose().then(() => { disposeDone = true })
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    assert.equal(disposeDone, false)
    thirdGate.resolve()
    await disposing
    assert.equal(registrations, registrationsBeforeDispose, 'mid-refresh teardown must not register new routes')
    assert.equal(activeRoutes.size, 0, 'all routes must be torn down after disposal')
  } finally {
    firstGate.resolve()
    secondGate.resolve()
    thirdGate.resolve()
    disposeCreds()
    disposeConn()
    await ctx.fiber.dispose()
  }
})

test('connection replacement during refreshSourcesForCredential prevRouteDispose leaks zero routes on either connection', async () => {
  const ctx = await projectionContext()
  const c1Routes = new Set()
  const c2Routes = new Set()
  const catalogDisposeEntered = Promise.withResolvers()
  const disposeBarrier = Promise.withResolvers()
  let armCatalogBarrier = false
  const c1 = {
    fetch: {
      register(route) {
        c1Routes.add(route.path)
        return async () => {
          if (armCatalogBarrier && route.path === '/api/map/sources/catalog') {
            armCatalogBarrier = false
            catalogDisposeEntered.resolve()
            await disposeBarrier.promise
          }
          c1Routes.delete(route.path)
        }
      },
    },
  }
  const c2 = {
    fetch: {
      register(route) {
        c2Routes.add(route.path)
        return async () => {
          c2Routes.delete(route.path)
        }
      },
    },
  }
  const disposeConn = ctx.reflect.provide('connection', c1)
  const disposeCtrl = ctx.reflect.provide('sessionController', { projections: async () => null })
  let resolveCalls = 0
  const disposeCreds = ctx.reflect.provide('credentials', {
    resolve: async () => {
      resolveCalls += 1
      return resolveCalls === 1 ? undefined : { value: 'seam-key' }
    },
  })
  const config = {
    sources: { credentials: { tianditu: { type: 'query', parameter: 'tk', env: 'TIANDITU_API_KEY' } } },
  }
  const fiber = await ctx.plugin(mapContainerPlugin, config)
  try {
    const initial = ctx.get('mapSourceService', false)
    assert.equal(c1Routes.has('/api/map/sources/catalog'), true)
    armCatalogBarrier = true
    const servicePublished = Promise.withResolvers()
    const offService = ctx.on('internal/service', (name, value) => {
      if (name === 'mapSourceService' && value !== undefined && value !== initial) {
        offService()
        servicePublished.resolve(value)
      }
    })
    ctx.emit('credentials/reference-updated', 'TIANDITU_API_KEY')
    await catalogDisposeEntered.promise
    ctx.reflect.set('connection', c2)
    ctx.reflect.notify(['connection'])
    disposeBarrier.resolve()
    const nextService = await servicePublished.promise
    assert.notEqual(nextService, initial)
    await fiber.dispose()
    assert.equal(c1Routes.size, 0, 'all routes on c1 must be disposed')
    assert.equal(c2Routes.size, 0, 'all routes on c2 must be disposed without leaking source routes')
  } finally {
    disposeBarrier.resolve()
    disposeCreds()
    disposeCtrl()
    disposeConn()
    await ctx.fiber.dispose()
  }
})

test('superseded refresh whose successor throws in buildSourceServices retains active source routes', async () => {
  const ctx = await projectionContext()
  const c1Routes = new Set()
  const catalogDisposeEntered = Promise.withResolvers()
  const disposeBarrier = Promise.withResolvers()
  let restoredResolve
  let armCatalogBarrier = false
  let watchRestore = false
  const c1 = {
    fetch: {
      register(route) {
        c1Routes.add(route.path)
        if (watchRestore && route.path === '/api/map/sources/catalog') {
          watchRestore = false
          restoredResolve?.()
        }
        return async () => {
          if (armCatalogBarrier && route.path === '/api/map/sources/catalog') {
            armCatalogBarrier = false
            catalogDisposeEntered.resolve()
            await disposeBarrier.promise
          }
          c1Routes.delete(route.path)
        }
      },
    },
  }
  const disposeConn = ctx.reflect.provide('connection', c1)
  const disposeCtrl = ctx.reflect.provide('sessionController', { projections: async () => null })
  let resolveCalls = 0
  const secondResolveEntered = Promise.withResolvers()
  const disposeCreds = ctx.reflect.provide('credentials', {
    resolve: async () => {
      resolveCalls += 1
      if (resolveCalls === 1) return undefined
      if (resolveCalls === 2) return { value: 'key-1' }
      secondResolveEntered.resolve()
      throw new Error('transient credential store failure')
    },
  })
  const config = {
    sources: { credentials: { tianditu: { type: 'query', parameter: 'tk', env: 'TIANDITU_API_KEY' } } },
  }
  const fiber = await ctx.plugin(mapContainerPlugin, config)
  try {
    armCatalogBarrier = true
    ctx.emit('credentials/reference-updated', 'TIANDITU_API_KEY')
    await catalogDisposeEntered.promise
    ctx.emit('credentials/reference-updated', 'TIANDITU_API_KEY')
    await secondResolveEntered.promise
    const restored = Promise.withResolvers()
    restoredResolve = restored.resolve
    watchRestore = true
    disposeBarrier.resolve()
    await restored.promise
    for (const path of ['/api/map/sources/catalog', '/api/map/sources/render', '/api/map/sources/resource', '/api/map/wayback', '/api/map/wayback/admit']) {
      assert.equal(c1Routes.has(path), true, `retained source service must keep ${path} registered`)
    }
    await fiber.dispose()
    assert.equal(c1Routes.size, 0)
  } finally {
    disposeBarrier.resolve()
    disposeCreds()
    disposeCtrl()
    disposeConn()
    await ctx.fiber.dispose()
  }
})

test('fiber.dispose awaits in-flight async disposers from prior connection swaps before settling', async () => {
  const ctx = await projectionContext()
  const c1Routes = new Set()
  const c2Routes = new Set()
  const obsDisposeEntered = Promise.withResolvers()
  const obsBarrier = Promise.withResolvers()
  const c1 = {
    fetch: {
      register(route) {
        c1Routes.add(route.path)
        return async () => {
          if (route.path === '/api/map/observation') {
            obsDisposeEntered.resolve()
            await obsBarrier.promise
          }
          c1Routes.delete(route.path)
        }
      },
    },
  }
  const c2 = {
    fetch: {
      register(route) {
        c2Routes.add(route.path)
        return async () => {
          c2Routes.delete(route.path)
        }
      },
    },
  }
  const disposeConn = ctx.reflect.provide('connection', c1)
  const fiber = await ctx.plugin(mapContainerPlugin)
  try {
    ctx.reflect.set('connection', c2)
    ctx.reflect.notify(['connection'])
    await obsDisposeEntered.promise
    let disposeDone = false
    const disposing = fiber.dispose().then(() => { disposeDone = true })
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    assert.equal(disposeDone, false, 'fiber.dispose() must await async disposers started by earlier connection swaps')
    obsBarrier.resolve()
    await disposing
    assert.equal(c1Routes.size, 0)
    assert.equal(c2Routes.size, 0)
  } finally {
    obsBarrier.resolve()
    disposeConn()
    await ctx.fiber.dispose()
  }
})
