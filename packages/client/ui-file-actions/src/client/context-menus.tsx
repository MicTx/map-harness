/** Original-file menu contributions owned by the file-action capability. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { FileActions, FileActionSource } from '../types.ts'
import mime from 'mime'
import type { FileActionKey } from './locales.ts'
import type { SessionFiles } from './session-files.ts'

/**
 * Register original-byte operations without requiring an application-opening plugin.
 * @param ctx - menu service.
 * @param actions - file-action owner.
 * @param files - Session-file sources and save feedback shared with delivery cards.
 * @param t - localized labels and feedback.
 */
export function registerFileMenus(ctx: Context, actions: FileActions, files: SessionFiles, t: (key: FileActionKey) => string): void {
  const copy = async (source: FileActionSource): Promise<void> => {
    await actions.copyImage(source)
    ctx.contextMenus.notify(t('menu.copied'), true)
  }
  ctx.effect(() => ctx.contextMenus.register({
    id: 'file-actions.file', target: 'file', order: 200,
    resolve: async ({ sessionId, path }, signal) => {
      const { source, available } = await files.source(sessionId, path, signal)
      const mediaType = source.mediaType ?? ''
      return [
        ...mediaType.startsWith('image/') ? [
          { id: 'copyImage', icon: { key: 'file-actions.copy' }, separatorBefore: true, failureLabel: t('menu.copyFailed'),
            label: t('menu.copyImage'), disabled: !available, run: () => copy(source) },
        ] : [],
        ...mediaType.startsWith('image/') || !actions.canSaveAs ? [
          { id: 'download', icon: { key: 'file-actions.download' },
            label: t('menu.download'), disabled: !available, run: () => files.downloadSessionFile(sessionId, path) },
        ] : [],
        ...actions.canSaveAs ? [
          { id: 'saveAs', icon: { key: 'file-actions.save' }, failureLabel: t('menu.saveFailed'), label: t('menu.saveAs'),
            disabled: !available, run: () => files.save(source, 'saveAs') },
        ] : [],
      ]
    },
  }), 'file actions: file menu')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'file-actions.image', target: 'image', order: 100,
    resolve: (target) => {
      const { sessionId, path } = target
      const name = target.name ?? path?.split(/[\\/]/u).pop()
      const mediaType = target.mediaType || mime.getType(name ?? target.url) || undefined
      const source: FileActionSource = {
        ...target,
        ...(name === undefined ? {} : { name }),
        ...(mediaType === undefined ? {} : { mediaType }),
        ...(path === undefined || sessionId === undefined ? {} : { read: files.read(sessionId, path, mediaType ?? '', 'Original image unavailable') }),
      }
      return [
        { id: 'copy', icon: { key: 'file-actions.copy' }, failureLabel: t('menu.copyFailed'), label: t('menu.copyImage'), run: () => copy(source) },
        { id: 'download', icon: { key: 'file-actions.download' }, failureLabel: t('menu.saveFailed'), label: t('menu.download'), run: () => files.save(source, 'download') },
        ...actions.canSaveAs ? [
          { id: 'saveAs', icon: { key: 'file-actions.save' }, failureLabel: t('menu.saveFailed'), label: t('menu.saveAs'),
            run: () => files.save(source, 'saveAs') },
        ] : [],
      ]
    },
  }), 'file actions: image menu')
}
