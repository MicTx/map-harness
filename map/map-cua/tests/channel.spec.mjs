/** In-process NativeChannel: framing, serialization, limits, cancellation, and close. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { MapCuaError } from '../src/actions.ts'
import { createMapChannel } from '../src/channel.ts'

const wide = { maxRequestBytes: 64 * 1024, maxResponseBytes: 64 * 1024 }
const echo = async (method, params) => ({ method, params })

/** Drive one request at a time, as the upstream native client does: write a frame and await its reply. */
function attach(channel) {
  const queue = []
  const waiters = []
  let buffer = ''
  channel.stdout.setEncoding('utf8')
  channel.stdout.on('data', chunk => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      const waiter = waiters.shift()
      if (waiter) waiter(JSON.parse(line))
      else queue.push(JSON.parse(line))
    }
  })
  const next = (ms = 2000) => queue.length > 0
    ? Promise.resolve(queue.shift())
    : new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`no reply within ${ms}ms`)) }, ms)
      waiters.push(frame => { clearTimeout(timer); resolve(frame) })
    })
  const send = frame => { channel.stdin.write(`${JSON.stringify(frame)}\n`) }
  const call = async (id, method, params = {}) => {
    send({ id, method, params })
    return next()
  }
  return { next, send, call, pending: () => queue.length }
}

test('each request is served as one newline JSON reply that carries the request id', async () => {
  const { channel } = createMapChannel(echo, wide)
  const io = attach(channel)
  assert.deepEqual(await io.call('a', 'listApps', { x: 1 }), { id: 'a', result: { method: 'listApps', params: { x: 1 } } })
  assert.deepEqual(await io.call('b', 'getCapabilities'), { id: 'b', result: { method: 'getCapabilities', params: {} } })
  channel.close()
  await channel.waitForClose()
})

test('a request without params is served with an empty object, and prepare is ignored', async () => {
  const seen = []
  const { channel } = createMapChannel(async (method, params) => { seen.push(params); return method }, wide)
  const io = attach(channel)
  channel.stdin.write('{"id":"1","method":"getCapabilities"}\n')
  assert.deepEqual(await io.next(), { id: '1', result: 'getCapabilities' })
  assert.deepEqual(await io.call('2', 'listApps'), { id: '2', result: 'listApps' })
  assert.deepEqual(seen, [{}, {}])
  channel.close()
})

test('a frame split across writes is served, and a frame sharing a write with an in-flight one is refused', async () => {
  const { channel } = createMapChannel(echo, wide)
  const io = attach(channel)
  channel.stdin.write('{"id":"split","method":"a",')
  await new Promise(resolve => setTimeout(resolve, 10))
  channel.stdin.write('"params":{}}\n')
  assert.deepEqual(await io.next(), { id: 'split', result: { method: 'a', params: {} } })
  channel.stdin.write('{"id":"one","method":"b","params":{}}\n{"id":"two","method":"c","params":{}}\n')
  const busy = await io.next()
  assert.equal(busy.id, 'two')
  assert.equal(busy.error.code, 'NATIVE_BUSY')
  assert.deepEqual(await io.next(), { id: 'one', result: { method: 'b', params: {} } })
  assert.equal(io.pending(), 0)
  channel.close()
})

test('handler failures report a MapCuaError code, and anything else becomes NATIVE_FAILURE', async () => {
  const { channel } = createMapChannel(async method => {
    if (method === 'coded') throw new MapCuaError('OUTSIDE_SCREENSHOT', 'beyond the screenshot')
    if (method === 'plain') throw new Error('port refused')
    if (method === 'string') throw 'just a string'
    if (method === 'sync') throw new Error('synchronous throw')
    return 'ok'
  }, wide)
  const io = attach(channel)
  assert.deepEqual(await io.call('coded', 'coded'), { id: 'coded', error: { code: 'OUTSIDE_SCREENSHOT', message: 'beyond the screenshot' } })
  assert.deepEqual(await io.call('plain', 'plain'), { id: 'plain', error: { code: 'NATIVE_FAILURE', message: 'port refused' } })
  assert.deepEqual(await io.call('string', 'string'), { id: 'string', error: { code: 'NATIVE_FAILURE', message: 'just a string' } })
  assert.deepEqual(await io.call('sync', 'sync'), { id: 'sync', error: { code: 'NATIVE_FAILURE', message: 'synchronous throw' } })
  assert.deepEqual(await io.call('after', 'getCapabilities'), { id: 'after', result: 'ok' })
  channel.close()
})

test('a second request while one is in flight is refused with NATIVE_BUSY and the first still completes', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { channel } = createMapChannel(async method => (method === 'slow' ? await gate : method), wide)
  const io = attach(channel)
  io.send({ id: 'slow', method: 'slow', params: {} })
  io.send({ id: 'fast', method: 'fast', params: {} })
  const busy = await io.next()
  assert.equal(busy.id, 'fast')
  assert.equal(busy.error.code, 'NATIVE_BUSY')
  assert.match(busy.error.message, /in flight/)
  release('done')
  assert.deepEqual(await io.next(), { id: 'slow', result: 'done' })
  io.send({ id: 'again', method: 'fast', params: {} })
  assert.deepEqual(await io.next(), { id: 'again', result: 'fast' })
  channel.close()
})

test('cancel aborts the in-flight handler and replies NATIVE_CANCELLED once it settles', async () => {
  const aborted = []
  const { channel } = createMapChannel(async (method, params, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted.push(method); reject(new Error('aborted')) }, { once: true })
  }), wide)
  const io = attach(channel)
  io.send({ id: 'hang', method: 'click', params: {} })
  await new Promise(resolve => setTimeout(resolve, 10))
  io.send({ type: 'cancel', id: 'hang' })
  const reply = await io.next()
  assert.equal(reply.id, 'hang')
  assert.deepEqual(reply.error, { code: 'NATIVE_CANCELLED', message: 'Map operation was cancelled; observe the map again before retrying input' })
  assert.deepEqual(aborted, ['click'])
  io.send({ id: 'next', method: 'click', params: {} })
  io.send({ type: 'cancel', id: 'next' })
  assert.equal((await io.next()).error.code, 'NATIVE_CANCELLED')
  channel.close()
})

test('a handler that ignores the abort still yields NATIVE_CANCELLED, and a cancel after completion changes nothing', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { channel } = createMapChannel(async method => (method === 'stubborn' ? await gate : method), wide)
  const io = attach(channel)
  io.send({ id: 'stubborn', method: 'stubborn', params: {} })
  await new Promise(resolve => setTimeout(resolve, 10))
  io.send({ type: 'cancel', id: 'stubborn' })
  release('late result')
  assert.equal((await io.next()).error.code, 'NATIVE_CANCELLED')
  io.send({ id: 'done', method: 'quick', params: {} })
  assert.deepEqual(await io.next(), { id: 'done', result: 'quick' })
  io.send({ type: 'cancel', id: 'done' })
  io.send({ type: 'cancel', id: 'unknown' })
  io.send({ type: 'dispatch', id: 'done' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(io.pending(), 0)
  io.send({ id: 'served', method: 'quick', params: {} })
  assert.deepEqual(await io.next(), { id: 'served', result: 'quick' })
  channel.close()
})

test('a request frame over the byte limit is refused with NATIVE_REQUEST_LIMIT and the channel keeps serving', async () => {
  const { channel } = createMapChannel(echo, { maxRequestBytes: 96, maxResponseBytes: 64 * 1024 })
  const io = attach(channel)
  io.send({ id: 'big', method: 'click', params: { pad: 'x'.repeat(200) } })
  const reply = await io.next()
  assert.deepEqual(reply, { id: '', error: { code: 'NATIVE_REQUEST_LIMIT', message: 'Request exceeded the configured limit of 96 bytes' } })
  io.send({ id: 'ok', method: 'click', params: {} })
  assert.equal((await io.next()).id, 'ok')
  channel.close()
})

test('an oversized frame split across writes is discarded up to its newline and the next frame is served', async () => {
  const { channel } = createMapChannel(echo, { maxRequestBytes: 64, maxResponseBytes: 64 * 1024 })
  const io = attach(channel)
  channel.stdin.write('{"id":"huge","method":"click","params":{"pad":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')
  assert.equal((await io.next()).error.code, 'NATIVE_REQUEST_LIMIT')
  channel.stdin.write('xxxxxxxxxxxxxxxxxxxxxx"}}\n{"id":"after","method":"click","params":{}}\n')
  assert.deepEqual(await io.next(), { id: 'after', result: { method: 'click', params: {} } })
  channel.close()
})

test('a reply over the byte limit is replaced by NATIVE_RESPONSE_LIMIT', async () => {
  const { channel } = createMapChannel(async method => (method === 'big' ? { pad: 'y'.repeat(300) } : method), { maxRequestBytes: 1024, maxResponseBytes: 128 })
  const io = attach(channel)
  io.send({ id: 'big', method: 'big', params: {} })
  assert.deepEqual(await io.next(), { id: 'big', error: { code: 'NATIVE_RESPONSE_LIMIT', message: 'Reply exceeded the configured limit of 128 bytes' } })
  io.send({ id: 'small', method: 'small', params: {} })
  assert.deepEqual(await io.next(), { id: 'small', result: 'small' })
  channel.close()
})

test('malformed frames are refused with NATIVE_REQUEST and never stop the channel', async () => {
  const { channel } = createMapChannel(echo, wide)
  const io = attach(channel)
  const write = line => { channel.stdin.write(`${line}\n`) }
  write('not json at all')
  const unparseable = await io.next()
  assert.equal(unparseable.id, '')
  assert.equal(unparseable.error.code, 'NATIVE_REQUEST')
  assert.match(unparseable.error.message, /^Request line is not JSON \(.+\)$/)
  write('42')
  assert.deepEqual(await io.next(), { id: null, error: { code: 'NATIVE_REQUEST', message: 'Request must be a JSON object' } })
  write('[1,2]')
  assert.equal((await io.next()).id, null)
  write('{"method":"click","params":{}}')
  assert.deepEqual(await io.next(), { id: null, error: { code: 'NATIVE_REQUEST', message: 'Request id must be a string' } })
  write('{"id":7,"method":"click","params":{}}')
  assert.equal((await io.next()).id, null)
  write('{"id":"m","method":"","params":{}}')
  assert.deepEqual(await io.next(), { id: 'm', error: { code: 'NATIVE_REQUEST', message: 'Request method must be a non-empty string' } })
  write('{"id":"p","method":"click","params":[]}')
  assert.deepEqual(await io.next(), { id: 'p', error: { code: 'NATIVE_REQUEST', message: 'Request params must be a JSON object' } })
  write('')
  write('{"id":"fine","method":"click","params":{}}')
  assert.deepEqual(await io.next(), { id: 'fine', result: { method: 'click', params: {} } })
  channel.close()
})

test('close ends both streams, resolves done, and waitForClose awaits the aborted in-flight request', async () => {
  const seen = []
  const { channel, closed } = createMapChannel(async (method, params, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { seen.push('aborted'); reject(new Error('aborted')) }, { once: true })
  }), wide)
  const io = attach(channel)
  assert.equal(closed, channel.done)
  io.send({ id: 'stuck', method: 'click', params: {} })
  await new Promise(resolve => setTimeout(resolve, 10))
  channel.close()
  channel.close()
  await closed
  await channel.waitForClose()
  assert.deepEqual(seen, ['aborted'])
  assert.equal(channel.stdin.writableEnded, true)
  assert.equal(channel.stdout.writableEnded, true)
  assert.equal(io.pending(), 0)
})

test('ending stdin closes the channel and later writes are ignored', async () => {
  const { channel, closed } = createMapChannel(echo, wide)
  attach(channel)
  channel.stdin.end()
  await closed
  assert.equal(channel.stdin.writableEnded, true)
  assert.equal(channel.stdout.writableEnded, true)
})

test('the channel plugs into the upstream stream roles: the client writes stdin and reads stdout', async () => {
  const { channel } = createMapChannel(echo, wide)
  const client = new PassThrough()
  channel.stdout.pipe(client)
  const lines = []
  client.setEncoding('utf8')
  client.on('data', chunk => { lines.push(...chunk.trim().split('\n')) })
  channel.stdin.write('{"id":"piped","method":"ping","params":{"q":1}}\n')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(lines.map(line => JSON.parse(line)), [{ id: 'piped', result: { method: 'ping', params: { q: 1 } } }])
  channel.close()
})
