/** Browser download of a verified catalog response using its server-supplied filename. */
import type { ArtifactRefusalCode } from '../artifact-route.ts'

/** Whether a file was handed to the browser or the read failed. */
export type ArtifactDownloadOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: ArtifactRefusalCode | 'network' | 'invalid-response' }

function refusalOf(status: number): ArtifactDownloadOutcome {
  switch (status) {
    case 400: return { ok: false, code: 'unknown-session' }
    case 403: return { ok: false, code: 'unauthorized' }
    case 404: return { ok: false, code: 'unknown-ref' }
    case 409: return { ok: false, code: 'digest-mismatch' }
    default: return { ok: false, code: 'invalid-response' }
  }
}

function safeFilename(name: string | undefined): name is string {
  return name !== undefined && name !== '' && name !== '.' && name !== '..' && !/[\p{Cc}\p{Cf}/\\]/u.test(name)
}

function filenameOf(disposition: string | null): string | undefined {
  if (disposition === null) return undefined
  const match = /^attachment;\s*filename="([^"\\]+)"(?:;\s*filename\*=UTF-8''([^;]+))?$/iu.exec(disposition)
  const extended = match?.[2]
  if (extended !== undefined) {
    try {
      const name = decodeURIComponent(extended)
      if (safeFilename(name)) return name
    } catch (_invalidFilename) {
      return undefined
    }
  }
  const name = match?.[1]
  return safeFilename(name) ? name : undefined
}

/**
 * Read and hand off the exact version from a single authorized GET.
 * @param sessionId - the session that owns the catalog version.
 * @param ref - exact resource or artifact version.
 * @returns the browser handoff or a stable failure code.
 */
export async function downloadMapArtifact(sessionId: string, ref: string): Promise<ArtifactDownloadOutcome> {
  try {
    const query = new URLSearchParams({ session: sessionId, ref })
    const response = await fetch(`/api/map/artifact?${query}`)
    if (!response.ok) return refusalOf(response.status)
    const filename = filenameOf(response.headers.get('content-disposition'))
    if (filename === undefined) return { ok: false, code: 'invalid-response' }

    const href = URL.createObjectURL(await response.blob())
    const anchor = document.createElement('a')
    anchor.href = href
    anchor.download = filename
    try {
      document.body.append(anchor)
      anchor.click()
    } finally {
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(href), 0)
    }
    return { ok: true }
  } catch (_downloadError) {
    return { ok: false, code: 'network' }
  }
}
