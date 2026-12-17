/** Session-file sources and save feedback shared by file menus and delivery cards. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-api-workspace-files/remote'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { fileMediaUrl, pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import mime from 'mime'
import type { FileActions, FileActionSource } from '../types.ts'
import type { FileActionKey } from './locales.ts'

/** One Session file's original-byte source and whether its metadata read found the file. */
interface SessionFileSource {
  readonly source: FileActionSource & { readonly read: NonNullable<FileActionSource['read']> }
  readonly available: boolean
}

/** Original-file operations addressed by Session path, with completion feedback on `ctx.contextMenus`. */
export interface SessionFiles {
  /**
   * Read original bytes through the Session's authorized carrier.
   * @param sessionId - Session whose filesystem resolves `path`.
   * @param path - path as recorded by that Session.
   * @param mediaType - Blob type for the bytes.
   * @param unavailable - rejection message when the Session cannot read the file.
   * @returns a `FileActionSource.read` callback.
   */
  read(sessionId: SessionId, path: string, mediaType: string, unavailable: string): (signal: AbortSignal) => Promise<Blob>
  /**
   * Build an authorized original-byte source for one Session path.
   * @param sessionId - Session whose filesystem resolves `path`.
   * @param path - path as recorded by that Session.
   * @param signal - cancels the metadata read.
   * @returns the source and whether its metadata read found the file; rejects only when `signal` aborts.
   */
  source(sessionId: SessionId, path: string, signal: AbortSignal): Promise<SessionFileSource>
  /**
   * Save original bytes and announce completion; cancellation is silent.
   * @param source - original content.
   * @param mode - destination policy.
   * @returns after the success notice; rejects on read or write failure without a notice.
   */
  save(source: FileActionSource, mode: 'download' | 'saveAs'): Promise<void>
  /**
   * Download one Session file and announce success or failure; never rejects.
   * @param sessionId - Session whose filesystem resolves `path`.
   * @param path - path as recorded by that Session.
   * @returns after the gesture settles. Failed reads do not invoke the save operation.
   */
  readonly downloadSessionFile: (sessionId: SessionId, path: string) => Promise<void>
}

/**
 * Create Session-file operations bound to one plugin lifetime.
 * @param ctx - menu notices and authorized file-read services; disposal aborts pending reads and reveal requests.
 * @param actions - file-action owner.
 * @param t - localized feedback.
 * @returns operations shared by every contribution of the plugin.
 */
export function createSessionFiles(ctx: Context, actions: FileActions, t: (key: FileActionKey) => string): SessionFiles {
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'file actions: feedback lifetime')
  const save: SessionFiles['save'] = async (source, mode) => {
    const result = await actions.save(source, mode)
    lifetime.signal.throwIfAborted()
    if (result.status === 'cancelled') return
    let message: FileActionKey = 'menu.saved'
    if (result.status === 'requested') message = 'menu.downloadStarted'
    else if (mode === 'download') message = 'menu.downloaded'
    const revealLabel = t(document.documentElement.dataset.platform === 'darwin' ? 'menu.finder' : 'menu.reveal')
    ctx.contextMenus.notify(
      t(message),
      true,
      result.status !== 'saved' ? undefined : {
        label: revealLabel,
        failureLabel: t('path.revealError'),
        run: async () => {
          lifetime.signal.throwIfAborted()
          const opened = await ctx.remote.desktopFiles.open({ path: result.path, action: 'reveal' }, lifetime.signal)
          if (!opened.ok) throw new Error('File location unavailable')
        },
      },
    )
  }
  const read: SessionFiles['read'] = (sessionId, path, mediaType, unavailable) => async (signal) => {
    const result = await ctx.remote.workspaceFiles.readBytes(sessionId, path, {}, signal)
    if (!result.ok) throw new Error(unavailable)
    return new Blob([new Uint8Array(result.value.data)], { type: mediaType })
  }
  const source: SessionFiles['source'] = async (sessionId, path, signal) => {
    let absolutePath: string | undefined
    try {
      const result = await ctx.remote.workspaceFiles.stat(sessionId, path, signal)
      absolutePath = result.ok ? result.value.absolutePath : undefined
    } catch (_statFailed) {
      signal.throwIfAborted()
    }
    signal.throwIfAborted()
    const mediaType = mime.getType(path) ?? ''
    return {
      available: absolutePath !== undefined,
      source: {
        url: fileMediaUrl(document.baseURI, absolutePath ?? path) ?? path,
        name: pathPartsOf(path).name,
        mediaType,
        read: read(sessionId, path, mediaType, 'Original file unavailable'),
      },
    }
  }
  const downloadSessionFile: SessionFiles['downloadSessionFile'] = async (sessionId, path) => {
    const signal = lifetime.signal
    try {
      signal.throwIfAborted()
      const resolved = await source(sessionId, path, signal)
      if (resolved.available) {
        const blob = await resolved.source.read(signal)
        signal.throwIfAborted()
        await save({ ...resolved.source, read: () => Promise.resolve(blob) }, 'download')
        return
      }
    } catch (_downloadFailed) {
      if (signal.aborted) return
    }
    ctx.contextMenus.notify(t('menu.saveFailed'), false)
  }
  return { read, source, save, downloadSessionFile }
}
