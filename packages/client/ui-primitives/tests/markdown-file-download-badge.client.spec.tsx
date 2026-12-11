// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarkdownDelegateProvider, type MarkdownFileDownload, type MarkdownFileDownloadLink } from '../src/client/index.ts'
import { MarkdownText } from './markdown-test-components.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeFileDownload(overrides: Partial<MarkdownFileDownload> = {}): MarkdownFileDownload {
  return {
    requestLink: vi.fn(async (path: string) => ({
      url: `http://127.0.0.1/downloads/tok123/${encodeURIComponent(path.split('/').pop() ?? 'file')}`,
      filename: path.split('/').pop() ?? 'file',
      expiresAt: Date.now() + 600_000,
    })),
    onOutcome: vi.fn(),
    labels: {
      download: name => `Download ${name}`,
      downloading: name => `Downloading ${name}`,
    },
    ...overrides,
  }
}

describe('InlineFileDownloadBadge in Markdown', () => {
  it('omits download badges when fileDownload is not provided', () => {
    const view = render(
      <MarkdownDelegateProvider openFile={vi.fn()}>
        <MarkdownText text={'[report.pdf](out/report.pdf)'} />
      </MarkdownDelegateProvider>,
    )
    expect(view.container.querySelector('[data-file-download-badge]')).toBeNull()
  })

  it('renders a sibling download badge after text file links and skips pure-image and HTTP links', () => {
    const fileDownload = makeFileDownload()
    const view = render(
      <MarkdownDelegateProvider openFile={vi.fn()} fileDownload={fileDownload}>
        <MarkdownText text={'[report.pdf](out/report.pdf#L12) · [Web](https://example.com) · [![diagram](https://example.com/a.png)](out/a.png)'} />
      </MarkdownDelegateProvider>,
    )
    const badges = view.container.querySelectorAll('[data-file-download-badge]')
    expect(badges).toHaveLength(1)
    const badge = badges[0]!
    expect(badge.getAttribute('data-file-download-badge')).toBe('out/report.pdf')
    expect(badge.getAttribute('aria-label')).toBe('Download report.pdf')
    const link = view.getByRole('button', { name: 'report.pdf' })
    expect(link.parentElement?.tagName).toBe('P')
    expect(badge.parentElement).toBe(link.parentElement)
  })

  it('renders a download badge after resolved inline-code file mentions and skips inert code', () => {
    const fileDownload = makeFileDownload()
    const view = render(
      <MarkdownDelegateProvider openFile={vi.fn()} fileDownload={fileDownload}>
        <MarkdownText
          text={'Check `report.txt` and `inert.txt`.'}
          fileMentions={{
            resolve: value => value === 'report.txt'
              ? { open: vi.fn(), label: 'Open report.txt', title: 'out/report.txt', path: '/ws/out/report.txt' }
              : undefined,
          }}
        />
      </MarkdownDelegateProvider>,
    )
    const badges = view.container.querySelectorAll('[data-file-download-badge]')
    expect(badges).toHaveLength(1)
    expect(badges[0]!.getAttribute('data-file-download-badge')).toBe('/ws/out/report.txt')
    expect(badges[0]!.getAttribute('aria-label')).toBe('Download report.txt')
  })

  it('mints a backend link on click, triggers anchor download, prevents double-clicks, and reuses unexpired link', async () => {
    const pending = Promise.withResolvers<MarkdownFileDownloadLink>()
    const requestLink = vi.fn(() => pending.promise)
    const onOutcome = vi.fn()
    const clicks: { href: string; download: string }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push({ href: this.href, download: this.download })
    })

    const view = render(
      <MarkdownDelegateProvider openFile={vi.fn()} fileDownload={makeFileDownload({ requestLink, onOutcome })}>
        <MarkdownText text={'[report.pdf](out/report.pdf)'} />
      </MarkdownDelegateProvider>,
    )
    const badge = view.getByRole('button', { name: 'Download report.pdf' }) as HTMLButtonElement

    fireEvent.click(badge)
    fireEvent.click(badge)
    expect(requestLink).toHaveBeenCalledExactlyOnceWith('out/report.pdf')
    expect(badge.disabled).toBe(true)
    expect(badge.getAttribute('aria-busy')).toBe('true')
    expect(badge.getAttribute('data-state')).toBe('loading')

    const link: MarkdownFileDownloadLink = {
      url: 'http://127.0.0.1/downloads/abc/report.pdf',
      filename: 'report.pdf',
      expiresAt: Date.now() + 600_000,
    }
    await act(async () => { pending.resolve(link) })

    await waitFor(() => { expect(badge.getAttribute('data-state')).toBe('ready') })
    expect(badge.disabled).toBe(false)
    expect(badge.getAttribute('data-download-url')).toBe(link.url)
    expect(clicks).toEqual([{ href: link.url, download: 'report.pdf' }])
    expect(onOutcome).toHaveBeenCalledWith({ ok: true, link })

    // Second click reuses cached unexpired link without re-minting.
    fireEvent.click(badge)
    expect(requestLink).toHaveBeenCalledOnce()
    expect(clicks).toHaveLength(2)
  })

  it('re-mints when a cached link is expired and reports errors without locking retry', async () => {
    const requestLink = vi.fn<MarkdownFileDownload['requestLink']>()
      .mockRejectedValueOnce(new Error('File not found'))
      .mockResolvedValueOnce({
        url: 'http://127.0.0.1/downloads/expired/a.txt',
        filename: 'a.txt',
        expiresAt: Date.now() - 1000,
      })
      .mockResolvedValueOnce({
        url: 'http://127.0.0.1/downloads/fresh/a.txt',
        filename: 'a.txt',
        expiresAt: Date.now() + 600_000,
      })
    const onOutcome = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const view = render(
      <MarkdownDelegateProvider openFile={vi.fn()} fileDownload={makeFileDownload({ requestLink, onOutcome })}>
        <MarkdownText text={'[a.txt](a.txt)'} />
      </MarkdownDelegateProvider>,
    )
    const badge = view.getByRole('button', { name: 'Download a.txt' }) as HTMLButtonElement

    fireEvent.click(badge)
    await waitFor(() => { expect(badge.getAttribute('data-state')).toBe('error') })
    expect(badge.disabled).toBe(false)
    expect(onOutcome).toHaveBeenCalledWith({ ok: false, path: 'a.txt', reason: 'File not found' })

    fireEvent.click(badge)
    await waitFor(() => { expect(badge.getAttribute('data-download-url')).toBe('http://127.0.0.1/downloads/expired/a.txt') })
    fireEvent.click(badge)
    await waitFor(() => { expect(badge.getAttribute('data-download-url')).toBe('http://127.0.0.1/downloads/fresh/a.txt') })
    expect(requestLink).toHaveBeenCalledTimes(3)
  })

  it('exposes data-download-bundled and forwards bundled metadata when a multi-file ZIP is minted', async () => {
    const link: MarkdownFileDownloadLink = {
      url: 'http://127.0.0.1/downloads/zip123/roads.zip',
      filename: 'roads.zip',
      expiresAt: Date.now() + 600_000,
      bundled: true,
      fileCount: 4,
    }
    const onOutcome = vi.fn()
    const clicks: { href: string; download: string }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push({ href: this.href, download: this.download })
    })

    const view = render(
      <MarkdownDelegateProvider
        openFile={vi.fn()}
        fileDownload={makeFileDownload({ requestLink: vi.fn(async () => link), onOutcome })}
      >
        <MarkdownText text={'[roads.shp](data/roads.shp)'} />
      </MarkdownDelegateProvider>,
    )
    const badge = view.getByRole('button', { name: 'Download roads.shp' }) as HTMLButtonElement
    expect(badge.getAttribute('data-download-bundled')).toBeNull()

    fireEvent.click(badge)
    await waitFor(() => { expect(badge.getAttribute('data-state')).toBe('ready') })
    expect(badge.getAttribute('data-download-bundled')).toBe('true')
    expect(clicks).toEqual([{ href: link.url, download: 'roads.zip' }])
    expect(onOutcome).toHaveBeenCalledWith({ ok: true, link })
  })

  it('suppresses download badges while Markdown is streaming', () => {
    const view = render(
      <MarkdownDelegateProvider openFile={vi.fn()} fileDownload={makeFileDownload()}>
        <MarkdownText text={'[report.pdf](out/report.pdf)\n\n'} streaming />
      </MarkdownDelegateProvider>,
    )
    expect(view.container.querySelector('[data-file-download-badge]')).toBeNull()
  })
})
