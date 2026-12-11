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
  MAP_OBSERVATION_META_KIND,
  AGENT_ANNOTATION_META_KIND,
  MAP_MUTATION_TOOL_NAMES,
  MAP_PENDING_TOOL_NAMES,
  VISUAL_CHANGE_META_KIND,
  VISUAL_COMPARISON_META_KIND,
  VISUAL_PROPOSAL_META_KIND,
} from '@map-harness/map-container'
import { LEAD_ONLY_MAP_TOOL_NAMES, isLeadOnlyMapTool } from './team-scope.ts'
import { CATALOG_META_KIND } from './catalog-meta.ts'
import { DATA_META_KIND } from './data-meta.ts'
import { DECISION_META_KIND } from '@map-harness/spatial-context'
import { DECISION_MODEL_META_KIND } from './decision-meta.ts'
import { GEO_META_KIND } from './geo-meta.ts'
import { ARCGIS_MAP_TOOL_NAMES, COLLAB_TOOL_NAMES, DATA_CHAIN_TOOL_NAMES, DATA_TOOL_NAMES, DECISION_MODEL_TOOL_NAMES, DECISION_TOOL_NAMES, GEO_TOOL_NAMES, LAYER_TOOL_NAMES, RUN_TOOL_NAMES, SCALE_TOOL_NAMES, STAT_TOOL_NAMES, STREAM_TOOL_NAMES, TERRAIN_TOOL_NAMES, VIZ_TOOL_NAMES } from './mcp-service.ts'
import {
  SPATIAL_TOOL_METADATA,
  SPATIAL_TOOL_PACKS,
  isSpatialToolConcurrencySafe,
} from './packs.ts'
import { RUN_META_KIND } from './run-meta.ts'
import { SCALE_META_KIND } from './scale-meta.ts'
import { MAP_SAVE_META_KIND } from './save-meta.ts'
import { STAT_META_KIND } from './stat-meta.ts'
import { TERRAIN_META_KIND } from './terrain-meta.ts'
import { VIZ_META_KIND } from './viz-meta.ts'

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

export { LEAD_ONLY_MAP_TOOL_NAMES, isLeadOnlyMapTool }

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

/**
 * Identity rows derived from the single-source metadata table in `packs.ts`
 * so catalog identity, packs, and runtime capabilities cannot drift.
 */
const IDENTITY: Readonly<Record<SpatialToolName, Omit<SpatialToolIdentity, 'name'>>> = Object.fromEntries(
  SPATIAL_MCP_TOOL_NAMES.map((name) => {
    const meta = SPATIAL_TOOL_METADATA[name]
    return [name, {
      family: meta.family,
      owner: meta.owner,
      provider: meta.provider,
      metaKind: meta.metaKind,
      metaSchemaVersion: meta.metaSchemaVersion,
    }]
  }),
) as Readonly<Record<SpatialToolName, Omit<SpatialToolIdentity, 'name'>>>

export { SPATIAL_TOOL_PACKS, isSpatialToolConcurrencySafe }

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
