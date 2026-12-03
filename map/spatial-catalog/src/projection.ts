/**
 * The `spatialCatalog` session projection: the pure fold that pairs a publish
 * tool's accepted `tool/call` with its result, giving handlers the durable
 * `sourceCallSeq` their publish operations and intents must cite — the same
 * trusted-binding discipline the map projection applies to map mutations.
 * State is plain JSON (ordered array, bounded) so the projection cache can
 * checkpoint it, and results without a pending entry change nothing.
 *
 * @module @map-harness/spatial-catalog/projection
 */
import { z } from 'zod'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

/** Persisted-state generation of this unit; changing the shape bumps it. */
export const SPATIAL_CATALOG_STATE_VERSION = 1

/**
 * The tools whose calls create pending publish entries: the P0b originals,
 * the six P2 stat/pattern tools, the eight P3 decision-model tools, the
 * visualization style publisher, the terrain line-of-sight tool, the
 * stream materialization tool, the scale scan publisher, and the data
 * resourcing tools (`data_import`/`data_export`), whose result
 * artifacts publish through the catalog's accepted-call pairing.
 */
export const PUBLISH_TOOL_NAMES = [
  'catalog_register',
  'catalog_merge',
  'data_import',
  'data_export',
  'geo_buffer',
  'geo_union',
  'geo_difference',
  'stats_zonal',
  'stats_autocorrelation',
  'stats_hotspot',
  'pattern_change',
  'pattern_cluster',
  'pattern_flow',
  'attribution_association',
  'attribution_explain',
  'attribution_effect',
  'forecast_validate',
  'forecast_fit',
  'forecast_predict',
  'scenario_compare',
  'location_allocate',
  'viz_create_style',
  'viz_density',
  'viz_export_kml',
  'viz_aggregate',
  'geo_line_of_sight',
  'terrain_viewshed',
  'stream_materialize',
  'scale_scan',
] as const

/** Maximum pending publish calls retained (oldest evicted into a no-op). */
export const MAX_PENDING_PUBLISH_CALLS = 64

/** One unsettled publish call between its `tool/call` and `tool/result`. */
export interface PendingPublishCall {
  readonly callId: string
  /** Seq of the accepted `tool/call`; the trusted publish identity. */
  readonly callSeq: number
  readonly name: string
}

/** The plain-JSON persisted state of the `spatialCatalog` projection. */
export interface SpatialCatalogProjectionState {
  readonly stateVersion: typeof SPATIAL_CATALOG_STATE_VERSION
  readonly pendingCalls: readonly PendingPublishCall[]
}

const stateSchema = z.object({
  stateVersion: z.literal(SPATIAL_CATALOG_STATE_VERSION),
  pendingCalls: z.array(z.object({
    callId: z.string().min(1),
    callSeq: z.number().int().nonnegative(),
    name: z.string().min(1),
  }).strict()),
}).strict()

/**
 * The initial plain-JSON state for a fresh session.
 * @returns initial projection state with an empty pending-call list.
 */
export function initialSpatialCatalogState(): SpatialCatalogProjectionState {
  return { stateVersion: SPATIAL_CATALOG_STATE_VERSION, pendingCalls: [] }
}

/** Extract PTC sub-call identity from a `tool/ptc-dispatch-start` or `tool/ptc-dispatch` payload. */
function ptcSubCallOf(data: object): { readonly subCallId: string; readonly name?: string } | undefined {
  if (!('subCallId' in data) || typeof data.subCallId !== 'string' || data.subCallId.length === 0) return undefined
  if ('name' in data && typeof data.name === 'string') return { subCallId: data.subCallId, name: data.name }
  return { subCallId: data.subCallId }
}

/** Add one pending publish entry when `name` is a publish tool. */
function appendPendingPublish(state: SpatialCatalogProjectionState, callId: string, callSeq: number, name: string): SpatialCatalogProjectionState {
  if (!(PUBLISH_TOOL_NAMES as readonly string[]).includes(name)) return state
  const entry: PendingPublishCall = { callId, callSeq, name }
  const pendingCalls = state.pendingCalls.length >= MAX_PENDING_PUBLISH_CALLS
    ? [...state.pendingCalls.slice(1), entry]
    : [...state.pendingCalls, entry]
  return { ...state, pendingCalls }
}

/** Consume one pending publish entry by `callId`, or keep state unchanged if unpaired. */
function clearPendingPublish(state: SpatialCatalogProjectionState, callId: string): SpatialCatalogProjectionState {
  const pendingIndex = state.pendingCalls.findIndex(pending => pending.callId === callId)
  if (pendingIndex < 0) return state
  return { ...state, pendingCalls: state.pendingCalls.filter((_pending, index) => index !== pendingIndex) }
}

/** Fold one accepted Session event (native or PTC sub-dispatch) into the catalog pending-call set. */
function foldSpatialCatalogEvent(
  state: SpatialCatalogProjectionState,
  event: { readonly type: string; readonly seq: number; readonly data: object },
): SpatialCatalogProjectionState {
  if (event.type === 'tool/ptc-dispatch-start') {
    const ptc = ptcSubCallOf(event.data)
    if (ptc === undefined || ptc.name === undefined) return state
    return appendPendingPublish(state, ptc.subCallId, event.seq, ptc.name)
  }
  if (event.type === 'tool/ptc-dispatch') {
    const ptc = ptcSubCallOf(event.data)
    return ptc === undefined ? state : clearPendingPublish(state, ptc.subCallId)
  }
  return state
}

/** Unwrap a proxied `spatial_tool_call` event to its target tool name for pending-publish pairing. */
function unwrapSpatialToolName(name: string, rawArguments: unknown): string {
  if (name !== 'spatial_tool_call') return name
  let parsed: unknown = rawArguments
  if (typeof rawArguments === 'string') {
    try {
      parsed = JSON.parse(rawArguments)
    } catch (malformedProxyArguments) {
      void malformedProxyArguments
      return name
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return name
  const target = (parsed as { readonly name?: unknown }).name
  return typeof target === 'string' && target.length > 0 ? target : name
}

/** The `spatialCatalog` projection unit registered on `ctx.sessionProjections`. */
export const spatialCatalogProjectionDefinition = {
  key: 'spatialCatalog',
  stateVersion: SPATIAL_CATALOG_STATE_VERSION,
  stateSchema: stateSchema as unknown as z.ZodType<SpatialCatalogProjectionState>,
  init: () => initialSpatialCatalogState(),
  apply: (state: SpatialCatalogProjectionState, event: SessionEvent): SpatialCatalogProjectionState => {
    if (event.type === 'tool/call') {
      return appendPendingPublish(state, event.data.callId, event.seq, unwrapSpatialToolName(event.data.name, event.data.arguments))
    }
    if (event.type !== 'tool/result') return foldSpatialCatalogEvent(state, event)
    let callId: string | undefined = event.data.message.toolCallId
    if (typeof callId !== 'string') {
      for (const candidate of event.data.message.content) {
        if (typeof candidate !== 'object' || candidate === null) continue
        const block = candidate as { type?: unknown; toolCallId?: unknown }
        if (block.type !== 'tool-result' || typeof block.toolCallId !== 'string') continue
        callId = block.toolCallId
        break
      }
    }
    if (typeof callId !== 'string') return state
    return clearPendingPublish(state, callId)
  },
} satisfies ProjectionDefinition<'spatialCatalog', SpatialCatalogProjectionState>
