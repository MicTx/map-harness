/**
 * Shared Host-only pairing-store lifecycle and bounded HTTP JSON body reader
 * used by the visual-observation and continuous-interaction routes.
 *
 * @module @map-harness/map-container/pairing-registry
 */

/** Base shape of an entry held in a pairing map with expiry and abort cleanup. */
export interface ExpiringEntry<Outcome> {
  readonly expiresAt: number
  timer?: ReturnType<typeof setTimeout>
  readonly abort: () => void
  resolve(outcome: Outcome): void
}

/** Paired wait/claim maps with expiry sweep and synchronized entry teardown. */
export interface PairingMaps<WaitEntry extends ExpiringEntry<WaitOutcome>, ClaimEntry extends ExpiringEntry<ClaimOutcome>, WaitOutcome, ClaimOutcome> {
  readonly pending: Map<string, WaitEntry>
  readonly claims: Map<string, ClaimEntry>
  dropWait(identity: string, outcome: WaitOutcome): void
  dropClaim(identity: string, outcome: ClaimOutcome): void
  sweep(): void
  disposeAll(waitOutcome: WaitOutcome, claimOutcome: ClaimOutcome): void
}

/**
 * Create paired pending-wait and early-claim maps governed by one clock.
 * @param now - clock returning epoch milliseconds for expiry sweeps.
 * @returns paired wait/claim maps with deterministic drop, sweep, and disposal helpers.
 */
export function createPairingMaps<
  WaitEntry extends ExpiringEntry<WaitOutcome>,
  ClaimEntry extends ExpiringEntry<ClaimOutcome>,
  WaitOutcome,
  ClaimOutcome,
>(
  now: () => number,
): PairingMaps<WaitEntry, ClaimEntry, WaitOutcome, ClaimOutcome> {
  const pending = new Map<string, WaitEntry>()
  const claims = new Map<string, ClaimEntry>()

  const dropFrom = <Entry extends ExpiringEntry<Outcome>, Outcome>(
    map: Map<string, Entry>,
    identity: string,
    outcome: Outcome,
  ): void => {
    const entry = map.get(identity)
    if (entry === undefined) return
    map.delete(identity)
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    entry.abort()
    entry.resolve(outcome)
  }

  const dropWait = (identity: string, outcome: WaitOutcome): void => dropFrom(pending, identity, outcome)
  const dropClaim = (identity: string, outcome: ClaimOutcome): void => dropFrom(claims, identity, outcome)

  const sweep = (): void => {
    const current = now()
    for (const [key, wait] of pending) {
      if (wait.expiresAt <= current) dropWait(key, { status: 'timeout' } as WaitOutcome)
    }
    for (const [key, claim] of claims) {
      if (claim.expiresAt <= current) dropClaim(key, { status: 'timeout' } as ClaimOutcome)
    }
  }

  const disposeAll = (waitOutcome: WaitOutcome, claimOutcome: ClaimOutcome): void => {
    for (const key of [...claims.keys()]) dropClaim(key, claimOutcome)
    for (const key of [...pending.keys()]) dropWait(key, waitOutcome)
  }

  return { pending, claims, dropWait, dropClaim, sweep, disposeAll }
}

/**
 * Validate a wire cancellation token against a pending wait entry and drop it on match.
 * @param maps - paired wait/claim maps.
 * @param identity - composite wait key.
 * @param token - caller-supplied claim token.
 * @param missingDetail - refusal detail when no matching wait exists.
 * @param wrongTokenDetail - refusal detail when the token does not match.
 * @param cancelOutcome - outcome resolved on the dropped wait.
 * @returns `{ ok: true }` on cancellation, or a structured refusal payload.
 */
export function cancelWireWait<
  WaitEntry extends ExpiringEntry<WaitOutcome> & { readonly claimToken?: string },
  ClaimEntry extends ExpiringEntry<ClaimOutcome>,
  WaitOutcome,
  ClaimOutcome,
>(
  maps: PairingMaps<WaitEntry, ClaimEntry, WaitOutcome, ClaimOutcome>,
  identity: string,
  token: string,
  missingDetail: string,
  wrongTokenDetail: string,
  cancelOutcome: WaitOutcome,
): { readonly ok: true } | { readonly ok: false; readonly code: 'no-pending-request' | 'wrong-token'; readonly detail: string } {
  const wait = maps.pending.get(identity)
  if (wait === undefined) {
    return { ok: false, code: 'no-pending-request', detail: missingDetail }
  }
  if (wait.claimToken === undefined || wait.claimToken !== token) {
    return { ok: false, code: 'wrong-token', detail: wrongTokenDetail }
  }
  maps.dropWait(identity, cancelOutcome)
  return { ok: true }
}

/**
 * Check whether an unknown value is a safe nonnegative integer.
 * @param value - candidate JSON field.
 * @returns `true` when `value` is a safe integer `>= 0`.
 */
export function nonnegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Narrow an unknown parsed JSON body to a plain key-value record.
 * @param body - parsed JSON value.
 * @returns object record when `body` is a non-null, non-array object, else `undefined`.
 */
export function bodyFields(body: unknown): Record<string, unknown> | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  return body as Record<string, unknown>
}

/**
 * Validate the shared `{ sessionId, callId, requestSeq }` pairing triple.
 * @param fields - parsed top-level request object.
 * @returns `true` when all three identity fields have valid types and bounds.
 */
export function identityOk(fields: Record<string, unknown>): boolean {
  return typeof fields.sessionId === 'string' && fields.sessionId.length > 0 && fields.sessionId.length <= 256
    && typeof fields.callId === 'string' && fields.callId.length > 0 && fields.callId.length <= 256
    && nonnegativeInt(fields.requestSeq)
}

/**
 * Check whether every key in `fields` belongs to the allowed field list.
 * @param fields - parsed top-level request object.
 * @param keys - permitted property names for the current action.
 * @returns `true` when no unexpected keys exist.
 */
export function exactKeys(fields: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(fields).every(key => keys.includes(key))
}

/** Result of reading and JSON-parsing a bounded HTTP request body. */
export type BoundedJsonBodyResult =
  | { readonly ok: true; readonly fields: Record<string, unknown> }
  | {
    readonly ok: false
    readonly status: 400 | 408 | 413
    readonly code: 'oversized' | 'malformed' | 'timeout' | 'cancelled'
    readonly detail: string
  }

/** Options controlling bounded HTTP request body reading. */
export interface ReadBoundedJsonOptions {
  /** Optional read deadline in milliseconds; omission disables read timeout. */
  readonly timeoutMs?: number
  /** Whether a `null` `request.body` falls back to `request.text()` instead of failing `400 malformed`. */
  readonly allowNullBody?: boolean
  /** Detail message used on `413 oversized` refusals. */
  readonly oversizedDetail?: string
}

/**
 * Read a bounded HTTP request body incrementally and parse it as a JSON object.
 * Cancels the underlying stream immediately upon exceeding `bound` bytes.
 * @param request - incoming HTTP request.
 * @param bound - maximum accepted UTF-8 byte count.
 * @param options - optional deadline, null-body handling, and refusal detail.
 * @returns parsed top-level object fields or a bounded HTTP refusal descriptor.
 */
export async function readBoundedJsonBody(
  request: Request,
  bound: number,
  options: ReadBoundedJsonOptions = {},
): Promise<BoundedJsonBodyResult> {
  const oversizedDetail = options.oversizedDetail ?? 'submission body exceeds the bound'
  const declaredLength = request.headers.get('content-length')
  if (declaredLength !== null && Number.isFinite(Number(declaredLength)) && Number(declaredLength) > bound) {
    await request.body?.cancel().catch((closedBody: unknown) => { void closedBody })
    return { ok: false, status: 413, code: 'oversized', detail: oversizedDetail }
  }
  let raw: string
  const reader = request.body?.getReader()
  if (reader === undefined) {
    if (!options.allowNullBody) {
      return { ok: false, status: 400, code: 'malformed', detail: 'the body is missing' }
    }
    raw = await request.text()
    if (Buffer.byteLength(raw, 'utf8') > bound) {
      return { ok: false, status: 413, code: 'oversized', detail: oversizedDetail }
    }
  } else {
    const cancelBody = (): void => { void reader.cancel().catch((closedBody: unknown) => { void closedBody }) }
    let timedOut = false
    const timeout = options.timeoutMs === undefined
      ? undefined
      : setTimeout(() => { timedOut = true; cancelBody() }, options.timeoutMs)
    request.signal.addEventListener('abort', cancelBody, { once: true })
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      if (request.signal.aborted) cancelBody()
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > bound) {
          await reader.cancel().catch((closedBody: unknown) => { void closedBody })
          return { ok: false, status: 413, code: 'oversized', detail: oversizedDetail }
        }
        chunks.push(chunk.value)
      }
    } catch (unreadableBody) {
      void unreadableBody
      return {
        ok: false,
        status: request.signal.aborted ? 408 : 400,
        code: request.signal.aborted ? 'cancelled' : 'malformed',
        detail: request.signal.aborted ? 'the request was cancelled' : 'the body could not be read',
      }
    } finally {
      if (timeout !== undefined) clearTimeout(timeout)
      request.signal.removeEventListener('abort', cancelBody)
      reader.releaseLock()
    }
    if (timedOut || request.signal.aborted) {
      return {
        ok: false,
        status: 408,
        code: timedOut ? 'timeout' : 'cancelled',
        detail: timedOut ? 'the request body timed out' : 'the request was cancelled',
      }
    }
    raw = Buffer.concat(chunks, size).toString('utf8')
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return { ok: false, status: 400, code: 'malformed', detail: 'the body is not JSON' }
  }
  const fields = bodyFields(body)
  if (fields === undefined) {
    return { ok: false, status: 400, code: 'malformed', detail: 'the body is not an object' }
  }
  return { ok: true, fields }
}
