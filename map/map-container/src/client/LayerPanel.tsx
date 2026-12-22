/**
 * The resident map panel hosts imagery, layers, and annotations in tabs.
 * Standalone surfaces remain available for focused tests and audit fixtures.
 * Section subcomponents live under `./panel/*`.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { UseResource } from '@deepseek-ai/dsh-client-resources/client'
import type { MapContainerWire } from './state.ts'
import type { MapOccurrence, MapImageUrl } from './face.ts'
import type { PanelSubmit } from './gesture-submit.ts'
import type { PanelChange, PanelChangeSubmit } from './change-submit.ts'
import { PANEL_TEXT_VERSION, serializePanelRequestText, type PanelExportFormat } from './panel-request.ts'
import {
  panelBulkStateChange,
  panelClearOrder,
  panelFacesOf,
  panelRowsOf,
  type PanelLayerFace,
  type PanelProposalFace,
  type PanelChangeFace,
} from './panel-view.ts'
import { VISUAL_CHANGE_LAYER_ID, VISUAL_PROPOSAL_LAYER_ID } from '../comparison-limits.ts'
import type { WaybackCatalogOwner } from './wayback-catalog.ts'
import type { ResizeDirection } from './panel-geometry.ts'
import { PanelWorkbench } from './Workbench.tsx'
import { Button, IconChevronRightOutlineMedium, SegmentedTabs, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { downloadMapArtifact } from './artifact-download.ts'
import { AnnotationSection } from './panel/AnnotationSection.tsx'
import { BasemapSection } from './panel/BasemapSection.tsx'
import { LayerListSection, LayersIcon } from './panel/LayerListSection.tsx'
import { usePanelGeometry } from './panel/usePanelGeometry.ts'
import {
  CandidateDialog,
  isPendingCandidate,
  rowId,
  rowsMatching,
  type CandidateRowFace,
} from './panel/ProposalAndChangeSection.tsx'

const PANEL_TABS = ['imagery', 'ai', 'annotation'] as const
const RESIZE_DIRECTIONS: readonly ResizeDirection[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']
type PanelTab = typeof PANEL_TABS[number]

/** Panel props: the wire, identity, occurrence, locale, and both write seams. */
export interface LayerPanelProps {
  readonly surface?: 'all' | 'unified' | 'ai' | 'annotation' | 'imagery'
  readonly open?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly liveViewport?: import('./gesture.ts').GestureCameraSnapshot | null
  readonly wire: MapContainerWire
  readonly sessionId: string
  readonly occurrenceKey: string
  readonly occurrence: () => MapOccurrence | null
  readonly t: TranslateNS<'mapContainer'>
  readonly useResource: UseResource
  readonly changeSubmit: PanelChangeSubmit | undefined
  readonly panelSubmit: PanelSubmit | undefined
  readonly imageUrl: MapImageUrl | undefined
  readonly waybackCatalog?: WaybackCatalogOwner | undefined
}

/**
 * Render the resident map panel card: one title bar that collapses the card
 * and starts a pointer drag, and its three tabbed surfaces.
 * @param props - see {@link LayerPanelProps}.
 * @returns the panel card, collapsed to its title bar when closed.
 */
export function LayerPanel({ surface = 'all', open: openProp, onOpenChange, wire, sessionId, occurrenceKey, occurrence, t, useResource, changeSubmit, panelSubmit, imageUrl, waybackCatalog }: LayerPanelProps): ReactNode {
  const unifiedSurface = surface === 'unified'
  const [activeTab, setActiveTab] = useState<PanelTab>('ai')
  const aiSurface = surface === 'ai' || surface === 'all' || unifiedSurface
  const annotationSurface = surface === 'annotation' || surface === 'all' || unifiedSurface
  const imagerySurface = surface === 'imagery' || surface === 'all' || unifiedSurface
  const showLayerMeta = !unifiedSurface && (surface === 'ai' || surface === 'all')
  const [openState, setOpenState] = useState(true)
  const open = openProp ?? openState
  const setOpen = (next: boolean): void => {
    setOpenState(next)
    onOpenChange?.(next)
  }
  const [search, setSearch] = useState('')
  const [dialogFor, setDialogFor] = useState<string | null>(null)
  const [tableFor, setTableFor] = useState<string | null>(null)
  const [attributePage, setAttributePage] = useState(0)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const acknowledgedRevision = useRef(wire.revision)
  const [notice, setNotice] = useState<{ readonly ok: boolean; readonly text: string } | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const { panelRect, startPanelGesture } = usePanelGeometry(panelRef, unifiedSurface, open)
  const [listOverflows, setListOverflows] = useState(false)
  const wireRef = useRef(wire)
  wireRef.current = wire
  const revisionNow = (): number => Math.max(wireRef.current.revision, acknowledgedRevision.current)

  const faces = useMemo(() => panelFacesOf(wire), [wire])
  const sourceResource = useResource(`dsh-resource://map-source/${encodeURIComponent(sessionId)}`)
  const sourcePage = sourceResource.status === 'live' ? sourceResource.value : undefined
  const allRows = useMemo(() => panelRowsOf(wire, faces), [wire, faces])
  const pendingRows = useMemo(() => rowsMatching(allRows.filter(isPendingCandidate), search), [allRows, search])
  const rows = useMemo(() => rowsMatching(allRows.filter(row => !isPendingCandidate(row)), search), [allRows, search])
  const dialogRow = allRows.find(row => rowId(row) === dialogFor) ?? null
  const nameOf = (id: string): string => faces.find(face => face.id === id)?.name ?? id

  useEffect(() => {
    const node = unifiedSurface ? null : listRef.current
    if (node === null) return
    const update = (): void => { setListOverflows(node.scrollHeight > node.clientHeight + 1) }
    update()
    node.addEventListener('scroll', update, { passive: true })
    const resize = typeof globalThis.ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    resize?.observe(node)
    return () => { resize?.disconnect(); node.removeEventListener('scroll', update) }
  }, [rows.length, pendingRows.length, search, activeTab, open, unifiedSurface])

  const flash = (ok: boolean, text: string): void => { setNotice({ ok, text }) }
  const reasonOf = (code: string): string => code === 'stale-revision'
    ? t('panel.change.stale')
    : code === 'layer-unknown' ? t('panel.change.unknown') : code === 'network' ? t('panel.change.network') : t('panel.change.other')

  const write = (change: PanelChange, summary: string, onApplied?: () => void): void => {
    if (changeSubmit === undefined || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setNotice(null)
    void changeSubmit({ sessionId, revision: revisionNow(), summary, change })
      .then(outcome => {
        if (outcome.ok) {
          acknowledgedRevision.current = outcome.revision
          onApplied?.()
        } else flash(false, t('panel.change.failed', { reason: reasonOf(outcome.code) }))
      })
      .catch((_submitError: unknown) => { flash(false, t('panel.change.failed', { reason: reasonOf('network') })) })
      .finally(() => { busyRef.current = false; setBusy(false) })
  }

  const setVisible = (layers: readonly PanelLayerFace[], visible: boolean): void => {
    const targets = layers.filter(layer => layer.visible !== visible)
    if (targets.length === 0) return
    const names = targets.map(layer => layer.name).join(t('panel.listSeparator'))
    write({ op: 'set-layer-state', states: targets.map(layer => ({ layerId: layer.id, visible })) }, t(visible ? 'panel.summary.show' : 'panel.summary.hide', { names }))
  }

  const clearAll = async (): Promise<void> => {
    if (changeSubmit === undefined || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setNotice(null)
    let removed = 0
    let revision = revisionNow()
    const order = panelClearOrder(faces)
    try {
      for (const layerId of order) {
        const outcome = await changeSubmit({ sessionId, revision, summary: t('panel.summary.remove', { name: nameOf(layerId) }), change: { op: 'remove-layer', layerId } })
        if (!outcome.ok) {
          flash(false, t('panel.clearAll.partial', { count: String(removed), reason: reasonOf(outcome.code) }))
          return
        }
        revision = outcome.revision
        acknowledgedRevision.current = revision
        removed += 1
      }
      flash(true, t('panel.summary.clearAll', { count: String(removed) }))
    } catch {
      flash(false, t('panel.clearAll.partial', { count: String(removed), reason: reasonOf('network') }))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const setVisibleAll = (visible: boolean): void => {
    const change = panelBulkStateChange(faces, visible)
    if (change === null) return
    write(change, t(visible ? 'panel.summary.showAll' : 'panel.summary.hideAll'))
  }

  const canWriteNow = (): boolean => changeSubmit !== undefined && !busyRef.current

  const reviewProposal = (proposal: PanelProposalFace, accept: boolean, name: string, note: string): void => {
    if ((proposal.status !== 'pending' && proposal.status !== 'proposed') || !canWriteNow()) return
    const editedName = name.trim()
    const editedNote = note.trim()
    const change: PanelChange = accept ? {
      op: 'visual-proposal-accept', proposalId: proposal.id, expectedRevision: wire.revision,
      ...(editedName !== '' && editedName !== proposal.name ? { name: editedName } : {}),
      ...(editedNote !== '' && editedNote !== proposal.note ? { description: editedNote } : {}),
    } : { op: 'visual-proposal-reject', proposalId: proposal.id, expectedRevision: wire.revision }
    write(change, t(accept ? 'panel.proposal.summary.accept' : 'panel.proposal.summary.reject', { name: proposal.name }), () => setDialogFor(null))
  }

  const reviewChange = (change: PanelChangeFace, accept: boolean, name: string, note: string): void => {
    if (change.status !== 'proposed' || !canWriteNow()) return
    const editedName = name.trim()
    const editedNote = note.trim()
    const payload: PanelChange = accept ? {
      op: 'visual-change-accept', changeId: change.id, expectedRevision: wire.revision,
      ...(editedName !== '' && editedName !== change.name ? { name: editedName } : {}),
      ...(editedNote !== '' && editedNote !== change.note ? { description: editedNote } : {}),
    } : { op: 'visual-change-reject', changeId: change.id, expectedRevision: wire.revision }
    write(payload, t(accept ? 'panel.change.summary.accept' : 'panel.change.summary.reject', { name: change.name }), () => setDialogFor(null))
  }

  const previewCandidate = (row: CandidateRowFace): void => {
    occurrence()?.focusFeature(row.kind === 'proposal' ? VISUAL_PROPOSAL_LAYER_ID : VISUAL_CHANGE_LAYER_ID, row.kind === 'proposal' ? row.proposal.id : row.change.id)
  }

  const acceptCandidate = (row: CandidateRowFace): void => {
    if (row.kind === 'proposal') reviewProposal(row.proposal, true, row.proposal.name, row.proposal.note)
    else reviewChange(row.change, true, row.change.name, row.change.note)
  }

  const rejectCandidate = (row: CandidateRowFace): void => {
    if (row.kind === 'proposal') reviewProposal(row.proposal, false, row.proposal.name, row.proposal.note)
    else reviewChange(row.change, false, row.change.name, row.change.note)
  }

  const moveLayer = (layerId: string, beforeId: string | null, step?: -1 | 1): void => {
    const drawOrder = wire.layers.filter(layer => layer.role !== 'user-annotation' && layer.role !== 'visual-proposal' && layer.role !== 'visual-change').map(layer => layer.id)
    const topFirst = [...drawOrder].reverse()
    const from = topFirst.indexOf(layerId)
    if (from === -1) return
    const next = topFirst.filter(id => id !== layerId)
    const at = step !== undefined ? Math.max(0, Math.min(next.length, from + step)) : beforeId === null ? next.length : next.indexOf(beforeId)
    if (at < 0) return
    next.splice(at, 0, layerId)
    const layerIds = [...next].reverse()
    if (layerIds.every((id, index) => id === drawOrder[index])) return
    write({ op: 'reorder-layers', layerIds }, t('panel.summary.reorder', { names: layerIds.map(nameOf).join(' → ') }))
  }

  const requestExport = (layer: PanelLayerFace, format: PanelExportFormat): void => {
    if (panelSubmit === undefined || busyRef.current) return
    const serialized = serializePanelRequestText({
      version: PANEL_TEXT_VERSION, sessionId, occurrenceKey, revision: wire.revision,
      requests: [{ id: `export-${Date.now().toString(36)}`, op: 'export', layer: layer.id, format }], at: new Date().toISOString(),
    })
    if (!serialized.ok) {
      flash(false, t('panel.request.refused'))
      return
    }
    busyRef.current = true
    setBusy(true)
    setNotice(null)
    void panelSubmit(sessionId, serialized.text, 'queue')
      .then(queued => { if (queued) flash(true, t('panel.request.exported')); else flash(false, t('panel.request.failed')) })
      .catch((_submissionError: unknown) => { flash(false, t('panel.request.failed')) })
      .finally(() => { busyRef.current = false; setBusy(false) })
  }

  const download = (ref: string): void => {
    flash(true, t('panel.download.starting'))
    void downloadMapArtifact(sessionId, ref).then(result => {
      if (!result.ok) flash(false, t(`download.error.${result.code}`))
    })
  }

  const canWrite = changeSubmit !== undefined && !busy
  const panelTitle = surface === 'annotation'
    ? t('panel.annotation.title')
    : surface === 'imagery' ? t('panel.imagery.title')
      : surface === 'unified' ? t('panel.all.title') : t('panel.title')
  const panelId = `${occurrenceKey}:${surface}:panel`
  const panelTitleId = `${panelId}:title`
  const tabLabel = (value: PanelTab): string => value === 'imagery' ? t('panel.tab.imagery') : value === 'ai' ? t('panel.tab.layers') : t('panel.tab.annotation')
  const tabBody = (value: PanelTab, content: ReactNode): ReactNode => (
    <div data-map-panel-tab-body={value} role="tabpanel" id={`${panelId}:body:${value}`} aria-labelledby={`${panelId}:tab:${value}`} hidden={!open || activeTab !== value} tabIndex={0}>{content}</div>
  )
  const annotationContent = annotationSurface ? (
    <AnnotationSection
      wire={wire} sessionId={sessionId} occurrenceKey={occurrenceKey} occurrence={occurrence} t={t}
      canWrite={canWrite} busy={busy} busyRef={busyRef} unifiedSurface={unifiedSurface} open={open} activeTab={activeTab}
      panelSubmit={panelSubmit} changeSubmit={changeSubmit}
      write={write} flash={flash} setBusy={setBusy}
    />
  ) : null

  const layersContent = aiSurface ? (
    <LayerListSection
      wire={wire} t={t} faces={faces} allRows={allRows} pendingRows={pendingRows} rows={rows}
      search={search} onSearch={setSearch} canWrite={canWrite} canExport={panelSubmit !== undefined} busy={busy}
      unifiedSurface={unifiedSurface} listRef={listRef} listOverflows={listOverflows}
      dialogFor={dialogFor} setDialogFor={setDialogFor} tableFor={tableFor} setTableFor={setTableFor}
      attributePage={attributePage} setAttributePage={setAttributePage} occurrence={occurrence}
      write={write} setVisible={setVisible} setVisibleAll={setVisibleAll} clearAll={clearAll}
      moveLayer={moveLayer} requestExport={requestExport} download={download}
      previewCandidate={previewCandidate} acceptCandidate={acceptCandidate} rejectCandidate={rejectCandidate}
    />
  ) : null

  const imageryContent = imagerySurface ? (
    <BasemapSection
      wire={wire} sessionId={sessionId} t={t} busy={busy} busyRef={busyRef} canWrite={canWrite}
      waybackCatalog={waybackCatalog} sourceStatus={sourceResource.status}
      sourceCanChange={sourcePage?.canChange ?? false} sources={sourcePage?.sources ?? []}
      changeSubmit={changeSubmit} revisionNow={revisionNow} acknowledgedRevision={acknowledgedRevision}
      write={write} flash={flash} setBusy={setBusy} clearNotice={() => setNotice(null)}
    />
  ) : null

  return (
    <section
      ref={panelRef}
      data-map-panel=""
      data-map-panel-surface={surface}
      data-map-panel-collapsed={open ? undefined : ''}
      role="region" aria-labelledby={panelTitleId} aria-busy={busy}
      style={panelRect === null ? undefined : {
        position: 'absolute', left: `${panelRect.x}px`, top: `${panelRect.y}px`,
        right: 'auto', bottom: 'auto', margin: 0, width: `${panelRect.width}px`, height: `${panelRect.height}px`,
        maxWidth: 'none', maxHeight: 'none',
      }}
    >
      <header data-map-panel-header="" onPointerDown={event => startPanelGesture(event, null)}>
        {unifiedSurface ? (
          <>
            <span data-map-panel-grip="" aria-hidden="true">⋮⋮</span>
            <h2 id={panelTitleId} data-map-panel-visually-hidden="">{panelTitle}</h2>
            <div data-map-panel-tabs="">
              <SegmentedTabs size="sm" label={panelTitle} value={activeTab}
                items={[
                  { value: 'imagery', label: <span data-map-panel-tab="imagery">{tabLabel('imagery')}</span>, id: `${panelId}:tab:imagery`, panelId: `${panelId}:body:imagery` },
                  { value: 'ai', label: <span data-map-panel-tab="ai">{tabLabel('ai')}</span>, id: `${panelId}:tab:ai`, panelId: `${panelId}:body:ai` },
                  { value: 'annotation', label: <span data-map-panel-tab="annotation">{tabLabel('annotation')}</span>, id: `${panelId}:tab:annotation`, panelId: `${panelId}:body:annotation` },
                ]}
                onChange={value => { setActiveTab(value); if (!open) setOpen(true) }} />
            </div>
          </>
        ) : <><LayersIcon /><h2 id={panelTitleId}>{panelTitle}</h2></>}
        {showLayerMeta && <span data-map-panel-meta="">{t('panel.layerCount', { count: String(faces.length) })}</span>}
        <Button
          variant="ghost" size="sm" type="button" data-map-panel-icon="" data-map-panel-collapse=""
          aria-controls={unifiedSurface ? `${panelId}:content` : undefined} aria-expanded={open} aria-label={open ? t('panel.collapse') : t('panel.expand')}
          title={open ? t('panel.collapse') : t('panel.expand')}
          onClick={() => setOpen(!open)}
        >
          <IconChevronRightOutlineMedium size={16} />
        </Button>
      </header>

      {unifiedSurface ? (
        <div id={`${panelId}:content`} data-map-panel-body="" hidden={!open}>
          {tabBody('imagery', imageryContent)}
          {tabBody('ai', <>
            {open && activeTab === 'ai' && <PanelWorkbench wire={wire} occurrence={occurrence} t={t} />}
            {layersContent}
          </>)}
          {tabBody('annotation', annotationContent)}
        </div>
      ) : open && (
        <>
          {annotationContent}
          {layersContent}
          {imageryContent}
        </>
      )}

      {!unifiedSurface && open && listOverflows && <small data-map-panel-scroll-hint="">{t('panel.scrollHint')}</small>}

      {unifiedSurface && open && RESIZE_DIRECTIONS.map(direction => (
        <span key={direction} data-map-panel-resize={direction} aria-hidden="true" onPointerDown={event => { event.stopPropagation(); startPanelGesture(event, direction) }} />
      ))}

      {notice !== null && <Toast text={notice.text} {...(notice.ok ? { tone: 'success' as const } : {})} onDone={() => setNotice(null)} />}

      {dialogRow?.kind === 'proposal' && <CandidateDialog key={dialogRow.proposal.id} row={dialogRow} t={t} sessionId={sessionId} imageUrl={imageUrl} canWrite={canWrite} onAccept={(name, note) => reviewProposal(dialogRow.proposal, true, name, note)} onReject={(name, note) => reviewProposal(dialogRow.proposal, false, name, note)} onClose={() => setDialogFor(null)} />}
      {dialogRow?.kind === 'change' && <CandidateDialog key={dialogRow.change.id} row={dialogRow} t={t} sessionId={sessionId} imageUrl={imageUrl} canWrite={canWrite} onAccept={(name, note) => reviewChange(dialogRow.change, true, name, note)} onReject={(name, note) => reviewChange(dialogRow.change, false, name, note)} onClose={() => setDialogFor(null)} />}
    </section>
  )
}

/**
 * User annotation tools and post-draw management as a standalone surface.
 * @param props - see {@link LayerPanelProps}.
 * @returns standalone annotation panel card.
 */
export function UserAnnotationPanel(props: LayerPanelProps): ReactNode {
  return <LayerPanel {...props} surface="annotation" />
}

/**
 * AI-produced data layers as a standalone surface.
 * @param props - see {@link LayerPanelProps}.
 * @returns standalone AI data-layer panel card.
 */
export function AIDataLayerPanel(props: LayerPanelProps): ReactNode {
  return <LayerPanel {...props} surface="ai" />
}

/**
 * Current and historical imagery resources as a standalone surface.
 * @param props - see {@link LayerPanelProps}.
 * @returns standalone imagery resource panel card.
 */
export function ImageryResourcePanel(props: LayerPanelProps): ReactNode {
  return <LayerPanel {...props} surface="imagery" />
}

/**
 * The single resident map panel card that hosts imagery, layers, and annotations.
 * @param props - see {@link LayerPanelProps}.
 * @returns unified resident map panel card.
 */
export function UnifiedMapPanel(props: LayerPanelProps): ReactNode {
  return <LayerPanel {...props} surface="unified" />
}
