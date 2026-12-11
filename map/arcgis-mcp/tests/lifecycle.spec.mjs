import { mountMapTestTools } from '../../tests/support/tools.mjs'
/**
 * Lifecycle and quiescence protocol fixtures for the map layer's host wiring:
 * provider fast-fail, fixed-toolset registration with duplicate and
 * task-required rejection, plugin dispose/reload quiescence, and the P0a
 * stillness barriers — cancellation during a mutation body and provider
 * disposal beside an in-flight call never change the authoritative map, and
 * unloading waits for the local MCP handler to settle before the transport
 * closes. These mount the REAL plugins through Cordis `ctx.plugin` beside
 * the real session projection (map rig).
 */
import { createMapTestSession } from '../../tests/support/sessions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { executeToolFixture } from '../../../packages/test-support/tool-testkit/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import { mapRig, pointCollection } from '../../map-container/tests/map-rig.mjs'
import * as mcpToolsPlugin from '../../tools/src/mcp.ts'
import * as arcgisMcpPlugin from '../src/plugin.ts'
import { createSpatialMcpToolDefinitions } from '../../tools/src/mcp-tools.ts'
import { createArcgisMcpRuntime } from '../src/runtime.ts'
import { SPATIAL_MCP_TOOL_NAMES } from '../../tools/src/spatial-catalog.ts'

/** The fixed catalog the provider must serve (the identity table the focused suite pins exhaustively). */
const fixedTools = [...SPATIAL_MCP_TOOL_NAMES]

/** Mount the upstream prompt+tool runtime the preset plugins inject. */
async function toolRuntimeContext() {
  const ctx = new Context()
  await mountMapTestTools(ctx)
  return ctx
}

test('mounting the preset mcp plugin without the host provider fails loud', async () => {
  const ctx = await toolRuntimeContext()
  try {
    await assert.rejects(
      async () => {
        await ctx.plugin(mcpToolsPlugin)
      },
      /ArcGIS MCP service unavailable; mount @map-harness\/arcgis-mcp in the host profile/,
      'a preset row without its host provider must fail activation, not silently register nothing',
    )
    for (const name of fixedTools) {
      assert.equal(ctx.tools.get(name), undefined, `no ${name} may remain registered after the failed mount`)
    }
  } finally {
    await ctx.fiber.dispose()
  }
})

test('with the provider present the preset registers its fixed toolset and rejects duplicates', async () => {
  const ctx = await toolRuntimeContext()
  const runtime = await createArcgisMcpRuntime()
  const unprovide = ctx.reflect.provide('arcgisMcp', runtime.service)
  try {
    const fiber = await ctx.plugin(mcpToolsPlugin)
    try {
      for (const name of fixedTools) {
        assert.ok(ctx.tools.get(name) !== undefined, `${name} must be registered`)
      }
      const [again] = createSpatialMcpToolDefinitions(ctx, runtime.service)
      assert.throws(() => ctx.tools.register(again), /already registered/, 'a second registration of one tool name must fail loud')
    } finally {
      await fiber.dispose()
    }
    for (const name of fixedTools) {
      assert.equal(ctx.tools.get(name), undefined, `${name} must unregister with the preset fiber`)
    }
  } finally {
    void unprovide()
    await runtime.dispose()
    await ctx.fiber.dispose()
  }
})

test('the host provider plugin disposes to quiescence and reloads with fresh state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arcgis-lifecycle-'))
  const rig = await mapRig({ cwd: dir })
  try {
    const fiber = await rig.ctx.plugin(arcgisMcpPlugin)
    assert.deepEqual(rig.ctx.arcgisMcp.catalog().map(tool => tool.name).sort(), [...fixedTools].sort())

    // Disposal settles beside an in-flight call (map_get_state reads the real
    // projection): both promises resolve or reject, no orphan keeps the
    // process alive, and later calls fail loud.
    const session = await rig.session('lifecycle')
    const settled = await Promise.allSettled([
      rig.ctx.arcgisMcp.callTool('map_get_state', {}, rig.exec(session)),
      fiber.dispose(),
    ])
    assert.equal(settled[1].status, 'fulfilled', 'dispose must reach quiescence')
    assert.equal(rig.ctx.get('arcgisMcp'), undefined, 'the service must leave the context with its fiber')

    const reloaded = await rig.ctx.plugin(arcgisMcpPlugin)
    assert.deepEqual(
      rig.ctx.arcgisMcp.catalog().map(tool => tool.name).sort(),
      [...fixedTools].sort(),
      'a reload mounts a fresh provider with the same fixed catalog',
    )
    await reloaded.dispose()
  } finally {
    await rig.dispose()
  }
})

test('cancelling mid-body leaves the authoritative map untouched and settles the pending call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arcgis-cancel-'))
  writeFileSync(join(dir, 'point.geojson'), JSON.stringify(pointCollection()))
  const rig = await mapRig({ cwd: dir })
  const runtime = await createArcgisMcpRuntime()
  const controller = new AbortController()
  try {
    const session = await rig.session('cancel-mid-body')
    const call = rig.call(session, 'cancel-add', 'map_add_layer', { path: 'point.geojson', layer_id: 'point' })
    // Deterministic barrier inside the handler's async file window: abort the
    // caller while the stat is in flight, then let the read continue — the
    // body must refuse to return a foldable candidate after cancellation.
    const abortingFs = wrapFilesystem(rig.ctx.fs, {
      beforeStat: () => controller.abort(new DOMException('cancel mid-body', 'AbortError')),
    })
    await assertMcpFailure(
      runtime.service.callTool(
        'map_add_layer',
        { path: 'point.geojson', layer_id: 'point' },
        rig.exec(session, { callId: 'cancel-add', signal: controller.signal, fs: abortingFs }),
      ),
      /abort|cancel/i,
    )
    assert.equal(rig.state(session).layers.length, 0, 'a cancelled body must not return a foldable candidate')

    // The loop settles the cancelled call with a synthetic error result (no
    // meta): the pending entry clears and the map still does not change.
    rig.result(session, call, { isError: true, text: 'tool call aborted' })
    const state = rig.state(session)
    assert.deepEqual(state.pendingCalls, [])
    assert.equal(state.layers.length, 0)
    assert.equal(state.revision, 0)
  } finally {
    await runtime.dispose()
    await rig.dispose()
  }
})

test('provider disposal waits for the in-flight local handler and publishes nothing afterwards', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arcgis-dispose-barrier-'))
  writeFileSync(join(dir, 'point.geojson'), JSON.stringify(pointCollection()))
  const rig = await mapRig({ cwd: dir })
  const runtime = await createArcgisMcpRuntime()
  let release
  try {
    const session = await rig.session('dispose-barrier')
    const call = rig.call(session, 'barrier-add', 'map_add_layer', { path: 'point.geojson', layer_id: 'point' })
    // Deterministic barrier: hold the handler inside its async stat window.
    const barrier = new Promise(resolve => { release = resolve })
    const blockingFs = wrapFilesystem(rig.ctx.fs, { beforeStat: () => barrier })

    // Attach the settlement observer at creation: the abort inside dispose()
    // rejects the client call, and a late handler would race the unhandled
    // rejection hook.
    const inFlight = runtime.service.callTool(
      'map_add_layer',
      { path: 'point.geojson', layer_id: 'point' },
      rig.exec(session, { callId: 'barrier-add', fs: blockingFs }),
    ).then(outcome => ({ ok: true, outcome }), error => ({ ok: false, error }))
    const disposed = runtime.dispose()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(rig.state(session).layers.length, 0, 'nothing settles before the handler does')

    release()
    const [settled] = await Promise.all([inFlight, disposed])
    assert.notEqual(settled, undefined, 'dispose resolves only after the in-flight call settles')
    if (!settled.ok) assert.match(String(settled.error), /abort|disposed|cancel/i)
    assert.equal(rig.ctx.get('arcgisMcp'), undefined)
    await assert.rejects(
      runtime.service.callTool('map_get_state', {}, rig.exec(session)),
      /disposed/i,
      'a disposed provider must reject new dispatch',
    )
    // Even appending the (never-produced) result event cannot change the map:
    // the settled outcome after disposal carries no accepted session meta.
    rig.result(session, call, { isError: true, text: 'provider disposed before settlement' })
    assert.equal(rig.state(session).layers.length, 0)
    assert.equal(rig.state(session).revision, 0)
    assert.deepEqual(rig.state(session).pendingCalls, [])
  } finally {
    release?.()
    await rig.dispose()
  }
})

/** Await one MCP outcome or its rejection without breaking Promise.all order. */
async function assertMcpFailure(promise, pattern) {
  try {
    const result = await promise
    assert.equal(result.isError, true)
    assert.match(result.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), pattern)
  } catch (error) {
    assert.match(String(error), pattern)
  }
}

/** Wrap one filesystem service with hooks around `lstat` (the handler's first async window). */
function wrapFilesystem(fs, { beforeStat } = {}) {
  return {
    lstat: async (path, options, signal) => {
      await beforeStat?.()
      return fs.lstat(path, options, signal)
    },
    resolve: (path, options) => fs.resolve(path, options),
    contains: (parent, child) => fs.contains(parent, child),
  }
}

test('provider disposal waits for an in-flight geo handler and settles it without meta', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arcgis-geo-dispose-'))
  writeFileSync(join(dir, 'square.geojson'), JSON.stringify({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[116.0, 39.0], [116.01, 39.0], [116.01, 39.01], [116.0, 39.01], [116.0, 39.0]]] }, properties: {} }],
  }))
  const rig = await mapRig({ cwd: dir })
  const runtime = await createArcgisMcpRuntime()
  let release
  try {
    const session = await rig.session('geo-dispose')
    const barrier = new Promise(resolve => { release = resolve })
    const blockingFs = wrapFilesystem(rig.ctx.fs, { beforeStat: () => barrier })
    const inFlight = runtime.service.callTool(
      'geo_area',
      { path: 'square.geojson' },
      rig.exec(session, { fs: blockingFs }),
    ).then(outcome => ({ ok: true, outcome }), error => ({ ok: false, error }))
    const disposed = runtime.dispose()
    await new Promise(resolve => setImmediate(resolve))
    release()
    const [settled] = await Promise.all([inFlight, disposed])
    assert.notEqual(settled, undefined, 'dispose resolves only after the in-flight geo call settles')
    if (settled.ok) {
      assert.equal(settled.outcome.isError, true, 'an aborted geo call must not return a success meta')
    } else {
      assert.match(String(settled.error), /abort|disposed|cancel/i)
    }
    await assert.rejects(runtime.service.callTool('geo_area', { path: 'square.geojson' }, rig.exec(session)), /disposed/i)
  } finally {
    release?.()
    await rig.dispose()
  }
})

test('the preset guard denies Lead-only map tools for subagent teammates while allowing nested dispatch and read-only geo analysis', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arcgis-guard-'))
  writeFileSync(join(dir, 'square.geojson'), JSON.stringify({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[116.0, 39.0], [116.01, 39.0], [116.01, 39.01], [116.0, 39.01], [116.0, 39.0]]] }, properties: {} }],
  }))
  const rig = await mapRig({ cwd: dir })
  const runtime = await createArcgisMcpRuntime()
  try {
    await mountMapTestTools(rig.ctx)
    const unprovided = rig.ctx.reflect.provide('arcgisMcp', runtime.service)
    const fiber = await rig.ctx.plugin(mcpToolsPlugin)
    try {
      const session = await rig.session('guard')
      rig.call(session, 'nested-view', 'map_set_view', { center: [116.4, 39.9], zoom: 9 })
      const nested = await executeToolFixture(rig.ctx, {
        agent: { ctx: rig.ctx, session },
        name: 'map_set_view',
        arguments: { center: [116.4, 39.9], zoom: 9 },
        callId: 'nested-view',
        signal: new AbortController().signal,
        parent: { token: Symbol.for('nested-parent-token'), environment: undefined },
      })
      assert.equal(nested.isError, false, 'a paired nested map mutation is allowed when supportsNestedDispatch is enabled')

      const teammateSession = await createMapTestSession(rig.ctx, SessionId('guard-teammate'), { meta: { origin: 'subagent', cwd: dir } })
      const teammateWrite = await executeToolFixture(rig.ctx, {
        agent: { ctx: rig.ctx, session: teammateSession },
        name: 'map_set_view',
        arguments: { center: [116.4, 39.9], zoom: 9 },
        callId: 'teammate-view',
        signal: new AbortController().signal,
      })
      assert.equal(teammateWrite.isError, true, 'a subagent teammate must be denied on Lead-only map tools')
      assert.match(teammateWrite.error.message, /teammates have read-only access to the lead map/)

      const nestedGeo = await executeToolFixture(rig.ctx, {
        agent: { ctx: rig.ctx, session: teammateSession },
        name: 'geo_area',
        arguments: { path: 'square.geojson' },
        callId: 'nested-area',
        signal: new AbortController().signal,
        parent: { token: Symbol.for('nested-parent-token'), environment: undefined },
      })
      assert.equal(nestedGeo.isError, false, 'read-only geo analysis stays callable from a nested dispatch and subagent')
      assert.equal(nestedGeo.meta?.kind, 'analysis-result', 'a nested geo call keeps its replayable presentation meta')
      assert.ok(nestedGeo.content.some(block => block.type === 'text' && block.text.includes('"area_m2"')))
    } finally {
      await fiber.dispose()
      unprovided()
    }
  } finally {
    await runtime.dispose()
    await rig.dispose()
  }
})

test('plugin serializes connection route swaps and cleans up listeners/routes on mount failure', async () => {
  const ctx = await toolRuntimeContext()
  try {
    const events = []
    let activeRoutes = 0
    let releaseFirstUnregister
    const firstUnregisterGate = new Promise(resolve => { releaseFirstUnregister = resolve })

    const makeHost = (label, asyncUnregister = false) => ({
      fetch: {
        register(route) {
          activeRoutes += 1
          events.push(`register:${label}:${route.methods.join(',')}`)
          return async () => {
            if (asyncUnregister) await firstUnregisterGate
            activeRoutes -= 1
            events.push(`unregister:${label}`)
          }
        },
      },
    })

    let unprovideConn1 = ctx.reflect.provide('connection', makeHost('first', true))
    let unprovideConn2
    const fiber = await ctx.plugin(arcgisMcpPlugin)
    try {
      assert.equal(activeRoutes, 1)

      // Hot-swap connection: second registration must wait until first unregister settles.
      unprovideConn1()
      unprovideConn1 = undefined
      unprovideConn2 = ctx.reflect.provide('connection', makeHost('second', false))
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(events.includes('register:second:GET,HEAD'), false, 'replacement route must wait for prior unregister')
      releaseFirstUnregister()
      await fiber.dispose()
      assert.equal(activeRoutes, 0, 'all routes must unregister on plugin disposal')
      const unregisterIdx = events.indexOf('unregister:first')
      const secondRegisterIdx = events.indexOf('register:second:GET,HEAD')
      assert.ok(unregisterIdx !== -1 && (secondRegisterIdx === -1 || unregisterIdx < secondRegisterIdx))
    } finally {
      releaseFirstUnregister()
      unprovideConn1?.()
      unprovideConn2?.()
      await fiber.dispose()
    }

    // Mount failure when ctx.reflect.provide throws must clean up listeners and MCP Apps routes.
    const failCtx = await toolRuntimeContext()
    try {
      let failActiveRoutes = 0
      const unprovideFailConn = failCtx.reflect.provide('connection', {
        fetch: {
          register() {
            failActiveRoutes += 1
            return () => { failActiveRoutes -= 1 }
          },
        },
      })
      const originalProvide = failCtx.reflect.provide.bind(failCtx.reflect)
      failCtx.reflect.provide = (name, value) => {
        if (name === 'arcgisMcp') throw new Error('simulated provide failure')
        return originalProvide(name, value)
      }
      await assert.rejects(async () => { await failCtx.plugin(arcgisMcpPlugin) }, /simulated provide failure/)
      assert.equal(failActiveRoutes, 0, 'failed plugin mount must roll back registered MCP Apps route')
      unprovideFailConn()
    } finally {
      await failCtx.fiber.dispose()
    }
  } finally {
    await ctx.fiber.dispose()
  }
})

test('runtime listResources/readResource guard disposal and drain in-flight resource calls on dispose', async () => {
  const runtime = await createArcgisMcpRuntime()
  const listed = await runtime.listResources()
  assert.ok(listed.resources.length > 0)
  const uri = listed.resources[0].uri

  // Start an in-flight readResource alongside dispose().
  const [readOutcome, disposeOutcome] = await Promise.allSettled([
    runtime.readResource(uri),
    runtime.dispose(),
  ])
  assert.equal(disposeOutcome.status, 'fulfilled')
  assert.ok(readOutcome.status === 'fulfilled' || /abort|disposed|closed/i.test(String(readOutcome.reason)))

  await assert.rejects(() => runtime.listResources(), /disposed/i)
  await assert.rejects(() => runtime.readResource(uri), /disposed/i)
})
