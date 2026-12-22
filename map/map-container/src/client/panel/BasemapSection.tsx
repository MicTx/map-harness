/**
 * Basemap, label overlay, and historical Wayback release selection UI extracted from {@link ../LayerPanel.tsx}.
 *
 * @module @map-harness/map-container/client/panel/BasemapSection
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BasemapSource } from '@map-harness/map-layers'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { blendEarlyImagery } from '../../imagery-display.ts'
import type { ImageryDisplayState } from '../../protocol.ts'
import type { WaybackCatalogRelease } from '../../wayback-catalog-codec.ts'
import type { PanelChange, PanelChangeSubmit } from '../change-submit.ts'
import type { MapContainerWire } from '../state.ts'
import type { WaybackCatalogOwner } from '../wayback-catalog.ts'
import { admitWaybackRelease, type WaybackAdmitFailure } from '../wayback-client.ts'
import { WaybackPanel, useWaybackCatalog } from '../wayback-panel.tsx'
import { EyeButton } from './LayerListSection.tsx'
import { PanelTableHeader } from './PanelTableHeader.tsx'

function ImageryIcon({ kind }: { readonly kind: 'labels' | 'recent' | 'early' }): ReactNode {
  if (kind === 'labels') {
    return (
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="3" width="12" height="10" rx="2" />
        <path d="M5 6.8h6M5 9.8h4" />
      </svg>
    )
  }
  if (kind === 'recent') {
    return (
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="2.5" width="12" height="11" rx="2" />
        <circle cx="6" cy="6.5" r="1.2" />
        <path d="M2.5 11.5 6.5 8l3 2.5 2-1.8 2 2.3" />
      </svg>
    )
  }
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3.2l2.2 1.3" />
    </svg>
  )
}

/**
 * Render a shared modal dialog wrapper for basemap/label/historical imagery controls.
 * @param props - dialog title, locale helper, close handler, and contents.
 * @returns modal element.
 */
export function ImageryDialog({ title, t, onClose, children }: {
  readonly title: string
  readonly t: TranslateNS<'mapContainer'>
  readonly onClose: () => void
  readonly children: ReactNode
}): ReactNode {
  return (
    <Modal open title={title} closeLabel={t('panel.dialogClose')} onClose={onClose} className="map-layer-dialog" contentClassName="map-layer-dialog-content">
      <div data-map-imagery-dialog="" role="group" aria-label={title}>{children}</div>
    </Modal>
  )
}

/** Props for {@link BasemapSection}. */
export interface BasemapSectionProps {
  readonly wire: MapContainerWire
  readonly sessionId: string
  readonly t: TranslateNS<'mapContainer'>
  readonly busy: boolean
  readonly busyRef: MutableRefObject<boolean>
  readonly canWrite: boolean
  readonly waybackCatalog: WaybackCatalogOwner | undefined
  readonly sourceStatus: string
  readonly sourceCanChange: boolean
  readonly sources: readonly BasemapSource[]
  readonly changeSubmit: PanelChangeSubmit | undefined
  readonly revisionNow: () => number
  readonly acknowledgedRevision: MutableRefObject<number>
  readonly write: (change: PanelChange, summary: string, onApplied?: () => void) => void
  readonly flash: (ok: boolean, text: string) => void
  readonly setBusy: (busy: boolean) => void
  readonly clearNotice: () => void
}

/**
 * Render the imagery resource tab (labels, recent basemap, and fixed early release).
 * @param props - imagery state, source descriptors, and write callbacks.
 * @returns imagery tab body content.
 */
export function BasemapSection({
  wire, sessionId, t, busy, busyRef, canWrite, waybackCatalog,
  sourceStatus, sourceCanChange, sources, changeSubmit, revisionNow,
  acknowledgedRevision, write, flash, setBusy, clearNotice,
}: BasemapSectionProps): ReactNode {
  const [imageryDialogFor, setImageryDialogFor] = useState<'labels' | 'recent' | 'early' | null>(null)
  const [earlyPending, setEarlyPending] = useState<WaybackCatalogRelease | null>(null)
  const [earlyFailure, setEarlyFailure] = useState<WaybackAdmitFailure | null>(null)
  const earlyAdmission = useRef<AbortController | null>(null)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      earlyAdmission.current?.abort()
    }
  }, [])

  const closeEarly = (): void => {
    earlyAdmission.current?.abort()
    setImageryDialogFor(null)
    setEarlyFailure(null)
  }

  const waybackAllowed = sources.some(source => source.id === 'esri-wayback' && source.availability.kind === 'configured')
  const catalogCanWrite = changeSubmit !== undefined && sourceCanChange
  const wayback = useWaybackCatalog(waybackCatalog, waybackAllowed)
  const sourceCanWrite = canWrite && sourceCanChange

  const baseSources = useMemo(() => sources.filter(source => source.role === 'basemap'), [sources])
  const labelSources = useMemo(() => sources.filter(source => source.role === 'labels'), [sources])
  const currentBaseId = wire.basemap?.basemap.id ?? 'esri-world-imagery'
  const currentLabelId = wire.basemap?.labels?.id ?? (wire.basemap === null ? 'amap-imagery-labels' : null)
  const currentBase = wire.basemap?.basemap ?? baseSources.find(source => source.id === currentBaseId)
  const currentLabel = wire.basemap?.labels ?? labelSources.find(source => source.id === currentLabelId)
  const imageryDisplay: ImageryDisplayState = wire.imageryDisplay ?? {
    labelsVisible: true,
    recentVisible: true,
    recentOpacity: 1,
    earlyVisible: false,
    earlySource: null,
  }
  const compatibleLabels = useMemo(() => {
    if (currentBase === undefined) return []
    return labelSources.filter(source => source.compatibleBasemapIds.includes(currentBase.id))
  }, [currentBase, labelSources])

  const writeImageryDisplay = (display: ImageryDisplayState, summary: string): void => {
    write({ op: 'set-imagery-display', display }, summary)
  }

  const writeBasemap = (base: BasemapSource, labels: BasemapSource | null): void => {
    if (base.availability.kind !== 'configured' || (labels !== null && labels.availability.kind !== 'configured')) return
    write(
      { op: 'set-basemap', selection: { schemaVersion: 1, basemap: base, labels } },
      labels === null
        ? t('panel.summary.basemap', { base: base.title })
        : t('panel.summary.labels', { labels: labels.title }),
    )
  }

  const reasonOf = (code: string): string => code === 'stale-revision'
    ? t('panel.change.stale')
    : code === 'layer-unknown' ? t('panel.change.unknown') : code === 'network' ? t('panel.change.network') : t('panel.change.other')

  const selectEarly = (release: WaybackCatalogRelease): void => {
    if (!catalogCanWrite || busyRef.current || changeSubmit === undefined) return
    const controller = new AbortController()
    earlyAdmission.current = controller
    const revision = revisionNow()
    const display = imageryDisplay
    const summary = t('panel.imagery.summary.early')
    busyRef.current = true
    setBusy(true)
    clearNotice()
    setEarlyFailure(null)
    setEarlyPending(release)
    void admitWaybackRelease(sessionId, release, controller.signal)
      .then(async admitted => {
        if (controller.signal.aborted || !mounted.current) return
        if (!admitted.ok) {
          setEarlyFailure(admitted.reason)
          return
        }
        earlyAdmission.current = null
        const outcome = await changeSubmit({
          sessionId,
          revision,
          summary,
          change: { op: 'set-imagery-display', display: blendEarlyImagery({ ...display, earlySource: admitted.source, earlyVisible: true }) },
        })
        if (!mounted.current) return
        if (outcome.ok) acknowledgedRevision.current = outcome.revision
        else flash(false, t('panel.change.failed', { reason: reasonOf(outcome.code) }))
      })
      .catch((_submitError: unknown) => {
        if (!controller.signal.aborted && mounted.current) flash(false, t('panel.change.failed', { reason: reasonOf('network') }))
      })
      .finally(() => {
        earlyAdmission.current = null
        busyRef.current = false
        if (!mounted.current) return
        setBusy(false)
        setEarlyPending(null)
      })
  }

  return (
    <>
      <div data-map-panel-sources="" role="group" aria-label={t('panel.imagery.title')}>
        {sourceStatus === 'loading' && <small>{t('panel.source.loading')}</small>}
        {sourceStatus !== 'live' && sourceStatus !== 'loading' && <small role="alert">{t('panel.source.error')}</small>}
        <div data-map-panel-list="" role="table" aria-label={t('panel.tab.imagery')} data-map-panel-table-list="">
          <PanelTableHeader t={t} />
          <div role="rowgroup">
            <div data-map-imagery-row="" data-imagery-kind="labels" role="row">
              <div data-map-panel-row="" data-mapbox-panel-row="" data-state={imageryDisplay.labelsVisible ? 'visible' : 'hidden'}>
                <span role="cell" data-map-panel-main-cell="">
                  <span data-map-panel-handle="" aria-hidden="true" />
                  <span data-map-panel-swatch="" data-kind="imagery" role="img" aria-label={t('panel.badge.imagery')}><ImageryIcon kind="labels" /></span>
                  <span data-map-panel-identity="">
                    <span data-map-panel-name-row="">
                      <span data-map-panel-name="" title={t('panel.imagery.tab.labels')}>{t('panel.imagery.tab.labels')}</span>
                      <small data-map-panel-state="" data-state={imageryDisplay.labelsVisible ? 'visible' : 'hidden'}>
                        {t(imageryDisplay.labelsVisible ? 'panel.state.visible' : 'panel.state.hidden')}
                      </small>
                    </span>
                    <span data-map-panel-chip=""><small title={currentLabel?.title ?? t('panel.source.off')}>{currentLabel?.title ?? t('panel.source.off')}</small></span>
                  </span>
                </span>
                <span role="cell" data-map-panel-action-cell="">
                  <EyeButton
                    visible={imageryDisplay.labelsVisible}
                    disabled={!sourceCanWrite}
                    label={t(imageryDisplay.labelsVisible ? 'panel.hide' : 'panel.show', { name: t('panel.imagery.tab.labels') })}
                    onClick={() => writeImageryDisplay({ ...imageryDisplay, labelsVisible: !imageryDisplay.labelsVisible }, t('panel.imagery.summary.labels'))}
                  />
                  <span data-map-panel-actions="">
                    <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-haspopup="dialog" aria-label={t('panel.more', { name: t('panel.imagery.tab.labels') })} title={t('panel.more', { name: t('panel.imagery.tab.labels') })}
                      onClick={() => setImageryDialogFor(previous => previous === 'labels' ? null : 'labels')}>⋯</Button>
                  </span>
                </span>
              </div>
            </div>
            <div data-map-imagery-row="" data-imagery-kind="recent" role="row">
              <div data-map-panel-row="" data-mapbox-panel-row="" data-state={imageryDisplay.recentVisible ? 'visible' : 'hidden'}>
                <span role="cell" data-map-panel-main-cell="">
                  <span data-map-panel-handle="" aria-hidden="true" />
                  <span data-map-panel-swatch="" data-kind="imagery" role="img" aria-label={t('panel.badge.imagery')}><ImageryIcon kind="recent" /></span>
                  <span data-map-panel-identity="">
                    <span data-map-panel-name-row="">
                      <span data-map-panel-name="" title={t('panel.imagery.tab.recent')}>{t('panel.imagery.tab.recent')}</span>
                      <small data-map-panel-state="" data-state={imageryDisplay.recentVisible ? 'visible' : 'hidden'}>
                        {t(imageryDisplay.recentVisible ? 'panel.state.visible' : 'panel.state.hidden')}
                      </small>
                    </span>
                    <span data-map-panel-chip=""><small title={`${currentBase?.title ?? t('panel.imagery.sourceNone')} · ${Math.round(imageryDisplay.recentOpacity * 100)}%`}>{currentBase?.title ?? t('panel.imagery.sourceNone')} · {Math.round(imageryDisplay.recentOpacity * 100)}%</small></span>
                  </span>
                </span>
                <span role="cell" data-map-panel-action-cell="">
                  <EyeButton
                    visible={imageryDisplay.recentVisible}
                    disabled={!sourceCanWrite}
                    label={t(imageryDisplay.recentVisible ? 'panel.hide' : 'panel.show', { name: t('panel.imagery.tab.recent') })}
                    onClick={() => writeImageryDisplay({ ...imageryDisplay, recentVisible: !imageryDisplay.recentVisible }, t('panel.imagery.summary.recent'))}
                  />
                  <span data-map-panel-actions="">
                    <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-haspopup="dialog" aria-label={t('panel.more', { name: t('panel.imagery.tab.recent') })} title={t('panel.more', { name: t('panel.imagery.tab.recent') })}
                      onClick={() => setImageryDialogFor(previous => previous === 'recent' ? null : 'recent')}>⋯</Button>
                  </span>
                </span>
              </div>
            </div>
            <div data-map-imagery-row="" data-imagery-kind="early" role="row">
              <div data-map-panel-row="" data-mapbox-panel-row="" data-state={imageryDisplay.earlyVisible ? 'visible' : 'hidden'}>
                <span role="cell" data-map-panel-main-cell="">
                  <span data-map-panel-handle="" aria-hidden="true" />
                  <span data-map-panel-swatch="" data-kind="imagery" role="img" aria-label={t('panel.badge.imagery')}><ImageryIcon kind="early" /></span>
                  <span data-map-panel-identity="">
                    <span data-map-panel-name-row="">
                      <span data-map-panel-name="" title={t('panel.imagery.tab.early')}>{t('panel.imagery.tab.early')}</span>
                      <small data-map-panel-state="" data-state={imageryDisplay.earlyVisible ? 'visible' : 'hidden'}>
                        {t(imageryDisplay.earlyVisible ? 'panel.state.visible' : 'panel.state.hidden')}
                      </small>
                    </span>
                    <span data-map-panel-chip=""><small title={imageryDisplay.earlySource?.title ?? t('panel.imagery.sourceNone')}>{imageryDisplay.earlySource?.title ?? t('panel.imagery.sourceNone')}</small></span>
                  </span>
                </span>
                <span role="cell" data-map-panel-action-cell="">
                  <EyeButton
                    visible={imageryDisplay.earlyVisible}
                    disabled={!sourceCanWrite || imageryDisplay.earlySource === null}
                    label={t(imageryDisplay.earlyVisible ? 'panel.hide' : 'panel.show', { name: t('panel.imagery.tab.early') })}
                    onClick={() => writeImageryDisplay(blendEarlyImagery({ ...imageryDisplay, earlyVisible: !imageryDisplay.earlyVisible }), t('panel.imagery.summary.early'))}
                  />
                  <span data-map-panel-actions="">
                    <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-haspopup="dialog" aria-label={t('panel.more', { name: t('panel.imagery.tab.early') })} title={t('panel.more', { name: t('panel.imagery.tab.early') })}
                      onClick={() => { if (imageryDialogFor === 'early') closeEarly(); else setImageryDialogFor('early') }}>⋯</Button>
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
      {imageryDialogFor === 'labels' && (
        <ImageryDialog title={t('panel.imagery.tab.labels')} t={t} onClose={() => setImageryDialogFor(null)}>
          <label data-map-panel-field="">
            <span>{t('panel.source.labels')}</span>
            <select
              data-map-panel-source="labels"
              value={currentLabelId ?? ''}
              disabled={!sourceCanWrite || currentBase === undefined || currentBase.availability.kind !== 'configured'}
              onChange={event => {
                if (currentBase === undefined) return
                if (event.currentTarget.value === '') {
                  writeBasemap(currentBase, null)
                  return
                }
                const next = compatibleLabels.find(source => source.id === event.currentTarget.value)
                if (next !== undefined && next.availability.kind === 'configured') writeBasemap(currentBase, next)
              }}
            >
              <option value="">{t('panel.source.off')}</option>
              {currentLabel !== undefined && !compatibleLabels.some(source => source.id === currentLabel.id) && (
                <option value={currentLabel.id}>{currentLabel.title}</option>
              )}
              {compatibleLabels.map(source => (
                <option key={source.id} value={source.id} disabled={source.availability.kind !== 'configured'}>
                  {source.availability.kind === 'configured' ? source.title : `${source.title} · ${t('panel.source.unavailable')}`}
                </option>
              ))}
            </select>
            {currentLabel !== undefined && <small data-map-panel-source-title="">{currentLabel.title}</small>}
          </label>
        </ImageryDialog>
      )}
      {imageryDialogFor === 'recent' && (
        <ImageryDialog title={t('panel.imagery.tab.recent')} t={t} onClose={() => setImageryDialogFor(null)}>
          <label data-map-panel-field="">
            <span>{t('panel.source.base')}</span>
            <select
              data-map-panel-source="base"
              value={currentBaseId}
              disabled={!sourceCanWrite}
              onChange={event => {
                const next = baseSources.find(source => source.id === event.currentTarget.value)
                if (next === undefined || next.availability.kind !== 'configured') return
                const keep = currentLabelId === null
                  ? undefined
                  : compatibleLabels.find(source => source.id === currentLabelId && source.compatibleBasemapIds.includes(next.id))
                writeBasemap(next, keep ?? null)
              }}
            >
              {currentBase !== undefined && !baseSources.some(source => source.id === currentBase.id) && (
                <option value={currentBase.id}>{currentBase.title}</option>
              )}
              {baseSources.filter(source => source.id !== 'esri-wayback').map(source => (
                <option key={source.id} value={source.id} disabled={source.availability.kind !== 'configured'}>
                  {source.availability.kind === 'configured' ? source.title : `${source.title} · ${t('panel.source.unavailable')}`}
                </option>
              ))}
            </select>
            {currentBase !== undefined && <small data-map-panel-source-title="">{currentBase.title}</small>}
          </label>
          <label data-map-panel-field="" data-map-panel-opacity="">
            <span>{t('panel.imagery.opacity')}</span>
            <input
              type="range" aria-valuetext={`${Math.round(imageryDisplay.recentOpacity * 100)}%`}
              data-map-imagery-opacity=""
              min="0"
              max="1"
              step="0.05"
              value={imageryDisplay.recentOpacity}
              disabled={!sourceCanWrite || !imageryDisplay.recentVisible}
              onChange={event => writeImageryDisplay({ ...imageryDisplay, recentOpacity: Number(event.currentTarget.value) }, t('panel.imagery.summary.recent'))}
            />
            <output>{Math.round(imageryDisplay.recentOpacity * 100)}%</output>
          </label>
        </ImageryDialog>
      )}
      {imageryDialogFor === 'early' && (
        <ImageryDialog title={t('panel.imagery.tab.early')} t={t} onClose={closeEarly}>
          <WaybackPanel
            current={imageryDisplay.earlySource}
            catalog={wayback}
            busy={busy || !catalogCanWrite}
            pendingReleaseId={earlyPending?.releaseId ?? null}
            failure={earlyFailure}
            t={t}
            onSelect={selectEarly}
            onClear={() => writeImageryDisplay(blendEarlyImagery({ ...imageryDisplay, earlySource: null, earlyVisible: false }), t('panel.imagery.summary.early'))}
          />
        </ImageryDialog>
      )}
    </>
  )
}
