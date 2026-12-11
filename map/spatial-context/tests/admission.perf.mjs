/** Keyless, process-isolated diagnostics for the built pre-step listener. */
import { createMapTestSession } from '../../tests/support/sessions.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import { createUserMessage } from '../../../packages/llm/llm/lib/index.js'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'

const BUILT = fileURLToPath(new URL('../lib/', import.meta.url))
const SCENARIOS = ['steady', 'append', 'dense', 'budget', 'restore', 'compact']
const SIZE = 100_000
const DENSE_INTERVAL = 10

function userMessage(text) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function pluginMessage(text, plugin = 'perf-fixture') {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin } })
}

async function fixture(directory, scenario, size = SIZE) {
  const host = await import(pathToFileURL(join(directory, 'index.js')).href)
  const agent = await import(pathToFileURL(join(directory, 'agent.js')).href)
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(host)
  await ctx.plugin(agent, scenario === 'budget' ? { budget: { maxContextBytes: 1_000 } } : {})

  const session = await createMapTestSession(ctx, SessionId('synthetic'))
  session.append('user/message', userMessage('比较合成样区内社区的覆盖范围'), { surfaceOp: 'append' })
  const messages = [pluginMessage('继续当前目标')]
  const decision = { kind: 'enter', messages }
  const next = () => Promise.resolve(decision)
  const payload = { agent: { session }, messages, step: 1, signal: new AbortController().signal }
  const [listener] = ctx.events.dispatch('waterfall', ['agent/pre-step'])
  assert.ok(listener)
  const prior = scenario === 'budget'
    ? host.composeBudgetNotice(1, 1_000).text
    : (await listener(payload, next)).messages[1].content[0].text
  const stop = prior.split('\n').find(line => line.startsWith('停止建议:'))
  session.append('user/message', pluginMessage(prior, host.SPATIAL_CONTEXT_PLUGIN_NAME), { surfaceOp: 'append' })
  for (let index = 2; index < size; index++) {
    const message = scenario === 'dense' && index % DENSE_INTERVAL === 0
      ? pluginMessage(`spatial-context/snapshot v1 kind=increment goal=1 digest=${index.toString(16).padStart(16, '0')}\n${stop}`, host.SPATIAL_CONTEXT_PLUGIN_NAME)
      : pluginMessage(`合成上下文 ${index}`)
    session.append('user/message', message, { surfaceOp: 'append' })
  }

  const live = scenario === 'restore' ? await restore(ctx, session) : session
  payload.agent.session = live
  return { ctx, session: live, listener, payload, next, prior }
}

async function restore(ctx, session) {
  const checkpoint = structuredClone(ctx.sessionProjections.checkpoint(session))
  const events = session.snapshotEvents()
  const id = SessionId('restored')
  const restored = await createMapTestSession(ctx, id, {
    seed: events, meta: { ...session.header, id }, inheritedEventCount: session.inheritedEventCount,
  })
  const floor = ctx.sessionProjections.restoreFloor(checkpoint)
  ctx.sessionProjections.hydrate(restored, checkpoint, events.slice(floor), floor)
  return restored
}

function beforeSample(rig, scenario) {
  const { session } = rig
  if (scenario === 'append') {
    session.append('user/message', pluginMessage('新追加的普通上下文'), { surfaceOp: 'append' })
  }
  if (scenario === 'compact') {
    const nodes = session.surface.nodes
    session.append('user/message', pluginMessage('压缩摘要'), {
      surfaceOp: { op: 'replace', startSeq: nodes[0], endSeq: nodes[1] },
      sourceEventSeqs: nodes.slice(0, 2),
    })
  }
  void session.surface.nodes.length
  rig.ctx.spatialContext.frameOf(session)
}

function checkDecision(result, scenario) {
  assert.equal(result.kind, 'enter')
  assert.equal(result.messages.length, scenario === 'compact' ? 2 : 1, result.messages[1]?.content[0]?.text)
  if (scenario === 'compact') assert.match(result.messages[1].content[0].text, /kind=baseline goal=1/u)
}

async function counted(rig, scenario) {
  const { session, listener, payload, next } = rig
  const surface = session.surface
  let scanned = 0
  let parsed = 0
  const observed = new Proxy(surface, {
    get(target, property) {
      if (property !== 'nodes') return Reflect.get(target, property, target)
      return new Proxy(target.nodes, {
        get(nodes, position) {
          if (typeof position === 'string' && /^\d+$/u.test(position)) scanned++
          return Reflect.get(nodes, position)
        },
      })
    },
  })
  Object.defineProperty(session, 'surface', { value: observed, configurable: true })
  const exec = RegExp.prototype.exec
  RegExp.prototype.exec = function (text) {
    if (this.source.startsWith('^spatial-context\\/snapshot v1 kind=')) parsed++
    return Reflect.apply(exec, this, [text])
  }
  try {
    checkDecision(await listener(payload, next), scenario)
  } finally {
    RegExp.prototype.exec = exec
    delete session.surface
  }
  return { scanned, parsed }
}

function memory() {
  globalThis.gc()
  const { heapUsed, rss } = process.memoryUsage()
  return { heapUsed, rss }
}

async function worker(directory, scenario, mode) {
  const rig = await fixture(directory, scenario)
  const { ctx, listener, payload, next } = rig
  try {
    const warm = scenario !== 'restore'
    if (warm && scenario === 'compact') assert.equal((await listener(payload, next)).messages.length, 1)
    if (warm && scenario !== 'compact') {
      for (let index = 0; index < 12; index++) checkDecision(await listener(payload, next), scenario)
    }
    const before = memory()
    const samples = []
    let counts
    const iterations = warm && scenario !== 'compact' && mode === 'time' ? 25 : 1
    for (let index = 0; index < iterations; index++) {
      beforeSample(rig, scenario)
      if (mode === 'count') {
        counts = await counted(rig, scenario)
      } else {
        const start = performance.now()
        const result = await listener(payload, next)
        samples.push(performance.now() - start)
        checkDecision(result, scenario)
      }
    }
    const after = memory()
    return { samples, counts, before, after, peakRssKiB: process.resourceUsage().maxRSS }
  } finally {
    await ctx.fiber.dispose()
  }
}

function percentile(samples, fraction) {
  return samples.toSorted((left, right) => left - right)[Math.ceil(samples.length * fraction) - 1]
}

function sample(directory, scenario, mode) {
  const cwd = mkdtempSync(join(tmpdir(), 'spatial-admission-'))
  try {
    const result = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--worker', directory, scenario, mode], {
      cwd, encoding: 'utf8', timeout: 60_000,
    })
    if (result.error !== undefined) throw result.error
    if (result.status !== 0) throw new Error(result.stderr || `Benchmark worker exited with ${result.signal}`)
    return JSON.parse(result.stdout)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

export async function assertIncrementalAdmission(directory = BUILT) {
  const rig = await fixture(directory, 'steady', 10_000)
  try {
    checkDecision(await rig.listener(rig.payload, rig.next), 'steady')
    assert.deepEqual(await counted(rig, 'steady'), { scanned: 0, parsed: 0 }, 'unchanged history must not be revisited')

    beforeSample(rig, 'append')
    assert.deepEqual(await counted(rig, 'append'), { scanned: 1, parsed: 0 })
    rig.session.append('user/message', pluginMessage(rig.prior, '@map-harness/spatial-context'), { surfaceOp: 'append' })
    assert.deepEqual(await counted(rig, 'append'), { scanned: 1, parsed: 1 })
    assert.deepEqual(await counted(rig, 'steady'), { scanned: 0, parsed: 0 })
  } finally {
    await rig.ctx.fiber.dispose()
  }
}

if (import.meta.main && process.argv[2] === '--gate') {
  await assertIncrementalAdmission(process.argv[3] === undefined ? BUILT : resolve(process.argv[3]))
} else if (import.meta.main && process.argv[2] === '--worker') {
  const [directory, scenario, mode] = process.argv.slice(3)
  console.log(JSON.stringify(await worker(directory, scenario, mode)))
} else if (import.meta.main) {
  const directory = process.argv[2] === undefined ? BUILT : resolve(process.argv[2])
  const selected = process.argv[3] === undefined ? SCENARIOS : [process.argv[3]]
  for (const scenario of selected) {
    assert.ok(SCENARIOS.includes(scenario))
    const runs = scenario === 'restore' || scenario === 'compact' ? 9 : 3
    const raw = Array.from({ length: runs }, () => sample(directory, scenario, 'time'))
    const samples = raw.flatMap(run => run.samples)
    console.log(JSON.stringify({
      scenario, node: process.version, platform: process.platform, arch: process.arch, visibleNodes: SIZE,
      p50Ms: percentile(samples, 0.50), p95Ms: percentile(samples, 0.95),
      counts: sample(directory, scenario, 'count').counts, raw,
    }))
  }
}
