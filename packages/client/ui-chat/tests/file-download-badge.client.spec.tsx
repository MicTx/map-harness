// @vitest-environment jsdom
/** Session file download link client helper and ChatView Markdown delegate integration. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { MarkdownDelegateProvider, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { requestSessionFileDownloadLink } from '../src/client/file-download.ts'
import { en, zh } from '../src/client/locale.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SESSION_ID = brandString<SessionId>('session-dl-test')
const MESSAGES = {
  notFound: en['fileDownload.notFound'],
  tooLarge: en['fileDownload.tooLarge'],
  failed: en['fileDownload.failed'],
}

describe('requestSessionFileDownloadLink', () => {
  it('posts resolved path and sessionId and resolves relative external URL against document.baseURI', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        ok: true,
        url: 'downloads/token12345678901234567890123456/report.pdf',
        filename: 'report.pdf',
        expiresAt: 1_900_000_000_000,
      }),
    )
    const link = await requestSessionFileDownloadLink(
      SESSION_ID,
      'out/report.pdf',
      path => `/workspace/${path}`,
      MESSAGES,
    )
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(typeof url).toBe('string')
    expect(new URL(url as string).pathname).toBe('/api/file/download-link')
    expect(init?.method).toBe('POST')
    expect(typeof init?.body).toBe('string')
    expect(JSON.parse(init?.body as string)).toEqual({ path: '/workspace/out/report.pdf', sessionId: SESSION_ID })
    expect(link).toEqual({
      url: new URL('downloads/token12345678901234567890123456/report.pdf', document.baseURI).href,
      filename: 'report.pdf',
      expiresAt: 1_900_000_000_000,
    })
  })

  it('parses optional bundled and fileCount metadata returned for multi-file and directory archives', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        ok: true,
        url: 'downloads/token12345678901234567890123456/roads.gdb.zip',
        filename: 'roads.gdb.zip',
        expiresAt: 1_900_000_000_000,
        bundled: true,
        fileCount: 6,
      }),
    )
    const link = await requestSessionFileDownloadLink(
      SESSION_ID,
      'data/roads.gdb',
      path => `/workspace/${path}`,
      MESSAGES,
    )
    expect(link).toEqual({
      url: new URL('downloads/token12345678901234567890123456/roads.gdb.zip', document.baseURI).href,
      filename: 'roads.gdb.zip',
      expiresAt: 1_900_000_000_000,
      bundled: true,
      fileCount: 6,
    })
    expect(zh['fileDownload.bundledStarted']).toContain('{name}')
    expect(zh['fileDownload.bundledStarted']).toContain('{count}')
    expect(en['fileDownload.bundledStarted']).toContain('{name}')
    expect(en['fileDownload.bundledStarted']).toContain('{count}')
  })

  it.each([
    [404, MESSAGES.notFound],
    [413, MESSAGES.tooLarge],
    [403, MESSAGES.failed],
    [500, MESSAGES.failed],
  ])('maps HTTP %d refusal to localized message', async (status, expected) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('err', { status }))
    await expect(
      requestSessionFileDownloadLink(SESSION_ID, 'missing.txt', path => `/ws/${path}`, MESSAGES),
    ).rejects.toThrow(expected)
  })

  it('rejects network failures and malformed payloads with localized fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('offline'))
    await expect(
      requestSessionFileDownloadLink(SESSION_ID, 'a.txt', path => `/ws/${path}`, MESSAGES),
    ).rejects.toThrow(MESSAGES.failed)

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('not-json', { status: 200 }))
    await expect(
      requestSessionFileDownloadLink(SESSION_ID, 'a.txt', path => `/ws/${path}`, MESSAGES),
    ).rejects.toThrow(MESSAGES.failed)

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ ok: true, url: '' }))
    await expect(
      requestSessionFileDownloadLink(SESSION_ID, 'a.txt', path => `/ws/${path}`, MESSAGES),
    ).rejects.toThrow(MESSAGES.failed)
  })

  it('connects Markdown inline download badge to backend link minting and outcome feedback', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        ok: true,
        url: 'downloads/tok123/report.txt',
        filename: 'report.txt',
        expiresAt: Date.now() + 600_000,
      }),
    )
    const clicked: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.href)
    })
    const onOutcome = vi.fn()

    const view = render(
      <MarkdownDelegateProvider
        openFile={vi.fn()}
        fileDownload={{
          requestLink: path => requestSessionFileDownloadLink(SESSION_ID, path, p => `/ws/${p}`, MESSAGES),
          onOutcome,
          labels: {
            download: name => zh['fileDownload.badge'].replace('{name}', name),
            downloading: name => zh['fileDownload.downloading'].replace('{name}', name),
          },
        }}
      >
        <MarkdownText
          text={'查看 [report.txt](out/report.txt)'}
          labels={{ code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' }}
        />
      </MarkdownDelegateProvider>,
    )

    fireEvent.click(view.getByRole('button', { name: '下载 report.txt' }))
    await waitFor(() => { expect(onOutcome).toHaveBeenCalledOnce() })
    expect(clicked).toEqual([new URL('downloads/tok123/report.txt', document.baseURI).href])
    const outcome = onOutcome.mock.calls[0]?.[0] as { ok: boolean; link?: { filename: string; url: string } } | undefined
    expect(outcome?.ok).toBe(true)
    expect(outcome?.link?.filename).toBe('report.txt')
    expect(outcome?.link?.url).toBe(clicked[0])
  })
})
