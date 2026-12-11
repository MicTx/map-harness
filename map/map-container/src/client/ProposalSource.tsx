/** Durable observation-image preview for one visual candidate. */
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PanelProposalFace } from './panel-view.ts'
import type { MapImageUrl } from './face.ts'
import { SourceEvidencePreview } from './SourceEvidencePreview.tsx'

/**
 * One candidate's session-authorized source-image entry and preview.
 * @param props - proposal record, owning session id, image loader, and locale helper.
 * @returns source evidence preview button and collapsible image.
 */
export function ProposalSource({ proposal, sessionId, imageUrl, t }: {
  readonly proposal: PanelProposalFace
  readonly sessionId: string
  readonly imageUrl: MapImageUrl | undefined
  readonly t: TranslateNS<'mapContainer'>
}): ReactNode {
  return (
    <SourceEvidencePreview
      attachment={proposal.sourceAttachment}
      label={t('panel.proposal.viewSource')}
      alt={t('panel.proposal.sourceAlt', { name: proposal.name })}
      sessionId={sessionId}
      imageUrl={imageUrl}
      t={t}
      variant="proposal"
    />
  )
}
