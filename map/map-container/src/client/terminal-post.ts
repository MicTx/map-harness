/**
 * Bounded terminal-action POST helper shared by observation capture and map-use fencing.
 * @module @map-harness/map-container/client/terminal-post
 */

/**
 * Post one terminal action to a same-origin route without extending its original deadline.
 * @param route - target endpoint path.
 * @param body - JSON-serializable action payload.
 * @param expiresAtMs - absolute epoch deadline in milliseconds.
 * @param timeoutMessage - DOMException message used when the remaining budget expires.
 * @returns HTTP response, or `undefined` when the deadline expired or the request failed.
 */
export async function postTerminalRequest(
  route: string,
  body: unknown,
  expiresAtMs: number,
  timeoutMessage: string,
): Promise<Response | undefined> {
  const remaining = expiresAtMs - Date.now()
  if (remaining <= 0) return undefined
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException(timeoutMessage, 'TimeoutError')), remaining)
  try {
    return await fetch(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
