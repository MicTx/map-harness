/**
 * View bootstrap, camera queueing/sync, control state, paint frames, and
 * render settlement verification for one ArcGIS map occurrence.
 */
import EsriMap from '@arcgis/core/Map.js'
import type { MapProperties } from '@arcgis/core/Map.js'
import MapView from '@arcgis/core/views/MapView.js'
import SceneView from '@arcgis/core/views/SceneView.js'
import Point from '@arcgis/core/geometry/Point.js'
import Extent from '@arcgis/core/geometry/Extent.js'
import SpatialReference from '@arcgis/core/geometry/SpatialReference.js'
import { whenOnce } from '@arcgis/core/core/reactiveUtils.js'
import type { MapContainerState, MapViewRecord } from '../../registry.ts'
import type { LonLatBbox } from '../bbox.ts'
import type { MapControlState } from '../face.ts'
import type { ClusterBadge } from '../labeling.ts'
import type { MapRenderFailure, MapRenderReceipt } from '../render-receipt.ts'
import { basemapKindFor, explicitSpatialReferenceWkid, scaleFromZoom, viewEngineKey, zoomFromScale } from '../view-policy.ts'
import { randomUuid } from '../uuid.ts'
import type { OccurrenceSharedState, RenderLayerHandle } from './types.ts'

/** Degrees added to each collapsed axis of a clicked cluster bbox; a camera fit pad, not the data bbox pad. */
const CLUSTER_FRAME_PAD_DEG = 0.0008

/**
 * Build an empty Esri Map; source carriers sync into the live map without rebuilding the camera.
 * @returns fresh EsriMap instance.
 */
export function buildMap(): EsriMap {
  return new EsriMap()
}

/**
 * Pick a 1/2/5 scaled distance label for the 100px scale bar.
 * @param metersPerPixel - map ground resolution in meters per CSS pixel.
 * @returns formatted distance label or `null`.
 */
export function scaleBarLabel(metersPerPixel: number): string | null {
  if (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0) return null
  const meters = metersPerPixel * 100
  const magnitude = 10 ** Math.floor(Math.log10(meters))
  const step = [1, 2, 5, 10].find(candidate => candidate * magnitude >= meters) ?? 10
  const distance = step * magnitude
  return distance >= 1000 ? `${Number((distance / 1000).toFixed(1))} km` : `${Number(distance.toFixed(1))} m`
}

/**
 * Await one browser paint opportunity; abort releases the queued callback during teardown.
 * @param signal - cancellation signal.
 * @returns promise settling on the next paint frame (or immediately outside a browser).
 */
export function paintFrame(signal: AbortSignal): Promise<void> {
  if (typeof requestAnimationFrame === 'undefined') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      cancelAnimationFrame(id)
      reject(signal.reason)
    }
    const id = requestAnimationFrame(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    })
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

/**
 * Check whether one WGS84 bbox already projects cleanly inside the view's pixel box.
 * @param view - active 2D or 3D view.
 * @param bbox - geographic envelope in WGS84.
 * @returns true when both corners fall inside the viewport.
 */
export function bboxInView(view: MapView | SceneView, bbox: LonLatBbox): boolean {
  const width = view.width
  const height = view.height
  if (!(width > 0 && height > 0)) return false
  for (const [lon, lat] of [[bbox.west, bbox.south], [bbox.east, bbox.north]] as const) {
    const screen = view.toScreen(new Point({ longitude: lon, latitude: lat, spatialReference: SpatialReference.WGS84 }))
    if (screen == null || screen.x < 0 || screen.y < 0 || screen.x > width || screen.y > height) return false
  }
  return true
}

/**
 * Create the view-lifecycle and camera coordinator for an occurrence.
 * @param deps - shared state and peer callbacks for gesture binding, render observation, and view teardown.
 * @returns view bootstrap API.
 */
export function createViewBootstrap(deps: {
  readonly shared: OccurrenceSharedState
  readonly attachGestureView: (
    view: MapView | SceneView,
    mode: 'map' | 'scene',
    readCamera: () => MapView['viewpoint'] | SceneView['camera'],
  ) => void
  readonly muteGestureAttribution: () => void
  readonly observe: (next: MapRenderReceipt, state: MapContainerState | undefined) => void
  readonly destroyViews: () => void
  readonly onControlStateChange?: () => void
}): {
  readonly ensureMap: (state: MapContainerState) => MapView | undefined
  readonly ensureScene: (state: MapContainerState) => SceneView | undefined
  readonly syncCamera: (view: MapView | SceneView, record: MapViewRecord) => Promise<void>
  readonly enqueueCamera: (view: MapView | SceneView, operation: () => Promise<void>) => Promise<void>
  readonly frameBbox: (view: MapView | SceneView, bbox: LonLatBbox) => Promise<void>
  readonly zoomBy: (delta: number) => 'applied' | 'no-view'
  readonly resetBearing: () => 'applied' | 'no-view'
  readonly zoomToCluster: (badge: ClusterBadge) => void
  readonly mapControlState: () => MapControlState | null
  readonly finishRender: (
    view: MapView | SceneView,
    state: MapContainerState,
    target: MapRenderReceipt,
    layers: readonly RenderLayerHandle[],
    cameraSettlement: Promise<void> | undefined,
    signal: AbortSignal,
  ) => Promise<void>
  readonly getCameraSettlement: (view: MapView | SceneView) => Promise<void> | undefined
  readonly hasProtectedCameraWrite: (view: MapView | SceneView) => boolean
  readonly destroyViewEngines: () => Set<EsriMap>
} {
  const { shared } = deps
  const cameraSettlements = new WeakMap<MapView | SceneView, Promise<void>>()
  const protectedCameraWrites = new WeakMap<MapView | SceneView, number>()
  let cameraWriteToken = 0

  function enqueueCamera(view: MapView | SceneView, operation: () => Promise<void>): Promise<void> {
    const previous = cameraSettlements.get(view) ?? Promise.resolve()
    const settlement = previous.then(operation)
    cameraSettlements.set(view, settlement.catch(() => undefined))
    return settlement
  }

  function frameBbox(view: MapView | SceneView, bbox: LonLatBbox): Promise<void> {
    const extent = new Extent({
      xmin: bbox.west,
      ymin: bbox.south,
      xmax: bbox.east,
      ymax: bbox.north,
      spatialReference: SpatialReference.WGS84,
    })
    return enqueueCamera(view, async () => {
      if (shared.disposed || view.destroyed) return
      deps.muteGestureAttribution()
      await view.goTo(extent).catch(() => {
        // Empty geometry or a view already destroyed during tab switch.
      })
    })
  }

  function ensureMap(state: MapContainerState): MapView | undefined {
    if (shared.holder === undefined) return undefined
    const engine = viewEngineKey(state.view.wkid)
    if (shared.mapView !== undefined && shared.mapEngineKey !== engine) deps.destroyViews()
    if (shared.mapView === undefined) {
      const map = buildMap()
      const built = new MapView({
        container: shared.holder,
        map: map as MapProperties,
        ui: { components: [] },
        spatialReference: SpatialReference.fromJSON({ wkid: engine }),
      })
      shared.mapView = built
      shared.mapForMapView = map
      shared.mapEngineKey = engine
      shared.generation += 1
      shared.viewId = randomUuid()
      deps.attachGestureView(built, 'map', () => built.viewpoint)
    }
    return shared.mapView
  }

  function ensureScene(state: MapContainerState): SceneView | undefined {
    if (shared.holder === undefined) return undefined
    const engine = viewEngineKey(state.view.wkid)
    if (shared.sceneView !== undefined && shared.sceneEngineKey !== engine) deps.destroyViews()
    if (shared.sceneView === undefined) {
      const map = buildMap()
      const wkid = explicitSpatialReferenceWkid(state.view.wkid)
      const built = new SceneView({
        container: shared.holder,
        map: map as MapProperties,
        ui: { components: [] },
        viewingMode: 'local',
        ...wkid === undefined ? {} : { spatialReference: SpatialReference.fromJSON({ wkid }) },
      })
      shared.sceneView = built
      shared.mapForSceneView = map
      shared.sceneEngineKey = engine
      shared.generation += 1
      shared.viewId = randomUuid()
      deps.attachGestureView(built, 'scene', () => built.camera)
    }
    return shared.sceneView
  }

  function syncCamera(view: MapView | SceneView, record: MapViewRecord): Promise<void> {
    const restoring = shared.appliedCamera === undefined
    const writeToken = ++cameraWriteToken
    if (!restoring) protectedCameraWrites.set(view, (protectedCameraWrites.get(view) ?? 0) + 1)
    return enqueueCamera(view, async () => {
      try {
        if (shared.disposed || view.destroyed || writeToken !== cameraWriteToken) return
        const wkid = explicitSpatialReferenceWkid(record.wkid)
        if (wkid !== undefined && view.spatialReference?.wkid !== wkid) view.spatialReference = SpatialReference.fromJSON({ wkid })
        await view.when(() => {
          if (view.destroyed || writeToken !== cameraWriteToken) return
          const control = shared.getState()?.interaction
          if (!restoring && control?.lastResult?.view !== null && control?.lastResult?.targetRevision === (shared.getState()?.revision ?? 0) - 1
            && (control?.stopped === 'user-interrupted' || (shared.mapUseStoppedTurn !== null && shared.mapUseStoppedTurn === control?.turnStartSeq))) {
            shared.supersededCamera = { revision: shared.getState()?.revision ?? 0, turnStartSeq: control?.turnStartSeq ?? null }
            return
          }
          deps.muteGestureAttribution()
          view.center = new Point({ longitude: record.center[0], latitude: record.center[1], spatialReference: SpatialReference.WGS84 })
          if ('rotation' in view) view.rotation = record.rotation ?? 0
          if (record.scale !== undefined) {
            if ('constraints' in view && view.constraints != null && 'snapToZoom' in view.constraints) view.constraints.snapToZoom = false
            view.scale = record.scale
            return
          }
          if (basemapKindFor(record.wkid) === 'cached-xyz') {
            view.zoom = record.zoom
            view.scale = scaleFromZoom(record.zoom)
          } else {
            view.scale = scaleFromZoom(record.zoom)
          }
        })
      } finally {
        if (!restoring) {
          const remaining = (protectedCameraWrites.get(view) ?? 1) - 1
          if (remaining > 0) protectedCameraWrites.set(view, remaining)
          else protectedCameraWrites.delete(view)
        }
      }
    })
  }

  function mapControlState(): MapControlState | null {
    const active = shared.mapView ?? shared.sceneView
    if (shared.disposed || active === undefined || active.destroyed) return null
    const rotation = 'rotation' in active ? Number(active.rotation ?? 0) : 0
    const scale = typeof active.scale === 'number' ? active.scale : 0
    return {
      rotation: Number.isFinite(rotation) ? rotation : 0,
      scaleLabel: scaleBarLabel(scale * 0.0254 / 96),
      zoom: active.zoom,
    }
  }

  function zoomBy(delta: number): 'applied' | 'no-view' {
    const active = shared.mapView ?? shared.sceneView
    if (shared.disposed || active === undefined || active.destroyed) return 'no-view'
    const step = Number.isFinite(delta) ? Math.max(-4, Math.min(4, delta)) : 0
    if (step === 0) return 'applied'
    const zoom = active.zoom >= 0 ? active.zoom : zoomFromScale(active.scale)
    deps.muteGestureAttribution()
    active.zoom = zoom + step
    active.scale = scaleFromZoom(zoom + step)
    deps.onControlStateChange?.()
    return 'applied'
  }

  function resetBearing(): 'applied' | 'no-view' {
    const active = shared.mapView ?? shared.sceneView
    if (shared.disposed || active === undefined || active.destroyed || !('rotation' in active)) return 'no-view'
    deps.muteGestureAttribution()
    active.rotation = 0
    deps.onControlStateChange?.()
    return 'applied'
  }

  function zoomToCluster(badge: ClusterBadge): void {
    if (badge.bbox === null) return
    const active = shared.mapView ?? shared.sceneView
    if (active === undefined) return
    const { west, south, east, north } = badge.bbox
    const padLon = east - west < Number.EPSILON ? CLUSTER_FRAME_PAD_DEG : 0
    const padLat = north - south < Number.EPSILON ? CLUSTER_FRAME_PAD_DEG : 0
    void frameBbox(active, { west: west - padLon, south: south - padLat, east: east + padLon, north: north + padLat })
  }

  function ownsRender(target: MapRenderReceipt, view: MapView | SceneView, signal: AbortSignal): boolean {
    return !signal.aborted && !shared.disposed && shared.holder !== undefined && !view.destroyed
      && shared.receipt.attempt === target.attempt && shared.receipt.viewId === target.viewId
  }

  async function finishRender(
    view: MapView | SceneView, state: MapContainerState, target: MapRenderReceipt,
    layers: readonly RenderLayerHandle[],
    cameraSettlement: Promise<void> | undefined, signal: AbortSignal,
  ): Promise<void> {
    try {
      await view.when()
      if (!ownsRender(target, view, signal)) return
      const outcomes = await Promise.all(layers.map(async ({ id, graphics }) => {
        try {
          return { layerView: await view.whenLayerView(graphics), failure: null }
        } catch {
          return { layerView: null, failure: { layerId: id, code: id === null ? 'AOI_FAILED' : id === 'basemap' || id === 'labels' || id === 'early-imagery' ? 'BASEMAP_FAILED' : 'LAYER_FAILED' } as MapRenderFailure }
        }
      }))
      if (!ownsRender(target, view, signal)) return
      const failures = outcomes.flatMap(outcome => outcome.failure === null ? [] : [outcome.failure])
      if (failures.length > 0) {
        deps.observe({ ...target, status: 'failed', failedLayers: failures, at: new Date().toISOString() }, state)
        return
      }
      await cameraSettlement
      if (!ownsRender(target, view, signal)) return
      const settled = (): boolean => !view.updating && !view.suspended
        && outcomes.every(outcome => outcome.layerView !== null && !outcome.layerView.updating)
      do {
        await whenOnce(settled, { signal })
        await paintFrame(signal)
        await paintFrame(signal)
      } while (!settled() && ownsRender(target, view, signal))
      if (!ownsRender(target, view, signal)) return
      if (shared.supersededCamera?.revision === target.revision && shared.supersededCamera.turnStartSeq === state.interaction?.turnStartSeq) {
        deps.observe({ ...target, status: 'failed', renderedRevision: null, failedLayers: [{ layerId: null, code: 'CAMERA_SUPERSEDED' }], at: new Date().toISOString() }, state)
        return
      }
      deps.observe({ ...target, status: 'rendered', renderedRevision: target.revision, at: new Date().toISOString() }, state)
    } catch {
      if (!ownsRender(target, view, signal)) return
      deps.observe({ ...target, status: 'failed', failedLayers: [{ layerId: null, code: 'VIEW_FAILED' }], at: new Date().toISOString() }, state)
    }
  }

  return {
    ensureMap,
    ensureScene,
    syncCamera,
    enqueueCamera,
    frameBbox,
    zoomBy,
    resetBearing,
    zoomToCluster,
    mapControlState,
    finishRender,
    getCameraSettlement: (view: MapView | SceneView): Promise<void> | undefined => cameraSettlements.get(view),
    hasProtectedCameraWrite: (view: MapView | SceneView): boolean => (protectedCameraWrites.get(view) ?? 0) > 0,
    destroyViewEngines: (): Set<EsriMap> => {
      const liveMaps = new Set<EsriMap>()
      if (shared.mapForMapView !== undefined) liveMaps.add(shared.mapForMapView)
      if (shared.mapForSceneView !== undefined) liveMaps.add(shared.mapForSceneView)
      return liveMaps
    },
  }
}
