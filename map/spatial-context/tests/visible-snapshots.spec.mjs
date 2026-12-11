import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '../../../vendor/cordis/lib/index.js'
import SessionStore from '../../../packages/core/session-store/lib/index.js'
import { createMapTestSession } from '../../tests/support/sessions.mjs'
import { SessionId } from '../../../packages/core/session/lib/index.js'
import { createUserMessage } from '../../../packages/llm/llm/lib/index.js'
import { SPATIAL_CONTEXT_PLUGIN_NAME } from '../src/protocol.ts'
import { VisibleSnapshotIndex } from '../src/visible-snapshots.ts'
import { assertIncrementalAdmission } from './admission.perf.mjs'

test('built admission scans and parses only newly visible nodes once', async () => {
  await assertIncrementalAdmission()
})

test('legacy snapshot headers and lines survive out-of-sequence replacements by event sequence', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  const session = await createMapTestSession(ctx, SessionId('legacy-index'))
  const index = new VisibleSnapshotIndex()
  const append = (text, surfaceOp = { surfaceOp: 'append' }, plugin = SPATIAL_CONTEXT_PLUGIN_NAME) => session.append('user/message', createUserMessage({
    content: text.split('\n').map(line => ({ type: 'text', text: line })),
    source: { kind: 'plugin', plugin },
  }), surfaceOp)
  const baselineDigest = '1'.repeat(16)
  const incrementDigest = '2'.repeat(16)
  const baseline = append(`spatial-context/snapshot v1 kind=baseline goal=1 digest=${baselineDigest}\nAOI: 基线`)
  const increment = append(`spatial-context/snapshot v1 kind=increment goal=1 digest=${incrementDigest}\nAOI: 增量`)
  append(`spatial-context/snapshot v1 kind=baseline goal=2 digest=${'3'.repeat(16)}\nAOI: 外部`, undefined, 'other')
  const before = index.read(session)
  assert.equal(before.lineOf('AOI:'), 'AOI: 增量')
  assert.equal(before.latestSeqWithBaseline(1), increment.seq)
  assert.equal(before.latestSeqWithBaseline(2), undefined)

  append('旧版快照\nAOI: 同一快照旧行\nAOI: 替换', {
    surfaceOp: { op: 'replace', startSeq: baseline.seq, endSeq: baseline.seq },
    sourceEventSeqs: [baseline.seq],
  })
  const after = index.read(session)
  assert.equal(after.latestSeqWithBaseline(1), undefined)
  assert.equal(after.hasDigest(baselineDigest), false)
  assert.equal(after.hasDigest(incrementDigest), true)
  assert.equal(after.lineOf('AOI:'), 'AOI: 替换')
})
