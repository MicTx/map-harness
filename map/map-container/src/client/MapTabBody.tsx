/** The Session's retained ArcGIS canvas, left panel rail, and workbench, driven by its durable mapContainer projection. */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserStorage } from '@deepseek-ai/dsh-client-store'
import type { WaybackCatalogOwner } from './wayback-catalog.ts'
import type { GeoJsonFeatureCollection, MapContainerState, MapLayerDataRef, MapViewRecord } from '../registry.ts'
import { wireToState, type MapContainerWire } from './state.ts'
import { sharedLayerDataCache, type LayerDataCache } from './layer-data-cache.ts'
import { randomUuid } from './uuid.ts'
import type { MapOccurrence, MapImageUrl } from './face.ts'
import type { PanelSubmit } from './gesture-submit.ts'
import { submitViewport, type ViewportSubmit } from './viewport-submit.ts'
import type { PanelChangeSubmit } from './change-submit.ts'
import { annotationOperationOf, type PendingAnnotationOperation } from './annotation-pending.ts'
import { UnifiedMapPanel } from './LayerPanel.tsx'
import { installMapTheme } from './map-theme.ts'
import { mountMapOccurrence } from './occurrence-lifecycle.ts'
import { loadMapSourceDescriptor } from './source-client.ts'
import { FeatureCard } from './FeatureCard.tsx'
import type { FeatureInspectionFrame } from './feature-card-anchor.ts'
import { MapUseStatus } from './MapUseStatus.tsx'
import { MapboxControls } from './mapbox-controls.tsx'

/** Standard sidebar owner share; state comes from the projection kit. */
export type MapTabBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'mapContainer'> & {
  /** Reports one settled camera as implicit context; defaults to the same-origin viewport route. */
  readonly viewportSubmit?: ViewportSubmit
  /** Session-queue submission path for panel state-change requests (always queued); absent disables the entry. */
  readonly panelSubmit?: PanelSubmit
  readonly changeSubmit?: PanelChangeSubmit
  /** Session-authorized durable image resolver for visual-proposal source previews. */
  readonly imageUrl?: MapImageUrl
  /** Instance-scoped browser persistence supplied by the client composition. */
  readonly browserStorage?: BrowserStorage
  /** Plugin-owned Wayback release catalog, handed to the panel only after the map is mounted. */
  readonly waybackCatalog?: WaybackCatalogOwner
  /** Context-scoped externalized layer cache supplied by the client plugin; defaults to {@link sharedLayerDataCache}. */
  readonly layerDataCache?: LayerDataCache
}

/**
 * Render the session's map container: the ArcGIS view mounted into a div owned
 * by this component, following the container's converged state and the unified
 * map panel card over the canvas. Narrow maps start with the same card
 * collapsed and reserve a right-hand strip for navigation controls.
 * @param props - sidebar occurrence plus the projection and locale kits.
 * @returns the map surface.
 */
export function MapTabBody({ useTabInfo, useProjection, useResource, sessionId, t, viewportSubmit, panelSubmit, changeSubmit, imageUrl, browserStorage, waybackCatalog, layerDataCache }: MapTabBodyProps): ReactNode {
  const { tab } = useTabInfo()
  const holder = useRef<HTMLDivElement | null>(null)
  const wire = useProjection('mapContainer')
  const interaction = wire?.interaction
  const cache = layerDataCache ?? sharedLayerDataCache
  const [hydratedData, setHydratedData] = useState<ReadonlyMap<string, GeoJsonFeatureCollection>>(() => new Map())
  const [failedHydrationKeys, setFailedHydrationKeys] = useState<ReadonlySet<string>>(() => new Set())
  const hydrationError = failedHydrationKeys.size > 0
  const [hydrationAttempt, setHydrationAttempt] = useState(0)
  const effectiveWire = useMemo<MapContainerWire | undefined>(() => {
    if (wire === undefined) return undefined
    let changed = false
    const layers = wire.layers.map(layer => {
      if (layer.data !== undefined || layer.dataRef === undefined) return layer
      const key = `${layer.dataRef.ref}:${layer.dataRef.digest}`
      const cached = cache.getCached(layer.dataRef) ?? hydratedData.get(key)
      if (cached === undefined) return layer
      changed = true
      return { ...layer, data: cached }
    })
    return changed ? { ...wire, layers } : wire
  }, [wire, hydratedData, cache])
  const [controlError, setControlError] = useState(false)
  const [sourceFailure, setSourceFailure] = useState<'error' | 'retrying' | null>(null)
  const [compactPanels, setCompactPanels] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const [attributionHeight, setAttributionHeight] = useState<number | null>(null)
  const panelTouched = useRef(false)
  // SDK loading may outlast several projection updates.
  const wireRef = useRef<MapContainerWire | undefined>(effectiveWire)
  wireRef.current = effectiveWire
  const tRef = useRef(t)
  tRef.current = t
  const viewportSubmitRef = useRef(viewportSubmit)
  viewportSubmitRef.current = viewportSubmit

  const pendingExternalized = useMemo<readonly MapLayerDataRef[]>(() => {
    if (wire === undefined) return []
    return wire.layers
      .filter(layer => layer.data === undefined && layer.dataRef !== undefined)
      .map(layer => layer.dataRef!)
  }, [wire])
  const pendingExternalizedKey = pendingExternalized
    .map(ref => `${ref.ref}:${ref.digest}:${String(ref.byteLength)}`)
    .join('|')
  const pendingExternalizedRef = useRef<readonly MapLayerDataRef[]>(pendingExternalized)
  pendingExternalizedRef.current = pendingExternalized

  useEffect(() => {
    if (pendingExternalizedKey === '') {
      setFailedHydrationKeys(prev => (prev.size === 0 ? prev : new Set()))
      return
    }
    const pending = pendingExternalizedRef.current
    const keyOf = (ref: MapLayerDataRef): string => `${sessionId}:${ref.ref}:${ref.digest}`
    const activeKeys = new Set(pending.map(keyOf))
    setFailedHydrationKeys(prev => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set<string>()
      for (const existing of prev) {
        if (activeKeys.has(existing)) next.add(existing)
        else changed = true
      }
      return changed ? next : prev
    })
    const clearFailure = (failureKey: string): void => {
      setFailedHydrationKeys(prev => {
        if (!prev.has(failureKey)) return prev
        const next = new Set(prev)
        next.delete(failureKey)
        return next
      })
    }
    const markFailure = (failureKey: string): void => {
      setFailedHydrationKeys(prev => {
        if (prev.has(failureKey)) return prev
        const next = new Set(prev)
        next.add(failureKey)
        return next
      })
    }
    const controller = new AbortController()
    let active = true
    for (const dataRef of pending) {
      const key = `${dataRef.ref}:${dataRef.digest}`
      const failureKey = keyOf(dataRef)
      const memCached = cache.getCached(dataRef)
      if (memCached !== undefined) {
        clearFailure(failureKey)
        setHydratedData(prev => {
          if (prev.get(key) === memCached) return prev
          const next = new Map(prev)
          next.set(key, memCached)
          return next
        })
        continue
      }
      void cache.load(sessionId, dataRef, controller.signal).then(collection => {
        if (!active || controller.signal.aborted) return
        clearFailure(failureKey)
        setHydratedData(prev => {
          if (prev.get(key) === collection) return prev
          const next = new Map(prev)
          next.set(key, collection)
          return next
        })
      }, () => {
        if (!active || controller.signal.aborted) return
        markFailure(failureKey)
      })
    }
    return () => {
      active = false
      controller.abort()
    }
  }, [sessionId, pendingExternalizedKey, hydrationAttempt, cache])

  const occurrenceRef = useRef<MapOccurrence | null>(null)
  const changeSubmitRef = useRef(changeSubmit)
  changeSubmitRef.current = changeSubmit
  const annotationCreateOperationRef = useRef<PendingAnnotationOperation | null>(null)
  const annotationUpdateOperationRef = useRef<PendingAnnotationOperation | null>(null)
  const [inspection, setInspection] = useState<FeatureInspectionFrame | null>(null)
  const inspectedRef = useRef<FeatureInspectionFrame | null>(null)
  /** Show one hovered feature, moving the highlight off any previously inspected layer. */
  const inspect = (next: FeatureInspectionFrame | null): void => {
    const previous = inspectedRef.current
    if (previous !== null && previous.layerId !== next?.layerId) occurrenceRef.current?.setHighlight(previous.layerId, new Set(), 'inspection')
    inspectedRef.current = next
    setInspection(next)
  }
  const closeInspection = (): void => {
    const occurrence = occurrenceRef.current
    if (occurrence !== null) occurrence.dismissInspection()
    else inspect(null)
  }
  const submitAnnotationCreate = (geometry: import('../protocol.ts').AnnotationGeometry, kind: 'point' | 'line' | 'polygon' | 'rectangle'): Promise<void> => {
    const submit = changeSubmitRef.current
    if (submit === undefined) return Promise.resolve()
    const revision = wireRef.current?.revision ?? 0
    const translate = tRef.current
    const change = { op: 'annotation-create', geometry, name: translate('panel.annotation.defaultName') } as const
    annotationCreateOperationRef.current = annotationOperationOf(
      annotationCreateOperationRef.current,
      revision,
      change,
      randomUuid,
    )
    const operationId = annotationCreateOperationRef.current.operationId
    return submit({
      sessionId,
      revision,
      summary: translate('panel.annotation.summary.create', { kind: translate(`panel.annotation.kind.${kind}` as const) }),
      change,
      operationId,
    }).then(outcome => {
      if (outcome.ok) annotationCreateOperationRef.current = null
      else throw new Error(outcome.code)
    })
  }
  const submitAnnotationUpdate = (featureId: string, geometry: import('../protocol.ts').AnnotationGeometry, expectedUpdatedAt: string): Promise<void> => {
    const submit = changeSubmitRef.current
    if (submit === undefined) return Promise.resolve()
    const revision = wireRef.current?.revision ?? 0
    const translate = tRef.current
    const change = { op: 'annotation-update', featureId, expectedUpdatedAt, geometry } as const
    annotationUpdateOperationRef.current = annotationOperationOf(
      annotationUpdateOperationRef.current,
      revision,
      change,
      randomUuid,
    )
    const operationId = annotationUpdateOperationRef.current.operationId
    return submit({
      sessionId,
      revision,
      summary: translate('panel.annotation.summary.update', { id: featureId }),
      change,
      operationId,
    }).then(outcome => {
      if (outcome.ok) annotationUpdateOperationRef.current = null
      else throw new Error(outcome.code)
    })
  }
  /** Persist one settled camera as the final map view; a failed write leaves the live camera untouched. */
  const submitUserCamera = (view: MapViewRecord): void => {
    const submit = changeSubmitRef.current
    if (submit === undefined) return
    void submit({
      sessionId,
      revision: wireRef.current?.revision ?? 0,
      summary: tRef.current('panel.summary.camera'),
      change: { op: 'set-view', view },
    })
  }
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [liveViewport, setLiveViewport] = useState<import('./gesture.ts').GestureCameraSnapshot | null>(null)
  const viewportController = useRef<AbortController | null>(null)
  const [loadState, setLoadState] = useState<{ readonly kind: 'loading' } | { readonly kind: 'ready' } | { readonly kind: 'error' }>({ kind: 'loading' })
  const stateOf = (): MapContainerState | undefined => wireToState(wireRef.current)

  useEffect(() => {
    const occurrence = occurrenceRef.current
    const request = interaction?.request
    if (occurrence === null || request === undefined || request === null) return
    void occurrence.runMapUse(request, wireRef.current?.latestObservation ?? null)
  }, [interaction?.request?.requestSeq, wire?.latestObservation?.observationId, loadState.kind])

  useEffect(() => {
    if (holder.current === null) return
    setLoadState({ kind: 'loading' })
    const dispose = mountMapOccurrence({
      load: () => import('./occurrence.ts'), getState: stateOf,
      sessionId, occurrenceKey: tab.id, holder: holder.current,
      options: {
        ...(browserStorage === undefined ? {} : { browserStorage }),
        loadRenderDescriptor: loadMapSourceDescriptor,
        onInspect: inspect,
        onControlError: () => setControlError(true),
        onSourceFailureChange: setSourceFailure,
        onAnnotationCreate: submitAnnotationCreate,
        onAnnotationUpdate: submitAnnotationUpdate,
        onUserCamera: submitUserCamera,
        labelClusterCopy: count => ({
          text: tRef.current('view.clusterBadge', { n: String(count) }),
          title: tRef.current('view.clusterZoom', { n: String(count) }),
        }),
        onViewport: snapshot => {
          viewportController.current?.abort()
          const controller = new AbortController()
          viewportController.current = controller
          setLiveViewport(null)
          void (viewportSubmitRef.current ?? submitViewport)(sessionId, snapshot, controller.signal).then(() => {
            if (!controller.signal.aborted) setLiveViewport(snapshot)
          }, () => {
            if (!controller.signal.aborted) setLiveViewport(null)
          })
        },
      },
      onReady: occurrence => {
        occurrenceRef.current = occurrence
        setSourceFailure(occurrence.sourceFailure())
        setLoadState({ kind: 'ready' })
      },
      onError: () => { setLoadState({ kind: 'error' }) },
    })
    return () => {
      viewportController.current?.abort()
      dispose()
      occurrenceRef.current = null
      setSourceFailure(null)
    }
  }, [loadAttempt, sessionId, tab.id])

  useEffect(() => {
    const occurrence = occurrenceRef.current
    if (occurrence === null) return
    occurrence.refresh(stateOf())
  }, [effectiveWire])

  const occurrenceOf = (): MapOccurrence | null => occurrenceRef.current

  useEffect(() => installMapTheme(), [])
  useEffect(() => {
    const frame = holder.current?.closest('[data-sheet-snap]')
    const activeMobileSheet = frame?.querySelector('[data-rightbar-row]') != null
    if (!panelOpen || !activeMobileSheet) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[data-map-panel], [data-map-mobile-layers-fab], [role="dialog"], [role="menu"], [role="listbox"]')) return
      setPanelOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPanelOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [panelOpen, compactPanels])
  useEffect(() => {
    const element = holder.current?.parentElement
    if (element === null || element === undefined) return
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width ?? element.clientWidth
      const compact = width < 590
      // Only the presentation follows the width: the card the user chose stays
      // open across any resize, wide or narrow. Until the user touches it, a
      // wide container expands the card and a narrow one keeps its title bar.
      setCompactPanels(compact)
      if (!panelTouched.current) setPanelOpen(!compact)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [loadAttempt, sessionId, tab.id])

  const toggleLayers = (): void => {
    panelTouched.current = true
    setPanelOpen(open => !open)
  }
  const panel = (
    <UnifiedMapPanel
      key={sessionId}
      wire={effectiveWire!} sessionId={sessionId} occurrenceKey={tab.id} occurrence={occurrenceOf} t={t} useResource={useResource}
      panelSubmit={panelSubmit} changeSubmit={changeSubmit} imageUrl={imageUrl} liveViewport={liveViewport}
      {...(waybackCatalog === undefined ? {} : { waybackCatalog })}
      open={panelOpen}
      onOpenChange={(open: boolean) => { panelTouched.current = true; setPanelOpen(open) }}
    />
  )
  return (
    <section data-map-container="" data-map-session={sessionId} data-map-tab={tab.id}>
      <div ref={holder} data-map-canvas="" />
      {loadState.kind === 'loading' && <p data-map-state="loading" role="status" aria-live="polite">{t('view.loading')}</p>}
      {loadState.kind === 'error' && (
        <p data-map-state="error" role="alert">
          {t('view.loadError')}
          <button type="button" onClick={() => setLoadAttempt(value => value + 1)}>{t('view.retry')}</button>
        </p>
      )}
      {effectiveWire !== undefined && (
        <>
          {interaction !== undefined && (
            <MapUseStatus
              interaction={interaction}
              onStop={() => { if (interaction.turnStartSeq !== null) occurrenceOf()?.stopMapUse(interaction.turnStartSeq) }}
              t={t}
            />
          )}
          {controlError && <p data-map-state="error" role="alert">{t('use.stopFailed')}</p>}
          {(sourceFailure !== null || hydrationError) && (
            <div data-map-source-error="" role="alert">
              <span>{t(sourceFailure === 'retrying' ? 'view.sourceRetrying' : 'view.sourceError')}</span>
              <button type="button" onClick={() => {
                if (hydrationError) {
                  setFailedHydrationKeys(prev => (prev.size === 0 ? prev : new Set()))
                  setHydrationAttempt(attempt => attempt + 1)
                }
                occurrenceOf()?.retrySource()
              }}>{t('view.retry')}</button>
            </div>
          )}
          <div
            data-map-rail={compactPanels ? undefined : 'wide'}
            data-map-overlay-content=""
            style={attributionHeight === null ? undefined : ({ '--map-attribution-height': `${attributionHeight}px` } as CSSProperties)}
          >
            <div data-map-panel-lane="">{panel}</div>
            <MapboxControls occurrence={occurrenceOf} t={t} onAttributionHeightChange={setAttributionHeight} layersOpen={panelOpen} onToggleLayers={toggleLayers} />
            {inspection !== null && <FeatureCard inspection={inspection} onClose={closeInspection} t={t} />}
          </div>
        </>
      )}
    </section>
  )
}
