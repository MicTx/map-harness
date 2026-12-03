/** Lightweight headless vector-tile `MapEngineAdapter` for smoke/tests/SSR-safe inspection without ArcGIS. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MapContainerState, MapLayerRecord } from '../../registry.ts'
import type { AnnotationDrawingState } from '../annotation-drawing.ts'
import type { CaptureResult, MapControlState, MapOccurrence } from '../face.ts'
import { emptyGestureMetrics, type GestureCameraSnapshot, type GestureMetrics } from '../gesture.ts'
import type { MapRenderReceipt } from '../render-receipt.ts'
import { HEADLESS_VECTOR_ENGINE_ID, type MapEngineAdapter, type MapEngineCapabilities } from './adapter.ts'

/** Declared capabilities for the headless vector-tile engine adapter. */
export const VECTOR_TILE_HEADLESS_CAPABILITIES: MapEngineCapabilities = Object.freeze({
  supports3D: false,
  supportsVectorTiles: true,
  headless: true,
  supportsAnnotations: false,
})

/** Optional configuration and observer hooks accepted by the headless vector-tile engine. */
export interface VectorTileHeadlessOptions {
  readonly tileBaseUrl?: string
  readonly onViewport?: (snapshot: GestureCameraSnapshot) => void
  readonly onControlError?: () => void
}

/** Per-layer evaluated descriptor exposed by headless tile inspection helpers. */
export interface VectorTileLayerDescriptor {
  readonly id: string
  readonly role: MapLayerRecord['role'] | 'data'
  readonly visible: boolean
  readonly opacity: number
  readonly featureCount: number
  readonly bbox?: readonly [number, number, number, number]
  readonly tileTemplate?: string
}

/** 1x1 transparent PNG payload returned by headless `captureView()` calls. */
const HEADLESS_EMPTY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

function collectLayerBbox(features: readonly { readonly geometry?: unknown }[] | undefined): [number, number, number, number] | undefined {
  if (features === undefined || features.length === 0) return undefined
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  const visit = (coords: unknown): void => {
    if (!Array.isArray(coords) || coords.length === 0) return
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      minLon = Math.min(minLon, coords[0])
      maxLon = Math.max(maxLon, coords[0])
      minLat = Math.min(minLat, coords[1])
      maxLat = Math.max(maxLat, coords[1])
      return
    }
    for (const child of coords) visit(child)
  }
  for (const feature of features) {
    const geom = feature.geometry as { coordinates?: unknown } | undefined
    if (geom !== undefined) visit(geom.coordinates)
  }
  if (!Number.isFinite(minLon)) return undefined
  return [minLon, minLat, maxLon, maxLat]
}

function tileTemplateFor(tileBaseUrl: string, sessionId: string, layerId: string): string {
  return `${tileBaseUrl}?session=${encodeURIComponent(sessionId)}&layer=${encodeURIComponent(layerId)}&z={z}&x={x}&y={y}`
}

/**
 * Evaluate headless layer descriptors from one container state for testing and diagnostics.
 * @param state - current container state snapshot.
 * @param sessionId - owning session id.
 * @param tileBaseUrl - tile endpoint base path.
 * @returns evaluated layer descriptors in projection order.
 */
export function describeHeadlessLayers(
  state: MapContainerState | undefined,
  sessionId: string,
  tileBaseUrl = '/api/map/tiles',
): readonly VectorTileLayerDescriptor[] {
  if (state === undefined) return []
  const result: VectorTileLayerDescriptor[] = []
  for (const layer of state.layers.values()) {
    const bbox = layer.bbox ?? collectLayerBbox(layer.data?.features)
    const hasVectorSource = layer.data !== undefined || layer.dataRef !== undefined
    result.push({
      id: layer.id,
      role: layer.role ?? 'data',
      visible: layer.visible,
      opacity: layer.opacity,
      featureCount: layer.featureCount ?? layer.data?.features.length ?? 0,
      ...(bbox === undefined ? {} : { bbox }),
      ...(hasVectorSource ? { tileTemplate: tileTemplateFor(tileBaseUrl, sessionId, layer.id) } : {}),
    })
  }
  return result
}

/**
 * Create a lightweight zero-ArcGIS `MapEngineAdapter` producing deterministic render receipts & tile metadata.
 * @param adapterOptions - optional default tile base URL and observer callbacks.
 * @returns `MapEngineAdapter` for the headless vector-tile engine.
 */
export function createVectorTileHeadlessAdapter(
  adapterOptions: VectorTileHeadlessOptions = {},
): MapEngineAdapter<VectorTileHeadlessOptions> {
  return {
    id: HEADLESS_VECTOR_ENGINE_ID,
    label: 'Vector Tile Headless',
    capabilities: VECTOR_TILE_HEADLESS_CAPABILITIES,
    createOccurrence(
      getState: () => MapContainerState | undefined,
      sessionId: SessionId,
      occurrenceKey: string,
      options?: VectorTileHeadlessOptions,
    ): MapOccurrence {
      const mergedOptions: VectorTileHeadlessOptions = { ...adapterOptions, ...options }
      const tileBaseUrl = mergedOptions.tileBaseUrl ?? '/api/map/tiles'
      const highlights = new Map<string, Set<string | number>>()
      const metrics: GestureMetrics = emptyGestureMetrics()
      let mountedHolder: HTMLDivElement | undefined
      let disposed = false
      let attempt = 0
      let camera: { center: readonly [number, number]; zoom: number; rotation: number } = {
        center: [0, 0],
        zoom: 2,
        rotation: 0,
      }
      let receipt: MapRenderReceipt = Object.freeze({
        sessionId,
        occurrenceKey,
        status: 'unavailable',
        revision: null,
        renderedRevision: null,
        generation: 1,
        viewId: null,
        attempt: 0,
        layerVersions: [],
        failedLayers: [],
        reason: 'not-mounted',
        at: new Date().toISOString(),
      })

      const applyState = (state: MapContainerState | undefined): void => {
        if (disposed) return
        if (mountedHolder === undefined) {
          receipt = Object.freeze({
            sessionId,
            occurrenceKey,
            status: 'unavailable',
            revision: state?.revision ?? null,
            renderedRevision: null,
            generation: 1,
            viewId: null,
            attempt: ++attempt,
            layerVersions: [],
            failedLayers: [],
            reason: 'not-mounted',
            at: new Date().toISOString(),
          })
          return
        }
        if (state === undefined) {
          receipt = Object.freeze({
            sessionId,
            occurrenceKey,
            status: 'unavailable',
            revision: null,
            renderedRevision: null,
            generation: 1,
            viewId: null,
            attempt: ++attempt,
            layerVersions: [],
            failedLayers: [],
            reason: 'no-projection',
            at: new Date().toISOString(),
          })
          return
        }
        camera = {
          center: state.view.center,
          zoom: state.view.zoom,
          rotation: state.view.rotation ?? 0,
        }
        const layerVersions = [...state.layers.values()].map(layer => Object.freeze({
          id: layer.id,
          token: layer.displayDigest ?? String(state.revision),
        }))
        void describeHeadlessLayers(state, sessionId, tileBaseUrl)
        receipt = Object.freeze({
          sessionId,
          occurrenceKey,
          status: 'rendered',
          revision: state.revision,
          renderedRevision: state.revision,
          generation: 1,
          viewId: `${HEADLESS_VECTOR_ENGINE_ID}:${occurrenceKey}`,
          attempt: ++attempt,
          layerVersions: Object.freeze(layerVersions),
          failedLayers: Object.freeze([]),
          reason: null,
          at: new Date().toISOString(),
        })
      }

      const emitViewport = (): void => {
        mergedOptions.onViewport?.({
          center: [camera.center[0], camera.center[1]],
          zoom: camera.zoom,
          extent: [camera.center[0] - 1, camera.center[1] - 1, camera.center[0] + 1, camera.center[1] + 1],
          wkid: 4326,
          mode: getState()?.mode ?? 'map',
          rotation: camera.rotation,
        })
      }

      return {
        sourceFailure: () => null,
        retrySource: () => false,
        getRenderReceipt: () => receipt,
        getPersistedRenderReceipt: () => receipt,
        getGestureMetrics: () => metrics,
        submitGestureObservation: () => (mountedHolder === undefined ? 'no-view' : 'emitted'),
        mount(holder: HTMLDivElement) {
          mountedHolder = holder
          if (typeof holder?.setAttribute === 'function') {
            holder.setAttribute('data-map-engine', HEADLESS_VECTOR_ENGINE_ID)
            holder.setAttribute('data-session-id', sessionId)
          }
          applyState(getState())
        },
        refresh(next) {
          applyState(next)
        },
        focusLayer(layerId) {
          const layer = getState()?.layers.get(layerId)
          if (layer === undefined) return
          const bbox = layer.bbox ?? collectLayerBbox(layer.data?.features)
          if (bbox === undefined) return
          camera = {
            ...camera,
            center: [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2],
          }
          emitViewport()
        },
        focusFeature(layerId, featureId) {
          const features = getState()?.layers.get(layerId)?.data?.features
          if (features === undefined) return
          const match = features.find((feature, idx) => String(feature.id ?? idx) === featureId)
          if (match === undefined) return
          const bbox = collectLayerBbox([match])
          if (bbox === undefined) return
          camera = {
            ...camera,
            center: [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2],
          }
          emitViewport()
        },
        setTimeFrame() {
          applyState(getState())
        },
        setHighlight(layerId, ids) {
          if (ids.size === 0) highlights.delete(layerId)
          else highlights.set(layerId, new Set(ids))
        },
        dismissInspection() {
          highlights.clear()
        },
        async captureView(): Promise<CaptureResult> {
          return {
            dataUrl: HEADLESS_EMPTY_PNG_DATA_URL,
            viewport: null,
          }
        },
        async runMapUse() {
          return
        },
        stopMapUse: () => {},
        startAnnotationDrawing: async () => 'no-view',
        startAnnotationEditing: async () => 'no-view',
        cancelAnnotationDrawing: () => false,
        annotationDrawingState: (): AnnotationDrawingState => ({
          status: 'idle',
          kind: null,
          lastError: null,
        }),
        subscribeDrawingState: () => () => {},
        mapControlState: (): MapControlState => ({
          rotation: camera.rotation,
          scaleLabel: null,
          zoom: camera.zoom,
        }),
        subscribeControlState: () => () => {},
        zoomBy(delta) {
          if (mountedHolder === undefined) return 'no-view'
          camera = { ...camera, zoom: Math.max(0, Math.min(22, camera.zoom + delta)) }
          return 'applied'
        },
        resetBearing() {
          if (mountedHolder === undefined) return 'no-view'
          camera = { ...camera, rotation: 0 }
          return 'applied'
        },
        dispose() {
          if (disposed) return
          disposed = true
          highlights.clear()
          mountedHolder = undefined
          receipt = Object.freeze({
            sessionId,
            occurrenceKey,
            status: 'unavailable',
            revision: receipt.revision,
            renderedRevision: null,
            generation: 1,
            viewId: null,
            attempt: ++attempt,
            layerVersions: [],
            failedLayers: [],
            reason: 'disposed',
            at: new Date().toISOString(),
          })
        },
      }
    },
  }
}
