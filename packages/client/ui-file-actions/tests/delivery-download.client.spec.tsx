// @vitest-environment jsdom
/** Delivery-card download: Session-path reads, platform feedback, failure without writes, and gesture serialization. */
import { act, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ContextMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { apply } from '../src/client/index.ts'
import type { DesktopFileActions, FileSaveResult } from '../src/types.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

const PATH = 'out/report.pdf'
const BYTES = { ok: true as const, value: { data: [37, 80, 68, 70] } }

async function mount(desktop?: DesktopFileActions) {
  vi.stubGlobal('dshDesktop', desktop === undefined ? undefined : { fileActions: desktop })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const { ctx } = runtime
  await runtime.declare({ 'deliverables.file.actions': { kind: 'list', scope: 'session' } })
  const notify = vi.fn<ContextMenus['notify']>()
  ctx.provide('contextMenus', { register: () => () => {}, notify } as never)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  const stat = vi.fn(async () => ({ ok: true as const, value: { absolutePath: '/workspace/out/report.pdf' } }))
  const readBytes = vi.fn(async (_sessionId: SessionId, _path: string, _options: object, _signal: AbortSignal) => BYTES)
  const openDesktopFile = vi.fn(async () => ({ ok: true as const, value: undefined }))
  runtime.remote.provideNamespaces({
    desktopFiles: { open: openDesktopFile },
    workspaceFiles: { stat, readBytes },
  })
  const feature = await runtime.mount({ apply })
  const sessionId = await runtime.sessions.add({ id: 'viewed' })
  const session = runtime.sessions.retain(sessionId)
  await session.ready
  const { view } = runtime.renderSlot('deliverables.file.actions', {
    actionUrl: 'api/present.open', path: PATH, available: false, pending: false, onAction: vi.fn(),
  }, { session })
  return { ctx, feature, sessionId, notify, stat, readBytes, openDesktopFile,
    button: () => view.getByRole<HTMLButtonElement>('button', { name: 'Download report.pdf' }) }
}

it('reads the delivered path through its Session and requests a Web download', async () => {
  const { ctx, sessionId, notify, stat, readBytes, button } = await mount()
  const save = vi.spyOn(ctx.fileActions, 'save').mockImplementation(async (source) => {
    const blob = await source.read!(new AbortController().signal)
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]))
    return { status: 'requested' }
  })
  fireEvent.click(button())
  await waitFor(() => { expect(notify).toHaveBeenCalledWith('Download started', true, undefined) })
  expect(stat).toHaveBeenCalledWith(sessionId, PATH, expect.any(AbortSignal))
  expect(readBytes).toHaveBeenCalledWith(sessionId, PATH, {}, expect.any(AbortSignal))
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'report.pdf', mediaType: 'application/pdf' }), 'download')
  expect(button().disabled).toBe(false)
})

it.each([['darwin', 'Show in Finder'], ['win32', 'Show in folder']])('saves on %s and offers %s', async (platform, revealLabel) => {
  const root = document.documentElement
  const previous = root.getAttribute('data-platform')
  root.dataset.platform = platform
  onTestFinished(() => {
    if (previous === null) root.removeAttribute('data-platform')
    else root.setAttribute('data-platform', previous)
  })
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = vi.fn(() => 'blob:delivery')
    static override revokeObjectURL = vi.fn()
  })
  const desktop: DesktopFileActions = {
    save: vi.fn(async () => ({ status: 'saved' as const, path: '/Users/me/Downloads/report.pdf' })),
    readClipboardImage: vi.fn(),
  }
  const { notify, openDesktopFile, button } = await mount(desktop)
  fireEvent.click(button())
  await waitFor(() => { expect(notify).toHaveBeenCalledOnce() })
  expect(desktop.save).toHaveBeenCalledWith({ url: 'blob:delivery', mode: 'download', name: 'report.pdf', mediaType: 'application/pdf' })
  const [label, success, reveal] = notify.mock.calls[0]!
  expect([label, success, reveal?.label]).toEqual(['Download complete', true, revealLabel])
  await reveal?.run()
  expect(openDesktopFile).toHaveBeenCalledWith({ path: '/Users/me/Downloads/report.pdf', action: 'reveal' }, expect.any(AbortSignal))
})

it.each(['stat', 'readBytes'] as const)('reports a failed %s call without invoking save', async (method) => {
  const mounted = await mount()
  const { ctx, notify, button } = mounted
  mounted[method].mockRejectedValueOnce(new Error('File unavailable'))
  const save = vi.spyOn(ctx.fileActions, 'save')
  fireEvent.click(button())
  await waitFor(() => { expect(notify).toHaveBeenCalledWith('Could not save. Check the source and destination, then retry.', false) })
  expect(save).not.toHaveBeenCalled()
  expect(button().disabled).toBe(false)
})

it('disables the button while a download is in flight and ignores repeated clicks', async () => {
  const { ctx, notify, button } = await mount()
  const pending = Promise.withResolvers<FileSaveResult>()
  const save = vi.spyOn(ctx.fileActions, 'save').mockReturnValue(pending.promise)
  try {
    act(() => { button().click(); button().click() })
    expect(button().disabled).toBe(true)
    expect(button().getAttribute('aria-busy')).toBe('true')
    await waitFor(() => { expect(save).toHaveBeenCalledOnce() })
    fireEvent.click(button())
  } finally {
    await act(async () => { pending.resolve({ status: 'requested' }) })
  }
  await waitFor(() => { expect(button().disabled).toBe(false) })
  expect(button().hasAttribute('aria-busy')).toBe(false)
  expect(save).toHaveBeenCalledOnce()
  expect(notify).toHaveBeenCalledOnce()
})

it('aborts an in-flight read on unload and discards a late result', async () => {
  const { ctx, feature, notify, readBytes, button } = await mount()
  const pending = Promise.withResolvers<typeof BYTES>()
  readBytes.mockReturnValueOnce(pending.promise)
  const save = vi.spyOn(ctx.fileActions, 'save')
  fireEvent.click(button())
  try {
    await waitFor(() => { expect(readBytes).toHaveBeenCalledOnce() })
    const signal = readBytes.mock.calls[0]![3]
    expect(signal.aborted).toBe(false)
    await feature.dispose()
    expect(signal.aborted).toBe(true)
  } finally {
    await act(async () => { pending.resolve(BYTES) })
  }
  expect(save).not.toHaveBeenCalled()
  expect(notify).not.toHaveBeenCalled()
})
