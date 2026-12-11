/**
 * `@map-harness/map-tools` — the model-facing map and spatial-analysis tools.
 * Mounting this plugin registers the fixed spatial catalog (`map_*` container
 * tools and `geo_*` analysis tools) into `ctx.tools`; the map-analyst agent
 * preset selects them for the sessions that should carry map capabilities.
 * @module @map-harness/map-tools
 */


import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
import type {} from '@map-harness/tool-runtime'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { withSpatialToolTelemetry } from './telemetry.ts'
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
import { ARCGIS_MCP_SERVICE, type ArcgisMcpService } from './mcp-service.ts'
import { createMapRunCodeTool, mapRunCodeRegistry } from './ptc-tool.ts'
import type { SpatialToolName } from './spatial-catalog.ts'
import { createSpatialToolPacks, SPATIAL_TOOL_PACKS } from './packs.ts'
import { createMapFeedbackProvider, createMapShadowAdapter } from './shadow-adapter.ts'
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


/** Resolve the spatial catalog for this agent composition. */
function resolveSpatialTools(
  ctx: Context,
  service: ArcgisMcpService | undefined = ctx.get(ARCGIS_MCP_SERVICE),
): readonly ToolDefinition[] {
  const tools = service !== undefined
    ? createSpatialMcpToolDefinitions(ctx, service)
    : SPATIAL_TOOL_PACKS.flatMap(pack => pack.tools.map(spec => spec.definition))
  return tools.map(tool => withSpatialToolTelemetry(ctx, tool))
}

function selectExposedTools(
  spatialTools: readonly ToolDefinition[],
  toolSurface: ToolSurfaceMode,
): readonly ToolDefinition[] {
  return toolSurface === 'full'
    ? spatialTools
    : [
      ...spatialTools.filter(tool => CORE_SPATIAL_TOOL_SET.has(tool.name as SpatialToolName)),
      createSpatialToolSearchTool(spatialTools),
      createSpatialToolCallTool(spatialTools),
    ]
}

/**
 * Host plugin body: register the spatial tool surface for the process lifetime;
 * the registry disposes them with this plugin. In `compact` mode (the default),
 * core map/layer/observation/catalog/export tools stay top-level alongside
 * `spatial_tool_search` and `spatial_tool_call`; `full` mode exposes all 75
 * catalog tools directly. `map_run_code` always binds the full 75-tool catalog.
 * Subscribes to late `ARCGIS_MCP_SERVICE` registration without duplicate tools.
 * @param ctx - the host root context carrying the tool registry.
 * @param config - optional plugin configuration selecting `toolSurface`.
 */
export function apply(ctx: Context, config: MapToolsConfig = {}): void {
  const parsed = Config.parse(config)
  const toolSurface: ToolSurfaceMode = parsed?.toolSurface ?? 'compact'
  let activeService = ctx.get(ARCGIS_MCP_SERVICE) ?? ctx[Context.root].get(ARCGIS_MCP_SERVICE)
  let spatialTools = resolveSpatialTools(ctx, activeService)
  let surfaceDisposers: (() => void)[] = []
  let ptcCtxRef: Context | undefined
  let ptcDisposer: (() => void) | undefined

  const disposeSurface = (): void => {
    ptcDisposer?.()
    ptcDisposer = undefined
    while (surfaceDisposers.length > 0) {
      surfaceDisposers.pop()?.()
    }
  }

  const mountPtcTool = (): void => {
    ptcDisposer?.()
    ptcDisposer = undefined
    if (ptcCtxRef === undefined) return
    const targetCtx = ptcCtxRef
    const mapRunCode = createMapRunCodeTool(targetCtx, targetCtx.ptcRuntime, spatialTools)
    ptcDisposer = targetCtx.tools.include(mapRunCodeRegistry(targetCtx, mapRunCode))
  }

  const mountSurface = (): void => {
    disposeSurface()
    spatialTools = resolveSpatialTools(ctx, activeService)
    const exposedTools = selectExposedTools(spatialTools, toolSurface)
    try {
      const runtime = ctx.get('toolRuntime') ?? ctx[Context.root].get('toolRuntime')
      if (runtime !== undefined) {
        if (toolSurface === 'compact') {
          surfaceDisposers.push(ctx.tools.register(createSpatialToolSearchTool(spatialTools)))
          surfaceDisposers.push(ctx.tools.register(createSpatialToolCallTool(spatialTools)))
        }
        const byName = Object.fromEntries(spatialTools.map(tool => [tool.name, tool]))
        for (const pack of createSpatialToolPacks(byName)) {
          const tools = pack.tools.map(spec =>
            toolSurface === 'full' || CORE_SPATIAL_TOOL_SET.has(spec.definition.name as SpatialToolName)
              ? { ...spec, exposure: 'core' as const }
              : spec,
          )
          surfaceDisposers.push(runtime.registerPack({ ...pack, tools }))
        }
        surfaceDisposers.push(runtime.setMapShadowAdapter(createMapShadowAdapter(ctx)))
        surfaceDisposers.push(runtime.setMapFeedbackProvider(createMapFeedbackProvider()))
      } else {
        for (const tool of exposedTools) surfaceDisposers.push(ctx.tools.register(tool))
      }
      surfaceDisposers.push(ctx.tools.guard(teammateMapWriteGuard))
      mountPtcTool()
    } catch (error: unknown) {
      disposeSurface()
      throw error
    }
  }

  ctx.effect(() => {
    mountSurface()
    const offService = ctx[Context.root].on('internal/service', (serviceName: string) => {
      if (serviceName !== ARCGIS_MCP_SERVICE) return
      const nextService = ctx.get(ARCGIS_MCP_SERVICE) ?? ctx[Context.root].get(ARCGIS_MCP_SERVICE)
      if (nextService === activeService) return
      activeService = nextService
      mountSurface()
    })
    return () => {
      offService()
      disposeSurface()
    }
  }, '@map-harness/map-tools: tools')

  ctx.inject(['ptcRuntime'], (ptcCtx) => {
    ptcCtx.effect(() => {
      ptcCtxRef = ptcCtx
      mountPtcTool()
      return () => {
        ptcDisposer?.()
        ptcDisposer = undefined
        if (ptcCtxRef === ptcCtx) ptcCtxRef = undefined
      }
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

export { DIRECT_SPATIAL_HANDLERS, SPATIAL_TOOL_PACKS, isSpatialToolConcurrencySafe } from './packs.ts'
