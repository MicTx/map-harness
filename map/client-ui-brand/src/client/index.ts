/** Map Harness occupants for the generic browser-brand slots. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { MapHarnessMark, MapHarnessName } from './Brand.tsx'
import { normalizeDocumentTitle } from './edition.ts'

/** Required service: the UI slot registry. */
export const inject = ['slots']

/**
 * Fill the brand slots as declaration-aware registrations: the sidebar mark
 * and name plus the blank-session hero mark, so the whole product shows the
 * same map-pin identity, and normalize generic DSH fallback browser tab titles
 * to {@link BRAND_HEADLINE}.
 *
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.inject('sidebar.brand.mark', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark' }, MapHarnessMark)
      yield ctx.slots.register({ name: 'sidebar.brand.name' }, MapHarnessName)
    }))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, MapHarnessMark))
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    const applyTitle = (): void => {
      const normalized = normalizeDocumentTitle(document.title)
      if (document.title !== normalized) document.title = normalized
    }
    applyTitle()
    const target = document.querySelector('title') ?? document.head
    if (!target || typeof MutationObserver === 'undefined') return () => {}
    const observer = new MutationObserver(applyTitle)
    observer.observe(target, { childList: true, characterData: true, subtree: true })
    return () => { observer.disconnect() }
  })
}
