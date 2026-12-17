/** Live Map test Sessions backed by the upstream Session Store and test data provider. */
import { randomUUID } from 'node:crypto'
import { buildForkSeed, SessionId, SessionLogOffset } from '../../../packages/core/session/lib/index.js'
import { Session } from '../../../packages/core/session-store/lib/index.js'
import { createLiveSession, MemorySessionDataService, restoreCheckpoint } from '../../../packages/test-support/agent-loop-testkit/lib/index.js'

const providers = new WeakMap()

/** Mount the testkit memory Session data provider unless the fixture mounted its own. */
export async function ensureMapTestSessionData(ctx) {
  if (ctx.get('sessionData') === undefined) {
    let provider = providers.get(ctx)
    if (provider === undefined) {
      provider = ctx.plugin(MemorySessionDataService)
      providers.set(ctx, provider)
    }
    await provider
  }
}

/** Create a published Session, using the fixture's explicit provider when it has one. */
export async function createMapTestSession(ctx, id = SessionId(randomUUID()), options = {}) {
  await ensureMapTestSessionData(ctx)
  return createLiveSession(ctx, { ...options, id })
}

/**
 * Restore a Session from another Session's log the way a persisted read open
 * resumes: the checkpoint rows seed the restored data's state cells, so a read
 * folds only the events past each row.
 * @param ctx - context whose `sessionData` is the testkit memory provider.
 * @param id - the restored Session's id.
 * @param session - the Session whose header, inherited cut, and events are replayed.
 * @param rows - checkpoint rows captured with `checkpointRowsOf`.
 * @returns the restored Session.
 */
export async function restoreMapSession(ctx, id, session, rows) {
  await ensureMapTestSessionData(ctx)
  const data = ctx.get('sessionData').replayDecodedLog({
    header: { ...session.header, id },
    events: session.snapshotEvents(),
    inheritedEventCount: session.inheritedEventCount,
    eventState: 'shared-frozen',
  }, { checkpoint: rows })
  return Session.fromData(data, { mode: 'restore' })
}

/**
 * Replay a Session log through the registered projections the way a stored read
 * open resumes: `rows` seed the fold like projection-cache rows, and an empty
 * object folds every key from `init` over the whole log.
 * @param ctx - context whose `sessionData` is the testkit memory provider.
 * @param session - the Session whose header and inherited cut identify the log.
 * @param rows - checkpoint rows captured with `checkpointRowsOf`, or `{}`.
 * @param events - the log to replay; defaults to the Session's current events.
 * @returns the projection values at the log end and the refreshed rows.
 */
export function restoreMapLog(ctx, session, rows = {}, events = session.snapshotEvents()) {
  return restoreCheckpoint(ctx, rows, {
    header: session.header, events, inheritedEventCount: session.inheritedEventCount, eventState: 'shared-frozen',
  })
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
