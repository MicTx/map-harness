/** Live Map test Sessions backed by the upstream Session Store and test data provider. */
import { randomUUID } from 'node:crypto'
import { buildForkSeed, SessionId, SessionLogOffset } from '../../../packages/core/session/lib/index.js'
import { createLiveSession, MemorySessionDataService } from '../../../packages/test-support/agent-loop-testkit/lib/index.js'

const providers = new WeakMap()

/** Create a published Session, using the fixture's explicit provider when it has one. */
export async function createMapTestSession(ctx, id = SessionId(randomUUID()), options = {}) {
  if (ctx.get('sessionData') === undefined) {
    let provider = providers.get(ctx)
    if (provider === undefined) {
      provider = ctx.plugin(MemorySessionDataService)
      providers.set(ctx, provider)
    }
    await provider
  }
  return createLiveSession(ctx, { ...options, id })
}

/** Fork a closed fixture Session through the same seed builder as the Agent factory. */
export async function forkMapTestSession(ctx, parent, id = SessionId(randomUUID())) {
  const events = parent.snapshotEvents()
  const last = events.at(-1)
  if (last === undefined) throw new Error('cannot fork a fixture with no events')
  return createMapTestSession(ctx, id, {
    seed: buildForkSeed(events, last.seq),
    inheritedEventCount: SessionLogOffset(last.seq + 1),
    meta: { origin: 'side', parentSession: parent.id, isSeeded: true, ...(parent.header.cwd === undefined ? {} : { cwd: parent.header.cwd }) },
  })
}
