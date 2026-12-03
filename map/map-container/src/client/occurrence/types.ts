/**
 * Shared client occurrence types and cross-bridge coordination contracts.
 */
import type EsriMap from '@arcgis/core/Map.js'
import type Graphic from '@arcgis/core/Graphic.js'
import type { GraphicProperties } from '@arcgis/core/Graphic.js'
import type FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import type { FeatureLayerProperties } from '@arcgis/core/layers/FeatureLayer.js'
import type GraphicsLayer from '@arcgis/core/layers/GraphicsLayer.js'
import type MapImageLayer from '@arcgis/core/layers/MapImageLayer.js'
import type TileLayer from '@arcgis/core/layers/TileLayer.js'
import type WebTileLayer from '@arcgis/core/layers/WebTileLayer.js'
import type WMTSLayer from '@arcgis/core/layers/WMTSLayer.js'
import type MapView from '@arcgis/core/views/MapView.js'
import type SceneView from '@arcgis/core/views/SceneView.js'
import type { BrowserStorage } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ClassifiedValue } from '@map-harness/spatial-viz/browser'
import type { MapInteractionDeclineCode } from '../../interaction-protocol.ts'
import type { AnnotationGeometry } from '../../protocol.ts'
import type { MapContainerState, MapViewRecord } from '../../registry.ts'
import type { MapSourceRenderDescriptor } from '../../source-render-protocol.ts'
import type { AnnotationDrawKind, DrawingLayerFace } from '../annotation-drawing.ts'
import type { LonLatBbox } from '../bbox.ts'
import type { FeatureInspectionFrame } from '../feature-card-anchor.ts'
import type { GestureCameraSnapshot, GestureClock, GestureEmit } from '../gesture.ts'
import type { Gcj02XYZTileLayer } from '../gcj02-tile-layer.ts'
import type { ClusterCopy } from '../label-overlay.ts'
import type { labelAnchorOf } from '../labeling.ts'
import type { CaptureIdentity } from '../observation-capture.ts'
import type { FeatureInspection } from '../popup.ts'
import type { MapRenderReceipt } from '../render-receipt.ts'

/** One layer's live render carrier: a graphics layer, a heatmap feature layer, or a tile overlay. */
export interface AppliedLayer {
  readonly kind: 'graphics' | 'heatmap' | 'tile'
  readonly carrier: GraphicsLayer | FeatureLayer | WebTileLayer
  readonly name: string
  /** Per-graphic identity and classification, kept for highlight re-symbols (graphics kind). */
  entries: AppliedGraphic[]
}

/** One rendered feature: its stable id, class, and graphic. */
export interface AppliedGraphic {
  readonly id: string
  /** The GeoJSON geometry family (ArcGIS reports lowercase types, so the source family is kept). */
  readonly geometryType: 'Point' | 'LineString' | 'Polygon'
  readonly classified: ClassifiedValue
  readonly graphic: Graphic
  /** The label anchor in lon/lat, when the geometry has one. */
  readonly anchor: ReturnType<typeof labelAnchorOf>
  /** The feature geometry's WGS84 envelope, or `null` when it has no finite coordinates. */
  readonly bbox: LonLatBbox | null
}

/** SDK carrier types owned by the selected base/label source pair. */
export type SourceCarrier = WebTileLayer | MapImageLayer | TileLayer | WMTSLayer | Gcj02XYZTileLayer

/** Values ArcGIS accepts as feature attributes without retaining nested input objects. */
export type GraphicAttribute = string | number | boolean | null

/** The heatmap renderer properties face the SDK accepts (a plain properties object, never an instance). */
export type HeatmapRendererProperties = Extract<NonNullable<FeatureLayerProperties['renderer']>, { type: 'heatmap' }>

/** The non-undefined ArcGIS symbol face the factory builds. */
export type ArcgisSymbol = NonNullable<GraphicProperties['symbol']>

/** Live annotation draft layer contract bridging SketchViewModel to EsriMap. */
export interface AnnotationDraftLayer extends DrawingLayerFace {
  readonly actual: GraphicsLayer
}

/** Active hovered feature tracked by inspection hit-testing. */
export interface HoveredTarget {
  readonly layerId: string
  readonly featureId: string
  readonly entry: AppliedGraphic
  readonly inspection: FeatureInspection
}

/** In-flight visual observation claim/capture state. */
export interface ObservationAttempt {
  readonly requestSeq: number
  readonly identity: { sessionId: string; callId: string; requestSeq: number }
  readonly controller: AbortController
  readonly expiresAtMs: number
  frozen?: CaptureIdentity
  token?: string
  terminal: boolean
}

/** In-flight map-use interaction claim/fence/hit-test state. */
export interface MapUseAttempt {
  readonly requestSeq: number
  readonly identity: { sessionId: string; callId: string; requestSeq: number }
  readonly controller: AbortController
  readonly expiresAtMs: number
  token?: string
  terminal: boolean
  abortCode?: MapInteractionDeclineCode
}

/** Active pinned time frame filter, or null when every feature displays. */
export interface ActiveTimeFrame {
  readonly index: number
  readonly startMs: number
  readonly endMs: number
}

/** Optional lifecycle hooks injected by the hosting map tab component or test harness. */
export interface MapOccurrenceHooks {
  /** Instance-scoped browser persistence for occurrence-local render receipts. */
  readonly browserStorage?: BrowserStorage
  readonly onGestureObservation?: GestureEmit
  readonly gestureClock?: GestureClock
  /** Receives the hovered feature's attribute card and screen anchor, or `null` when the pointer leaves every feature. */
  readonly onInspect?: (inspection: FeatureInspectionFrame | null) => void
  /** Receives every settled 2D camera (user or programmatic) as implicit model context. */
  readonly onViewport?: (snapshot: GestureCameraSnapshot) => void
  /** Receives a user's settled camera when it differs from the accepted map view. */
  readonly onUserCamera?: (view: MapViewRecord) => void | Promise<void>
  /** Reads the session-bound public render recipe for an explicit source selection. */
  readonly loadRenderDescriptor?: (sessionId: SessionId, signal: AbortSignal) => Promise<MapSourceRenderDescriptor>
  /** Receives one completed, projected annotation draft for the user write path. */
  readonly onAnnotationCreate?: (geometry: AnnotationGeometry, kind: AnnotationDrawKind) => Promise<void>
  /** Receives one completed annotation geometry edit for the user write path. */
  readonly onAnnotationUpdate?: (featureId: string, geometry: AnnotationGeometry, expectedUpdatedAt: string) => Promise<void>
  readonly onControlError?: () => void
  /** Notifies when combined basemap/tile source failure transitions between `null`, `'error'`, and `'retrying'`. */
  readonly onSourceFailureChange?: (failure: 'error' | 'retrying' | null) => void
  readonly sourceRetryScheduler?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  /** Localized "+N" badge face and hover hint for one cluster of unplaced labels. */
  readonly labelClusterCopy?: (count: number) => ClusterCopy
}

/** One layer handle passed into `finishRender`. */
export interface RenderLayerHandle {
  readonly id: string | null
  readonly graphics: GraphicsLayer | FeatureLayer | SourceCarrier
}

/** Mutable occurrence-local state shared cleanly across the four internal bridges. */
export interface OccurrenceSharedState {
  readonly sessionId: SessionId
  readonly occurrenceKey: string
  readonly getState: () => MapContainerState | undefined
  readonly hooks: MapOccurrenceHooks
  disposed: boolean
  holder: HTMLDivElement | undefined
  generation: number
  viewId: string | null
  attempt: number
  renderWait: AbortController | undefined
  renderKey: string | undefined
  receipt: MapRenderReceipt
  cameraEpoch: number
  gestureEpoch: number
  layoutEpoch: number
  renderUpdateEpoch: number
  mapUseStoppedTurn: number | null
  mapView: MapView | undefined
  sceneView: SceneView | undefined
  mapForMapView: EsriMap | undefined
  mapForSceneView: EsriMap | undefined
  mapEngineKey: number | undefined
  sceneEngineKey: number | undefined
  pendingUserCamera: boolean
  appliedCamera: MapViewRecord | undefined
  supersededCamera: { revision: number; turnStartSeq: number | null } | undefined
  observationAttempt: ObservationAttempt | undefined
  lastObservationSeq: number | null
  mapUseAttempt: MapUseAttempt | undefined
  lastMapUseSeq: number | null
}
