/** Durable before/after image previews for one two-image change candidate. */
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PanelChangeFace } from './panel-view.ts'
import type { MapImageUrl } from './face.ts'
import { SourceEvidencePreview } from './SourceEvidencePreview.tsx'

/**
 * Both original observations behind one two-image change candidate.
 * @param props - change record, owning session id, image loader, and locale helper.
 * @returns before/after preview triggers.
 */
export function ChangeSource({ change, sessionId, imageUrl, t }: {
  readonly change: PanelChangeFace
  readonly sessionId: string
  readonly imageUrl: MapImageUrl | undefined
  readonly t: TranslateNS<'mapContainer'>
}): ReactNode {
  return (
    <span data-map-panel-change-sources="">
      <SourceEvidencePreview
        attachment={change.beforeAttachment}
        label={t('panel.change.before')}
        alt={t('panel.change.before')}
        sessionId={sessionId}
        imageUrl={imageUrl}
        t={t}
        variant="change"
      />
      <SourceEvidencePreview
        attachment={change.afterAttachment}
        label={t('panel.change.after')}
        alt={t('panel.change.after')}
        sessionId={sessionId}
        imageUrl={imageUrl}
        t={t}
        variant="change"
      />
    </span>
  )
}
