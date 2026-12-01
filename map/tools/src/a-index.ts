/**
 * `@map-harness/map-tools` — the model-facing map and spatial-analysis tools.
 * Mounting this plugin registers the fixed spatial catalog (`map_*` container
 * tools and `geo_*` analysis tools) into `ctx.tools`; the map-analyst agent
 * preset selects them for the sessions that should carry map capabilities.
 * @module @map-harness/map-tools
 */


import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { withPresentation } from './presentation/index.ts'
import { mapAddLayer, mapRemoveLayer, mapSetView, mapSetMode, mapGetState, mapFitView, mapDraw, mapLocate, mapListBasemaps, mapSetBasemap, mapSetImagery } from './map-tools.ts'
import { layerSetState, layerSetStyle } from './layer-tools.ts'
import { mapObserve } from './observation-tools.ts'
import { mapUse } from './map-use-tools.ts'
import { mapMarkup } from './markup-tools.ts'
import { mapRefineAoi } from './refine-tools.ts'
import { mapEditAnnotation } from './annotation-tools.ts'
import { mapCompareViews, mapMarkChanges } from './visual-change-tools.ts'
import { geoBuffer, geoArea, geoIntersect, geoDistance, geoUnion, geoDifference, geoPerimeter, geoPointLineDistance, geoNearest, geoContour } from './geo-tools.ts'
import { catalogRegister, catalogMerge, catalogResolve, mapSave } from './catalog-tools.ts'
import { dataImport, dataExport } from './data-tools.ts'
import { decisionUpdate } from './decision-tools.ts'
import { runSubmit, runGet, runCancel } from './run-tools.ts'
import { statsZonal, statsAutocorrelation, statsHotspot, patternChange, patternCluster, patternFlow } from './stat-tools.ts'
import {
  attributionAssociation,
  attributionExplain,
  attributionEffect,
  forecastValidate,
  forecastFit,
  forecastPredict,
  scenarioCompare,
  locationAllocate,
} from './decision-model-tools.ts'
import { vizAggregate, vizCreateStyle, vizDensity, vizExportKml, vizClassify, vizCompare } from './viz-tools.ts'
import { vizRecommend } from './viz-recommend.ts'
import { mapApplyPatch, mapUndo } from './collab-tools.ts'
import { terrainAddLayer, geoLineOfSight, terrainViewshed, terrainSlope } from './terrain-tools.ts'
import { streamOpen, streamAdvance, streamPause, streamResume, streamMaterialize } from './stream-tools.ts'
import { scaleIngest, scaleRead, scaleScan } from './scale-tools.ts'
import { createSpatialMcpToolDefinitions } from './mcp-tools.ts'
import { ARCGIS_MCP_SERVICE } from './mcp-service.ts'
import { createMapRunCodeTool } from './ptc-tool.ts'
import { SPATIAL_MCP_TOOL_NAMES, type SpatialToolName } from './spatial-catalog.ts'
import { teammateMapWriteGuard } from './team-scope.ts'
import {
  CORE_SPATIAL_TOOL_SET,
  createSpatialToolCallTool,
  createSpatialToolSearchTool,
  type ToolSurfaceMode,
} from './tool-discovery.ts'

/** Function-plugin name under the Loader. */
export const name = '@map-harness/map-tools'

/** Deployment-varying configuration for `@map-harness/map-tools`. */
export interface MapToolsConfig {
  /** Top-level spatial tool surface strategy (`compact` by default; `full` exposes all 75 tools directly). */
  readonly toolSurface?: ToolSurfaceMode
}

/** Loader config schema accepting omitted config (defaults to `'compact'`) and rejecting invalid modes. */
export const Config = z.object({
  toolSurface: z.enum(['compact', 'full']).optional(),
}).optional()

/** Required host services: the tool registry the tools register into. */
export const inject = ['tools']

/**
 * Direct compatibility path for compositions without the internal MCP
 * provider: one handler per unified catalog name. The Record key type is
 * the fixed catalog name union, so adding a name to SPATIAL_MCP_TOOL_NAMES
 * without registering its handler here fails the build instead of drifting.
 */
export const DIRECT_SPATIAL_HANDLERS: Record<SpatialToolName, ToolDefinition> = {
  map_add_layer: mapAddLayer,
  map_draw: mapDraw,
  map_refine_aoi: mapRefineAoi,
  map_remove_layer: mapRemoveLayer,
  map_set_view: mapSetView,
  map_fit_view: mapFitView,
  map_set_mode: mapSetMode,
  map_set_basemap: mapSetBasemap,
  map_set_imagery: mapSetImagery,
  map_use: mapUse,
  map_markup: mapMarkup,
  map_edit_annotation: mapEditAnnotation,
  map_list_basemaps: mapListBasemaps,
  map_get_state: mapGetState,
  map_locate: mapLocate,
  map_observe: mapObserve,
  map_compare_views: mapCompareViews,
  map_mark_changes: mapMarkChanges,
  geo_buffer: geoBuffer,
  geo_area: geoArea,
  geo_intersect: geoIntersect,
  geo_distance: geoDistance,
  geo_union: geoUnion,
  geo_difference: geoDifference,
  geo_perimeter: geoPerimeter,
  geo_point_line_distance: geoPointLineDistance,
  geo_nearest: geoNearest,
  geo_contour: geoContour,
  catalog_register: catalogRegister,
  catalog_merge: catalogMerge,
  catalog_resolve: catalogResolve,
  map_save: mapSave,
  data_import: dataImport,
  data_export: dataExport,
  decision_update: decisionUpdate,
  run_submit: runSubmit,
  run_get: runGet,
  run_cancel: runCancel,
  stats_zonal: statsZonal,
  stats_autocorrelation: statsAutocorrelation,
  stats_hotspot: statsHotspot,
  pattern_change: patternChange,
  pattern_cluster: patternCluster,
  pattern_flow: patternFlow,
  attribution_association: attributionAssociation,
  attribution_explain: attributionExplain,
  attribution_effect: attributionEffect,
  forecast_validate: forecastValidate,
  forecast_fit: forecastFit,
  forecast_predict: forecastPredict,
  scenario_compare: scenarioCompare,
  location_allocate: locationAllocate,
  viz_recommend: vizRecommend,
  viz_create_style: vizCreateStyle,
  viz_density: vizDensity,
  viz_export_kml: vizExportKml,
  viz_classify: vizClassify,
  viz_compare: vizCompare,
  viz_aggregate: vizAggregate,
  map_apply_patch: mapApplyPatch,
  map_undo: mapUndo,
  layer_set_state: layerSetState,
  layer_set_style: layerSetStyle,
  terrain_add_layer: terrainAddLayer,
  geo_line_of_sight: geoLineOfSight,
  terrain_viewshed: terrainViewshed,
  terrain_slope: terrainSlope,
  stream_open: streamOpen,
  stream_advance: streamAdvance,
  stream_pause: streamPause,
  stream_resume: streamResume,
  stream_materialize: streamMaterialize,
  scale_ingest: scaleIngest,
  scale_read: scaleRead,
  scale_scan: scaleScan,
}

interface OptionalSpatialObservability {
  recordOperation?(input: {
    readonly plane: 'catalog' | 'run' | 'data' | 'render' | 'process' | 'provider'
    readonly outcome: 'succeeded' | 'failed'
    readonly segment?: 'compute' | 'scan' | 'commit' | 'render'
    readonly latencyMs?: number
    readonly code?: 'INTERNAL_FAILURE'
    readonly detail?: string
  }): void
}

function recordToolTelemetry(
  ctx: Context,
  toolName: string,
  outcome: 'succeeded' | 'failed',
  latencyMs: number,
  detail?: string,
): void {
  try {
    const obs = ctx.get('spatialObservability', false) as OptionalSpatialObservability | undefined
    if (obs?.recordOperation === undefined) return
    const plane = toolName.startsWith('catalog_')
      ? 'catalog'
      : toolName.startsWith('run_')
        ? 'run'
        : toolName.startsWith('scale_') || toolName.startsWith('data_') || toolName.startsWith('stream_')
          ? 'data'
          : toolName.startsWith('map_') || toolName.startsWith('layer_') || toolName.startsWith('viz_')
            ? 'render'
            : 'process'
    obs.recordOperation({
      plane,
      outcome,
      segment: 'compute',
      latencyMs,
      ...(detail === undefined ? {} : { detail }),
    })
  } catch {
    // Telemetry failure must never abort or delay a spatial tool call.
  }
}

function withTelemetry(ctx: Context, tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    async execute(...callArgs: Parameters<ToolDefinition['execute']>) {
      const startedAt = process.hrtime.bigint()
      try {
        const result = await tool.execute(...callArgs)
        const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6
        const isError = typeof result === 'object' && result !== null && 'isError' in result
          && (result as { readonly isError?: unknown }).isError === true
        recordToolTelemetry(ctx, tool.name, isError ? 'failed' : 'succeeded', latencyMs)
        return result
      } catch (error: unknown) {
        const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6
        recordToolTelemetry(ctx, tool.name, 'failed', latencyMs, error instanceof Error ? error.message : 'tool failed')
        throw error
      }
    },
  }
}

/** Resolve the spatial catalog for this agent composition. */
function resolveSpatialTools(ctx: Context): readonly ToolDefinition[] {
  const service = ctx.get(ARCGIS_MCP_SERVICE)
  const tools = service !== undefined
    ? createSpatialMcpToolDefinitions(ctx, service)
    : SPATIAL_MCP_TOOL_NAMES.map((toolName) => withPresentation(DIRECT_SPATIAL_HANDLERS[toolName]))
  return tools.map(tool => withTelemetry(ctx, tool))
}

/**
 * Host plugin body: register the spatial tool surface for the process lifetime;
 * the registry disposes them with this plugin. In `compact` mode (the default),
 * core map/layer/observation/catalog/export tools stay top-level alongside
 * `spatial_tool_search` and `spatial_tool_call`; `full` mode exposes all 75
 * catalog tools directly. `map_run_code` always binds the full 75-tool catalog.
 * @param ctx - the host root context carrying the tool registry.
 * @param config - optional plugin configuration selecting `toolSurface`.
 */
export function apply(ctx: Context, config: MapToolsConfig = {}): void {
  const parsed = Config.parse(config)
  const toolSurface: ToolSurfaceMode = parsed?.toolSurface ?? 'compact'
  const spatialTools = resolveSpatialTools(ctx)
  const exposedTools = toolSurface === 'full'
    ? spatialTools
    : [
      ...spatialTools.filter(tool => CORE_SPATIAL_TOOL_SET.has(tool.name as SpatialToolName)),
      createSpatialToolSearchTool(spatialTools),
      createSpatialToolCallTool(spatialTools),
    ]
  ctx.effect(function* () {
    for (const tool of exposedTools) yield ctx.tools.register(tool)
    yield ctx.tools.guard(teammateMapWriteGuard)
  }, '@map-harness/map-tools: tools')
  ctx.inject(['ptcRuntime'], (ptcCtx) => {
    ptcCtx.effect(function* () {
      const mapRunCode = createMapRunCodeTool(ptcCtx, ptcCtx.ptcRuntime, spatialTools)
      yield ptcCtx.tools.register(mapRunCode, {
        when: ({ agent }) => agent === undefined || ptcCtx.get('agentPresets', false)?.composedPreset(agent.ctx) !== 'ptc',
      })
    }, '@map-harness/map-tools: map_run_code')
  })
}

export {
  mapAddLayer, mapDraw, mapRemoveLayer, mapSetView, mapFitView, mapSetMode, mapSetBasemap, mapSetImagery, mapListBasemaps, mapGetState, mapLocate, mapObserve, mapCompareViews, mapUse, mapMarkup, mapEditAnnotation, mapMarkChanges,
  mapRefineAoi,
  mapApplyPatch, mapUndo,
  layerSetState, layerSetStyle,
  geoBuffer, geoArea, geoIntersect, geoDistance, geoUnion, geoDifference, geoPerimeter, geoPointLineDistance, geoNearest, geoContour,
  catalogRegister, catalogMerge, catalogResolve, mapSave, dataImport, dataExport,
  decisionUpdate,
  runSubmit, runGet, runCancel,
  statsZonal, statsAutocorrelation, statsHotspot,
  patternChange, patternCluster, patternFlow,
  attributionAssociation, attributionExplain, attributionEffect,
  forecastValidate, forecastFit, forecastPredict,
  scenarioCompare, locationAllocate,
  vizRecommend, vizCreateStyle, vizDensity, vizExportKml, vizClassify, vizCompare, vizAggregate,
  terrainAddLayer, geoLineOfSight, terrainViewshed, terrainSlope,
  streamOpen, streamAdvance, streamPause, streamResume, streamMaterialize,
  scaleIngest, scaleRead, scaleScan,
}
export { sessionOf, requirePendingPublish, CATALOG_RESOURCE_SEARCH_DESCRIPTION, ONLINE_SOURCE_DESCRIPTION, type PublishToolName, type ToolSession } from './catalog-tools.ts'
export { MAX_VISUAL_CHANGE_CANDIDATES } from '@map-harness/map-container'
export {
  DATA_META_KIND,
  DATA_META_SCHEMA_VERSION,
  MAX_DATA_META_BYTES,
  DATA_EXPORT_TOOLS,
  buildDataExportMeta,
  decodeDataExportMeta,
  type DataExportArtifactEntry,
  type DataExportMeta,
  type DataExportToolName,
  type DecodedDataExportMeta,
} from './data-meta.ts'
export { spatialContextOf } from './decision-tools.ts'
export {
  ARCGIS_MCP_SERVICE,
  ARCGIS_MAP_TOOL_NAMES,
  COLLAB_TOOL_NAMES,
  DATA_CHAIN_TOOL_NAMES,
  DATA_TOOL_NAMES,
  DECISION_TOOL_NAMES,
  DECISION_MODEL_TOOL_NAMES,
  GEO_TOOL_NAMES,
  LAYER_TOOL_NAMES,
  RUN_TOOL_NAMES,
  SCALE_TOOL_NAMES,
  STAT_TOOL_NAMES,
  TERRAIN_TOOL_NAMES,
  STREAM_TOOL_NAMES,
  VIZ_TOOL_NAMES,
  type ArcgisMapToolName,
  type CollabToolName,
  type DataChainToolName,
  type DataToolName,
  type DecisionToolName,
  type DecisionModelToolName,
  type GeoToolName,
  type LayerToolName,
  type RunToolName,
  type ScaleToolName,
  type StatToolName,
  type TerrainToolName,
  type StreamToolName,
  type VizToolName,
  type ArcgisMcpService,
  type ArcgisMcpToolDescriptor,
} from './mcp-service.ts'
export {
  CONCURRENCY_SAFE_SPATIAL_TOOLS,
  LEAD_ONLY_MAP_TOOL_NAMES,
  SPATIAL_MCP_TOOL_NAMES,
  SPATIAL_TOOL_CATALOG,
  SPATIAL_MUTATION_TOOL_NAMES,
  isConcurrencySafeSpatialTool,
  isLeadOnlyMapTool,
  missingSpatialTools,
  spatialToolOf,
  trySpatialToolOf,
  type SpatialToolFamily,
  type SpatialToolIdentity,
  type SpatialMetaKind,
  type SpatialToolName,
} from './spatial-catalog.ts'
export { MAP_RUN_CODE_TOOL_NAME, createMapRunCodeTool } from './ptc-tool.ts'
export {
  jsonSchemaNodeToZod,
  toolParametersToZodObject,
  type CompiledSchemaNode,
} from './schema-registry.ts'
export {
  TEAMMATE_MAP_WRITE_DENIAL,
  isSubagentCaller,
  resolveMapReadSession,
  teammateMapWriteGuard,
  type MapToolSession,
} from './team-scope.ts'
export {
  GEO_META_KIND,
  GEO_META_SCHEMA_VERSION,
  MAX_ANALYSIS_META_BYTES,
  buildGeoAnalysisMeta,
  decodeGeoAnalysisMeta,
  geoAnalysisMetaSchema,
  type DecodedGeoAnalysisMeta,
  type GeoAnalysisInputRef,
  type GeoAnalysisMeta,
  type GeoAnalysisMetric,
} from './geo-meta.ts'
export {
  CATALOG_META_KIND,
  CATALOG_META_SCHEMA_VERSION,
  MAX_CATALOG_META_BYTES,
  buildCatalogResultMeta,
  decodeCatalogResultMeta,
  catalogResultMetaSchema,
  type CatalogResultMeta,
  type CatalogResultResource,
} from './catalog-meta.ts'
export {
  MAP_SAVE_META_KIND,
  MAP_SAVE_META_SCHEMA_VERSION,
  MAX_SAVE_META_BYTES,
  buildMapSaveReceiptMeta,
  decodeMapSaveReceiptMeta,
  mapSaveReceiptMetaSchema,
  type MapSaveReceiptMeta,
  type MapSaveStageStatus,
} from './save-meta.ts'
export {
  RUN_META_KIND,
  RUN_META_SCHEMA_VERSION,
  MAX_RUN_META_BYTES,
  buildAccessibilityRunMeta,
  decodeAccessibilityRunMeta,
  accessibilityRunMetaSchema,
  type AccessibilityRunMetrics,
  type AccessibilityRunMeta,
  type DecodedAccessibilityRunMeta,
} from './run-meta.ts'
export {
  STAT_META_KIND,
  STAT_META_SCHEMA_VERSION,
  MAX_STAT_META_BYTES,
  STAT_TOOLS,
  buildSpatialStatMeta,
  decodeSpatialStatMeta,
  type SpatialStatHeadline,
  type SpatialStatMeta,
  type StatResultStatus,
  type StatToolName as StatMetaToolName,
  type DecodedSpatialStatMeta,
} from './stat-meta.ts'
export {
  VIZ_META_KIND,
  VIZ_META_SCHEMA_VERSION,
  MAX_VIZ_META_BYTES,
  VIZ_STYLE_TOOLS,
  buildVizStyleMeta,
  decodeVizStyleMeta,
  type DecodedVizStyleMeta,
  type VizStyleMeta,
} from './viz-meta.ts'
export { vizRecommendInput, VIZ_RECOMMEND_INPUT_SCHEMA } from './viz-recommend.ts'
export { supportsNestedDispatch } from './spatial-catalog.ts'
export { SpatialError, type SpatialErrorCode } from './spatial-errors.ts'
export {
  DECISION_MODEL_META_KIND,
  DECISION_MODEL_META_SCHEMA_VERSION,
  MAX_DECISION_META_BYTES,
  DECISION_MODEL_TOOLS,
  buildSpatialDecisionMeta,
  decodeSpatialDecisionMeta,
  type DecodedSpatialDecisionMeta,
  type SpatialDecisionHeadline,
  type SpatialDecisionMeta,
  type DecisionResultStatus,
} from './decision-meta.ts'
export {
  TERRAIN_META_KIND,
  TERRAIN_META_SCHEMA_VERSION,
  MAX_TERRAIN_META_BYTES,
  TERRAIN_TOOLS,
  TERRAIN_SLOPE_TOOL,
  buildTerrainLosMeta,
  buildTerrainSlopeMeta,
  decodeTerrainLosMeta,
  decodeTerrainSlopeMeta,
  type DecodedTerrainLosMeta,
  type DecodedTerrainSlopeMeta,
  type TerrainLosHeadline,
  type TerrainLosMeta,
  type TerrainResultStatus,
  type TerrainSlopeHeadline,
  type TerrainSlopeMeta,
} from './terrain-meta.ts'
export { MAX_TERRAIN_DISPLAY_POINTS } from './terrain-tools.ts'
export { MAX_STREAM_DISPLAY_WINDOWS, MAX_STREAM_STEPS, STREAM_RECORDED_DEFAULTS, STREAM_MUTATION_TOOLS } from './stream-tools.ts'
export { MAX_SCALE_CONTENT_SAMPLE, SCALE_TOOL_NAMES as SCALE_FAMILY_TOOL_NAMES } from './scale-tools.ts'
export {
  SCALE_META_KIND,
  SCALE_META_SCHEMA_VERSION,
  MAX_SCALE_META_BYTES,
  SCALE_TOOLS,
  buildSpatialScaleMeta,
  decodeSpatialScaleMeta,
  type DecodedSpatialScaleMeta,
  type ScaleToolName as ScaleMetaToolName,
  type SpatialScaleMeta,
} from './scale-meta.ts'
export {
  CORE_SPATIAL_TOOL_NAMES,
  CORE_SPATIAL_TOOL_SET,
  MAX_TOOL_SEARCH_RESULTS,
  SPATIAL_TOOL_CALL_NAME,
  SPATIAL_TOOL_SEARCH_NAME,
  createSpatialToolCallTool,
  createSpatialToolSearchTool,
  resolveProxiedSpatialToolCall,
  type ToolSurfaceMode,
} from './tool-discovery.ts'
