/**
 * Shared durable observation-image preview button and recoverable fetch state
 * for visual-proposal and visual-change candidates.
 * @module @map-harness/map-container/client/SourceEvidencePreview
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MapImageUrl } from './face.ts'

/** Props for {@link SourceEvidencePreview}. */
export interface SourceEvidencePreviewProps {
  readonly attachment: ImageAttachmentRef | null
  readonly label: string
  readonly alt: string
  readonly sessionId: string
  readonly imageUrl: MapImageUrl | undefined
  readonly t: TranslateNS<'mapContainer'>
  readonly variant: 'proposal' | 'change'
}

/**
 * Render one bounded attachment preview trigger, loading state, retryable failure alert, and image.
 * @param props - attachment reference, labels, session id, image loader, and variant styling marker.
 * @returns evidence preview markup.
 */
export function SourceEvidencePreview({
  attachment,
  label,
  alt,
  sessionId,
  imageUrl,
  t,
  variant,
}: SourceEvidencePreviewProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => { request.current?.abort() }, [])
  useEffect(() => {
    request.current?.abort()
    setSource(null)
    setFailed(false)
    setOpen(false)
  }, [attachment?.attachmentId])

  if (attachment === null) return <small>{t('panel.proposal.sourceUnavailable')}</small>
  if (imageUrl === undefined) return <small role="alert">{t('panel.proposal.sourceFailed')}</small>

  const view = (): void => {
    if (open && !failed) {
      setOpen(false)
      return
    }
    setOpen(true)
    if (source !== null || request.current !== null) return
    setFailed(false)
    const controller = new AbortController()
    request.current = controller
    void imageUrl(brandString<SessionId>(sessionId), attachment).then(url => {
      if (!controller.signal.aborted) setSource(url)
    }, () => {
      if (!controller.signal.aborted) setFailed(true)
    }).finally(() => {
      if (request.current === controller) request.current = null
    })
  }

  const evidenceAttr = variant === 'proposal'
    ? { 'data-map-panel-proposal-evidence': '' }
    : { 'data-map-panel-change-evidence': '' }
  const buttonAttr = variant === 'proposal'
    ? { 'data-map-panel-proposal-source': '' }
    : { 'data-map-panel-change-source': '' }
  const previewAttr = variant === 'proposal'
    ? { 'data-map-panel-proposal-preview': '' }
    : { 'data-map-panel-change-preview': '' }

  return (
    <span {...evidenceAttr}>
      <Button size="sm" variant="outline" type="button" {...buttonAttr} aria-expanded={open} onClick={view}>
        {label}
      </Button>
      {failed && <small role="alert">{t('panel.proposal.sourceFailed')}</small>}
      {open && (
        <div {...previewAttr}>
          {source === null && !failed
            ? <small role="status">{t('panel.proposal.sourceLoading')}</small>
            : source !== null && <img src={source} alt={alt} />}
        </div>
      )}
    </span>
  )
}
