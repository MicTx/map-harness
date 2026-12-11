/**
 * Version constants, capacity bounds, tool vocabularies, and byte-measurement
 * helpers shared across the map container protocol.
 *
 * @module @map-harness/map-container/protocol/constants
 */
import { DISPLAY_GEOMETRY_TYPES } from '@map-harness/spatial-catalog'
import {
  MAX_MAP_OBSERVATION_HISTORY,
  MAX_VISUAL_CHANGE_CANDIDATES,
  MAX_VISUAL_COMPARISONS,
  VISUAL_CHANGE_LAYER_ID,
  VISUAL_PROPOSAL_LAYER_ID,
} from '../comparison-limits.ts'

export {
  DISPLAY_GEOMETRY_TYPES,
  MAX_MAP_OBSERVATION_HISTORY,
  MAX_VISUAL_CHANGE_CANDIDATES,
  MAX_VISUAL_COMPARISONS,
  VISUAL_CHANGE_LAYER_ID,
  VISUAL_PROPOSAL_LAYER_ID,
}

/**
 * Persisted-state generation of the `mapContainer` unit. Bumped through v23
 * (canonical key-sorted `stableDigestOf`), discarding incompatible cache rows
 * so old logs refold cleanly from raw session events.
 */
export const MAP_PROJECTION_STATE_VERSION = 23

/**
 * Wire/protocol version of the durable map `tool/result.meta` record.
 * Versions 1–8 decode read-only; v9 adds externalized `dataRef` layers.
 */
export const MAP_META_SCHEMA_VERSION = 9

/** The schema versions whose map-change records decode read-only or natively. */
export const DECODABLE_META_VERSIONS = [1, 2, 3, 4, 5, 6, 7, 8, MAP_META_SCHEMA_VERSION] as const

/** One decodable map-change schema version. */
export type DecodableMapMetaVersion = typeof DECODABLE_META_VERSIONS[number]

/** The only meta kind P0a decodes; unknown kinds never apply. */
export const MAP_META_KIND = 'map-change'

/** Map mutation tool names whose successful results change the container. */
export const MAP_MUTATION_TOOL_NAMES = [
  'map_add_layer',
  'map_draw',
  'map_remove_layer',
  'map_set_view',
  'map_fit_view',
  'map_set_mode',
  'map_refine_aoi',
  'viz_classify',
  'viz_compare',
  'viz_aggregate',
  'map_apply_patch',
  'map_undo',
  'terrain_add_layer',
  'stream_open',
  'stream_advance',
  'stream_pause',
  'stream_resume',
  'stream_materialize',
  'layer_set_state',
  'layer_set_style',
  'map_set_basemap',
  'map_set_imagery',
  'map_use',
  'map_markup',
  'map_edit_annotation',
] as const

/** Tool calls that open a pending evidence fold without changing the map revision. */
export const MAP_PENDING_TOOL_NAMES = [
  'map_compare_views',
  'map_mark_changes',
] as const

/** One map mutation tool name. */
export type MapMutationName = typeof MAP_MUTATION_TOOL_NAMES[number]

/** One tool name whose call opens a pending evidence fold. */
export type MapPendingToolName = typeof MAP_MUTATION_TOOL_NAMES[number] | typeof MAP_PENDING_TOOL_NAMES[number]

/** The single protected layer that stores user-authored annotations. */
export const USER_ANNOTATION_LAYER_ID = 'user-annotations'

/** Default maximum active annotation features. */
export const MAX_ANNOTATION_FEATURES = 300

/** Maximum coordinates one annotation geometry may carry. */
export const MAX_ANNOTATION_FEATURE_COORDINATES = 1_024

/** Default maximum coordinates across all active annotations. */
export const MAX_ANNOTATION_TOTAL_COORDINATES = 20_000

/** Maximum serialized bytes of the annotation layer payload. */
export const MAX_ANNOTATION_LAYER_BYTES = 512 * 1_024

/** Batch pipeline coordinator tool name tracked in `pendingCalls`. */
export const SPATIAL_PIPELINE_TOOL_NAME = 'spatial_pipeline' as const

/** Durable `tool/result.meta` kind produced by `spatial_pipeline`. */
export const SPATIAL_PIPELINE_BATCH_META_KIND = 'spatial-pipeline-batch' as const

/** Current wire schema version for {@link SpatialPipelineBatchMeta}. */
export const SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION = 1 as const

/** Any tool name tracked in `pendingCalls`: single map/pending tools plus `spatial_pipeline`. */
export type MapTrackedPendingToolName = MapPendingToolName | typeof SPATIAL_PIPELINE_TOOL_NAME

/** Maximum layers one container accepts; candidate validation rejects beyond. */
export const MAX_MAP_LAYERS = 32

/** Maximum unsettled pending calls kept in the persisted state. */
export const MAX_PENDING_MAP_CALLS = 64

/** Maximum read-only diagnostics retained (oldest dropped first). */
export const MAX_MAP_DIAGNOSTICS = 16

/** Maximum applied-operation records retained in the state (oldest dropped first). */
export const MAX_MAP_OPERATION_RECORDS = 32

/** Maximum operations inside one `patch` change. */
export const MAX_PATCH_CHANGES = 8

/** Maximum layer-state entries one `set-layer-state` change carries. */
export const MAX_LAYER_STATE_ENTRIES = MAX_MAP_LAYERS

/** Maximum entries one `set-symbol-style` change carries. */
export const MAX_SYMBOL_STYLE_ENTRIES = MAX_PATCH_CHANGES

/** Maximum entries one `set-feature-overrides` change carries. */
export const MAX_FEATURE_OVERRIDE_ENTRIES = MAX_PATCH_CHANGES

/** Maximum characters of one operation summary line. */
export const MAX_OPERATION_SUMMARY_CHARS = 160

/** Maximum serialized bytes of one durable map-change meta record. */
export const MAX_CHANGE_META_BYTES = 34 * 1024 * 1024

/** Maximum serialized bytes of one style payload inside a change record. */
export const MAX_STYLE_BYTES = 16 * 1024

/** Maximum serialized bytes of the whole projection state (layers plus view). */
export const MAX_PROJECTION_STATE_BYTES = 64 * 1024 * 1024

/** Maximum points in one AOI ring. */
export const MAX_AOI_RING_POINTS = 256

/** The geometry types the browser occurrence actually renders. */
export const DISPLAY_GEOMETRY_SET: ReadonlySet<string> = new Set(DISPLAY_GEOMETRY_TYPES)

/** Host-derived annotation feature identifier grammar. */
export const ANNOTATION_FEATURE_ID = /^ann-[0-9a-f]{24}$/u

/** ISO UTC timestamp pattern accepted on annotation metadata. */
export const ANNOTATION_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/u

/**
 * Measure serialized JSON with the wire's UTF-8 byte semantics.
 * @param value - JSON-serializable candidate value.
 * @returns exact UTF-8 byte count, or `Infinity` when serialization throws.
 */
export function utf8ByteLength(value: unknown): number {
  let text: string | undefined
  try {
    text = JSON.stringify(value)
  } catch (_stringifyError) {
    return Number.POSITIVE_INFINITY
  }
  const NodeBuffer = (globalThis as typeof globalThis & {
    Buffer?: { byteLength(input: string, encoding: 'utf8'): number }
  }).Buffer
  const serialized = text === undefined ? 'null' : text
  return NodeBuffer === undefined ? new TextEncoder().encode(serialized).byteLength : NodeBuffer.byteLength(serialized, 'utf8')
}
