/**
 * The ArcGIS view lifecycle behind one map tab occurrence.
 *
 * The view is created lazily at first mount: `@arcgis/core` is heavy, and a
 * tab opened late must not pay for it at plugin load. Zero-key mode bars
 * Esri `basemap`/`ground` enums and the geocoder; World Imagery is added as a
 * public XYZ WebTileLayer with no key.
 * Container state (WGS84 GeoJSON layers, view record, mode) is applied
 * idempotently after every convergence.
 */
import esriConfig from '@arcgis/core/config.js'
import type { RequestInterceptor } from '@arcgis/core/request/types.js'
import Point from '@arcgis/core/geometry/Point.js'
import SpatialReference from '@arcgis/core/geometry/SpatialReference.js'
import { featureIdOf } from '@map-harness/spatial-viz/browser'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MapContainerState, MapLayerStream, MapLayerTerrain } from '../registry.ts'
import { geoJsonBbox } from './bbox.ts'
import type { MapHarnessTestHandle, MapOccurrence, MapControlState } from './face.ts'
import { viewCameraEquals, zoomFromScale } from './view-policy.ts'
import { createRenderReceiptStore, type MapRenderFailure, type MapRenderReceipt } from './render-receipt.ts'
import {
  createLayerRenderer,
  rewriteVirtualSourceRequest,
  VIRTUAL_SOURCE_URL_PREFIX,
} from './occurrence/layer-renderer.ts'
import { createViewBootstrap, bboxInView } from './occurrence/view-bootstrap.ts'
import { createObservationBridge, setCaptureTimeoutForTest } from './occurrence/observation-bridge.ts'
import { createInteractionBridge } from './occurrence/interaction-bridge.ts'
import type { MapOccurrenceHooks, OccurrenceSharedState, RenderLayerHandle } from './occurrence/types.ts'

export { setCaptureTimeoutForTest }

/** Live instances in this browser module; tab close releases the Session for a later reopen. */
const sessionOccurrences = new Map<SessionId, MapOccurrence>()

/**
 * Build one occurrence's map face.
 * @param getState - reads the current container state.
 * @param sessionId - exclusive owning Session in this browser module.
 * @param occurrenceKey - the bound Sidebar tab id used by render receipts and gestures.
 * @param hooks - observation delivery and its clock.
 * @returns the lazy ArcGIS face; dispose releases its Session identity.
 * @throws If that Session already owns a live occurrence.
 */
export function createMapOccurrence(
  getState: () => MapContainerState | undefined,
  sessionId: SessionId,
  occurrenceKey: string,
  hooks: MapOccurrenceHooks = {},
): MapOccurrence {
  if (sessionOccurrences.has(sessionId)) throw new Error('A map occurrence is already bound to this Session')
  const handleKey = `${sessionId}:${occurrenceKey}`
  const sourceInterceptor: RequestInterceptor = {
    urls: VIRTUAL_SOURCE_URL_PREFIX,
    before: rewriteVirtualSourceRequest,
  }
  const receiptStore = createRenderReceiptStore(sessionId, occurrenceKey, hooks.browserStorage)
  const initialGeneration = receiptStore.get()?.generation ?? 0
  const controlListeners = new Set<(state: MapControlState | null) => void>()
  let inspectedUseSeq: number | null = null
  let knownLayerIds: Set<string> | undefined
  let publishedHandle: MapHarnessTestHandle | undefined

  const shared: OccurrenceSharedState = {
    sessionId,
    occurrenceKey,
    getState,
    hooks,
    disposed: false,
    holder: undefined,
    generation: initialGeneration,
    viewId: null,
    attempt: 0,
    renderWait: undefined,
    renderKey: undefined,
    receipt: Object.freeze({
      sessionId, occurrenceKey, status: 'unavailable', revision: getState()?.revision ?? null,
      renderedRevision: null, generation: initialGeneration, viewId: null, attempt: 0,
      layerVersions: Object.freeze([]), failedLayers: Object.freeze([]),
      reason: 'not-mounted', at: new Date().toISOString(),
    }),
    cameraEpoch: 0,
    gestureEpoch: 0,
    layoutEpoch: 0,
    renderUpdateEpoch: 0,
    mapUseStoppedTurn: null,
    mapView: undefined,
    sceneView: undefined,
    mapForMapView: undefined,
    mapForSceneView: undefined,
    mapEngineKey: undefined,
    sceneEngineKey: undefined,
    pendingUserCamera: false,
    appliedCamera: undefined,
    supersededCamera: undefined,
    observationAttempt: undefined,
    lastObservationSeq: null,
    mapUseAttempt: undefined,
    lastMapUseSeq: null,
  }

  // Forward-declared orchestrator closures wired across the four bridges.
  let applyStateRef: (possible: MapContainerState | undefined) => void = () => {}
  let zoomToClusterRef: (badge: Parameters<typeof viewBootstrap.zoomToCluster>[0]) => void = () => {}
  let attachGestureRef: (
    view: Parameters<typeof interactionBridge.attachGestureView>[0],
    mode: 'map' | 'scene',
    readCamera: Parameters<typeof interactionBridge.attachGestureView>[2],
  ) => void = () => {}
  let muteGestureRef: () => void = () => {}
  let clearHoverForLayerRef: (layerId: string) => void = () => {}

  const layerRenderer = createLayerRenderer({
    shared,
    applyCurrentState: () => applyStateRef(getState()),
    clearHoverForLayer: layerId => clearHoverForLayerRef(layerId),
    zoomToCluster: badge => zoomToClusterRef(badge),
    invalidateActiveRender: () => {
      if (shared.observationAttempt?.frozen !== undefined) observationBridge.invalidateObservationAttempt()
      interactionBridge.invalidateMapUseAttempt('stale')
    },
  })

  esriConfig.request.interceptors.push(sourceInterceptor)
  esriConfig.request.interceptors.push(layerRenderer.tileInterceptor)

  const observationBridge = createObservationBridge({
    shared,
    getLabelOverlay: () => layerRenderer.getLabelOverlay(),
    getSourceDescriptor: () => layerRenderer.getSourceDescriptor(),
  })

  function observe(next: MapRenderReceipt, state: MapContainerState | undefined): void {
    receiptStore.set(next)
    shared.receipt = receiptStore.get()!
    if (state !== undefined) publishHandle(state)
    notifyControlState()
    void observationBridge.maybeCaptureObservation()
  }

  function unavailable(reason: 'not-mounted' | 'no-projection' | 'disposed', state: MapContainerState | undefined): void {
    shared.renderWait?.abort()
    shared.renderKey = undefined
    observe({
      ...shared.receipt, status: 'unavailable', revision: state?.revision ?? null, renderedRevision: null,
      generation: shared.generation, viewId: null, attempt: ++shared.attempt, layerVersions: [], failedLayers: [], reason,
      at: new Date().toISOString(),
    }, state)
  }

  function destroyViews(): void {
    observationBridge.invalidateObservationAttempt()
    interactionBridge.clearForDestroy()
    shared.renderWait?.abort()
    shared.renderKey = undefined
    const liveMaps = viewBootstrap.destroyViewEngines()
    layerRenderer.clearForDestroy(liveMaps)
    shared.mapView?.destroy()
    shared.sceneView?.destroy()
    for (const map of liveMaps) map.destroy()
    shared.mapView = undefined
    shared.sceneView = undefined
    shared.mapForMapView = undefined
    shared.mapForSceneView = undefined
    shared.mapEngineKey = undefined
    shared.sceneEngineKey = undefined
    shared.appliedCamera = undefined
    shared.pendingUserCamera = false
    shared.supersededCamera = undefined
    shared.viewId = null
    notifyControlState()
  }

  const viewBootstrap = createViewBootstrap({
    shared,
    attachGestureView: (view, mode, readCamera) => attachGestureRef(view, mode, readCamera),
    muteGestureAttribution: () => muteGestureRef(),
    observe,
    destroyViews,
    onControlStateChange: () => notifyControlState(),
  })
  function notifyControlState(): void {
    if (controlListeners.size === 0) return
    const next = viewBootstrap.mapControlState()
    for (const listener of [...controlListeners]) listener(next)
  }
  zoomToClusterRef = badge => viewBootstrap.zoomToCluster(badge)

  const interactionBridge = createInteractionBridge({
    shared,
    layerByName: layerRenderer.layerByName,
    setHighlight: (layerId, ids, source) => layerRenderer.setHighlight(layerId, ids, source),
    placeLabelsNow: () => layerRenderer.placeLabelsNow(),
    setLabelOverlaySuspended: suspended => layerRenderer.getLabelOverlay()?.setSuspended(suspended),
    invalidateObservationAttempt: () => observationBridge.invalidateObservationAttempt(),
    publishHandle: state => publishHandle(state),
    onControlStateChange: () => notifyControlState(),
  })
  attachGestureRef = (view, mode, readCamera) => interactionBridge.attachGestureView(view, mode, readCamera)
  muteGestureRef = () => interactionBridge.muteGestureAttribution()
  clearHoverForLayerRef = layerId => interactionBridge.clearHoverForLayer(layerId)

  function applyState(possible: MapContainerState | undefined): void {
    if (shared.disposed) return
    if (possible === undefined || shared.holder === undefined) {
      unavailable(possible === undefined ? 'no-projection' : 'not-mounted', possible)
      return
    }
    if (possible.mode === 'map' && shared.sceneView !== undefined) destroyViews()
    if (possible.mode === 'scene' && shared.mapView !== undefined) destroyViews()
    let active: ReturnType<typeof viewBootstrap.ensureMap> | ReturnType<typeof viewBootstrap.ensureScene>
    try {
      active = possible.mode === 'scene' ? viewBootstrap.ensureScene(possible) : viewBootstrap.ensureMap(possible)
    } catch {
      observe({
        ...shared.receipt, status: 'failed', revision: possible.revision, renderedRevision: null,
        generation: shared.generation, viewId: shared.viewId, attempt: ++shared.attempt, layerVersions: [],
        failedLayers: [{ layerId: null, code: 'VIEW_FAILED' }], reason: null, at: new Date().toISOString(),
      }, possible)
      return
    }
    if (active === undefined) return
    const key = JSON.stringify([shared.generation, possible.revision, possible.view, possible.aoi, possible.basemap, possible.imageryDisplay, possible.interaction?.lastResult?.sourceCallSeq, possible.interaction?.turnStartSeq,
      [...possible.layers.values()].map(record => [record.id, layerRenderer.renderToken(record), record.visible, record.opacity])])
    if (key === shared.renderKey) {
      publishHandle(possible)
      return
    }
    shared.renderWait?.abort()
    shared.renderWait = new AbortController()
    const signal = shared.renderWait.signal
    shared.renderKey = key
    const known = knownLayerIds
    const added = known === undefined ? [] : [...possible.layers.values()].filter(layer => !known.has(layer.id))
    knownLayerIds = new Set(possible.layers.keys())
    const sourceFailures = active.map == null ? [{ layerId: 'basemap', code: 'BASEMAP_FAILED' } as MapRenderFailure] : layerRenderer.syncSourceCarriers(active.map, possible)
    const failures = [...sourceFailures, ...layerRenderer.applyLayers(active, possible)]
    const earlyCarrier = layerRenderer.getEarlySourceCarrier()
    const baseCarrier = layerRenderer.getBaseSourceCarrier()
    const labelCarrier = layerRenderer.getLabelSourceCarrier()
    const target: MapRenderReceipt = {
      sessionId, occurrenceKey, status: 'applied', revision: possible.revision, renderedRevision: null,
      generation: shared.generation, viewId: shared.viewId, attempt: ++shared.attempt,
      layerVersions: [
        ...(earlyCarrier === undefined ? [] : [{ id: 'early-imagery', token: possible.imageryDisplay.earlySource?.configDigest ?? 'fixed-release' }]),
        ...(baseCarrier === undefined ? [] : [{ id: 'basemap', token: possible.basemap?.basemap.configDigest ?? 'legacy' }]),
        ...(labelCarrier === undefined ? [] : [{ id: 'labels', token: possible.basemap?.labels?.configDigest ?? 'default-amap' }]),
        ...[...possible.layers.values()].map(record => ({ id: record.id, token: layerRenderer.renderToken(record) })),
      ],
      failedLayers: [], reason: null, at: new Date().toISOString(),
    }
    try {
      layerRenderer.applyAoi(active, possible)
    } catch {
      failures.push({ layerId: null, code: 'AOI_FAILED' } as MapRenderFailure)
    }
    const nextCamera = possible.view
    const cameraMoved = shared.appliedCamera !== undefined && !viewCameraEquals(shared.appliedCamera, nextCamera)
    let targetCameraSettlement = viewBootstrap.getCameraSettlement(active)
    if (shared.appliedCamera === undefined || !viewCameraEquals(shared.appliedCamera, nextCamera)) {
      const result = possible.interaction?.lastResult
      const blocked = shared.appliedCamera !== undefined && result?.view !== null && result?.targetRevision === possible.revision - 1
        && (shared.mapUseStoppedTurn === possible.interaction?.turnStartSeq || possible.interaction?.stopped === 'user-interrupted')
      if (blocked) shared.supersededCamera = { revision: possible.revision, turnStartSeq: possible.interaction?.turnStartSeq ?? null }
      if (!blocked) targetCameraSettlement = viewBootstrap.syncCamera(active, possible.view)
      shared.appliedCamera = nextCamera
    }
    const framed = added.reverse()
      .map(layer => {
        if (layer.role === 'user-annotation') return null
        if (layer.data !== undefined) return geoJsonBbox(layer.data)
        return layer.bbox === undefined ? null : { west: layer.bbox[0], south: layer.bbox[1], east: layer.bbox[2], north: layer.bbox[3] }
      })
      .find(bbox => bbox !== null)
    if (framed !== undefined && framed !== null && !cameraMoved && !bboxInView(active, framed)
      && !viewBootstrap.hasProtectedCameraWrite(active)) {
      targetCameraSettlement = viewBootstrap.frameBbox(active, framed)
    }
    const layers: RenderLayerHandle[] = []
    if (earlyCarrier !== undefined) layers.push({ id: 'early-imagery', graphics: earlyCarrier })
    if (baseCarrier !== undefined) layers.push({ id: 'basemap', graphics: baseCarrier })
    if (labelCarrier !== undefined) layers.push({ id: 'labels', graphics: labelCarrier })
    if (possible.imageryDisplay.recentVisible && baseCarrier === undefined) {
      if (!failures.some(failure => failure.layerId === 'basemap')) {
        failures.push({ layerId: 'basemap', code: 'BASEMAP_FAILED' })
      }
    }
    layers.push(...[...layerRenderer.layerByName].filter(([, live]) => live.carrier.visible)
      .map(([id, live]) => ({ id, graphics: live.carrier })))
    const aoiLive = layerRenderer.getAoiLive()
    if (aoiLive !== undefined) layers.push({ id: null, graphics: aoiLive.graphics })
    observe(failures.length > 0 ? { ...target, status: 'failed', failedLayers: failures } : target, possible)
    if (failures.length > 0) return
    layerRenderer.placeLabelsNow()
    void viewBootstrap.finishRender(active, possible, target, layers, targetCameraSettlement, signal)
    const inspected = possible.interaction?.lastResult
    if (inspected?.action === 'click' && inspected.sourceCallSeq !== inspectedUseSeq) {
      inspectedUseSeq = inspected.sourceCallSeq
      const hit = inspected.hits[0]
      const entry = hit === undefined ? undefined : layerRenderer.layerByName.get(hit.layerId)?.entries.find(candidate => candidate.id === hit.featureId)
      if (hit !== undefined && entry !== undefined) interactionBridge.reportHover({ layerId: hit.layerId, featureId: hit.featureId, entry, inspection: hit }, active)
      else interactionBridge.reportHover(null)
    }
  }
  applyStateRef = applyState

  function publishHandle(state: MapContainerState): void {
    const handles = (globalThis as { __mapHarness?: Map<string, unknown> }).__mapHarness ?? new Map()
    ;(globalThis as { __mapHarness?: Map<string, unknown> }).__mapHarness = handles
    const handle = {
      renderReceipt: shared.receipt,
      mode: state.mode,
      layerCount: state.layers.size,
      center: state.view.center,
      zoom: state.view.zoom,
      wkid: state.view.wkid,
      engine: 'arcgis-core',
      get observationCapture(): MapHarnessTestHandle['observationCapture'] {
        const active = shared.mapView ?? shared.sceneView
        const liveState = getState()
        const captureIdentity = liveState === undefined ? null : observationBridge.captureIdentityOf(liveState)
        return {
          cameraEpoch: captureIdentity?.cameraEpoch ?? -1,
          layoutEpoch: shared.layoutEpoch,
          updating: active === undefined || active.destroyed ? null : active.updating,
          renderUpdateEpoch: shared.renderUpdateEpoch,
          receiptStatus: shared.receipt.status,
          renderedRevision: shared.receipt.renderedRevision,
          generation: shared.receipt.generation,
        }
      },
      get camera(): MapHarnessTestHandle['camera'] {
        const active = shared.mapView ?? shared.sceneView
        if (active === undefined || active.destroyed) return null
        const longitude = active.center?.longitude
        const latitude = active.center?.latitude
        const wkid = active.spatialReference?.wkid
        const zoom = active.zoom >= 0 ? active.zoom : zoomFromScale(active.scale)
        if (typeof longitude !== 'number' || typeof latitude !== 'number' || typeof wkid !== 'number'
          || ![longitude, latitude, zoom, wkid].every(Number.isFinite)) return null
        return { center: [longitude, latitude], zoom, wkid }
      },
      styledLayers: [...state.layers.values()].filter(layer => layer.style !== undefined).map(layer => layer.id),
      visibleFeatureCount: [...layerRenderer.layerByName.values()].reduce((total, live) => total + live.entries.length, 0),
      frameIndex: layerRenderer.getTimeFrame()?.index ?? null,
      highlightCount: [...new Set([...layerRenderer.highlights.keys(), ...layerRenderer.inspectionHighlights.keys()])]
        .reduce((total, id) => total + layerRenderer.highlightIds(id).size, 0),
      get labelCount() { return layerRenderer.getPlacedLabelCount() },
      get latestObservation(): MapHarnessTestHandle['latestObservation'] { return state.latestObservation },
      get interaction(): MapHarnessTestHandle['interaction'] { return state.interaction },
      get labels() { return (layerRenderer.getLabelOverlay()?.labels ?? []).map(label => ({ text: label.text, x: label.x, y: label.y, color: label.color })) },
      get labelClusters() { return (layerRenderer.getLabelOverlay()?.clusters ?? []).map(badge => ({ x: badge.x, y: badge.y, count: badge.count, bbox: badge.bbox })) },
      get annotationDrawing() { return interactionBridge.getDrawingState() },
      get annotationSnapshot(): MapHarnessTestHandle['annotationSnapshot'] {
        return state.layers.get('user-annotations') ?? null
      },
      get visualProposals(): MapHarnessTestHandle['visualProposals'] {
        return [...state.visualProposals]
      },
      get observationHistory(): MapHarnessTestHandle['observationHistory'] {
        return [...state.observationHistory]
      },
      get comparisons(): MapHarnessTestHandle['comparisons'] {
        return [...state.comparisons]
      },
      get visualChanges(): MapHarnessTestHandle['visualChanges'] {
        return [...state.visualChanges]
      },
      screenOf(longitude: number, latitude: number) {
        if (shared.mapView === undefined || shared.mapView.destroyed) return null
        const screen = shared.mapView.toScreen(new Point({ longitude, latitude, spatialReference: SpatialReference.WGS84 }))
        return screen == null ? null : { x: screen.x, y: screen.y }
      },
      terrainRevisions: [...state.layers.values()]
        .filter(layer => layer.terrain !== undefined)
        .map(layer => `${layer.id}@${(layer.terrain as MapLayerTerrain).revision}`),
      streamStates: [...state.layers.values()]
        .filter(layer => layer.stream !== undefined)
        .map(layer => {
          const stream = layer.stream as MapLayerStream
          return {
            id: layer.id,
            mode: stream.mode,
            revision: stream.revision,
            paused: stream.paused,
            watermarkMs: stream.watermarkMs,
            lagMs: stream.lagMs,
            gapWindows: stream.gapWindows,
            lateRevisions: stream.lateRevisions,
          }
        }),
      gesture: interactionBridge.getGestureMetrics(),
    } satisfies MapHarnessTestHandle
    handles.set(handleKey, handle)
    publishedHandle = handle
  }

  const occurrence: MapOccurrence = {
    sourceFailure: () => layerRenderer.getCombinedSourceFailure(),
    retrySource: () => layerRenderer.retrySource(),
    getRenderReceipt: () => shared.receipt,
    getPersistedRenderReceipt: () => receiptStore.get(),
    getGestureMetrics: () => interactionBridge.getGestureMetrics(),
    submitGestureObservation: () => interactionBridge.submitGestureObservation(),
    mount(element: HTMLDivElement | undefined) {
      if (shared.disposed) return
      if (shared.holder !== undefined && shared.holder !== element) destroyViews()
      shared.holder = element instanceof HTMLDivElement ? element : undefined
      applyState(getState())
    },
    refresh(next: MapContainerState | undefined) {
      applyState(next)
      void observationBridge.maybeCaptureObservation()
    },
    focusLayer(layerId: string) {
      const live = layerRenderer.layerByName.get(layerId)
      if (live === undefined) return
      const record = getState()?.layers.get(layerId)
      const bbox = record === undefined
        ? null
        : record.data !== undefined
          ? geoJsonBbox(record.data)
          : record.bbox !== undefined
            ? { west: record.bbox[0], south: record.bbox[1], east: record.bbox[2], north: record.bbox[3] }
            : null
      if (bbox === null) return
      const active = shared.mapView ?? shared.sceneView
      if (active !== undefined) void viewBootstrap.frameBbox(active, bbox)
    },
    focusFeature(layerId: string, featureId: string) {
      const live = layerRenderer.layerByName.get(layerId)
      if (live === undefined) return
      const features = getState()?.layers.get(layerId)?.data?.features
      if (features === undefined) return
      for (const [index, feature] of features.entries()) {
        if (featureIdOf(feature as { id?: unknown }, index) !== featureId) continue
        const bbox = geoJsonBbox(feature.geometry)
        if (bbox !== null) {
          const active = shared.mapView ?? shared.sceneView
          if (active !== undefined) void viewBootstrap.frameBbox(active, bbox)
        }
        return
      }
    },
    setTimeFrame(frame) {
      const previous = layerRenderer.getTimeFrame()
      if (previous?.index === frame?.index && previous?.startMs === frame?.startMs && previous?.endMs === frame?.endMs) return
      // A time filter changes the features under the same screen coordinates.
      shared.cameraEpoch += 1
      if (shared.observationAttempt?.frozen !== undefined) observationBridge.invalidateObservationAttempt()
      interactionBridge.invalidateMapUseAttempt('stale')
      interactionBridge.dismissInspection()
      layerRenderer.setTimeFrame(frame)
      applyState(getState())
    },
    setHighlight: (layerId, ids, source) => layerRenderer.setHighlight(layerId, ids, source),
    dismissInspection: () => interactionBridge.dismissInspection(),
    captureView: () => observationBridge.captureLiveView(),
    runMapUse: (request, observation) => interactionBridge.runMapUse(request, observation),
    stopMapUse(turn) {
      if (getState()?.interaction?.turnStartSeq === turn) interactionBridge.takeMapControl()
    },
    startAnnotationDrawing: kind => interactionBridge.startAnnotationDrawing(kind),
    startAnnotationEditing: (featureId, geometry, expectedUpdatedAt) =>
      interactionBridge.startAnnotationEditing(featureId, geometry, expectedUpdatedAt),
    cancelAnnotationDrawing: () => interactionBridge.cancelAnnotationDrawing(),
    annotationDrawingState: () => interactionBridge.getDrawingState(),
    subscribeDrawingState: listener => interactionBridge.subscribeDrawingState(listener),
    mapControlState: () => viewBootstrap.mapControlState(),
    subscribeControlState: listener => {
      controlListeners.add(listener)
      return () => { controlListeners.delete(listener) }
    },
    zoomBy: delta => viewBootstrap.zoomBy(delta),
    resetBearing: () => viewBootstrap.resetBearing(),
    dispose() {
      if (shared.disposed) return
      interactionBridge.takeMapControl()
      shared.disposed = true
      interactionBridge.invalidateMapUseAttempt('stale')
      shared.mapUseAttempt?.controller.abort()
      sessionOccurrences.delete(sessionId)
      layerRenderer.disposeSourceRequests()
      destroyViews()
      controlListeners.clear()
      shared.holder = undefined
      shared.receipt = Object.freeze({ ...shared.receipt, status: 'unavailable', renderedRevision: null, viewId: null, reason: 'disposed' })
      const handles = (globalThis as { __mapHarness?: Map<string, unknown> }).__mapHarness
      if (handles !== undefined && handles.get(handleKey) === publishedHandle) handles.delete(handleKey)
      publishedHandle = undefined
      const interceptors = esriConfig.request.interceptors
      const interceptorAt = interceptors.indexOf(sourceInterceptor)
      if (interceptorAt >= 0) interceptors.splice(interceptorAt, 1)
      const tileInterceptorAt = interceptors.indexOf(layerRenderer.tileInterceptor)
      if (tileInterceptorAt >= 0) interceptors.splice(tileInterceptorAt, 1)
    },
  }
  sessionOccurrences.set(sessionId, occurrence)
  return occurrence
}

/** Built-in ArcGIS MapView/SceneView engine adapter exported by the lazy `client.occurrence.js` chunk. */
export const arcgisEngineAdapter: import('./engine/adapter.ts').MapEngineAdapter<
  Parameters<typeof createMapOccurrence>[3]
> = Object.freeze({
  id: 'arcgis-core' as const,
  label: 'ArcGIS Core',
  capabilities: Object.freeze({
    supports3D: true,
    supportsVectorTiles: true,
    headless: false,
    supportsAnnotations: true,
  }),
  createOccurrence: createMapOccurrence,
})
