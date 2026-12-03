/**
 * Stable machine-readable failure codes for the P1 accessibility layer.
 * Every failure the contract, provider, run store, and coverage computation
 * report is an {@link AccessibilityError} whose model-visible text starts
 * with one of these codes; the code vocabulary is the contract and the text
 * after it is diagnostics. The provider-facing codes reuse the shared
 * provider/tool vocabulary (`PERMISSION_DENIED`, `RATE_LIMITED`,
 * `TEMPORARILY_UNAVAILABLE`, `METHOD_NOT_APPLICABLE`, `INCOMPLETE_COVERAGE`,
 * `OUTCOME_UNKNOWN`, `OPERATION_NOT_PUBLISHED`) so partial, unavailable, and
 * unknown outcomes stay distinguishable end to end. Codes are protocol
 * constants, not configuration.
 */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** The failure families the accessibility layer reports. */
export type AccessibilityErrorCode =
  | 'ACCESS_INVALID_INPUT'
  | 'ACCESS_NOT_FOUND'
  | 'ACCESS_CONFLICT'
  | 'ACCESS_STATE'
  | 'ACCESS_IO'
  | 'METHOD_NOT_APPLICABLE'
  | 'INCOMPLETE_COVERAGE'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMITED'
  | 'TEMPORARILY_UNAVAILABLE'
  | 'OUTCOME_UNKNOWN'
  | 'OPERATION_NOT_PUBLISHED'

/**
 * One accessibility failure with a stable code prefix in its model-visible
 * text. The text is `<code>: <diagnostics>` and never contains a host
 * absolute path.
 */
export class AccessibilityError extends HarnessError {
  /** Stable machine-readable failure code. */
  override readonly code: AccessibilityErrorCode
  constructor(code: AccessibilityErrorCode, message: string) {
    super(`${code}: ${message}`, code)
    this.name = 'AccessibilityError'
    this.code = code
  }
}

/** The internal control-flow signal a run worker raises at a cancel checkpoint. */
export class RunCancelled extends Error {
  constructor() {
    super('run cancelled at a worker checkpoint')
    this.name = 'RunCancelled'
  }
}

/**
 * Scrub a credential secret (raw and URL-encoded forms, plus vendor query
 * credential parameters) from a diagnostic string.
 * @param text - raw diagnostic text that may carry a request URL or secret.
 * @param secret - the vendor credential secret to redact.
 * @returns sanitized text with `[redacted]` replacing any credential material.
 */
export function redactCredentialText(text: string, secret: string): string {
  let sanitized = text.replace(/([?&](?:access_token|key|ak|tk)=)[^&\s#)'"]+/g, '$1[redacted]')
  if (secret.length > 0) {
    sanitized = sanitized.replaceAll(secret, '[redacted]')
    const uriEncoded = encodeURIComponent(secret)
    if (uriEncoded !== secret) sanitized = sanitized.replaceAll(uriEncoded, '[redacted]')
    const formEncoded = new URLSearchParams({ k: secret }).toString().slice(2)
    if (formEncoded !== secret && formEncoded !== uriEncoded) {
      sanitized = sanitized.replaceAll(formEncoded, '[redacted]')
    }
  }
  return sanitized
}

/**
 * Normalize a rejected transport call into a secret-free cancellation or
 * `TEMPORARILY_UNAVAILABLE` {@link AccessibilityError}. Caller cancellations
 * (`RunCancelled` or `AbortError`) keep their cancellation contract with any
 * embedded credential scrubbed; all other transport rejections become
 * `AccessibilityError('TEMPORARILY_UNAVAILABLE', ...)` without forwarding raw
 * causes.
 * @param vendor - short vendor label for diagnostics (for example `'mapbox'`).
 * @param error - the thrown transport error.
 * @param secret - the vendor credential secret to scrub from messages.
 * @param signal - optional caller signal to preserve cancellation semantics.
 * @returns never; always throws the normalized error.
 */
export function rethrowSanitizedTransportError(
  vendor: string,
  error: unknown,
  secret: string,
  signal?: AbortSignal,
): never {
  if (error instanceof RunCancelled || signal?.reason instanceof RunCancelled) {
    throw new RunCancelled()
  }
  const isAbort = (error instanceof Error && error.name === 'AbortError') || signal?.aborted === true
  const rawMessage = error instanceof Error ? error.message : String(error)
  const cleanMessage = redactCredentialText(rawMessage, secret)
  if (isAbort) {
    throw Object.assign(new Error(cleanMessage || 'The operation was aborted'), { name: 'AbortError' })
  }
  const excerpt = cleanMessage.replaceAll(/\s+/g, ' ').trim().slice(0, 200)
  throw new AccessibilityError(
    'TEMPORARILY_UNAVAILABLE',
    `${vendor} transport request failed${excerpt.length > 0 ? `: ${excerpt}` : ''}`,
  )
}
