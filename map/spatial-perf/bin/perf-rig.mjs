/**
 * The benchmark rig: wires the REAL production planes into the spatial-perf
 * ports — the session store + projection registry + map-container plugin
 * (the same rig the mutation specs use), the transactional catalog store,
 * and the spatial-scale worker plane. Nothing here is a stand-in: folds run
 * through the registry, publishes run the SQLite transaction ladder, and the
 * cancel leg spawns a real paced child process.
 *
 * Source plane only: imports resolve sibling packages through relative
 * `src/` paths (the map test-lane convention), never built artifacts.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mapRig } from '../../map-container/tests/map-rig.mjs'
import { createAssistantMessage, createToolResultMessage } from '../../../packages/llm/llm/lib/index.js'
import { restoreCheckpoint } from '../../../packages/test-support/agent-loop-testkit/lib/index.js'
import * as JsonlSessionPersistence from '../../../packages/session/session-persistence-jsonl/lib/index.js'
import {
  admitCollection,
  openCatalogStore,
  publishArtifact,
  readResourceBytes,
  registerResource,
  resolveResource,
} from '../../spatial-catalog/src/index.ts'
import { jobChunksOf, openScaleStore, workloadFeatures } from '../../spatial-scale/src/store.ts'
import { ScaleJobRunner } from '../../spatial-scale/src/worker.ts'
import { SCALE_METHOD_VERSION } from '../../spatial-scale/src/contract.ts'
import { buildMapChangeMeta, validateMapChangeCandidate } from '../../map-container/src/protocol.ts'

const MAX_READ_BYTES = 32 * 1024 * 1024

/** Inject the protocol's call identity into every add-layer candidate (copy, never mutate). */
function withCallIdentity(change, callSeq) {
  const cloned = JSON.parse(JSON.stringify(change))
  const inject = (candidate) => {
    if (candidate.op === 'add-layer') candidate.layer.sourceCallSeq = callSeq
    if (candidate.op === 'patch') for (const nested of candidate.changes) inject(nested)
  }
  inject(cloned)
  return cloned
}

/** Build the session projection port over one rig session. */
function sessionPortOf(rig, session) {
  let turn = 0
  let pending
  function settle(callSeq, callId, isError, meta) {
    if (pending?.callId !== callId || pending.seq !== callSeq) throw new Error(`perf rig: unknown call ${callId}`)
    const text = isError ? 'Error: perf budget refused before commit' : 'ok'
    session.append('tool/result', {
      turn, step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text }], isError }),
      ...isError ? {} : { meta },
    }, { surfaceOp: 'append', sourceEventSeqs: [callSeq] })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
    pending = undefined
  }
  return {
    prepareMutation(change, callSeq) {
      const state = rig.state(session)
      const candidate = withCallIdentity(change, callSeq)
      const targetRevision = validateMapChangeCandidate(state, candidate)
      const meta = buildMapChangeMeta(callSeq, targetRevision, candidate)
      return { meta, metaBytes: Buffer.byteLength(JSON.stringify(meta), 'utf8'), targetRevision }
    },
    async beginCall(callId, name, argsText) {
      if (pending) throw new Error(`perf rig: unsettled call ${pending.callId}`)
      turn += 1
      session.append('turn/start', { turn })
      session.append('step/start', { turn, step: 1 })
      session.append('assistant/message', {
        turn, step: 1, stream: [],
        message: createAssistantMessage({
          source: { provider: 'fixture', model: 'spatial-perf' },
          content: [{ type: 'tool-call', id: callId, name, arguments: argsText }],
        }),
      }, { surfaceOp: 'append' })
      const event = session.append('tool/call', { turn, step: 1, callId, name, arguments: argsText })
      pending = { callId, seq: event.seq }
      return { seq: event.seq }
    },
    async settleResult(callSeq, callId, meta) {
      settle(callSeq, callId, false, meta)
    },
    async settleError(callSeq, callId) {
      settle(callSeq, callId, true)
    },
    acceptedState() {
      return rig.state(session)
    },
    displayView() {
      return rig.view(session)
    },
    coldReplay() {
      const cold = restoreCheckpoint(rig.ctx, {}, {
        header: session.header,
        events: session.snapshotEvents(),
        inheritedEventCount: session.inheritedEventCount,
        eventState: 'shared-frozen',
      })
      return cold.checkpoint.mapContainer.val
    },
    async flush() {
      return rig.ctx.sessions.flush(session)
    },
    async persistedEvents() {
      await using reader = await rig.ctx.sessionPersistence.open(session.id, 'read')
      return (await reader.read()).events
    },
  }
}

/** Build the catalog port over one open catalog store (the local deployment domain). */
function catalogPortOf(store) {
  return {
    admit(bytes) {
      const admitted = admitCollection(bytes, { enforceWgs84Range: true })
      return { featureCount: admitted.featureCount, coordinateCount: admitted.coordinateCount }
    },
    register(input) {
      const result = registerResource(store.db, store.root, {
        name: input.name,
        bytes: input.bytes,
        sourceLabel: `workspace/${input.name}.geojson`,
        nativeCrs: 'EPSG:4326',
        enforceWgs84Range: true,
        authorization: 'local',
        sessionId: input.sessionId,
        sourceCallSeq: input.callSeq,
      })
      if (result.deduplicated) throw new Error('perf rig: registration reused a published resource')
      return { ref: result.resource.ref, featureCount: result.resource.featureCount }
    },
    resolve(ref) {
      const resolved = resolveResource(store.db, { ref, authorization: 'local' })
      return { featureRefs: resolved.featureRefs.map(entry => ({ featureIndex: entry.featureIndex, featureRef: entry.featureRef })) }
    },
    readBytes(ref) {
      return readResourceBytes(store.db, store.root, ref, 'local', MAX_READ_BYTES).bytes
    },
    publishArtifact(input) {
      const result = publishArtifact(store.db, store.root, {
        bytes: input.bytes,
        inputRefs: input.inputRefs,
        method: { algorithm: 'turf-buffer', units: 'm', parameters: { distance_m: 500 } },
        analysisCrs: 'EPSG:4326',
        sessionId: input.sessionId,
        sourceCallSeq: input.callSeq,
        inputAuthorizations: ['local'],
      })
      if (result.deduplicated) throw new Error('perf rig: publication reused a published artifact')
      return { ref: result.artifact.ref }
    },
  }
}

/** The fixed small scale workload the cancel leg scans (paced child process). */
const CANCEL_WORKLOAD = {
  seed: 20260925,
  rows: 4_096,
  chunkRows: 512,
  lonSpan: 10,
  latSpan: 8,
  field: 'value',
  predicate: { field: 'value', op: '>=', value: 0.5 },
  concurrency: 1,
  recoveryAfterChunks: 0,
}

const CANCEL_BUDGETS = {
  chunkRows: 512,
  maxRowsPerRead: 4_096,
  maxBytesPerRead: 4 * 1024 * 1024,
  scanSampleRows: 16,
  jobSlots: 1,
  queueDepth: 2,
  jobTimeoutMs: 30_000,
}

/** Build the worker-cancel port over one scratch root (spawns a real paced child). */
async function cancelPortOf(root) {
  const scaleRoot = join(root, 'scale-store')
  const store = openScaleStore(scaleRoot)
  const version = store.ingest({
    resourceId: 'perf-cancel',
    sourceRef: 'res-perf-cancel@v1',
    sourceDigest: 'a'.repeat(64),
    nativeCrs: 'EPSG:4326',
    authorization: 'local',
    chunkRows: CANCEL_WORKLOAD.chunkRows,
    features: workloadFeatures(CANCEL_WORKLOAD),
  })
  const resolved = store.readVersion(version.ref, 'local')
  const chunks = jobChunksOf(store, resolved)
  const stagingDir = join(scaleRoot, 'staging')
  const runner = new ScaleJobRunner(stagingDir, CANCEL_BUDGETS)
  return {
    async pacedScanAndCancel(wait) {
      const controller = new AbortController()
      let chunksDoneBeforeCancel = 0
      let aborted = false
      const settlement = runner.run({
        methodVersion: SCALE_METHOD_VERSION,
        manifestPath: `${resolved.dir}/manifest.json`,
        chunks,
        predicate: CANCEL_WORKLOAD.predicate,
        sampleRows: CANCEL_BUDGETS.scanSampleRows,
        fault: { kind: 'pace', paceMs: 15 },
      }, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!aborted && progress.chunksDone >= 1) {
            aborted = true
            chunksDoneBeforeCancel = progress.chunksDone
            controller.abort()
          }
        },
      })
      const outcome = await wait(settlement)
      if (outcome.status !== 'cancelled') {
        throw new Error(`perf rig: the paced cancel settled "${outcome.status}" instead of cancelled`)
      }
      const stagingClean = readdirSync(stagingDir).length === 0
      return { status: outcome.status, chunksDoneBeforeCancel, stagingClean }
    },
    async dispose() {
      await runner.dispose()
    },
  }
}

/**
 * Give each invocation fresh stores so its fixed operation IDs always publish.
 * @returns Disposable ports that close all writers before removing their directory.
 */
export async function createPerfRig() {
  await using setup = new AsyncDisposableStack()
  const root = mkdtempSync(join(tmpdir(), 'map-perf-bench-'))
  setup.defer(() => rmSync(root, { recursive: true, force: true }))
  const rig = await mapRig({ cwd: root })
  setup.defer(() => rig.dispose())
  await rig.ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions'), compression: 'none' })
  const store = openCatalogStore(join(root, 'catalog-store'))
  setup.defer(() => store.close())
  async function sessionPort(id) {
    const session = await rig.session(id)
    // Only open writers receive events. Materialize each empty log during
    // setup so measured barriers drain the workload's own appends.
    const writer = setup.use(await rig.ctx.sessionPersistence.create(session.header))
    await writer.flush()
    return sessionPortOf(rig, session)
  }
  const main = await sessionPort('perf-main')
  const recovery = await sessionPort('perf-recovery')
  const cancel = await cancelPortOf(root)
  setup.defer(() => cancel.dispose())
  const resources = setup.move()
  return {
    ports: { main, recovery, catalog: catalogPortOf(store), cancel },
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  }
}
