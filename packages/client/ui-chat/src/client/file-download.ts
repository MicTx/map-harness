/** Request time-limited backend download links for Session-resolved file paths. */

import type { MarkdownFileDownloadLink } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Route key of the authenticated backend link-minting route; requests resolve it document-relative. */
export const FILE_DOWNLOAD_LINK_ENDPOINT = '/api/file/download-link'

/** Localized failure messages mapped from Host download-link refusal statuses. */
export interface FileDownloadErrorMessages {
  readonly notFound: string
  readonly tooLarge: string
  readonly failed: string
}

/**
 * Resolve one Markdown file path in the Session and request a backend download link.
 * @param sessionId - Viewed Session that scopes relative path resolution.
 * @param path - Decoded path from settled Markdown.
 * @param resolveFilePath - Live Session path resolver.
 * @param messages - Localized failure copy by status class.
 * @returns The minted absolute download URL, verified filename, and optional expiry.
 */
export async function requestSessionFileDownloadLink(
  sessionId: SessionId,
  path: string,
  resolveFilePath: (path: string) => string,
  messages: FileDownloadErrorMessages,
): Promise<MarkdownFileDownloadLink> {
  const endpoint = new URL(FILE_DOWNLOAD_LINK_ENDPOINT.slice(1), document.baseURI).href
  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: resolveFilePath(path), sessionId }),
    })
  } catch {
    throw new Error(messages.failed)
  }
  if (!response.ok) {
    if (response.status === 404) throw new Error(messages.notFound)
    if (response.status === 413) throw new Error(messages.tooLarge)
    throw new Error(messages.failed)
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new Error(messages.failed)
  }
  if (typeof payload !== 'object' || payload === null) throw new Error(messages.failed)
  const record = payload as {
    readonly url?: unknown
    readonly filename?: unknown
    readonly expiresAt?: unknown
    readonly bundled?: unknown
    readonly fileCount?: unknown
  }
  if (typeof record.url !== 'string' || record.url.length === 0 || typeof record.filename !== 'string' || record.filename.length === 0) {
    throw new Error(messages.failed)
  }
  const url = new URL(record.url, document.baseURI).href
  const expiresAt = typeof record.expiresAt === 'number' && Number.isFinite(record.expiresAt) ? record.expiresAt : undefined
  const bundled = typeof record.bundled === 'boolean' ? record.bundled : undefined
  const fileCount = typeof record.fileCount === 'number' && Number.isInteger(record.fileCount) && record.fileCount >= 0
    ? record.fileCount
    : undefined
  return {
    url,
    filename: record.filename,
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(bundled === undefined ? {} : { bundled }),
    ...(fileCount === undefined ? {} : { fileCount }),
  }
}
