/**
 * The unified identity table for every model-visible spatial tool of the map
 * layer: the fixed name set the internal MCP provider must serve, the family
 * each tool belongs to, the package that owns its handlers, and the versioned
 * durable `tool/result.meta` kind its successful results carry. The provider's
 * `tools/list` freeze, the agent-scoped MCP adapter, and the final model
 * assemble all cross-check against this one table, so an unknown, duplicate,
 * or missing name fails loud at definition time instead of drifting.
 */
import {
  MAP_META_KIND,
  MAP_META_SCHEMA_VERSION,
  MAP_OBSERVATION_META_KIND,
  MAP_OBSERVATION_SCHEMA_VERSION,
  AGENT_ANNOTATION_META_KIND,
  AGENT_ANNOTATION_SCHEMA_VERSION,
  MAP_MUTATION_TOOL_NAMES,
  MAP_PENDING_TOOL_NAMES,
  VISUAL_CHANGE_META_KIND,
  VISUAL_CHANGE_SCHEMA_VERSION,
  VISUAL_COMPARISON_META_KIND,
  VISUAL_PROPOSAL_META_KIND,
  VISUAL_PROPOSAL_SCHEMA_VERSION,
} from '@map-harness/map-container'
import { CATALOG_META_KIND, CATALOG_META_SCHEMA_VERSION } from './catalog-meta.ts'
import { DATA_META_KIND, DATA_META_SCHEMA_VERSION } from './data-meta.ts'
import { DECISION_META_KIND, DECISION_META_SCHEMA_VERSION } from '@map-harness/spatial-context'
import { DECISION_MODEL_META_KIND, DECISION_MODEL_META_SCHEMA_VERSION } from './decision-meta.ts'
import { GEO_META_KIND, GEO_META_SCHEMA_VERSION } from './geo-meta.ts'
import { ARCGIS_MAP_TOOL_NAMES, COLLAB_TOOL_NAMES, DATA_CHAIN_TOOL_NAMES, DATA_TOOL_NAMES, DECISION_MODEL_TOOL_NAMES, DECISION_TOOL_NAMES, GEO_TOOL_NAMES, LAYER_TOOL_NAMES, RUN_TOOL_NAMES, SCALE_TOOL_NAMES, STAT_TOOL_NAMES, STREAM_TOOL_NAMES, TERRAIN_TOOL_NAMES } from './mcp-service.ts'
import { RUN_META_KIND, RUN_META_SCHEMA_VERSION } from './run-meta.ts'
import { SCALE_META_KIND, SCALE_META_SCHEMA_VERSION } from './scale-meta.ts'
import { MAP_SAVE_META_KIND, MAP_SAVE_META_SCHEMA_VERSION } from './save-meta.ts'
import { STAT_META_KIND, STAT_META_SCHEMA_VERSION } from './stat-meta.ts'
import { TERRAIN_META_KIND, TERRAIN_META_SCHEMA_VERSION } from './terrain-meta.ts'
import { VIZ_META_KIND, VIZ_META_SCHEMA_VERSION } from './viz-meta.ts'
import { VIZ_TOOL_NAMES } from './mcp-service.ts'

/**
 * The fixed spatial tool names served by the internal MCP provider. Public
 * ToolRuntime name and raw MCP name are identical: the internal provider is
 * the sole authority for these names, so no server qualification is needed.
 */
export const SPATIAL_MCP_TOOL_NAMES = [...ARCGIS_MAP_TOOL_NAMES, ...GEO_TOOL_NAMES, ...DATA_CHAIN_TOOL_NAMES, ...DATA_TOOL_NAMES, ...LAYER_TOOL_NAMES, ...DECISION_TOOL_NAMES, ...COLLAB_TOOL_NAMES, ...RUN_TOOL_NAMES, ...STAT_TOOL_NAMES, ...DECISION_MODEL_TOOL_NAMES, ...VIZ_TOOL_NAMES, ...TERRAIN_TOOL_NAMES, ...STREAM_TOOL_NAMES, ...SCALE_TOOL_NAMES] as const

/** One name of the fixed spatial catalog. */
export type SpatialToolName = typeof SPATIAL_MCP_TOOL_NAMES[number]

/** The capability family one spatial tool belongs to. */
export type SpatialToolFamily =
  | 'map-mutation'
  | 'map-read'
  | 'geo-analysis'
  | 'catalog-write'
  | 'catalog-read'
  | 'catalog-data'
  | 'map-save'
  | 'decision-write'
  | 'run-submit'
  | 'run-read'
  | 'run-cancel'
  | 'stat-analysis'
  | 'decision-model'
  | 'viz-style'
  | 'viz-read'
  | 'layer-write'
  | 'collab-write'
  | 'terrain-display'
  | 'terrain-analysis'
  | 'stream-workbench'
  | 'stream-materialize'
  | 'scale-ingest'
  | 'scale-read'
  | 'scale-scan'
  | 'visual-change-read'
  | 'visual-change-write'

/** Lead-only spatial tools denied to subagent teammates to keep visible map state Lead-owned. */
export const LEAD_ONLY_MAP_TOOL_NAMES: ReadonlySet<SpatialToolName> = new Set([
  ...MAP_MUTATION_TOOL_NAMES,
  ...MAP_PENDING_TOOL_NAMES,
  'map_observe',
  'map_save',
  'decision_update',
])

/**
 * Whether a tool name modifies or captures Lead-owned map or decision state.
 * @param name - candidate tool name.
 * @returns `true` when subagent callers must be denied.
 */
export function isLeadOnlyMapTool(name: string): boolean {
  return (LEAD_ONLY_MAP_TOOL_NAMES as ReadonlySet<string>).has(name)
}

/** Side-effect-free read and compute spatial tools safe to run concurrently within a batch or `Promise.all`. */
export const CONCURRENCY_SAFE_SPATIAL_TOOLS: ReadonlySet<SpatialToolName> = new Set([
  'map_get_state',
  'map_list_basemaps',
  'map_locate',
  'geo_area',
  'geo_intersect',
  'geo_distance',
  'geo_perimeter',
  'geo_point_line_distance',
  'geo_nearest',
  'geo_contour',
  'catalog_resolve',
  'run_get',
  'viz_recommend',
  'terrain_slope',
  'scale_read',
])

/**
 * Whether a spatial tool may overlap with sibling calls in a parallel batch.
 * @param name - candidate tool name.
 * @returns `true` when the tool is concurrency-safe.
 */
export function isConcurrencySafeSpatialTool(name: string): boolean {
  return (CONCURRENCY_SAFE_SPATIAL_TOOLS as ReadonlySet<string>).has(name)
}

/** The durable meta kind one successful result of a tool carries. */
export type SpatialMetaKind = 'map-use' | typeof AGENT_ANNOTATION_META_KIND | typeof VISUAL_PROPOSAL_META_KIND | typeof VISUAL_COMPARISON_META_KIND | typeof VISUAL_CHANGE_META_KIND | typeof MAP_META_KIND | typeof MAP_OBSERVATION_META_KIND | typeof GEO_META_KIND | typeof CATALOG_META_KIND | typeof DATA_META_KIND | typeof MAP_SAVE_META_KIND | typeof DECISION_META_KIND | typeof RUN_META_KIND | typeof STAT_META_KIND | typeof DECISION_MODEL_META_KIND | typeof VIZ_META_KIND | typeof TERRAIN_META_KIND | typeof SCALE_META_KIND

/** One row of the unified spatial tool catalog. */
export interface SpatialToolIdentity {
  /** Public ToolRuntime name; equal to the raw MCP name on the internal provider. */
  readonly name: SpatialToolName
  /** Capability family governing guards and fold semantics. */
  readonly family: SpatialToolFamily
  /** Package owning the tool handlers both direct and MCP dispatch reach. */
  readonly owner: '@map-harness/map-tools'
  /** Host plugin that serves the tool over `tools/list`/`tools/call`. */
  readonly provider: '@map-harness/arcgis-mcp'
  /** Durable meta kind, or null when a read-only result carries no protocol metadata. */
  readonly metaKind: SpatialMetaKind | null
  /** Wire version, or null for read-only recommendations that carry no analysis or mutation metadata. */
  readonly metaSchemaVersion: number | null
}

const IDENTITY: Readonly<Record<SpatialToolName, Omit<SpatialToolIdentity, 'name'>>> = {
  map_add_layer: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_draw: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_remove_layer: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_set_view: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_fit_view: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_set_mode: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_set_basemap: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_set_imagery: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_list_basemaps: { family: 'map-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: null, metaSchemaVersion: null },
  map_get_state: { family: 'map-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_locate: { family: 'map-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  // map_observe carries the observation protocol meta: v1–v3 fixed-source, v4 with delegated vision analysis.
  map_observe: { family: 'map-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_OBSERVATION_META_KIND, metaSchemaVersion: MAP_OBSERVATION_SCHEMA_VERSION },
  map_compare_views: { family: 'visual-change-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: VISUAL_COMPARISON_META_KIND, metaSchemaVersion: VISUAL_CHANGE_SCHEMA_VERSION },
  map_mark_changes: { family: 'visual-change-write', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: VISUAL_CHANGE_META_KIND, metaSchemaVersion: VISUAL_CHANGE_SCHEMA_VERSION },
  map_use: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: 'map-use', metaSchemaVersion: 1 },
  map_markup: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: VISUAL_PROPOSAL_META_KIND, metaSchemaVersion: VISUAL_PROPOSAL_SCHEMA_VERSION },
  map_edit_annotation: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: AGENT_ANNOTATION_META_KIND, metaSchemaVersion: AGENT_ANNOTATION_SCHEMA_VERSION },
  map_refine_aoi: { family: 'map-mutation', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  geo_buffer: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_union: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_difference: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_perimeter: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_point_line_distance: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_nearest: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_contour: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_area: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_intersect: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  geo_distance: { family: 'geo-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: GEO_META_KIND, metaSchemaVersion: GEO_META_SCHEMA_VERSION },
  catalog_register: { family: 'catalog-write', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: CATALOG_META_KIND, metaSchemaVersion: CATALOG_META_SCHEMA_VERSION },
  catalog_merge: { family: 'catalog-write', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: CATALOG_META_KIND, metaSchemaVersion: CATALOG_META_SCHEMA_VERSION },
  catalog_resolve: { family: 'catalog-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: CATALOG_META_KIND, metaSchemaVersion: CATALOG_META_SCHEMA_VERSION },
  data_import: { family: 'catalog-data', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: CATALOG_META_KIND, metaSchemaVersion: CATALOG_META_SCHEMA_VERSION },
  data_export: { family: 'catalog-data', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DATA_META_KIND, metaSchemaVersion: DATA_META_SCHEMA_VERSION },
  map_save: { family: 'map-save', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_SAVE_META_KIND, metaSchemaVersion: MAP_SAVE_META_SCHEMA_VERSION },
  decision_update: { family: 'decision-write', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_META_KIND, metaSchemaVersion: DECISION_META_SCHEMA_VERSION },
  run_submit: { family: 'run-submit', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: RUN_META_KIND, metaSchemaVersion: RUN_META_SCHEMA_VERSION },
  run_get: { family: 'run-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: RUN_META_KIND, metaSchemaVersion: RUN_META_SCHEMA_VERSION },
  run_cancel: { family: 'run-cancel', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: RUN_META_KIND, metaSchemaVersion: RUN_META_SCHEMA_VERSION },
  stats_zonal: { family: 'stat-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: STAT_META_KIND, metaSchemaVersion: STAT_META_SCHEMA_VERSION },
  stats_autocorrelation: { family: 'stat-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: STAT_META_KIND, metaSchemaVersion: STAT_META_SCHEMA_VERSION },
  stats_hotspot: { family: 'stat-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: STAT_META_KIND, metaSchemaVersion: STAT_META_SCHEMA_VERSION },
  pattern_change: { family: 'stat-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: STAT_META_KIND, metaSchemaVersion: STAT_META_SCHEMA_VERSION },
  pattern_cluster: { family: 'stat-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: STAT_META_KIND, metaSchemaVersion: STAT_META_SCHEMA_VERSION },
  pattern_flow: { family: 'stat-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: STAT_META_KIND, metaSchemaVersion: STAT_META_SCHEMA_VERSION },
  attribution_association: { family: 'decision-model', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_MODEL_META_KIND, metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION },
  attribution_explain: { family: 'decision-model', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_MODEL_META_KIND, metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION },
  attribution_effect: { family: 'decision-model', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_MODEL_META_KIND, metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION },
  forecast_validate: { family: 'decision-model', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_MODEL_META_KIND, metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION },
  forecast_fit: { family: 'decision-model', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_MODEL_META_KIND, metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION },
  forecast_predict: { family: 'decision-model', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_MODEL_META_KIND, metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION },
  scenario_compare: { family: 'decision-model', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_MODEL_META_KIND, metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION },
  location_allocate: { family: 'decision-model', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: DECISION_MODEL_META_KIND, metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION },
  viz_recommend: { family: 'viz-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: null, metaSchemaVersion: null },
  viz_create_style: { family: 'viz-style', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: VIZ_META_KIND, metaSchemaVersion: VIZ_META_SCHEMA_VERSION },
  viz_density: { family: 'viz-style', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: VIZ_META_KIND, metaSchemaVersion: VIZ_META_SCHEMA_VERSION },
  viz_export_kml: { family: 'viz-style', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: VIZ_META_KIND, metaSchemaVersion: VIZ_META_SCHEMA_VERSION },
  viz_classify: { family: 'viz-style', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  viz_compare: { family: 'viz-style', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  viz_aggregate: { family: 'viz-style', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  layer_set_state: { family: 'layer-write', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  layer_set_style: { family: 'layer-write', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_apply_patch: { family: 'collab-write', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  map_undo: { family: 'collab-write', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  terrain_add_layer: { family: 'terrain-display', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  geo_line_of_sight: { family: 'terrain-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: TERRAIN_META_KIND, metaSchemaVersion: TERRAIN_META_SCHEMA_VERSION },
  terrain_viewshed: { family: 'terrain-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: TERRAIN_META_KIND, metaSchemaVersion: TERRAIN_META_SCHEMA_VERSION },
  terrain_slope: { family: 'terrain-analysis', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: TERRAIN_META_KIND, metaSchemaVersion: TERRAIN_META_SCHEMA_VERSION },
  stream_open: { family: 'stream-workbench', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  stream_advance: { family: 'stream-workbench', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  stream_pause: { family: 'stream-workbench', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  stream_resume: { family: 'stream-workbench', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  stream_materialize: { family: 'stream-materialize', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: MAP_META_KIND, metaSchemaVersion: MAP_META_SCHEMA_VERSION },
  scale_ingest: { family: 'scale-ingest', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: SCALE_META_KIND, metaSchemaVersion: SCALE_META_SCHEMA_VERSION },
  scale_read: { family: 'scale-read', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: SCALE_META_KIND, metaSchemaVersion: SCALE_META_SCHEMA_VERSION },
  scale_scan: { family: 'scale-scan', owner: '@map-harness/map-tools', provider: '@map-harness/arcgis-mcp', metaKind: SCALE_META_KIND, metaSchemaVersion: SCALE_META_SCHEMA_VERSION },
}

/**
 * Whether one spatial tool supports nested (PTC) dispatch. Every spatial tool
 * family pairs cleanly with `tool/ptc-dispatch-start`/`tool/ptc-dispatch` and
 * replays identically through the session projections.
 * @param _family - the tool's capability family.
 * @returns `true` for every spatial tool family.
 */
export function supportsNestedDispatch(_family: SpatialToolFamily): boolean {
  return true
}

/** The full fixed catalog in name order (the tools/list generation contract). */
export const SPATIAL_TOOL_CATALOG: readonly SpatialToolIdentity[] = SPATIAL_MCP_TOOL_NAMES.map(
  name => ({ name, ...IDENTITY[name] }),
)

/** The map-container mutation and pending-evidence tool names of the catalog. */
export const SPATIAL_MUTATION_TOOL_NAMES: readonly SpatialToolName[] = [...MAP_MUTATION_TOOL_NAMES, ...MAP_PENDING_TOOL_NAMES]

/**
 * Resolve one catalog row by tool name.
 * @param name - candidate tool name from a catalog, adapter, or guard.
 * @returns the identity row.
 * @throws when the name is outside the fixed spatial catalog.
 */
export function spatialToolOf(name: string): SpatialToolIdentity {
  const row = IDENTITY[name as SpatialToolName]
  if (row === undefined) throw new Error(`unknown spatial tool "${name}"`)
  return { name: name as SpatialToolName, ...row }
}

/**
 * Resolve one catalog row without failing, for guards over foreign names.
 * @param name - candidate tool name.
 * @returns the identity row, or `undefined` outside the spatial catalog.
 */
export function trySpatialToolOf(name: string): SpatialToolIdentity | undefined {
  const row = IDENTITY[name as SpatialToolName]
  return row === undefined ? undefined : { name: name as SpatialToolName, ...row }
}

/**
 * Check one name set against the fixed catalog.
 * @param names - candidate names (for example a tools/list generation).
 * @returns the missing catalog names.
 */
export function missingSpatialTools(names: readonly string[]): readonly SpatialToolName[] {
  const present = new Set(names)
  return SPATIAL_MCP_TOOL_NAMES.filter(name => !present.has(name))
}
