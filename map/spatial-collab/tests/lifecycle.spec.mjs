/**
 * Writer lease lifecycle: join/duplicate-join, gate admission, disconnect
 * refusing new gates while the identity survives, reconnect, permission
 * revoke, release waiting for real in-flight quiescence, and disposal
 * waiting for every open gate.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { CollabLifecycleError, WriterRegistry } from '../src/lifecycle.ts'
import { createSpatialCollabService, SPATIAL_COLLAB_SERVICE } from '../src/service.ts'
import * as spatialCollabPlugin from '../src/plugin.ts'

test('join registers a writer; a duplicate join refuses loudly', () => {
  const registry = new WriterRegistry()
  const record = registry.join({ id: 'client-a', label: 'rightbar', canCommit: true })
  assert.equal(record.status, 'active')
  assert.equal(record.canCommit, true)
  assert.throws(() => registry.join({ id: 'client-a' }), error => error.code === 'writer-active')
  assert.throws(() => registry.disconnect('ghost'), error => error.code === 'unknown-writer')
})

test('a gate admits an active permitted writer and counts as in-flight until closed', async () => {
  const registry = new WriterRegistry()
  registry.join({ id: 'client-a' })
  const gate = registry.gate('client-a')
  let released = false
  const pending = registry.release('client-a').then(() => { released = true })
  await Promise.resolve()
  assert.equal(released, false, 'release must not settle while a handler holds a gate')
  gate.close()
  gate.close()
  await pending
  assert.equal(released, true)
  assert.throws(() => registry.gate('client-a'), error => error.code === 'writer-released')
})

test('disconnect refuses new gates immediately; reconnect restores them', () => {
  const registry = new WriterRegistry()
  registry.join({ id: 'client-a' })
  registry.disconnect('client-a')
  assert.throws(() => registry.gate('client-a'), error => error.code === 'writer-offline')
  assert.equal(registry.writerOf('client-a').status, 'offline', 'the identity survives the transport close')
  registry.reconnect('client-a')
  assert.equal(registry.writerOf('client-a').status, 'active')
  const gate = registry.gate('client-a')
  gate.close()
  assert.throws(() => registry.reconnect('client-a'), error => error.code === 'writer-active')
})

test('permission revoke refuses gates until granted again', () => {
  const registry = new WriterRegistry()
  registry.join({ id: 'client-a' })
  registry.setPermission('client-a', false)
  assert.throws(() => registry.gate('client-a'), error => error.code === 'permission-denied')
  assert.equal(registry.writerOf('client-a').canCommit, false)
  registry.setPermission('client-a', true)
  const gate = registry.gate('client-a')
  gate.close()
})

test('release drops the identity and refuses further work for it', async () => {
  const registry = new WriterRegistry()
  registry.join({ id: 'client-a' })
  await registry.release('client-a')
  assert.equal(registry.writerOf('client-a'), undefined)
  assert.throws(() => registry.release('client-a'), error => error.code === 'writer-released')
  assert.throws(() => registry.gate('client-a'), error => error.code === 'writer-released')
})

test('quiesce waits for every open gate across writers, including draining releases', async () => {
  const registry = new WriterRegistry()
  registry.join({ id: 'client-a' })
  registry.join({ id: 'client-b' })
  const gateA = registry.gate('client-a')
  const gateB = registry.gate('client-b')
  const releaseB = registry.release('client-b')
  let quiet = false
  const quiesce = registry.quiesce().then(() => { quiet = true })
  await Promise.resolve()
  assert.equal(quiet, false)
  gateB.close()
  await Promise.resolve()
  await releaseB
  assert.equal(quiet, false, 'client-a still holds a gate')
  gateA.close()
  await quiesce
  assert.equal(quiet, true)
})

test('dispose refuses new gates and waits for in-flight handlers to finish', async () => {
  const registry = new WriterRegistry()
  registry.join({ id: 'client-a' })
  const gate = registry.gate('client-a')
  let done = false
  const disposal = registry.dispose().then(() => { done = true })
  await Promise.resolve()
  assert.equal(done, false)
  gate.close()
  await disposal
  assert.equal(done, true)
  assert.throws(() => registry.gate('client-a'), error => error.code === 'service-disposed')
  assert.equal(registry.isDisposed, true)
  assert.throws(() => registry.join({ id: 'client-b' }), error => error.code === 'service-disposed')
})

test('a released writer still quiesces before dispose resolves', async () => {
  const registry = new WriterRegistry()
  registry.join({ id: 'client-a' })
  const gate = registry.gate('client-a')
  const release = registry.release('client-a')
  let done = false
  const disposal = registry.dispose().then(() => { done = true })
  await Promise.resolve()
  assert.equal(done, false, 'dispose must wait for the draining released writer')
  gate.close()
  await Promise.all([release, disposal])
  assert.equal(done, true)
})

test('CollabLifecycleError sets name, join clears releasedIds, and disposing registry blocks active writers', async () => {
  const err = new CollabLifecycleError('writer-offline', 'offline')
  assert.equal(err.name, 'CollabLifecycleError')
  assert.equal(err.code, 'writer-offline')
  assert.equal(err instanceof HarnessError, true)

  const registry = new WriterRegistry()
  registry.join({ id: 'client-a' })
  await registry.release('client-a')
  assert.throws(() => registry.gate('client-a'), error => error.code === 'writer-released')
  // Re-joining clears releasedIds so the writer becomes active again.
  registry.join({ id: 'client-a' })
  const reJoinedGate = registry.gate('client-a')
  reJoinedGate.close()

  // While dispose() awaits an open gate, even active writers are refused new gates.
  const inFlight = registry.gate('client-a')
  let disposedDone = false
  const disposing = registry.dispose().then(() => { disposedDone = true })
  await Promise.resolve()
  assert.equal(disposedDone, false)
  assert.throws(() => registry.gate('client-a'), error => error.code === 'service-disposed')
  assert.throws(() => registry.disconnect('client-a'), error => error.code === 'service-disposed')
  assert.throws(() => registry.reconnect('client-a'), error => error.code === 'service-disposed')
  assert.throws(() => registry.setPermission('client-a', false), error => error.code === 'service-disposed')
  assert.throws(() => registry.release('client-a'), error => error.code === 'service-disposed')
  inFlight.close()
  await disposing
  assert.equal(disposedDone, true)
})

test('createSpatialCollabService manages per-session writers and refuses after dispose', async () => {
  const service = createSpatialCollabService()
  const sessionA = { id: 'session-a' }
  const sessionB = { id: 'session-b' }

  const implicit = service.writerFor(sessionA, undefined)
  assert.equal(implicit.id, 'session:session-a')
  assert.throws(() => service.writerFor(sessionA, 'missing'), error => error.code === 'unknown-writer')

  service.join(sessionA, { id: 'client-1', label: 'panel' })
  assert.equal(service.writersOf(sessionA).length, 2)
  service.disconnect(sessionA, 'client-1')
  assert.throws(() => service.gate(sessionA, 'client-1'), error => error.code === 'writer-offline')
  service.reconnect(sessionA, 'client-1')
  service.setPermission(sessionA, 'client-1', false)
  assert.throws(() => service.gate(sessionA, 'client-1'), error => error.code === 'permission-denied')
  service.setPermission(sessionA, 'client-1', true)

  const gate = service.gate(sessionA, 'client-1')
  let quiesced = false
  const quiescing = service.quiesce().then(() => { quiesced = true })
  await Promise.resolve()
  assert.equal(quiesced, false)
  gate.close()
  await quiescing
  assert.equal(quiesced, true)

  await service.release(sessionA, 'client-1')
  await service.dispose()
  assert.throws(() => service.join(sessionB, { id: 'client-2' }), error => error.code === 'service-disposed')
  assert.throws(() => service.writerFor(sessionB, undefined), error => error.code === 'service-disposed')
})

test('Cordis plugin unprovides service first and awaits writer quiescence on fiber dispose', async () => {
  const ctx = new Context()
  let unprovideOrder = []
  const originalProvide = ctx.reflect.provide.bind(ctx.reflect)
  ctx.reflect.provide = (key, value) => {
    const inner = originalProvide(key, value)
    return async () => {
      unprovideOrder.push('unprovide-start')
      await Promise.resolve()
      unprovideOrder.push('unprovide-end')
      return inner()
    }
  }

  await ctx.plugin(spatialCollabPlugin)
  const service = ctx.get(SPATIAL_COLLAB_SERVICE)
  assert.ok(service)
  const session = { id: 'plugin-session' }
  service.join(session, { id: 'writer-1' })
  const openGate = service.gate(session, 'writer-1')

  let disposed = false
  const disposing = ctx.fiber.dispose().then(() => { disposed = true })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(unprovideOrder, ['unprovide-start', 'unprovide-end'], 'service is unprovided before quiescence finishes')
  assert.equal(disposed, false, 'fiber disposal waits for the open commit gate')
  assert.throws(() => service.gate(session, 'writer-1'), error => error.code === 'service-disposed')

  openGate.close()
  await disposing
  assert.equal(disposed, true)
})
