/**
 * Protocol value types, change vocabularies, projection state, and typed
 * pre-commit validation errors for the `mapContainer` projection.
 *
 * @module @map-harness/map-container/protocol/types
 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { StyleSpec } from '@map-harness/spatial-viz'
import type {
  BasemapSelection,
  BasemapSource,
  FeatureOverride,
  FeatureOverrides,
  ImagerySpec,
  SymbolStyle,
} from '@map-harness/map-layers'
import type { MapInteractionState } from '../interaction-protocol.ts'
import type { MapObservationRecord } from '../observation-protocol.ts'
import type { VisualProposalRecord } from '../visual-proposal-protocol.ts'
import type { GeoJsonFeatureCollection, MapLayerDataRef, MapLayerLegend, MapLayerStream, MapLayerTerrain, MapViewRecord } from '../registry.ts'
import type { WaybackComparison } from '../wayback-comparison.ts'
import type { MapComparisonRecord, VisualChangeRecord } from '../comparison-protocol.ts'
import type {
  DecodableMapMetaVersion,
  MAP_META_KIND,
  MAP_META_SCHEMA_VERSION,
  MAP_PROJECTION_STATE_VERSION,
  MapTrackedPendingToolName,
} from './constants.ts'

/** One user decision on one visual candidate, with an optional human edit. */
export type VisualProposalUserChange = {
  readonly op: 'visual-proposal-accept'
  readonly proposalId: string
  readonly expectedRevision: number
  readonly name?: string
  readonly description?: string
  readonly geometry?: AnnotationGeometry
} | {
  readonly op: 'visual-proposal-reject'
  readonly proposalId: string
  readonly expectedRevision: number
}

/** One user decision on one visual-change candidate, with an optional human edit. */
export type VisualChangeUserChange = {
  readonly op: 'visual-change-accept'
  readonly changeId: string
  readonly expectedRevision: number
  readonly name?: string
  readonly description?: string
  readonly geometry?: AnnotationGeometry
} | {
  readonly op: 'visual-change-reject'
  readonly changeId: string
  readonly expectedRevision: number
}

/** One layer's persisted payload: the durable projection of a successful `map_add_layer`. */
export interface MapProjectedLayer {
  /** Stable layer id; re-adding one id replaces the layer. */
  readonly id: string
  readonly name: string
  /** Protected authoring role; absence means an ordinary model/business layer. */
  readonly role?: 'user-annotation' | 'visual-proposal' | 'visual-change'
  /** WGS84 GeoJSON FeatureCollection the browser renders; absent on imagery layers and externalized `dataRef` layers. */
  readonly data?: GeoJsonFeatureCollection
  /** External catalog artifact reference when large GeoJSON stays out of `map-change` and projection wire state. */
  readonly dataRef?: MapLayerDataRef
  /** Feature count preserved alongside externalized `dataRef` layers. */
  readonly featureCount?: number
  /** Precomputed WGS84 extent `[west, south, east, north]` carried with externalized `dataRef` layers. */
  readonly bbox?: readonly [number, number, number, number]
  /** Source CRS the file was read as, when known; display-only metadata. */
  readonly sourceCrs: string
  readonly opacity: number
  readonly visible: boolean
  /** Seq of the `tool/call` whose accepted result added this layer (call identity). */
  readonly sourceCallSeq: number
  /** Digest of the WGS84 display copy the layer renders. */
  readonly displayDigest?: string
  /** Exact artifact ref (`art-…@vN`) the layer renders, when added from a published artifact. */
  readonly artifactRef?: string
  /** Exact resource ref (`res-…@vN`) the layer's data came from, when added from the catalog. */
  readonly resourceRef?: string
  /** Minimal single-symbol legend, when the layer carries one. */
  readonly legend?: MapLayerLegend
  /** The presentation style the layer renders (`layer_set_style`), when set. */
  readonly symbol?: SymbolStyle
  /** The per-feature overrides layered above the symbol (`layer_set_style`), when set. */
  readonly overrides?: FeatureOverrides
  /** The display group the layer belongs to (`layer_set_state`), when set. */
  readonly group?: string
  /** The key-free tile-overlay identity, when the layer is an imagery layer. */
  readonly imagery?: ImagerySpec
  /** The visualization style the layer renders (`viz_classify`/`viz_compare`). */
  readonly style?: StyleSpec
  /** The terrain identity, when bound to one surface version (`terrain_add_layer`). */
  readonly terrain?: MapLayerTerrain
  /** The realtime stream identity, when the layer drives one (`stream_open` and friends). */
  readonly stream?: MapLayerStream
}

/** One host-supported annotation geometry in WGS84 coordinates. */
export type AnnotationGeometry =
  | { readonly type: 'Point'; readonly coordinates: readonly [number, number] }
  | { readonly type: 'LineString'; readonly coordinates: readonly (readonly [number, number])[] }
  | { readonly type: 'Polygon'; readonly coordinates: readonly (readonly (readonly [number, number])[])[] }

/** User-authored annotation operations; these never enter model map-change metadata. */
export type AnnotationUserChange =
  | {
    readonly op: 'annotation-create'
    readonly geometry: AnnotationGeometry
    readonly name: string
    readonly description?: string
    readonly symbol?: SymbolStyle
  }
  | {
    readonly op: 'annotation-update'
    readonly featureId: string
    readonly expectedUpdatedAt: string
    readonly geometry?: AnnotationGeometry
    readonly name?: string
    readonly description?: string
    readonly symbol?: SymbolStyle | null
  }
  | { readonly op: 'annotation-delete'; readonly featureIds: readonly string[] }
  | { readonly op: 'annotation-undo'; readonly operationId: string }

/** One unsettled map mutation call tracked between its `tool/call` and `tool/result`. */
export interface MapPendingCall {
  /** ToolRuntime call id; pairs the result block within the current protocol. */
  readonly callId: string
  /** Seq of the `tool/call` event; the durable call identity meta must cite. */
  readonly callSeq: number
  readonly name: MapTrackedPendingToolName
}

/** Why one settled result did not change the authoritative map. */
export type MapDiagnosticCode =
  | 'failed-result'
  | 'unknown-schema-version'
  | 'unknown-kind'
  | 'invalid-meta'
  | 'oversized-meta'
  | 'call-pairing'
  | 'stale-revision'
  | 'capacity'
  | 'pending-overflow'
  | 'style-layer-unknown'
  | 'layer-unknown'
  | 'feature-unknown'
  | 'invalid-view'
  | 'duplicate-op'
  | 'observation-pairing'
  | 'observation-oversized'
  | 'annotation-limit'
  | 'geometry-invalid'
  | 'annotation-unknown'
  | 'annotation-protected'
  | 'visual-proposal-pairing'
  | 'visual-proposal-limit'
  | 'visual-proposal-unknown'
  | 'visual-proposal-protected'
  | 'comparison-pairing'
  | 'comparison-limit'
  | 'comparison-unknown'
  | 'comparison-protected'

/** One bounded read-only diagnostic: the fold refused a change and kept the map. */
export interface MapDiagnostic {
  /** Seq of the settled `tool/result` (or evicted `tool/call`) that produced it. */
  readonly seq: number
  readonly code: MapDiagnosticCode
}

/** One named AOI polygon: a closed WGS84 lon/lat ring. */
export interface MapAoi {
  readonly name?: string
  readonly ring: readonly (readonly [number, number])[]
}

/** Post-state recorded on each applied operation for undo verification. */
export interface MapOperationPostState {
  readonly layers?: readonly { readonly id: string; readonly digest: string }[]
  readonly absentIds?: readonly string[]
  readonly order?: readonly string[]
  readonly view?: MapViewRecord
  readonly mode?: 'map' | 'scene'
  readonly basemapDigest?: string | null
  readonly imageryDisplayDigest?: string | null
  readonly aoiDigest?: string | null
  readonly styleVersions?: readonly { readonly layerId: string; readonly styleVersion: string }[]
  readonly layerStates?: readonly { readonly layerId: string; readonly visible: boolean; readonly opacity: number; readonly group: string | null }[]
  readonly symbolVersions?: readonly { readonly layerId: string; readonly symbolVersion: string }[]
  readonly overridesVersions?: readonly { readonly layerId: string; readonly overridesVersion: string }[]
  readonly annotationDigest?: string | null
  readonly visualDecisionDigest?: string
  readonly requestDigest?: string
}

/** Prior annotation layer and any candidate/order state retained for a compensating undo. */
export interface MapAnnotationInverse {
  readonly layer: MapProjectedLayer | null
  readonly order?: readonly string[]
  readonly visualProposal?: VisualProposalRecord
  readonly visualChange?: VisualChangeRecord
}

/** One applied operation in the bounded audit ledger: the undo and idempotency source of truth. */
export interface MapOperationRecord {
  readonly index: number
  readonly operationId: string | null
  readonly undoOf: number | null
  readonly writerId: string | null
  readonly callId: string
  readonly resultSeq: number
  readonly revision: number
  readonly summary: string
  readonly inverse: MapChange | null
  readonly annotationInverse?: MapAnnotationInverse | null
  readonly post: MapOperationPostState
}

/** One pending visual-observation request: the client captures the view for this exact revision. */
export interface MapObservationRequest {
  readonly callId: string
  readonly requestSeq: number
  readonly revision: number
  readonly expiresAtMs: number
}

/** Visibility and blending for reference labels, recent imagery, and fixed early imagery. */
export interface ImageryDisplayState {
  readonly labelsVisible: boolean
  readonly recentVisible: boolean
  readonly recentOpacity: number
  readonly earlyVisible: boolean
  readonly earlySource: BasemapSource | null
}

/** The plain-JSON persisted state of the `mapContainer` projection. */
export interface MapProjectionState {
  readonly interaction: MapInteractionState
  readonly stateVersion: typeof MAP_PROJECTION_STATE_VERSION
  readonly layers: readonly MapProjectedLayer[]
  readonly view: MapViewRecord
  readonly mode: 'map' | 'scene'
  readonly basemap: BasemapSelection | null
  readonly imageryDisplay: ImageryDisplayState
  readonly waybackComparison: WaybackComparison | null
  readonly aoi: MapAoi | null
  readonly revision: number
  readonly lastCallId: string | null
  readonly pendingCalls: readonly MapPendingCall[]
  readonly diagnostics: readonly MapDiagnostic[]
  readonly operations: readonly MapOperationRecord[]
  readonly observationRequest: MapObservationRequest | null
  readonly latestObservation: MapObservationRecord | null
  readonly observationHistory: readonly MapObservationRecord[]
  readonly comparisons: readonly MapComparisonRecord[]
  readonly visualProposals: readonly VisualProposalRecord[]
  readonly visualChanges: readonly VisualChangeRecord[]
}

/** One layer a `set-style` change restyles. */
export interface StyleChangeEntry {
  readonly layerId: string
  readonly style: StyleSpec | null
}

/** One layer a `set-layer-state` change retunes. */
export interface LayerStateEntry {
  readonly layerId: string
  readonly visible?: boolean
  readonly opacity?: number
  readonly group?: string | null
}

/** One layer a `set-symbol-style` change restyles. */
export interface SymbolStyleChangeEntry {
  readonly layerId: string
  readonly symbol: SymbolStyle | null
}

/** One layer a `set-feature-overrides` change retargets. */
export interface FeatureOverridesChangeEntry {
  readonly layerId: string
  readonly overrides: readonly FeatureOverride[] | null
}

/** The base change vocabulary: every change except `patch`. */
export type BaseMapChange =
  | { readonly op: 'add-layer'; readonly layer: MapProjectedLayer }
  | { readonly op: 'remove-layer'; readonly layerId: string }
  | { readonly op: 'set-view'; readonly view: MapViewRecord }
  | { readonly op: 'set-mode'; readonly mode: 'map' | 'scene' }
  | { readonly op: 'set-basemap'; readonly selection: BasemapSelection | null }
  | { readonly op: 'set-imagery-display'; readonly display: ImageryDisplayState }
  | { readonly op: 'set-style'; readonly styles: readonly StyleChangeEntry[] }
  | { readonly op: 'reorder-layers'; readonly layerIds: readonly string[] }
  | { readonly op: 'set-aoi'; readonly aoi: MapAoi | null }
  | { readonly op: 'set-layer-state'; readonly states: readonly LayerStateEntry[] }
  | { readonly op: 'set-symbol-style'; readonly entries: readonly SymbolStyleChangeEntry[] }
  | { readonly op: 'set-feature-overrides'; readonly entries: readonly FeatureOverridesChangeEntry[] }

/** A candidate pure change one successful map mutation proposes. */
export type MapChange =
  | BaseMapChange
  | { readonly op: 'patch'; readonly changes: readonly BaseMapChange[] }

/** The versioned durable record a successful map mutation returns as `tool/result.meta`. */
export interface MapChangeMeta {
  readonly schemaVersion: typeof MAP_META_SCHEMA_VERSION
  readonly kind: typeof MAP_META_KIND
  readonly sourceCallSeq: number
  readonly targetRevision: number
  readonly change: MapChange
  readonly operationId?: string
  readonly undoOf?: number
  readonly writerId?: string
}

/** A decoded durable map-change record; a legacy record keeps its recorded schema version. */
export interface DecodedMapChangeRecord extends Omit<MapChangeMeta, 'schemaVersion'> {
  readonly schemaVersion: DecodableMapMetaVersion
}

/** Decode outcome for one durable meta value: applied-ready or refused with a code. */
export type DecodedMapChangeMeta =
  | { readonly status: 'ok'; readonly meta: DecodedMapChangeRecord }
  | { readonly status: 'refused'; readonly code: Exclude<MapDiagnosticCode, 'failed-result' | 'pending-overflow'> }

/** Pre-commit failure: the candidate violates capacity or payload bounds against the current state. */
export type MapChangeErrorCode =
  | 'capacity' | 'oversized-meta' | 'style-layer-unknown' | 'layer-unknown'
  | 'feature-unknown' | 'invalid-view' | 'invalid-meta' | 'annotation-limit'
  | 'geometry-invalid' | 'annotation-unknown' | 'annotation-protected' | 'stale-revision'
  | 'visual-proposal-limit' | 'visual-proposal-unknown' | 'visual-proposal-protected'

/** Refusal raised when a map change candidate violates the current state bounds. */
export class MapChangeValidationError extends HarnessError {
  /** Machine-readable refusal code for the model-facing error path. */
  override readonly code: MapChangeErrorCode
  /**
   * @param code - closed validation refusal code.
   * @param message - human-readable explanation.
   */
  constructor(code: MapChangeErrorCode, message: string) {
    super(message, code)
    this.name = 'MapChangeValidationError'
    this.code = code
  }
}

/** The optional collaboration identity fields a v4+ meta may carry. */
export interface MapChangeIdentity {
  readonly operationId?: string
  readonly undoOf?: number
  readonly writerId?: string
}

/** One observation evidence candidate accepted only for its live request and bounded projection. */
export type ObservationCandidateVerdict =
  | { readonly ok: true; readonly state: MapProjectionState }
  | { readonly ok: false; readonly code: 'observation-pairing' | 'invalid-meta' | 'observation-oversized' }

/** Inputs to settling one paired `tool/result` against the accepted state. */
export interface SettleMapResultInput {
  readonly resultSeq: number
  readonly pending: MapPendingCall
  readonly isError: boolean
  readonly meta: unknown
  readonly citedCallSeq: number | undefined
  readonly citedCallSeqs?: readonly number[]
}

/** Operations that preserve annotation identity while allowing an agent to control its map. */
export type AgentAnnotationChange = Exclude<AnnotationUserChange, { readonly op: 'annotation-create' }>
  | { readonly op: 'annotation-layer-style'; readonly symbol: SymbolStyle | null }
  | { readonly op: 'annotation-layer-order'; readonly layerIds: readonly string[] }
  | { readonly op: 'visual-proposal-apply'; readonly proposalId: string }
  | { readonly op: 'visual-proposal-dismiss'; readonly proposalId: string }
  | { readonly op: 'visual-change-apply'; readonly changeId: string }
  | { readonly op: 'visual-change-dismiss'; readonly changeId: string }

/** Durable result of an agent-owned annotation or candidate operation. */
export interface AgentAnnotationMeta {
  readonly kind: 'map-agent-annotation'
  readonly schemaVersion: 1
  readonly sourceCallSeq: number
  readonly targetRevision: number
  readonly operationId: string
  readonly sessionId: string
  readonly at: string
  readonly featureId?: string
  readonly change: AgentAnnotationChange
}
