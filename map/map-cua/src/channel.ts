/**
 * In-process NativeChannel over two PassThrough streams. Requests are
 * newline-delimited JSON frames on stdin, replies on stdout; one request is
 * active at a time, frames are bounded in both directions, and the host's
 * cancel control frame aborts the active handler through an AbortSignal.
 * @module @map-harness/map-cua/channel
 */
import { PassThrough } from 'node:stream'
import type { NativeChannel } from '@deepseek-ai/dsh-cua/native-client'
import { MapCuaError } from './actions.ts'

/** Per-frame byte limits, from the host's native client configuration. */
export interface MapChannelLimits {
  readonly maxRequestBytes: number
  readonly maxResponseBytes: number
}

/** Serves one request; reject to refuse it, with a MapCuaError to choose the reported code. */
export type MapChannelHandler = (method: string, params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>

/** The channel plus the promise the transport's close settles. */
export interface MapChannel {
  readonly channel: NativeChannel
  /** Resolves when `close()` ends the transport. */
  readonly closed: Promise<void>
}

interface Active {
  readonly id: string
  readonly controller: AbortController
  cancelled: boolean
  settled: Promise<void>
}

interface Reply {
  readonly id: string | null
  readonly result?: unknown
  readonly error?: { readonly code: string; readonly message: string }
}

const CANCELLED_MESSAGE = 'Map operation was cancelled; observe the map again before retrying input'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Create one in-process native channel.
 * @param handler - Serves each request; a MapCuaError rejection reports its code, any other rejection `NATIVE_FAILURE`.
 * @param limits - Request and reply frame limits in bytes.
 * @returns The NativeChannel for the host's native client and its close promise.
 */
export function createMapChannel(handler: MapChannelHandler, limits: MapChannelLimits): MapChannel {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const done = Promise.withResolvers<void>()
  let closed = false
  let active: Active | undefined
  let pending: Buffer[] = []
  let pendingBytes = 0
  let discarding = false

  const write = (line: string): void => {
    if (closed || stdout.destroyed || stdout.writableEnded) return
    stdout.write(line)
  }
  const replyError = (id: string | null, code: string, message: string): void => {
    write(`${JSON.stringify({ id, error: { code, message } } satisfies Reply)}\n`)
  }
  const reply = (id: string, result: unknown): void => {
    const line = `${JSON.stringify({ id, result } satisfies Reply)}\n`
    if (Buffer.byteLength(line) > limits.maxResponseBytes) {
      replyError(id, 'NATIVE_RESPONSE_LIMIT', `Reply exceeded the configured limit of ${limits.maxResponseBytes} bytes`)
      return
    }
    write(line)
  }

  const dispatch = (id: string, method: unknown, params: unknown): void => {
    if (active !== undefined) {
      replyError(id, 'NATIVE_BUSY', 'One map operation is already in flight; await its reply before sending another')
      return
    }
    if (typeof method !== 'string' || method.length === 0) {
      replyError(id, 'NATIVE_REQUEST', 'Request method must be a non-empty string')
      return
    }
    const normalized = params === undefined ? {} : params
    if (!isRecord(normalized)) {
      replyError(id, 'NATIVE_REQUEST', 'Request params must be a JSON object')
      return
    }
    const entry: Active = { id, controller: new AbortController(), cancelled: false, settled: Promise.resolve() }
    active = entry
    entry.settled = (async () => {
      try {
        const result = await handler(method, normalized, entry.controller.signal)
        if (entry.cancelled) replyError(id, 'NATIVE_CANCELLED', CANCELLED_MESSAGE)
        else reply(id, result)
      } catch (error) {
        if (entry.cancelled) replyError(id, 'NATIVE_CANCELLED', CANCELLED_MESSAGE)
        else if (error instanceof MapCuaError) replyError(id, error.code, error.message)
        else replyError(id, 'NATIVE_FAILURE', error instanceof Error ? error.message : String(error))
      } finally {
        if (active === entry) active = undefined
      }
    })()
  }

  const control = (frame: Record<string, unknown>): void => {
    if (frame.type === 'cancel' && active !== undefined && frame.id === active.id) {
      active.cancelled = true
      active.controller.abort()
    }
  }

  const onLine = (line: string): void => {
    if (closed || line.length === 0) return
    let frame: unknown
    try {
      frame = JSON.parse(line)
    } catch (error) {
      replyError('', 'NATIVE_REQUEST', `Request line is not JSON (${error instanceof Error ? error.message : String(error)})`)
      return
    }
    if (!isRecord(frame)) {
      replyError(null, 'NATIVE_REQUEST', 'Request must be a JSON object')
      return
    }
    if ('type' in frame) {
      control(frame)
      return
    }
    const { id } = frame
    if (typeof id !== 'string') {
      replyError(null, 'NATIVE_REQUEST', 'Request id must be a string')
      return
    }
    dispatch(id, frame.method, frame.params)
  }

  stdin.on('data', (chunk: Buffer) => {
    let offset = 0
    while (offset < chunk.length && !closed) {
      const newline = chunk.indexOf(10, offset)
      const end = newline < 0 ? chunk.length : newline
      const piece = chunk.subarray(offset, end)
      offset = newline < 0 ? chunk.length : newline + 1
      if (discarding) {
        if (newline >= 0) discarding = false
        continue
      }
      pending.push(piece)
      pendingBytes += piece.length
      if (pendingBytes > limits.maxRequestBytes) {
        pending = []
        pendingBytes = 0
        discarding = newline < 0
        replyError('', 'NATIVE_REQUEST_LIMIT', `Request exceeded the configured limit of ${limits.maxRequestBytes} bytes`)
        continue
      }
      if (newline >= 0) {
        const line = Buffer.concat(pending, pendingBytes).toString('utf8')
        pending = []
        pendingBytes = 0
        onLine(line)
      }
    }
  })

  const close = (): void => {
    if (closed) return
    closed = true
    active?.controller.abort()
    stdin.end()
    stdout.end()
    done.resolve()
  }
  stdin.on('end', close)
  stdin.on('close', close)
  stdin.on('error', close)
  stdout.on('close', close)
  stdout.on('error', close)

  const waitForClose = async (): Promise<void> => {
    await done.promise
    await active?.settled
  }
  return {
    channel: { stdin, stdout, done: done.promise, close, waitForClose },
    closed: done.promise,
  }
}
