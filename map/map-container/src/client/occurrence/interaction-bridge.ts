/**
 * Gesture tracking, pointer inspection hit-testing, annotation SketchViewModel
 * hosting, and map-use interaction fencing for one live ArcGIS map occurrence.
 */
import Graphic from '@arcgis/core/Graphic.js'
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer.js'
import SketchViewModel from '@arcgis/core/widgets/Sketch/SketchViewModel.js'
import Point from '@arcgis/core/geometry/Point.js'
import Polyline from '@arcgis/core/geometry/Polyline.js'
import Polygon from '@arcgis/core/geometry/Polygon.js'
import SpatialReference from '@arcgis/core/geometry/SpatialReference.js'
import { projectAsync } from '@arcgis/core/geometry/projectionUtils.js'
import { watch } from '@arcgis/core/core/reactiveUtils.js'
import type MapView from '@arcgis/core/views/MapView.js'
import type SceneView from '@arcgis/core/views/SceneView.js'
import type { MapInteractionDeclineCode, MapInteractionHit, MapUseClientRequest } from '../../interaction-protocol.ts'
import type { MapObservationRecord } from '../../observation-protocol.ts'
import type { AnnotationGeometry } from '../../protocol.ts'
import type { MapContainerState, MapViewRecord } from '../../registry.ts'
import { cssPointOf, displayPointOf, interactionHitOf, wgs84OfDisplayPoint } from '../../map-use.ts'
import {
  createAnnotationDrawingHost,
  type AnnotationDrawKind,
  type AnnotationDrawingState,
  type SketchViewModelFace,
} from '../annotation-drawing.ts'
import { featureScreenRectEqual, featureScreenRectOf, type FeatureScreenPoint, type FeatureScreenRect } from '../feature-card-anchor.ts'
import {
  createGestureObserver,
  emptyGestureMetrics,
  realGestureClock,
  type GestureCameraSnapshot,
  type GestureEmit,
  type GestureMetrics,
  type GestureObserver,
} from '../gesture.ts'
import {
  cancelMapUse,
  claimMapUse,
  declineMapUse,
  fenceRefusalOf,
  stopMapUseTurn,
  submitMapUse,
  type LiveMapUseFence,
} from '../map-use-client.ts'
import { cameraOf, captureViewOf } from '../observation-capture.ts'
import { inspectionOf } from '../popup.ts'
import { viewportSnapshotOf } from '../view-policy.ts'
import { labelFieldOf } from './layer-renderer.ts'
import type { AnnotationDraftLayer, AppliedLayer, HoveredTarget, OccurrenceSharedState } from './types.ts'

/** View events whose arrival attributes camera changes to the user. */
const GESTURE_INTERACTION_EVENTS = ['pointer-down', 'drag', 'pointer-drag', 'mouse-wheel', 'key-down', 'double-click'] as const

/**
 * Plain-number camera snapshot from the live view, or `undefined` when unavailable.
 * @param view - active 2D or 3D view.
 * @param mode - view container mode.
 * @returns gesture camera snapshot or `undefined`.
 */
export function gestureSnapshotOf(view: MapView | SceneView, mode: 'map' | 'scene'): GestureCameraSnapshot | undefined {
  return viewportSnapshotOf(view, mode) as GestureCameraSnapshot | undefined
}

/**
 * Convert a protocol WGS84 annotation geometry into its ArcGIS geometry instance.
 * @param geometry - WGS84 GeoJSON annotation geometry.
 * @returns Point, Polyline, or Polygon in WGS84.
 */
export function arcgisGeometryOfAnnotation(geometry: AnnotationGeometry): Point | Polyline | Polygon {
  if (geometry.type === 'Point') return new Point({ longitude: geometry.coordinates[0], latitude: geometry.coordinates[1], spatialReference: SpatialReference.WGS84 })
  if (geometry.type === 'LineString') return new Polyline({ paths: [geometry.coordinates.map(point => [point[0], point[1]])], spatialReference: SpatialReference.WGS84 })
  return new Polygon({ rings: geometry.coordinates.map(ring => ring.map(point => [point[0], point[1]])), spatialReference: SpatialReference.WGS84 })
}

/**
 * Create the interaction bridge handling gestures, hover inspection, annotation editing, and map-use fencing.
 * @param deps - shared occurrence state and callbacks to layers, label placement, highlights, and handle publishing.
 * @returns interaction bridge API.
 */
export function createInteractionBridge(deps: {
  readonly shared: OccurrenceSharedState
  readonly layerByName: ReadonlyMap<string, AppliedLayer>
  readonly setHighlight: (layerId: string, ids: ReadonlySet<string>, source?: 'selection' | 'inspection') => void
  readonly placeLabelsNow: () => void
  readonly setLabelOverlaySuspended: (suspended: boolean) => void
  readonly invalidateObservationAttempt: () => void
  readonly publishHandle: (state: MapContainerState) => void
  readonly onControlStateChange?: () => void
}): {
  readonly attachGestureView: (
    view: MapView | SceneView,
    mode: 'map' | 'scene',
    readCamera: () => MapView['viewpoint'] | SceneView['camera'],
  ) => void
  readonly muteGestureAttribution: () => void
  readonly reportHover: (target: HoveredTarget | null, view?: MapView | SceneView) => void
  readonly clearHoverForLayer: (layerId: string) => void
  readonly dismissInspection: () => void
  readonly invalidateMapUseAttempt: (code: MapInteractionDeclineCode) => void
  readonly runMapUse: (request: MapUseClientRequest, observation: MapObservationRecord | null) => Promise<void>
  readonly takeMapControl: () => void
  readonly startAnnotationDrawing: (kind: AnnotationDrawKind) => Promise<'started' | 'busy' | 'no-view' | 'scene-mode'>
  readonly startAnnotationEditing: (featureId: string, geometry: AnnotationGeometry, expectedUpdatedAt: string) => Promise<'started' | 'busy' | 'no-view' | 'scene-mode'>
  readonly cancelAnnotationDrawing: () => boolean
  readonly getDrawingState: () => AnnotationDrawingState
  readonly subscribeDrawingState: (listener: (state: AnnotationDrawingState) => void) => () => void
  readonly getGestureMetrics: () => GestureMetrics
  readonly submitGestureObservation: () => 'emitted' | 'no-view'
  readonly clearForDestroy: () => void
} {
  const { shared } = deps
  const gestureHandles: { remove(): void }[] = []
  const drawingListeners = new Set<(state: AnnotationDrawingState) => void>()
  let gestureObserver: GestureObserver | undefined
  let userCameraReportToken = 0
  let hoverBusy = false
  let hoveredTarget: HoveredTarget | null = null
  let hoveredAnchor: FeatureScreenRect | null = null
  let hoverNext: { readonly view: MapView; readonly x: number; readonly y: number; readonly sequence: number } | 'leave' | undefined
  let hoverSequence = 0
  let drawingState: AnnotationDrawingState = { status: 'idle', kind: null, lastError: null }
  let drawingHost: ReturnType<typeof createAnnotationDrawingHost<MapView, AnnotationDraftLayer>> | undefined

  const gestureEmit: GestureEmit = (text, observation) => {
    const state = shared.getState()
    if (state !== undefined) deps.publishHandle(state)
    shared.hooks.onGestureObservation?.(text, observation)
  }

  function invalidateMapUseAttempt(code: MapInteractionDeclineCode): void {
    const active = shared.mapUseAttempt
    if (active === undefined) return
    if (active.abortCode !== 'user-interrupted') active.abortCode = code
    if (active.token !== undefined && !active.controller.signal.aborted) {
      active.controller.abort(new DOMException(`map use ${code}`, 'AbortError'))
    }
  }

  function takeMapControl(): void {
    deps.invalidateObservationAttempt()
    invalidateMapUseAttempt('user-interrupted')
    const state = shared.getState()?.interaction
    if (state === undefined || !state.open || state.turnStartSeq === null
      || (state.actions === 0 && state.observations === 0) || state.stopped !== null
      || shared.mapUseStoppedTurn === state.turnStartSeq) return
    shared.mapUseStoppedTurn = state.turnStartSeq
    void stopMapUseTurn(shared.sessionId, state.turnStartSeq).then(ok => {
      if (!ok && !shared.disposed) shared.hooks.onControlError?.()
    })
  }

  function ensureDrawingHost(): ReturnType<typeof createAnnotationDrawingHost<MapView, AnnotationDraftLayer>> {
    drawingHost ??= createAnnotationDrawingHost<MapView, AnnotationDraftLayer>({
      viewOf: () => shared.mapView,
      modeOf: () => shared.getState()?.mode ?? 'map',
      createLayer() {
        const actual = new GraphicsLayer({ title: 'User annotation draft' })
        let destroyed = false
        const draft: AnnotationDraftLayer = {
          actual,
          removeAll: () => actual.removeAll(),
          destroy: () => {
            if (destroyed) return
            destroyed = true
            shared.mapForMapView?.remove(actual)
            actual.destroy()
          },
        }
        shared.mapForMapView?.add(actual)
        return draft
      },
      createSketch: (view, layer) => new SketchViewModel({
        view,
        layer: layer.actual,
        creationMode: 'single',
        defaultCreateOptions: { mode: 'click' },
      }) as SketchViewModelFace,
      projectGeometry: geometry => projectAsync(geometry, SpatialReference.WGS84),
      submit: (geometry, kind) => shared.hooks.onAnnotationCreate?.(geometry, kind) ?? Promise.resolve(),
      submitUpdate: (featureId, geometry, expectedUpdatedAt) => shared.hooks.onAnnotationUpdate?.(featureId, geometry, expectedUpdatedAt) ?? Promise.resolve(),
      onState: next => {
        drawingState = next
        for (const listener of [...drawingListeners]) listener(next)
      },
    })
    return drawingHost
  }

  async function wgs84CenterOf(view: MapView | SceneView): Promise<[number, number] | undefined> {
    const center = view.center
    if (center === null || center === undefined) return undefined
    const longitude = center.longitude
    const latitude = center.latitude
    if (typeof longitude === 'number' && typeof latitude === 'number'
      && Number.isFinite(longitude) && Number.isFinite(latitude)) return [longitude, latitude]
    const projected = await projectAsync(center, SpatialReference.WGS84)
    const projectedRecord = projected as Record<string, unknown> | null
    const projectedLongitude = projectedRecord?.['longitude']
    const projectedLatitude = projectedRecord?.['latitude']
    return typeof projectedLongitude === 'number' && typeof projectedLatitude === 'number'
      && Number.isFinite(projectedLongitude) && Number.isFinite(projectedLatitude)
      ? [projectedLongitude, projectedLatitude]
      : undefined
  }

  async function reportUserCamera(view: MapView | SceneView, snapshot: GestureCameraSnapshot): Promise<void> {
    const notify = shared.hooks.onUserCamera
    const initial = shared.getState()
    if (notify === undefined || initial === undefined) return
    const token = ++userCameraReportToken
    const round6 = (value: number): number => Number.parseFloat(value.toFixed(6))
    const persistUserCamera = async (): Promise<void> => {
      const center = await wgs84CenterOf(view)
      if (center === undefined || shared.disposed || view.destroyed || token !== userCameraReportToken) return
      const current = shared.getState()
      if (current === undefined) return
      const record: MapViewRecord = {
        center: [round6(center[0]), round6(center[1])],
        zoom: round6(snapshot.zoom),
        wkid: current.view.wkid,
        ...(snapshot.scale === undefined ? {} : { scale: round6(snapshot.scale) }),
        ...(snapshot.rotation === undefined ? {} : { rotation: round6(snapshot.rotation) }),
      }
      const samePosition = current.view.wkid === record.wkid && current.view.zoom === record.zoom
        && current.view.center[0] === record.center[0] && current.view.center[1] === record.center[1]
      const sameRotation = (current.view.rotation ?? 0) === (record.rotation ?? 0)
      const sameScale = current.view.scale === undefined || record.scale === undefined || current.view.scale === record.scale
      if (samePosition && sameRotation && sameScale) return
      await notify(record)
    }
    try {
      await persistUserCamera()
    } catch (_cameraPersistFailed) {
      // Camera persistence is advisory; a failed projection or transport leaves live context intact.
    }
  }

  function muteGestureAttribution(): void {
    shared.pendingUserCamera = false
    gestureObserver?.programmatic()
  }

  function projectedScreenOf(view: MapView | SceneView, longitude: number, latitude: number): FeatureScreenPoint | null {
    const screen = view.toScreen(new Point({ longitude, latitude, spatialReference: SpatialReference.WGS84 }))
    return screen == null ? null : { x: screen.x, y: screen.y }
  }

  function reportHover(
    target: HoveredTarget | null,
    view?: MapView | SceneView,
  ): void {
    if (target === null) {
      const previous = hoveredTarget
      hoveredTarget = null
      hoveredAnchor = null
      if (previous !== null) deps.setHighlight(previous.layerId, new Set(), 'inspection')
      shared.hooks.onInspect?.(null)
      return
    }
    if (view === undefined) return
    const fallbackAnchor = target.entry.anchor
    const fallback = fallbackAnchor === null ? null : projectedScreenOf(view, fallbackAnchor.lon, fallbackAnchor.lat)
    const anchor = featureScreenRectOf(target.entry.bbox, (longitude, latitude) => projectedScreenOf(view, longitude, latitude), fallback)
    if (anchor === null) {
      reportHover(null)
      return
    }
    const sameFeature = hoveredTarget?.layerId === target.layerId && hoveredTarget.featureId === target.featureId
    if (sameFeature && featureScreenRectEqual(hoveredAnchor, anchor)) return
    hoveredTarget = target
    hoveredAnchor = anchor
    deps.setHighlight(target.layerId, new Set([target.featureId]), 'inspection')
    shared.hooks.onInspect?.({ ...target.inspection, anchor })
  }

  function refreshHoveredAnchor(view: MapView | SceneView): void {
    const target = hoveredTarget
    if (target === null) return
    const live = deps.layerByName.get(target.layerId)
    if (live === undefined || !live.carrier.visible || !live.entries.includes(target.entry)) {
      reportHover(null)
      return
    }
    reportHover(target, view)
  }

  async function inspectAt(view: MapView, event: { readonly x: number; readonly y: number }, sequence: number): Promise<void> {
    const onInspect = shared.hooks.onInspect
    if (onInspect === undefined) return
    const include = [...deps.layerByName.values()].filter(live => live.kind === 'graphics' && live.carrier.visible).map(live => live.carrier as GraphicsLayer)
    let hits: readonly { readonly type: string; readonly graphic?: Graphic }[]
    try {
      hits = include.length === 0 ? [] : (await view.hitTest({ x: event.x, y: event.y }, { include })).results
    } catch {
      hits = []
    }
    if (shared.disposed || view.destroyed || view !== shared.mapView || sequence !== hoverSequence) return
    for (const hit of hits) {
      if (hit.type !== 'graphic' || hit.graphic === undefined) continue
      for (const [layerId, live] of deps.layerByName) {
        const entry = live.entries.find(candidate => candidate.graphic === hit.graphic)
        if (entry === undefined) continue
        const record = shared.getState()?.layers.get(layerId)
        const attributes = (entry.graphic.attributes ?? {}) as Record<string, unknown>
        reportHover({
          layerId,
          featureId: entry.id,
          entry,
          inspection: inspectionOf({ layerId, layerName: record?.name ?? live.name, featureId: entry.id }, attributes, record === undefined ? null : labelFieldOf(record, live.entries)),
        }, view)
        return
      }
    }
    reportHover(null)
  }

  function hoverAt(view: MapView, event: { readonly x: number; readonly y: number } | null): void {
    const sequence = ++hoverSequence
    hoverNext = event === null ? 'leave' : { view, x: event.x, y: event.y, sequence }
    if (hoverBusy) return
    hoverBusy = true
    void (async () => {
      try {
        while (hoverNext !== undefined && !shared.disposed) {
          const next = hoverNext
          hoverNext = undefined
          if (next === 'leave') reportHover(null)
          else await inspectAt(next.view, next, next.sequence)
        }
      } finally {
        hoverBusy = false
      }
    })()
  }

  function attachGestureView(
    view: MapView | SceneView,
    mode: 'map' | 'scene',
    readCamera: () => MapView['viewpoint'] | SceneView['camera'],
  ): void {
    gestureObserver?.dispose()
    for (const handle of gestureHandles.splice(0)) handle.remove()
    const observer = createGestureObserver({
      sessionId: shared.sessionId,
      occurrenceKey: shared.occurrenceKey,
      generationOf: () => shared.generation,
      emit: gestureEmit,
      clock: shared.hooks.gestureClock ?? realGestureClock,
    })
    gestureObserver = observer
    for (const eventName of GESTURE_INTERACTION_EVENTS) {
      gestureHandles.push(view.on(eventName, () => {
        shared.gestureEpoch += 1
        shared.pendingUserCamera = true
        takeMapControl()
        observer.interaction()
      }))
    }
    gestureHandles.push(watch(
      () => `${view.width}x${view.height}`,
      () => {
        shared.layoutEpoch += 1
        if (shared.observationAttempt?.frozen !== undefined) deps.invalidateObservationAttempt()
        invalidateMapUseAttempt('stale')
      },
    ))
    gestureHandles.push(watch(() => view.updating, () => {
      shared.renderUpdateEpoch += 1
    }, { sync: true }))
    gestureHandles.push(watch(
      () => JSON.stringify(view.padding ?? null),
      () => {
        shared.layoutEpoch += 1
        if (shared.observationAttempt?.frozen !== undefined) deps.invalidateObservationAttempt()
        invalidateMapUseAttempt('stale')
      },
    ))
    if (mode === 'map') {
      gestureHandles.push(view.on('pointer-move', event => { hoverAt(view as MapView, event) }))
      gestureHandles.push(view.on('pointer-leave', () => { hoverAt(view as MapView, null) }))
      gestureHandles.push(watch(() => view.stationary, stationary => {
        if (stationary !== true) {
          deps.setLabelOverlaySuspended(true)
          return
        }
        deps.placeLabelsNow()
        refreshHoveredAnchor(view as MapView)
        deps.setLabelOverlaySuspended(false)
        const userMove = shared.pendingUserCamera
        shared.pendingUserCamera = false
        const snapshot = gestureSnapshotOf(view, 'map')
        if (snapshot !== undefined) {
          shared.hooks.onViewport?.(snapshot)
          if (userMove) void reportUserCamera(view, snapshot)
        }
      }))
    }
    gestureHandles.push(watch(readCamera, () => {
      shared.cameraEpoch += 1
      if (shared.observationAttempt?.frozen !== undefined) deps.invalidateObservationAttempt()
      invalidateMapUseAttempt('stale')
      deps.onControlStateChange?.()
      const snapshot = gestureSnapshotOf(view, mode)
      if (snapshot !== undefined) observer.cameraChanged(snapshot)
    }))
  }

  function liveMapUseFence(view: MapView): LiveMapUseFence {
    const padding = view.padding
    return {
      viewId: shared.viewId ?? '',
      generation: shared.generation,
      mapRevision: shared.getState()?.revision ?? -1,
      cameraEpoch: shared.cameraEpoch,
      gestureEpoch: shared.gestureEpoch,
      mode: 'map',
      width: view.width,
      height: view.height,
      padding: [padding?.top ?? 0, padding?.right ?? 0, padding?.bottom ?? 0, padding?.left ?? 0],
      camera: cameraOf(captureViewOf(view), 'map'),
    }
  }

  async function hitFactsAt(view: MapView, x: number, y: number): Promise<MapInteractionHit[]> {
    const include = [...deps.layerByName.values()]
      .filter(live => live.kind === 'graphics' && live.carrier.visible)
      .map(live => live.carrier as GraphicsLayer)
    if (include.length === 0) return []
    const results = (await view.hitTest({ x, y }, { include })).results
    const hits: MapInteractionHit[] = []
    const state = shared.getState()
    for (const hit of results) {
      if (hit.type !== 'graphic' || hit.graphic === undefined) continue
      for (const [layerId, live] of deps.layerByName) {
        const entry = live.entries.find(candidate => candidate.graphic === hit.graphic)
        if (entry === undefined) continue
        const record = state?.layers.get(layerId)
        hits.push(interactionHitOf(
          { layerId, layerName: record?.name ?? live.name, featureId: entry.id },
          (entry.graphic.attributes ?? {}) as Record<string, unknown>,
          record === undefined ? null : labelFieldOf(record, live.entries),
        ))
        break
      }
      if (hits.length >= 5) break
    }
    return hits
  }

  async function runMapUse(request: MapUseClientRequest, observation: MapObservationRecord | null): Promise<void> {
    if (shared.disposed || shared.mapUseAttempt?.requestSeq === request.requestSeq || shared.lastMapUseSeq === request.requestSeq) return
    if (request.action === 'finish') return
    invalidateMapUseAttempt('stale')
    const identity = { sessionId: shared.sessionId, callId: request.callId, requestSeq: request.requestSeq }
    const controller = new AbortController()
    const attemptState: NonNullable<OccurrenceSharedState['mapUseAttempt']> = {
      requestSeq: request.requestSeq,
      identity,
      controller,
      expiresAtMs: request.expiresAtMs,
      terminal: false,
    }
    shared.mapUseAttempt = attemptState
    const timeout = setTimeout(() => {
      if (!controller.signal.aborted) controller.abort(new DOMException('map use deadline expired', 'TimeoutError'))
    }, Math.max(0, request.expiresAtMs - Date.now()))
    let token: string | undefined
    const decline = async (code: MapInteractionDeclineCode): Promise<void> => {
      if (token === undefined) return
      attemptState.terminal = await declineMapUse(identity, token, code, request.expiresAtMs)
    }
    try {
      const claim = await claimMapUse({ ...identity, expiresAtMs: request.expiresAtMs }, controller.signal)
      if (claim.status !== 'claimed') return
      token = claim.token
      attemptState.token = token
      if (attemptState.abortCode !== undefined) {
        await decline(attemptState.abortCode)
        return
      }
      if (shared.mapUseStoppedTurn === request.turnStartSeq || shared.getState()?.interaction?.stopped != null) {
        await decline('user-interrupted')
        return
      }
      if (observation === null || observation.observationId !== request.observationId) {
        await decline('stale')
        return
      }
      const state = shared.getState()
      const view = shared.mapView
      if (state === undefined) {
        await decline('stale')
        return
      }
      if (view === undefined || view.destroyed) {
        await decline('no-view')
        return
      }
      if (shared.sceneView !== undefined || state.mode !== 'map') {
        await decline('unsupported')
        return
      }
      if (drawingState.status !== 'idle') {
        await decline('edit-in-progress')
        return
      }
      if (controller.signal.aborted || Date.now() >= request.expiresAtMs
        || shared.getState()?.interaction?.request?.requestSeq !== request.requestSeq) { await decline('stale'); return }
      if (shared.receipt.status !== 'rendered' || shared.receipt.renderedRevision !== observation.mapRevision
        || !view.stationary || view.updating || view.suspended) { await decline('render-failed'); return }
      const refusal = fenceRefusalOf(observation, liveMapUseFence(view))
      if (refusal !== null) {
        await decline(refusal)
        return
      }
      if (request.action === 'click') {
        if (request.xPx === undefined || request.yPx === undefined) {
          await decline('outside-map')
          return
        }
        const css = cssPointOf(observation, request.xPx, request.yPx)
        if (typeof css === 'string') {
          await decline(css === 'outside-map' ? 'outside-map' : 'stale')
          return
        }
        if (controller.signal.aborted) {
          await decline(attemptState.abortCode ?? 'stale')
          return
        }
        const pendingHits = hitFactsAt(view, css[0], css[1])
        void pendingHits.catch(() => {})
        let onAbort: (() => void) | undefined
        const hits = await Promise.race([
          pendingHits,
          new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(controller.signal.reason)
            if (controller.signal.aborted) {
              reject(controller.signal.reason)
              return
            }
            controller.signal.addEventListener('abort', onAbort, { once: true })
          }),
        ]).finally(() => {
          if (onAbort !== undefined) controller.signal.removeEventListener('abort', onAbort)
        })
        if (attemptState.abortCode !== undefined) {
          await decline(attemptState.abortCode)
          return
        }
        const after = fenceRefusalOf(observation, liveMapUseFence(view))
        if (after !== null) {
          await decline(after)
          return
        }
        if (observation.georeference.kind !== 'affine-2d' || observation.camera === null) {
          await decline('unsupported')
          return
        }
        const world = wgs84OfDisplayPoint(
          displayPointOf(observation.georeference.coefficients, request.xPx, request.yPx),
          observation.camera.wkid,
        )
        if (typeof world === 'string') {
          await decline('unsupported')
          return
        }
        if (await submitMapUse({ ...identity, token }, { status: 'hits', hits, world }, controller.signal)) {
          attemptState.terminal = true
        } else {
          await decline('stale')
        }
        return
      }
      if (await submitMapUse({ ...identity, token }, { status: 'validated' }, controller.signal)) {
        attemptState.terminal = true
      } else {
        await decline('stale')
      }
    } catch {
      if (token !== undefined && !attemptState.terminal) await decline(attemptState.abortCode ?? 'stale')
    } finally {
      if (token !== undefined && !attemptState.terminal) {
        if (attemptState.abortCode !== undefined) await decline(attemptState.abortCode)
        else await cancelMapUse(identity, token, request.expiresAtMs)
      }
      clearTimeout(timeout)
      if (attemptState.terminal) shared.lastMapUseSeq = request.requestSeq
      if (shared.mapUseAttempt === attemptState) shared.mapUseAttempt = undefined
      controller.abort()
    }
  }

  return {
    attachGestureView,
    muteGestureAttribution,
    reportHover,
    clearHoverForLayer: (layerId: string): void => {
      if (hoveredTarget?.layerId === layerId) reportHover(null)
    },
    dismissInspection: (): void => {
      hoverSequence += 1
      reportHover(null)
    },
    invalidateMapUseAttempt,
    runMapUse,
    takeMapControl,
    startAnnotationDrawing: (kind: AnnotationDrawKind) => {
      takeMapControl()
      return ensureDrawingHost().start(kind)
    },
    startAnnotationEditing: (featureId: string, geometry: AnnotationGeometry, expectedUpdatedAt: string) => {
      takeMapControl()
      const graphic = new Graphic({ geometry: arcgisGeometryOfAnnotation(geometry), attributes: { featureId } })
      return ensureDrawingHost().startEditing(featureId, graphic, expectedUpdatedAt)
    },
    cancelAnnotationDrawing: () => drawingHost?.cancel() ?? false,
    getDrawingState: (): AnnotationDrawingState => drawingState,
    subscribeDrawingState: (listener: (state: AnnotationDrawingState) => void): (() => void) => {
      drawingListeners.add(listener)
      return () => { drawingListeners.delete(listener) }
    },
    getGestureMetrics: (): GestureMetrics => ({ ...gestureObserver?.metrics ?? emptyGestureMetrics() }),
    submitGestureObservation: (): 'emitted' | 'no-view' => {
      const view = shared.mapView ?? shared.sceneView
      const observer = gestureObserver
      if (view === undefined || observer === undefined) return 'no-view'
      const snapshot = gestureSnapshotOf(view, shared.mapView !== undefined ? 'map' : 'scene')
      if (snapshot === undefined) return 'no-view'
      observer.explicit(snapshot)
      return 'emitted'
    },
    clearForDestroy: (): void => {
      hoverSequence += 1
      hoverNext = undefined
      drawingHost?.dispose()
      drawingListeners.clear()
      gestureObserver?.dispose()
      gestureObserver = undefined
      for (const handle of gestureHandles.splice(0)) handle.remove()
    },
  }
}
