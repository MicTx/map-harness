/**
 * User-annotation rows, dialogs, and drawing/editing controls extracted from {@link ../LayerPanel.tsx}.
 *
 * @module @map-harness/map-container/client/panel/AnnotationSection
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SYMBOL_PRESETS } from '@map-harness/map-layers'
import { Button, Input, Menu, MenuItemButton, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AnnotationGeometry } from '../../protocol.ts'
import type { GeoJsonFeatureCollection } from '../../registry.ts'
import type { AnnotationDrawKind } from '../annotation-drawing.ts'
import type { PanelChange, PanelChangeSubmit } from '../change-submit.ts'
import type { MapOccurrence } from '../face.ts'
import type { PanelSubmit } from '../gesture-submit.ts'
import { PANEL_TEXT_VERSION, serializePanelRequestText } from '../panel-request.ts'
import { panelAnnotationsOf, type PanelAnnotationFace } from '../panel-view.ts'
import type { MapContainerWire } from '../state.ts'
import { PanelTableHeader } from './PanelTableHeader.tsx'

const ANNOTATION_TOOLS: readonly AnnotationDrawKind[] = ['point', 'line', 'polygon', 'rectangle']

/**
 * Render one user annotation row with locate and edit triggers.
 * @param props - annotation face, locale helper, and row callbacks.
 * @returns table row element.
 */
export function AnnotationRow({ annotation, t, onOpen, onLocate }: {
  readonly annotation: PanelAnnotationFace
  readonly t: TranslateNS<'mapContainer'>
  readonly onOpen: () => void
  readonly onLocate: () => void
}): ReactNode {
  return (
    <div data-map-annotation-row="" role="row">
      <div data-map-panel-row="" data-mapbox-panel-row="">
        <span role="cell" data-map-panel-main-cell="">
        <span data-map-panel-handle="" aria-hidden="true" />
        <span data-map-panel-swatch="" data-kind={annotation.geometryType} role="img" aria-label={t(`panel.annotation.kind.${annotation.geometryType}` as const)}>
          <span data-map-panel-badge="" style={{ background: annotation.color }} />
        </span>
        <Button variant="ghost" size="sm" type="button" data-map-panel-name="" aria-haspopup="dialog" title={annotation.name} onClick={onOpen}><span>{annotation.name}</span></Button>
        <small data-map-panel-meta="">{t(`panel.annotation.kind.${annotation.geometryType}` as const)}</small>
        </span>
        <span role="cell" data-map-panel-action-cell="">
        <span data-map-panel-actions="">
          <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-label={t('panel.annotation.locate', { name: annotation.name })} title={t('panel.annotation.locate', { name: annotation.name })} onClick={onLocate}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><circle cx="8" cy="8" r="5" /><path d="M8 1v3M8 12v3M1 8h3M12 8h3" /></svg>
          </Button>
          <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-haspopup="dialog" aria-label={t('panel.more', { name: annotation.name })} title={t('panel.more', { name: annotation.name })} onClick={onOpen}>⋯</Button>
        </span>
        </span>
      </div>
    </div>
  )
}

/**
 * Render the annotation editing modal: metadata fields, style preset, geometry edit, and delete confirmation.
 * @param props - selected annotation details and edit callbacks.
 * @returns modal dialog element.
 */
export function AnnotationDialog({ annotation, t, canWrite, drawingBusy, name, description, dirty, confirmDelete, onName, onDescription, onConfirmDelete, onSave, onEditGeometry, onPreset, onDelete, onClose }: {
  readonly annotation: PanelAnnotationFace
  readonly t: TranslateNS<'mapContainer'>
  readonly canWrite: boolean
  readonly drawingBusy: boolean
  readonly name: string
  readonly description: string
  readonly dirty: boolean
  readonly confirmDelete: boolean
  readonly onName: (value: string) => void
  readonly onDescription: (value: string) => void
  readonly onConfirmDelete: (value: boolean) => void
  readonly onSave: () => void
  readonly onEditGeometry: () => void
  readonly onPreset: (presetId: string) => void
  readonly onDelete: () => void
  readonly onClose: () => void
}): ReactNode {
  return (
    <Modal open title={annotation.name} closeLabel={t('panel.dialogClose')} onClose={onClose} className="map-layer-dialog" contentClassName="map-layer-dialog-content">
      <div data-map-annotation-dialog="" role="group" aria-label={t('panel.annotation.edit', { name: annotation.name })}>
        <div data-map-layer-dialog-summary="">
          <Tag>{t(`panel.annotation.kind.${annotation.geometryType}` as const)}</Tag>
          {annotation.updatedAt !== '' && <small>{t('panel.annotation.updated', { date: annotation.updatedAt.slice(0, 10) })}</small>}
        </div>
        <label data-map-panel-field="">
          <span>{t('panel.annotation.name')}</span>
          <Input value={name} disabled={!canWrite} onInput={event => onName(event.currentTarget.value)} />
        </label>
        <label data-map-panel-field="">
          <span>{t('panel.annotation.description')}</span>
          <Input value={description} disabled={!canWrite} onInput={event => onDescription(event.currentTarget.value)} />
        </label>
        <label data-map-panel-field="">
          <span>{t('panel.annotation.style')}</span>
          <select
            data-map-annotation-style=""
            aria-label={t('panel.annotation.style.select')}
            value=""
            disabled={!canWrite}
            onChange={event => onPreset(event.currentTarget.value)}
          >
            <option value="">{t('panel.annotation.style.select')}</option>
            {SYMBOL_PRESETS.map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
          </select>
        </label>
        <div data-map-panel-menu-items="">
          <Button variant="outline" size="sm" type="button" disabled={!canWrite || drawingBusy} aria-label={t('panel.annotation.editGeometry', { name: annotation.name })} onClick={onEditGeometry}>{t('panel.annotation.editGeometry.button')}</Button>
          {confirmDelete
            ? (
              <>
                <Button variant="outline" size="sm" type="button" data-danger="" disabled={!canWrite} onClick={onDelete}>{t('panel.annotation.deleteConfirm.button')}</Button>
                <Button variant="outline" size="sm" type="button" onClick={() => onConfirmDelete(false)}>{t('panel.removeCancel')}</Button>
              </>
            )
            : <Button variant="outline" size="sm" type="button" data-danger="" disabled={!canWrite} aria-label={t('panel.annotation.delete', { name: annotation.name })} onClick={() => onConfirmDelete(true)}>{t('panel.annotation.delete.button')}</Button>}
        </div>
        <div data-map-panel-actions="">
          <Button variant="primary" disabled={!canWrite || !dirty} onClick={onSave}>{t('panel.annotation.save')}</Button>
        </div>
      </div>
    </Modal>
  )
}

/** Props for {@link AnnotationSection}. */
export interface AnnotationSectionProps {
  readonly wire: MapContainerWire
  readonly sessionId: string
  readonly occurrenceKey: string
  readonly occurrence: () => MapOccurrence | null
  readonly t: TranslateNS<'mapContainer'>
  readonly canWrite: boolean
  readonly busy: boolean
  readonly busyRef: MutableRefObject<boolean>
  readonly unifiedSurface: boolean
  readonly open: boolean
  readonly activeTab: string
  readonly panelSubmit: PanelSubmit | undefined
  readonly changeSubmit: PanelChangeSubmit | undefined
  readonly write: (change: PanelChange, summary: string, onApplied?: () => void) => void
  readonly flash: (ok: boolean, text: string) => void
  readonly setBusy: (busy: boolean) => void
}

/**
 * Render the annotation panel tab body and own its drawing/editing draft state.
 * @param props - panel state and submission callbacks.
 * @returns annotation tab group element.
 */
export function AnnotationSection({
  wire, sessionId, occurrenceKey, occurrence, t, canWrite, busy, busyRef,
  unifiedSurface, open, activeTab, panelSubmit, changeSubmit, write, flash, setBusy,
}: AnnotationSectionProps): ReactNode {
  const [annotationDialogFor, setAnnotationDialogFor] = useState<string | null>(null)
  const [annotationNameDraft, setAnnotationNameDraft] = useState('')
  const [annotationDescriptionDraft, setAnnotationDescriptionDraft] = useState('')
  const [confirmAnnotationDelete, setConfirmAnnotationDelete] = useState(false)
  const [annotationSearch, setAnnotationSearch] = useState('')
  const [drawingStatus, setDrawingStatus] = useState<'idle' | 'drawing' | 'editing' | 'submitting'>('idle')
  const [drawingKind, setDrawingKind] = useState<AnnotationDrawKind | null>(null)
  const [drawingError, setDrawingError] = useState<'geometry-invalid' | 'submit-failed' | null>(null)
  const [annotationMenuOpen, setAnnotationMenuOpen] = useState(false)
  const annotationListRef = useRef<HTMLDivElement | null>(null)
  const [annotationListOverflows, setAnnotationListOverflows] = useState(false)

  const annotations = useMemo(() => panelAnnotationsOf(wire), [wire])
  const annotationLayer = wire.layers.find(layer => layer.role === 'user-annotation')
  const searchedAnnotations = useMemo(() => {
    const tokens = annotationSearch.trim().toLowerCase().split(/\s+/u).filter(token => token.length > 0)
    return annotations.filter(annotation => tokens.length === 0 || tokens.some(token => annotation.name.toLowerCase().includes(token)))
  }, [annotations, annotationSearch])
  const selectedAnnotation = annotations.find(annotation => annotation.id === annotationDialogFor) ?? null
  const undoableAnnotation = wire.undoableAnnotation ?? null
  const selectedAnnotationDirty = selectedAnnotation !== null
    && (annotationNameDraft.trim() !== selectedAnnotation.name
      || annotationDescriptionDraft !== (selectedAnnotation.description ?? ''))
  const canWriteNow = (): boolean => changeSubmit !== undefined && !busyRef.current

  useEffect(() => {
    const node = unifiedSurface ? null : annotationListRef.current
    if (node === null) return
    const update = (): void => { setAnnotationListOverflows(node.scrollHeight > node.clientHeight + 1) }
    update()
    node.addEventListener('scroll', update, { passive: true })
    const resize = typeof globalThis.ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    resize?.observe(node)
    return () => { resize?.disconnect(); node.removeEventListener('scroll', update) }
  }, [annotations.length, annotationSearch, activeTab, open, unifiedSurface])

  useEffect(() => {
    if (annotationDialogFor !== null && !annotations.some(annotation => annotation.id === annotationDialogFor)) {
      setAnnotationDialogFor(null)
      setConfirmAnnotationDelete(false)
    }
  }, [annotationDialogFor, annotations])

  useEffect(() => {
    if (selectedAnnotation === null) return
    setAnnotationNameDraft(selectedAnnotation.name)
    setAnnotationDescriptionDraft(selectedAnnotation.description ?? '')
  }, [selectedAnnotation?.id, selectedAnnotation?.updatedAt])

  const activeOccurrence = occurrence()

  useEffect(() => {
    if (activeOccurrence === null) return
    const sync = (live: ReturnType<MapOccurrence['annotationDrawingState']>): void => {
      setDrawingStatus(live.status)
      setDrawingKind(live.kind)
      setDrawingError(live.lastError)
    }
    sync(activeOccurrence.annotationDrawingState())
    return activeOccurrence.subscribeDrawingState?.(sync)
  }, [activeOccurrence])

  useEffect(() => {
    if (activeOccurrence === null || activeOccurrence.subscribeDrawingState !== undefined) return
    const live = activeOccurrence.annotationDrawingState()
    if (live.status !== drawingStatus) setDrawingStatus(live.status)
    if (live.kind !== drawingKind) setDrawingKind(live.kind)
    if (live.lastError !== drawingError) setDrawingError(live.lastError)
  }, [activeOccurrence, drawingError, drawingKind, drawingStatus, wire])

  const startAnnotation = (kind: AnnotationDrawKind): void => {
    const active = occurrence()
    if (active === null || !canWriteNow()) return
    setConfirmAnnotationDelete(false)
    setDrawingError(null)
    setDrawingStatus('drawing')
    void active.startAnnotationDrawing(kind)
      .then(result => {
        if (result !== 'started') {
          setDrawingStatus('idle')
          flash(false, t(result === 'busy' ? 'panel.annotation.busy' : result === 'scene-mode' ? 'panel.annotation.sceneOnly' : 'panel.annotation.noView'))
        }
      })
      .catch(() => setDrawingStatus('idle'))
  }

  const cancelAnnotationDrawing = (): void => {
    if (occurrence()?.cancelAnnotationDrawing() === true) setDrawingStatus('idle')
  }

  const startAnnotationGeometryEdit = (annotation: PanelAnnotationFace): void => {
    if (occurrence() === null || !canWriteNow()) return
    const feature = (annotationLayer?.data as GeoJsonFeatureCollection | undefined)?.features.find(candidate => candidate.id === annotation.id)
    if (feature === undefined || feature.geometry == null) return
    setDrawingStatus('editing')
    setDrawingError(null)
    void occurrence()?.startAnnotationEditing(annotation.id, feature.geometry as AnnotationGeometry, annotation.updatedAt)
      .then(result => {
        if (result === 'started') {
          setAnnotationDialogFor(null)
          setConfirmAnnotationDelete(false)
        } else {
          setDrawingStatus('idle')
          flash(false, t(result === 'busy' ? 'panel.annotation.busy' : result === 'scene-mode' ? 'panel.annotation.sceneOnly' : 'panel.annotation.noView'))
        }
      })
      .catch(() => setDrawingStatus('idle'))
  }

  const saveSelectedAnnotation = (): void => {
    if (selectedAnnotation === null || !canWriteNow()) return
    write({
      op: 'annotation-update',
      featureId: selectedAnnotation.id,
      expectedUpdatedAt: selectedAnnotation.updatedAt,
      ...(annotationNameDraft.trim() === selectedAnnotation.name ? {} : { name: annotationNameDraft.trim() }),
      ...(annotationDescriptionDraft === (selectedAnnotation.description ?? '') ? {} : { description: annotationDescriptionDraft }),
    }, t('panel.annotation.summary.update', { id: selectedAnnotation.id }))
  }

  const styleSelectedAnnotation = (presetId: string): void => {
    if (selectedAnnotation === null || !canWriteNow()) return
    const preset = SYMBOL_PRESETS.find(candidate => candidate.id === presetId)
    if (preset === undefined) return
    write({
      op: 'annotation-update',
      featureId: selectedAnnotation.id,
      expectedUpdatedAt: selectedAnnotation.updatedAt,
      symbol: preset.symbol,
    }, t('panel.annotation.summary.update', { id: selectedAnnotation.id }))
  }

  const deleteSelectedAnnotation = (): void => {
    if (selectedAnnotation === null || !canWriteNow()) return
    write({ op: 'annotation-delete', featureIds: [selectedAnnotation.id] },
      t('panel.annotation.summary.delete', { name: selectedAnnotation.name }))
    setConfirmAnnotationDelete(false)
  }

  const undoLatestAnnotation = (): void => {
    if (!canWriteNow()) return
    const target = wire.undoableAnnotation ?? null
    if (target?.operationId === undefined || target.operationId === null) return
    write({ op: 'annotation-undo', operationId: target.operationId },
      t('panel.annotation.summary.undo', { revision: String(target.revision) }))
  }

  const exportAnnotations = (): void => {
    if (panelSubmit === undefined || busyRef.current) return
    const serialized = serializePanelRequestText({
      version: PANEL_TEXT_VERSION,
      sessionId,
      occurrenceKey,
      revision: wire.revision,
      requests: [{ id: `annotation-export-${Date.now().toString(36)}`, op: 'export', layer: 'user-annotations', format: 'geojson' }],
      at: new Date().toISOString(),
    })
    if (!serialized.ok) {
      flash(false, t('panel.request.refused'))
      return
    }
    busyRef.current = true
    setBusy(true)
    void panelSubmit(sessionId, serialized.text, 'queue')
      .then(queued => { if (queued) flash(true, t('panel.request.exported')); else flash(false, t('panel.request.failed')) })
      .catch((_submissionError: unknown) => { flash(false, t('panel.request.failed')) })
      .finally(() => { busyRef.current = false; setBusy(false) })
  }

  return (
    <div data-map-panel-annotations="" role="group" aria-label={t('panel.annotation.title')}>
      <div data-map-panel-annotation-tools="" role="group" aria-label={t('panel.annotation.tools')}>
        {ANNOTATION_TOOLS.map(kind => (
          <Button key={kind} size="sm" variant="outline" disabled={!canWrite || drawingStatus !== 'idle'}
            aria-pressed={drawingStatus === 'drawing' && drawingKind === kind ? true : undefined}
            aria-label={t('panel.annotation.create', { kind: t(`panel.annotation.kind.${kind}` as const) })}
            onClick={() => startAnnotation(kind)}>
            {t(`panel.annotation.kind.${kind}` as const)}
          </Button>
        ))}
        {drawingStatus !== 'idle' && (
          <Button size="sm" onClick={cancelAnnotationDrawing}>{t('panel.annotation.cancel')}</Button>
        )}
        <span data-map-panel-bulk-count="" aria-label={t('panel.annotation.count', { count: String(annotations.length) })} title={t('panel.annotation.count', { count: String(annotations.length) })}>{annotations.length}</span>
        <div data-map-panel-annotation-menu="">
          <Menu
            open={annotationMenuOpen}
            onClose={() => setAnnotationMenuOpen(false)}
            align="end"
            portal
            anchor={(
              <Button size="sm" variant="ghost" data-map-panel-icon="" aria-haspopup="menu" aria-expanded={annotationMenuOpen}
                aria-label={t('panel.annotation.more')} title={t('panel.annotation.more')}
                onClick={() => setAnnotationMenuOpen(previous => !previous)}>⋯</Button>
            )}
          >
            <MenuItemButton disabled={!canWrite || undoableAnnotation?.operationId == null}
              onSelect={() => { setAnnotationMenuOpen(false); undoLatestAnnotation() }}>
              {t('panel.annotation.undo')}
            </MenuItemButton>
            <MenuItemButton disabled={panelSubmit === undefined || busy || annotations.length === 0}
              onSelect={() => { setAnnotationMenuOpen(false); exportAnnotations() }}>
              {t('panel.annotation.export')}
            </MenuItemButton>
          </Menu>
        </div>
      </div>
      {drawingStatus !== 'idle' && <small role="status">{t(`panel.annotation.status.${drawingStatus}` as const)}</small>}
      {drawingError !== null && <small role="alert">{t(`panel.annotation.error.${drawingError}` as const)}</small>}
      {(annotations.length > 4 || annotationSearch !== '') && (
        <Input
          type="search"
          data-map-panel-search=""
          className="map-panel-search"
          aria-label={t('panel.annotation.search')}
          placeholder={t('panel.annotation.search')}
          value={annotationSearch}
          onInput={event => setAnnotationSearch(event.currentTarget.value)}
        />
      )}
      <div ref={annotationListRef} data-map-panel-list="" data-overflow={!unifiedSurface && annotationListOverflows ? '' : undefined}>
        {annotations.length === 0 && <p data-map-panel-empty="">{t('panel.annotation.empty')}</p>}
        {annotations.length > 0 && searchedAnnotations.length === 0 && <p data-map-panel-empty="">{t('panel.annotation.noMatches')}</p>}
        <div role="table" aria-label={t('panel.tab.annotation')} data-map-panel-table-list="">
          <PanelTableHeader t={t} />
          <div role="rowgroup">
            {searchedAnnotations.map(annotation => (
              <AnnotationRow
                key={annotation.id}
                annotation={annotation}
                t={t}
                onOpen={() => {
                  setAnnotationDialogFor(annotation.id)
                  setAnnotationNameDraft(annotation.name)
                  setAnnotationDescriptionDraft(annotation.description ?? '')
                  setConfirmAnnotationDelete(false)
                }}
                onLocate={() => occurrence()?.focusFeature(annotationLayer?.id ?? 'user-annotations', annotation.id)}
              />
            ))}
          </div>
        </div>
      </div>
      {!unifiedSurface && annotationListOverflows && <small data-map-panel-scroll-hint="">{t('panel.scrollHint')}</small>}
      {selectedAnnotation !== null && (
        <AnnotationDialog
          key={selectedAnnotation.id}
          annotation={selectedAnnotation}
          t={t}
          canWrite={canWrite}
          drawingBusy={drawingStatus !== 'idle'}
          name={annotationNameDraft}
          description={annotationDescriptionDraft}
          dirty={selectedAnnotationDirty}
          confirmDelete={confirmAnnotationDelete}
          onName={setAnnotationNameDraft}
          onDescription={setAnnotationDescriptionDraft}
          onConfirmDelete={setConfirmAnnotationDelete}
          onSave={saveSelectedAnnotation}
          onEditGeometry={() => startAnnotationGeometryEdit(selectedAnnotation)}
          onPreset={presetId => styleSelectedAnnotation(presetId)}
          onDelete={deleteSelectedAnnotation}
          onClose={() => { setAnnotationDialogFor(null); setConfirmAnnotationDelete(false) }}
        />
      )}
    </div>
  )
}
