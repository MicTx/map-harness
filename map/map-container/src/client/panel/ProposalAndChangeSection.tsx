/**
 * Visual proposal and visual change row/dialog UI subcomponents extracted from {@link ../LayerPanel.tsx}.
 *
 * @module @map-harness/map-container/client/panel/ProposalAndChangeSection
 */
import { useState, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, Input, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MapImageUrl } from '../face.ts'
import type { PanelRowFace } from '../panel-view.ts'
import { ProposalSource } from '../ProposalSource.tsx'
import { ChangeSource } from '../ChangeSource.tsx'

/** A visual proposal or change candidate row in the map panel. */
export type CandidateRowFace = Extract<PanelRowFace, { readonly kind: 'proposal' | 'change' }>

/** Locale key lookup for the four bounded visual-change kinds. */
export const CHANGE_KINDS: Readonly<Record<string, 'panel.change.kind.appeared' | 'panel.change.kind.disappeared' | 'panel.change.kind.modified' | 'panel.change.kind.uncertain'>> = {
  appeared: 'panel.change.kind.appeared',
  disappeared: 'panel.change.kind.disappeared',
  modified: 'panel.change.kind.modified',
  uncertain: 'panel.change.kind.uncertain',
}

/**
 * Resolve display name for any panel row variant.
 * @param row - panel row entry.
 * @returns layer or candidate display name.
 */
export function rowName(row: PanelRowFace): string {
  return row.kind === 'layer' ? row.layer.name : row.kind === 'proposal' ? row.proposal.name : row.change.name
}

/**
 * Resolve stable identifier for any panel row variant.
 * @param row - panel row entry.
 * @returns layer or candidate id.
 */
export function rowId(row: PanelRowFace): string {
  return row.kind === 'layer' ? row.layer.id : row.kind === 'proposal' ? row.proposal.id : row.change.id
}

/**
 * Determine whether a candidate row still awaits user review.
 * @param row - panel row entry.
 * @returns `true` when the row is a proposed/pending candidate.
 */
export function isPendingCandidate(row: PanelRowFace): row is CandidateRowFace {
  if (row.kind === 'layer') return false
  const status = row.kind === 'proposal' ? row.proposal.status : row.change.status
  return status === 'proposed' || status === 'pending'
}

/**
 * Filter rows by whitespace-delimited search tokens against each row's own name.
 * @param rows - flat row array.
 * @param search - user search input.
 * @returns matching rows in original order.
 */
export function rowsMatching<Row extends PanelRowFace>(rows: readonly Row[], search: string): readonly Row[] {
  const tokens = search.trim().toLowerCase().split(/\s+/u).filter(token => token.length > 0)
  return rows.filter(row => tokens.length === 0 || tokens.some(token => rowName(row).toLowerCase().includes(token)))
}

/**
 * Resolve localized status badge text for a candidate row or dialog.
 * @param status - stored candidate status string.
 * @param t - `mapContainer` translation helper.
 * @returns localized status label.
 */
export function candidateStatusLabel(status: string, t: TranslateNS<'mapContainer'>): string {
  return status === 'accepted' ? t('panel.proposal.accepted')
    : status === 'rejected' ? t('panel.proposal.rejected')
      : status === 'agent-applied' ? t('panel.proposal.agentApplied')
        : status === 'agent-dismissed' ? t('panel.proposal.agentDismissed') : t('panel.proposal.pending')
}

/** Props for {@link PendingRow}. */
export interface PendingRowProps {
  readonly row: CandidateRowFace
  readonly t: TranslateNS<'mapContainer'>
  readonly canWrite: boolean
  readonly onPreview: () => void
  readonly onConfirm: () => void
  readonly onCancel: () => void
  readonly onOpen: () => void
}

/**
 * Render one unresolved candidate in the explicit pending-review section.
 * @param props - row state and review callbacks.
 * @returns pending candidate table row.
 */
export function PendingRow({ row, t, canWrite, onPreview, onConfirm, onCancel, onOpen }: PendingRowProps): ReactNode {
  const candidate = row.kind === 'proposal' ? row.proposal : row.change
  return (
    <div role="row" data-map-panel-pending-row="" data-map-panel-proposal={row.kind === 'proposal' ? '' : undefined} data-map-panel-change={row.kind === 'change' ? '' : undefined} data-proposal-id={row.kind === 'proposal' ? candidate.id : undefined} data-change-id={row.kind === 'change' ? candidate.id : undefined} data-status={candidate.status}>
      <div role="cell" data-map-panel-pending-main="">
        <span data-map-panel-pending-swatch={row.kind} aria-hidden="true" />
        <span data-map-panel-pending-name="" title={candidate.name}>{candidate.name}</span>
        <Tag tone="warning">{candidateStatusLabel(candidate.status, t)}</Tag>
      </div>
      <div role="cell" data-map-panel-pending-actions="">
        <Button size="sm" variant="outline" onClick={onPreview}>{t('panel.pending.preview')}</Button>
        <Button size="sm" variant="primary" disabled={!canWrite} onClick={onConfirm}>{t('panel.pending.confirm')}</Button>
        <Button size="sm" variant="ghost" disabled={!canWrite} onClick={onCancel}>{t('panel.pending.cancel')}</Button>
        <Button size="sm" variant="ghost" type="button" data-map-panel-icon="" data-map-panel-proposal-select={row.kind === 'proposal' ? '' : undefined} data-map-panel-change-select={row.kind === 'change' ? '' : undefined} aria-haspopup="dialog" aria-label={t('panel.more', { name: candidate.name })} title={t('panel.more', { name: candidate.name })} onClick={onOpen}>⋯</Button>
      </div>
    </div>
  )
}

/** Props for {@link CandidateRow}. */
export interface CandidateRowProps {
  readonly row: PanelRowFace
  readonly t: TranslateNS<'mapContainer'>
  readonly onOpen: () => void
}

/**
 * Render one reviewed proposal or change candidate row.
 * @param props - row entry and dialog open handler.
 * @returns table row or `null` for non-candidate rows.
 */
export function CandidateRow({ row, t, onOpen }: CandidateRowProps): ReactNode {
  if (row.kind === 'layer') return null
  const candidate = row.kind === 'proposal' ? row.proposal : row.change
  return (
    <div role="row" data-map-panel-layer="" data-map-panel-proposal={row.kind === 'proposal' ? '' : undefined} data-map-panel-change={row.kind === 'change' ? '' : undefined} data-proposal-id={row.kind === 'proposal' ? candidate.id : undefined} data-change-id={row.kind === 'change' ? candidate.id : undefined} data-status={candidate.status}>
      <div data-map-panel-row="" data-mapbox-panel-row="">
        <span role="cell" data-map-panel-main-cell="">
        <span data-map-panel-handle="" aria-hidden="true" />
        <span data-map-panel-swatch="" data-kind="data" role="img" aria-label={t('panel.candidate.marker')}><span data-map-panel-badge="" style={{ background: '#86909c' }} /></span>
        <Button variant="ghost" size="sm" type="button" data-map-panel-name="" data-map-panel-proposal-select={row.kind === 'proposal' ? '' : undefined} data-map-panel-change-select={row.kind === 'change' ? '' : undefined} aria-haspopup="dialog" title={candidate.name} onClick={onOpen}><span>{candidate.name}</span></Button>
        <small data-map-panel-meta="">{candidateStatusLabel(candidate.status, t)}</small>
        </span>
        <span role="cell" data-map-panel-action-cell="">
        <span data-map-panel-actions="">
          <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-haspopup="dialog" aria-label={t('panel.more', { name: candidate.name })} title={t('panel.more', { name: candidate.name })} onClick={onOpen}>⋯</Button>
        </span>
        </span>
      </div>
    </div>
  )
}

/** Props for {@link CandidateDialog}. */
export interface CandidateDialogProps {
  readonly row: CandidateRowFace
  readonly t: TranslateNS<'mapContainer'>
  readonly sessionId: string
  readonly imageUrl: MapImageUrl | undefined
  readonly canWrite: boolean
  readonly onAccept: (name: string, note: string) => void
  readonly onReject: (name: string, note: string) => void
  readonly onClose: () => void
}

/**
 * Render review controls and imagery evidence for one proposal or change candidate.
 * @param props - candidate row details and accept/reject handlers.
 * @returns modal dialog element.
 */
export function CandidateDialog({ row, t, sessionId, imageUrl, canWrite, onAccept, onReject, onClose }: CandidateDialogProps): ReactNode {
  const candidate = row.kind === 'proposal' ? row.proposal : row.change
  const [name, setName] = useState(candidate.name)
  const [note, setNote] = useState(candidate.note)
  const pending = candidate.status === 'proposed' || candidate.status === 'pending'
  return (
    <Modal open title={candidate.name} closeLabel={t('panel.dialogClose')} onClose={onClose} className="map-layer-dialog" contentClassName="map-layer-dialog-content">
      <div data-map-candidate-dialog="" data-map-panel-proposal={row.kind === 'proposal' ? '' : undefined} data-map-panel-change={row.kind === 'change' ? '' : undefined} data-status={candidate.status}>
        <div data-map-layer-dialog-summary="">
          {row.kind === 'proposal' ? <Tag tone="info">{t('panel.proposal.targetLabel')}</Tag> : <Tag tone="info">{t(CHANGE_KINDS[row.change.kind] ?? 'panel.change.kind.uncertain')}</Tag>}
          <Tag tone={candidate.status === 'accepted' || candidate.status === 'agent-applied' ? 'success'
            : candidate.status === 'rejected' || candidate.status === 'agent-dismissed' ? 'neutral' : 'warning'}>{candidateStatusLabel(candidate.status, t)}</Tag>
          <small>{candidate.confidence === 'likely' ? t('panel.proposal.likely') : t('panel.proposal.uncertain')}</small>
          {candidate.humanEdited && <Tag tone="warning">{t('panel.proposal.edited')}</Tag>}
        </div>
        <p>{t('panel.proposal.probability')}</p>
        <div data-map-panel-candidate-evidence="">
          {row.kind === 'proposal'
            ? <ProposalSource proposal={row.proposal} sessionId={sessionId} imageUrl={imageUrl} t={t} />
            : <ChangeSource change={row.change} sessionId={sessionId} imageUrl={imageUrl} t={t} />}
        </div>
        {pending && (
          <div data-map-panel-proposal-editor={row.kind === 'proposal' ? '' : undefined} data-map-panel-change-editor={row.kind === 'change' ? '' : undefined}>
            <label><span>{t('panel.proposal.editName')}</span>
              <Input type="text" data-map-panel-proposal-name={row.kind === 'proposal' ? '' : undefined} data-map-panel-change-name={row.kind === 'change' ? '' : undefined} value={name} disabled={!canWrite} onInput={event => setName(event.currentTarget.value)} /></label>
            <label><span>{t('panel.proposal.editNote')}</span>
              <Input type="text" data-map-panel-proposal-note={row.kind === 'proposal' ? '' : undefined} data-map-panel-change-note={row.kind === 'change' ? '' : undefined} value={note} disabled={!canWrite} onInput={event => setNote(event.currentTarget.value)} /></label>
          </div>
        )}
        {pending && (
          <div data-map-panel-actions="">
            <Button disabled={!canWrite} onClick={() => onReject(name, note)}>{t('panel.proposal.reject')}</Button>
            <Button variant="primary" disabled={!canWrite} onClick={() => onAccept(name, note)}>{t('panel.proposal.accept')}</Button>
          </div>
        )}
      </div>
    </Modal>
  )
}
