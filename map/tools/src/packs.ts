/**
 * Single-source ToolPack declarations, capability metadata table, concurrency
 * classifiers, and presentation-attached definitions for all 75 spatial tools.
 * @module @map-harness/map-tools/packs
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  AGENT_ANNOTATION_META_KIND,
  AGENT_ANNOTATION_SCHEMA_VERSION,
  MAP_META_KIND,
  MAP_META_SCHEMA_VERSION,
  MAP_OBSERVATION_META_KIND,
  MAP_OBSERVATION_SCHEMA_VERSION,
  VISUAL_CHANGE_META_KIND,
  VISUAL_CHANGE_SCHEMA_VERSION,
  VISUAL_COMPARISON_META_KIND,
  VISUAL_PROPOSAL_META_KIND,
  VISUAL_PROPOSAL_SCHEMA_VERSION,
} from '@map-harness/map-container'
import { DECISION_META_KIND, DECISION_META_SCHEMA_VERSION } from '@map-harness/spatial-context'
import {
  defineToolPack,
  type PipelineCapability,
  type ToolConcurrencyPolicy,
  type ToolExposureTier,
  type ToolPack,
} from '@map-harness/tool-runtime/pack'
import { mapEditAnnotation } from './annotation-tools.ts'
import { CATALOG_META_KIND, CATALOG_META_SCHEMA_VERSION } from './catalog-meta.ts'
import { catalogMerge, catalogRegister, catalogResolve, mapSave } from './catalog-tools.ts'
import { mapApplyPatch, mapUndo } from './collab-tools.ts'
import { DATA_META_KIND, DATA_META_SCHEMA_VERSION } from './data-meta.ts'
import { dataExport, dataImport } from './data-tools.ts'
import { DECISION_MODEL_META_KIND, DECISION_MODEL_META_SCHEMA_VERSION } from './decision-meta.ts'
import {
  attributionAssociation,
  attributionEffect,
  attributionExplain,
  forecastFit,
  forecastPredict,
  forecastValidate,
  locationAllocate,
  scenarioCompare,
} from './decision-model-tools.ts'
import { decisionUpdate } from './decision-tools.ts'
import { GEO_META_KIND, GEO_META_SCHEMA_VERSION } from './geo-meta.ts'
import {
  geoArea,
  geoBuffer,
  geoContour,
  geoDifference,
  geoDistance,
  geoIntersect,
  geoNearest,
  geoPerimeter,
  geoPointLineDistance,
  geoUnion,
} from './geo-tools.ts'
import { layerSetState, layerSetStyle } from './layer-tools.ts'
import {
  mapAddLayer,
  mapDraw,
  mapFitView,
  mapGetState,
  mapListBasemaps,
  mapLocate,
  mapRemoveLayer,
  mapSetBasemap,
  mapSetImagery,
  mapSetMode,
  mapSetView,
} from './map-tools.ts'
import { mapUse } from './map-use-tools.ts'
import { mapMarkup } from './markup-tools.ts'
import { mapObserve } from './observation-tools.ts'
import { withPresentation } from './presentation/index.ts'
import { mapRefineAoi } from './refine-tools.ts'
import { RUN_META_KIND, RUN_META_SCHEMA_VERSION } from './run-meta.ts'
import { runCancel, runGet, runSubmit } from './run-tools.ts'
import { MAP_SAVE_META_KIND, MAP_SAVE_META_SCHEMA_VERSION } from './save-meta.ts'
import { SCALE_META_KIND, SCALE_META_SCHEMA_VERSION } from './scale-meta.ts'
import { scaleIngest, scaleRead, scaleScan } from './scale-tools.ts'
import type { SpatialMetaKind, SpatialToolFamily, SpatialToolName } from './spatial-catalog.ts'
import { STAT_META_KIND, STAT_META_SCHEMA_VERSION } from './stat-meta.ts'
import {
  patternChange,
  patternCluster,
  patternFlow,
  statsAutocorrelation,
  statsHotspot,
  statsZonal,
} from './stat-tools.ts'
import {
  streamAdvance,
  streamMaterialize,
  streamOpen,
  streamPause,
  streamResume,
} from './stream-tools.ts'
import { TERRAIN_META_KIND, TERRAIN_META_SCHEMA_VERSION } from './terrain-meta.ts'
import { geoLineOfSight, terrainAddLayer, terrainSlope, terrainViewshed } from './terrain-tools.ts'
import { mapCompareViews, mapMarkChanges } from './visual-change-tools.ts'
import { VIZ_META_KIND, VIZ_META_SCHEMA_VERSION } from './viz-meta.ts'
import { vizRecommend } from './viz-recommend.ts'
import {
  vizAggregate,
  vizClassify,
  vizCompare,
  vizCreateStyle,
  vizDensity,
  vizExportKml,
} from './viz-tools.ts'

/** Identifiers of the 14 spatial ToolPacks. */
export type SpatialPackId =
  | 'map-core'
  | 'map-basemap-imagery'
  | 'map-visual-review'
  | 'map-layer-collab'
  | 'geo-analysis'
  | 'catalog-data'
  | 'decision-frame'
  | 'accessibility-runs'
  | 'spatial-statistics'
  | 'decision-models'
  | 'spatial-viz'
  | 'spatial-terrain'
  | 'spatial-stream'
  | 'spatial-scale'

/** Single-source metadata row describing one spatial tool across catalog, packs, and runtime. */
export interface SpatialToolMetadata {
  readonly packId: SpatialPackId
  readonly family: SpatialToolFamily
  readonly owner: '@map-harness/map-tools'
  readonly provider: '@map-harness/arcgis-mcp'
  readonly metaKind: SpatialMetaKind | null
  readonly metaSchemaVersion: number | null
  readonly concurrency: ToolConcurrencyPolicy
  readonly pipeline: PipelineCapability
  readonly summary: string
  readonly keywords: readonly string[]
}

interface PackSeed {
  readonly id: SpatialPackId
  readonly title: string
  readonly description: string
  readonly defaultExposure: ToolExposureTier
  readonly keywords: readonly string[]
  readonly guidance?: string
  readonly tools: readonly SpatialToolName[]
}

const OWNER = '@map-harness/map-tools' as const
const PROVIDER = '@map-harness/arcgis-mcp' as const

/** Concurrency predicate for `geo_buffer`: safe on workspace paths, exclusive when publishing via `ref`. */
const geoBufferConcurrency: ToolConcurrencyPolicy = (args) =>
  !(typeof args === 'object' && args !== null && 'ref' in args && (args as { ref?: unknown }).ref !== undefined)

/**
 * Direct compatibility path for compositions without the internal MCP
 * provider: one handler per unified catalog name.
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

/** Single-source metadata table covering all 75 spatial tools. */
export const SPATIAL_TOOL_METADATA: Readonly<Record<SpatialToolName, SpatialToolMetadata>> = {
  // ── map-core (12) ────────────────────────────────────────────────────────
  map_get_state: {
    packId: 'map-core',
    family: 'map-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Read current map layers, camera view, revision, AOI digest, and operation history.',
    keywords: ['map', 'state', 'layers', 'revision', 'aoi', '地图', '状态', '图层', '修订', '视窗'],
  },
  map_locate: {
    packId: 'map-core',
    family: 'map-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Locate places online or search bundled Chinese administrative names offline.',
    keywords: ['locate', 'geocode', 'poi', 'search', 'place', 'offline', '离线', '定位', '地名', '地理编码', '检索'],
  },
  map_add_layer: {
    packId: 'map-core',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Load a GeoJSON path, versioned catalog/artifact ref, or XYZ tile URL onto the map.',
    keywords: ['add', 'layer', 'geojson', 'ref', 'tile', '添加', '加载', '图层'],
  },
  map_remove_layer: {
    packId: 'map-core',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Remove a loaded layer from the session map container by layer_id.',
    keywords: ['remove', 'delete', 'layer', '移除', '删除', '图层'],
  },
  map_draw: {
    packId: 'map-core',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Draw a point, polyline, or polygon feature layer on the map from WGS84 coordinates.',
    keywords: ['draw', 'point', 'line', 'polygon', '绘制', '点', '线', '面', '图层'],
  },
  map_set_view: {
    packId: 'map-core',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Move the map camera center, zoom, and optional display WKID.',
    keywords: ['view', 'camera', 'center', 'zoom', 'pan', '视角', '中心', '缩放', '定位'],
  },
  map_fit_view: {
    packId: 'map-core',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Fit the map viewport to a WGS84 bbox, existing layer extent, or current study AOI.',
    keywords: ['fit', 'extent', 'bbox', 'aoi', 'zoom', '适配', '范围', '居中'],
  },
  map_set_mode: {
    packId: 'map-core',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Switch the map container between 2D map mode and 3D scene mode.',
    keywords: ['mode', '2d', '3d', 'scene', '模式', '二维', '三维', '场景'],
  },
  map_observe: {
    packId: 'map-core',
    family: 'map-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_OBSERVATION_META_KIND,
    metaSchemaVersion: MAP_OBSERVATION_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Capture an attested screenshot observation of the current map view for visual inspection.',
    keywords: ['observe', 'screenshot', 'image', 'vision', '观察', '截图', '视觉'],
  },
  map_use: {
    packId: 'map-core',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: 'map-use',
    metaSchemaVersion: 1,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Perform one bounded pan, zoom, click, or finish action against the latest map_observe view.',
    keywords: ['use', 'pan', 'zoom', 'click', 'interact', '交互', '平移', '缩放', '点击'],
  },
  layer_set_style: {
    packId: 'map-core',
    family: 'layer-write',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Set a layer symbol via explicit style, preset, or auto styling, plus feature overrides.',
    keywords: ['layer', 'style', 'symbol', 'preset', 'heatmap', '图层', '样式', '符号', '热力图'],
  },
  data_export: {
    packId: 'map-core',
    family: 'catalog-data',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DATA_META_KIND,
    metaSchemaVersion: DATA_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'read',
    summary: 'Export a ref, loaded layer, or entire map to GeoJSON, CSV, KML, or Shapefile artifacts. A ref or one data layer may be narrowed to exact feature IDs.',
    keywords: ['export', 'geojson', 'csv', 'kml', 'shapefile', '导出', '数据'],
  },

  // ── map-basemap-imagery (3) ──────────────────────────────────────────────
  map_list_basemaps: {
    packId: 'map-basemap-imagery',
    family: 'map-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: null,
    metaSchemaVersion: null,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'List configured basemaps, compatible reference labels, and historical Esri Wayback releases.',
    keywords: ['basemap', 'wayback', 'imagery', 'labels', 'list', '底图', '历史影像', '列表'],
  },
  map_set_basemap: {
    packId: 'map-basemap-imagery',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Select an active basemap source (including fixed Wayback releases) and compatible labels.',
    keywords: ['basemap', 'wayback', 'labels', 'switch', '底图', '切换', '历史影像'],
  },
  map_set_imagery: {
    packId: 'map-basemap-imagery',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Configure reference-label visibility, recent imagery opacity/visibility, and early Wayback layer.',
    keywords: ['imagery', 'wayback', 'opacity', 'blend', 'labels', '影像', '历史影像', '透明度', '叠加'],
  },

  // ── map-visual-review (5) ────────────────────────────────────────────────
  map_compare_views: {
    packId: 'map-visual-review',
    family: 'visual-change-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: VISUAL_COMPARISON_META_KIND,
    metaSchemaVersion: VISUAL_CHANGE_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'unsupported',
    summary: 'Pair two saved map_observe screenshots in before/after order for visual comparison.',
    keywords: ['compare', 'views', 'before', 'after', 'wayback', '对比', '比较', '前后时相'],
  },
  map_mark_changes: {
    packId: 'map-visual-review',
    family: 'visual-change-write',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: VISUAL_CHANGE_META_KIND,
    metaSchemaVersion: VISUAL_CHANGE_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Record bounded unconfirmed visual change candidates against a verified map_compare_views pair.',
    keywords: ['mark', 'changes', 'visual', 'candidate', '变化检测', '变化标记', '候选'],
  },
  map_markup: {
    packId: 'map-visual-review',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: VISUAL_PROPOSAL_META_KIND,
    metaSchemaVersion: VISUAL_PROPOSAL_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Submit bounded visual sketch or target candidates projected from pixel geometry to WGS84.',
    keywords: ['markup', 'sketch', 'target', 'candidate', '标注', '标记', '视觉候选'],
  },
  map_edit_annotation: {
    packId: 'map-visual-review',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: AGENT_ANNOTATION_META_KIND,
    metaSchemaVersion: AGENT_ANNOTATION_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Update, delete, style, reorder, or undo annotations, or apply/dismiss visual candidates.',
    keywords: ['annotation', 'edit', 'apply', 'dismiss', 'undo', '批注', '标注', '应用', '撤销'],
  },
  map_refine_aoi: {
    packId: 'map-visual-review',
    family: 'map-mutation',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Refine an approximate AOI rectangle or bbox with ranked building footprints from Overpass.',
    keywords: ['refine', 'aoi', 'footprints', 'building', 'osm', '选区', '感兴趣区', '建筑轮廓'],
  },

  // ── map-layer-collab (3) ─────────────────────────────────────────────────
  layer_set_state: {
    packId: 'map-layer-collab',
    family: 'layer-write',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Batch-update visibility, opacity, and display groups across up to 32 existing layers.',
    keywords: ['layer', 'visibility', 'opacity', 'group', 'state', '图层', '显隐', '透明度', '分组'],
  },
  map_apply_patch: {
    packId: 'map-layer-collab',
    family: 'collab-write',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Apply a conditional multi-op collaboration patch guarded by expected_revision and writer identity.',
    keywords: ['patch', 'collab', 'revision', 'atomic', '补丁', '协同', '批量修改'],
  },
  map_undo: {
    packId: 'map-layer-collab',
    family: 'collab-write',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Propose a compensating undo revision for the newest or named map operation.',
    keywords: ['undo', 'revert', 'history', 'compensation', '撤销', '回退', '历史'],
  },

  // ── geo-analysis (10) ────────────────────────────────────────────────────
  geo_buffer: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: geoBufferConcurrency,
    pipeline: 'publish',
    summary: 'Compute a metric buffer polygon around a GeoJSON path feature or versioned catalog ref.',
    keywords: ['buffer', 'radius', 'polygon', 'distance', '缓冲区', '缓冲', '半径'],
  },
  geo_area: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Measure geodesic polygon area in square meters and bbox for a GeoJSON feature or ref.',
    keywords: ['area', 'polygon', 'measure', 'square meters', '面积', '量算'],
  },
  geo_intersect: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Compute polygon intersection geometry and overlap area between two features.',
    keywords: ['intersect', 'intersection', 'overlap', 'overlay', '相交', '求交', '交集', '叠加'],
  },
  geo_distance: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Measure geodesic distance between two point features in meters and kilometers.',
    keywords: ['distance', 'point', 'geodesic', 'measure', '距离', '测距'],
  },
  geo_union: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Merge two polygon features into their geometric union and compute resulting area.',
    keywords: ['union', 'merge', 'polygon', '合并', '并集'],
  },
  geo_difference: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Subtract polygon B from polygon A and return the remaining difference geometry.',
    keywords: ['difference', 'erase', 'subtract', 'polygon', '差集', '擦除'],
  },
  geo_perimeter: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Measure geodesic boundary perimeter of a polygon or length of a line feature.',
    keywords: ['perimeter', 'length', 'boundary', '周长', '长度'],
  },
  geo_point_line_distance: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Compute shortest geodesic distance from a point to a line feature.',
    keywords: ['point', 'line', 'distance', 'nearest', '点到线距离', '距离'],
  },
  geo_nearest: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Find the nearest target feature to an origin feature and return its distance.',
    keywords: ['nearest', 'closest', 'neighbor', '最近', '最近邻', '临近'],
  },
  geo_contour: {
    packId: 'geo-analysis',
    family: 'geo-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: GEO_META_KIND,
    metaSchemaVersion: GEO_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Generate isolines or isobands from point elevation or numeric field observations.',
    keywords: ['contour', 'isoline', 'isoband', 'elevation', '等值线', '等高线'],
  },

  // ── catalog-data (5) ─────────────────────────────────────────────────────
  catalog_resolve: {
    packId: 'catalog-data',
    family: 'catalog-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: CATALOG_META_KIND,
    metaSchemaVersion: CATALOG_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Search registered catalog resources or resolve an exact versioned resource ref.',
    keywords: ['catalog', 'resolve', 'search', 'ref', 'resource', '目录', '检索', '解析', '资源'],
  },
  catalog_register: {
    packId: 'catalog-data',
    family: 'catalog-write',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: CATALOG_META_KIND,
    metaSchemaVersion: CATALOG_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Register a workspace GeoJSON file or online Tianditu query as an immutable versioned resource.',
    keywords: ['catalog', 'register', 'tianditu', 'geocode', 'version', '注册', '目录', '资源', '天地图'],
  },
  catalog_merge: {
    packId: 'catalog-data',
    family: 'catalog-write',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: CATALOG_META_KIND,
    metaSchemaVersion: CATALOG_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Merge multiple versioned catalog resources or artifacts into one deduplicated immutable resource.',
    keywords: ['catalog', 'merge', 'combine', 'stitch', 'deduplicate', 'poi', '合并', '拼接', '去重', '目录'],
  },
  map_save: {
    packId: 'catalog-data',
    family: 'map-save',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_SAVE_META_KIND,
    metaSchemaVersion: MAP_SAVE_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Verify and persist session catalog and artifact durability before checkpointing.',
    keywords: ['save', 'persist', 'checkpoint', 'durability', '保存', '持久化'],
  },
  data_import: {
    packId: 'catalog-data',
    family: 'catalog-data',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: CATALOG_META_KIND,
    metaSchemaVersion: CATALOG_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Import GeoJSON, CSV, KML, Shapefile, AI-Map points or MapX datasets into the versioned catalog.',
    keywords: ['import', 'csv', 'kml', 'shapefile', 'crs', 'ai-map', 'mapx', '导入', '数据'],
  },

  // ── decision-frame (1) ───────────────────────────────────────────────────
  decision_update: {
    packId: 'decision-frame',
    family: 'decision-write',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_META_KIND,
    metaSchemaVersion: DECISION_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Update the structured spatial decision plan (methods, steps, gaps, evidence refs).',
    keywords: ['decision', 'plan', 'methods', 'gaps', 'evidence', '决策', '方案', '证据'],
  },

  // ── accessibility-runs (3) ───────────────────────────────────────────────
  run_get: {
    packId: 'accessibility-runs',
    family: 'run-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: RUN_META_KIND,
    metaSchemaVersion: RUN_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Read accessibility status, baseline metrics, candidate coverage changes, rankings and artifact refs.',
    keywords: ['run', 'status', 'accessibility', 'coverage', 'ranking', '查询', '可达性', '任务', '新增覆盖', '方案排名'],
  },
  run_submit: {
    packId: 'accessibility-runs',
    family: 'run-submit',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: RUN_META_KIND,
    metaSchemaVersion: RUN_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Compare candidate facilities or measure population coverage on a versioned road network.',
    keywords: ['accessibility', 'isochrone', 'road', 'network', 'coverage', '可达性', '等时圈', '路网', '服务盲区', '新增覆盖', '增设站点'],
  },
  run_cancel: {
    packId: 'accessibility-runs',
    family: 'run-cancel',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: RUN_META_KIND,
    metaSchemaVersion: RUN_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Request cancellation of an in-flight accessibility evaluation run.',
    keywords: ['cancel', 'run', 'abort', '取消', '中止'],
  },

  // ── spatial-statistics (6) ───────────────────────────────────────────────
  stats_zonal: {
    packId: 'spatial-statistics',
    family: 'stat-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: STAT_META_KIND,
    metaSchemaVersion: STAT_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Compute zonal summary statistics (count, sum, mean, min, max, std) by zone polygons.',
    keywords: ['zonal', 'stats', 'summary', 'zone', '分区统计', '统计', '汇总'],
  },
  stats_autocorrelation: {
    packId: 'spatial-statistics',
    family: 'stat-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: STAT_META_KIND,
    metaSchemaVersion: STAT_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: "Compute global Moran's I spatial autocorrelation with seeded permutation significance.",
    keywords: ['autocorrelation', 'moran', 'stats', 'permutation', '自相关', '莫兰指数', '统计'],
  },
  stats_hotspot: {
    packId: 'spatial-statistics',
    family: 'stat-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: STAT_META_KIND,
    metaSchemaVersion: STAT_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Detect statistically significant Getis-Ord Gi* hot spots and cold spots with FDR correction.',
    keywords: ['hotspot', 'coldspot', 'gi*', 'getis-ord', 'stats', '热点', '冷点', '热点分析', '统计'],
  },
  pattern_change: {
    packId: 'spatial-statistics',
    family: 'stat-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: STAT_META_KIND,
    metaSchemaVersion: STAT_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Analyze spatiotemporal change rates and directional trends across time-binned spatial units.',
    keywords: ['pattern', 'change', 'temporal', 'trend', '时空变化', '趋势', '统计'],
  },
  pattern_cluster: {
    packId: 'spatial-statistics',
    family: 'stat-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: STAT_META_KIND,
    metaSchemaVersion: STAT_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Identify spatial point/event clusters (DBSCAN/HDBSCAN-style) over registered features.',
    keywords: ['cluster', 'dbscan', 'pattern', 'spatial', '聚类', '空间聚类', '统计'],
  },
  pattern_flow: {
    packId: 'spatial-statistics',
    family: 'stat-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: STAT_META_KIND,
    metaSchemaVersion: STAT_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Summarize origin-destination spatial flows, hubs, and corridor concentration.',
    keywords: ['flow', 'od', 'origin', 'destination', 'corridor', '流向', '迁徙', 'OD分析', '统计'],
  },

  // ── decision-models (8) ──────────────────────────────────────────────────
  attribution_association: {
    packId: 'decision-models',
    family: 'decision-model',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_MODEL_META_KIND,
    metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Measure non-causal bivariate/spatial association metrics between outcome and covariates.',
    keywords: ['attribution', 'association', 'correlation', '归因', '关联', '相关性'],
  },
  attribution_explain: {
    packId: 'decision-models',
    family: 'decision-model',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_MODEL_META_KIND,
    metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Decompose multivariable model feature contributions without making causal claims.',
    keywords: ['attribution', 'explain', 'importance', 'model', '归因', '解释', '特征贡献'],
  },
  attribution_effect: {
    packId: 'decision-models',
    family: 'decision-model',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_MODEL_META_KIND,
    metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Estimate treatment effects strictly under a declared causal identification design.',
    keywords: ['attribution', 'effect', 'causal', 'did', 'identification', '归因', '因果效应', '识别设计'],
  },
  forecast_validate: {
    packId: 'decision-models',
    family: 'decision-model',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_MODEL_META_KIND,
    metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Evaluate rolling-origin backtesting error against a naive baseline before fitting forecasts.',
    keywords: ['forecast', 'validate', 'backtest', 'baseline', '预测', '验证', '回测'],
  },
  forecast_fit: {
    packId: 'decision-models',
    family: 'decision-model',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_MODEL_META_KIND,
    metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Fit a versioned spatial-temporal forecast model with baseline comparison and drift checks.',
    keywords: ['forecast', 'fit', 'train', 'model', '预测', '拟合', '建模'],
  },
  forecast_predict: {
    packId: 'decision-models',
    family: 'decision-model',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_MODEL_META_KIND,
    metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Generate bounded horizon predictions with uncertainty intervals and out-of-domain flags.',
    keywords: ['forecast', 'predict', 'interval', 'horizon', '预测', '推理', '置信区间'],
  },
  scenario_compare: {
    packId: 'decision-models',
    family: 'decision-model',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_MODEL_META_KIND,
    metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Compare competing spatial policy/intervention scenarios under explicit value weights.',
    keywords: ['scenario', 'compare', 'weights', 'tradeoff', '情景', '方案对比', '权重'],
  },
  location_allocate: {
    packId: 'decision-models',
    family: 'decision-model',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: DECISION_MODEL_META_KIND,
    metaSchemaVersion: DECISION_MODEL_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Select facility sites under budget, capacity, and coverage constraints with explicit weights.',
    keywords: ['allocate', 'location', 'facility', 'site', '选址', '设施选址', '配置'],
  },

  // ── spatial-viz (7) ──────────────────────────────────────────────────────
  viz_recommend: {
    packId: 'spatial-viz',
    family: 'viz-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: null,
    metaSchemaVersion: null,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Recommend cartographic and analysis methods from loaded layer schema and data profile.',
    keywords: ['viz', 'recommend', 'chart', 'cartography', '可视化', '推荐', '制图'],
  },
  viz_create_style: {
    packId: 'spatial-viz',
    family: 'viz-style',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: VIZ_META_KIND,
    metaSchemaVersion: VIZ_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Compute quantile, equal-interval, or manual classification style artifacts from a resource.',
    keywords: ['viz', 'style', 'classification', 'breaks', '可视化', '样式', '分级', '断点'],
  },
  viz_density: {
    packId: 'spatial-viz',
    family: 'viz-style',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: VIZ_META_KIND,
    metaSchemaVersion: VIZ_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Compute weighted kernel density surface over a point layer and publish an artifact.',
    keywords: ['density', 'heatmap', 'kernel', 'viz', '核密度', '热力图', '密度', '可视化'],
  },
  viz_export_kml: {
    packId: 'spatial-viz',
    family: 'viz-style',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: VIZ_META_KIND,
    metaSchemaVersion: VIZ_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Export a styled spatial resource or layer as a KML visualization artifact.',
    keywords: ['kml', 'export', 'viz', '导出', '可视化'],
  },
  viz_classify: {
    packId: 'spatial-viz',
    family: 'viz-style',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Classify a loaded map layer by a numeric field and apply the derived legend/style.',
    keywords: ['classify', 'choropleth', 'legend', 'viz', '分类', '分级设色', '图例', '可视化'],
  },
  viz_compare: {
    packId: 'spatial-viz',
    family: 'viz-style',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Apply one unified classification domain across two loaded layers for direct comparison.',
    keywords: ['compare', 'classify', 'unified', 'viz', '对比', '统一色带', '可视化'],
  },
  viz_aggregate: {
    packId: 'spatial-viz',
    family: 'viz-style',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Bin a registered resource into a deterministic lon/lat grid layer for display.',
    keywords: ['aggregate', 'grid', 'bin', 'viz', '格网聚合', '聚合', '可视化'],
  },

  // ── spatial-terrain (4) ──────────────────────────────────────────────────
  geo_line_of_sight: {
    packId: 'spatial-terrain',
    family: 'terrain-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: TERRAIN_META_KIND,
    metaSchemaVersion: TERRAIN_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Evaluate 3D terrain and obstacle line-of-sight visibility between observer and target.',
    keywords: ['line_of_sight', 'los', 'terrain', 'visibility', '通视', '通视分析', '地形'],
  },
  terrain_viewshed: {
    packId: 'spatial-terrain',
    family: 'terrain-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: TERRAIN_META_KIND,
    metaSchemaVersion: TERRAIN_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Compute visible terrain coverage (viewshed) from an observer point and height.',
    keywords: ['viewshed', 'terrain', 'dem', 'visibility', '视域', '视域分析', '地形'],
  },
  terrain_slope: {
    packId: 'spatial-terrain',
    family: 'terrain-analysis',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: TERRAIN_META_KIND,
    metaSchemaVersion: TERRAIN_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Compute slope degrees/percent and aspect summary over a DEM terrain surface.',
    keywords: ['slope', 'aspect', 'terrain', 'dem', '坡度', '坡向', '地形'],
  },
  terrain_add_layer: {
    packId: 'spatial-terrain',
    family: 'terrain-display',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'map-mutation',
    summary: 'Decimate and display a registered elevation surface as a bounded map preview layer.',
    keywords: ['terrain', 'layer', 'dem', 'elevation', '地形', '高程', '图层'],
  },

  // ── spatial-stream (5) ───────────────────────────────────────────────────
  stream_open: {
    packId: 'spatial-stream',
    family: 'stream-workbench',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Open a bounded real-time spatiotemporal stream layer on the map.',
    keywords: ['stream', 'open', 'realtime', 'live', '实时流', '打开流'],
  },
  stream_advance: {
    packId: 'spatial-stream',
    family: 'stream-workbench',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Advance an open real-time stream layer by a bounded step count.',
    keywords: ['stream', 'advance', 'step', 'realtime', '实时流', '步进'],
  },
  stream_pause: {
    packId: 'spatial-stream',
    family: 'stream-workbench',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Pause updates on an active real-time stream layer.',
    keywords: ['stream', 'pause', 'realtime', '实时流', '暂停'],
  },
  stream_resume: {
    packId: 'spatial-stream',
    family: 'stream-workbench',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Resume updates on a paused real-time stream layer.',
    keywords: ['stream', 'resume', 'realtime', '实时流', '恢复'],
  },
  stream_materialize: {
    packId: 'spatial-stream',
    family: 'stream-materialize',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: MAP_META_KIND,
    metaSchemaVersion: MAP_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'unsupported',
    summary: 'Materialize the current bounded window of a real-time stream into a durable artifact.',
    keywords: ['stream', 'materialize', 'snapshot', 'realtime', '实时流', '固化', '落盘'],
  },

  // ── spatial-scale (3) ────────────────────────────────────────────────────
  scale_read: {
    packId: 'spatial-scale',
    family: 'scale-read',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: SCALE_META_KIND,
    metaSchemaVersion: SCALE_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Read bounded metadata, tile headers, or feature chunks from a distributed-scale channel.',
    keywords: ['scale', 'tile', 'chunk', 'read', '切片', '分块', '大规模读取'],
  },
  scale_scan: {
    packId: 'spatial-scale',
    family: 'scale-scan',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: SCALE_META_KIND,
    metaSchemaVersion: SCALE_META_SCHEMA_VERSION,
    concurrency: 'safe',
    pipeline: 'read',
    summary: 'Scan and filter bounded spatial/attribute predicates over a distributed-scale channel.',
    keywords: ['scale', 'scan', 'tile', 'filter', '切片', '分块', '扫描'],
  },
  scale_ingest: {
    packId: 'spatial-scale',
    family: 'scale-ingest',
    owner: OWNER,
    provider: PROVIDER,
    metaKind: SCALE_META_KIND,
    metaSchemaVersion: SCALE_META_SCHEMA_VERSION,
    concurrency: 'exclusive',
    pipeline: 'publish',
    summary: 'Ingest a large dataset into a chunked/tiled distributed-scale storage channel.',
    keywords: ['scale', 'ingest', 'tile', 'chunk', '切片', '分块', '入库'],
  },
}

const PACK_SEEDS: readonly PackSeed[] = [
  {
    id: 'map-core',
    title: 'Core Map & Export',
    description: 'Core map state, geocoding, layers, drawing, viewport camera, 2D/3D mode, observation, interaction, styling, and export.',
    defaultExposure: 'core',
    keywords: ['map', 'layer', 'view', 'draw', 'style', 'export', '地图', '图层', '视角', '导出'],
    tools: [
      'map_get_state',
      'map_locate',
      'map_add_layer',
      'map_remove_layer',
      'map_draw',
      'map_set_view',
      'map_fit_view',
      'map_set_mode',
      'map_observe',
      'map_use',
      'layer_set_style',
      'data_export',
    ],
  },
  {
    id: 'map-basemap-imagery',
    title: 'Basemaps & Historical Imagery',
    description: 'Basemap catalog inspection, basemap/label switching, and recent vs. historical Esri Wayback imagery blending.',
    defaultExposure: 'deferred',
    keywords: ['basemap', 'imagery', 'wayback', 'labels', '底图', '影像', '历史影像'],
    guidance:
      'Use map_list_basemaps (with source_id: "esri-wayback" for historical releases; publication dates are not imagery acquisition dates) before calling map_set_basemap or map_set_imagery. '
      + 'When enabling early Wayback imagery without explicit recent settings, visible recent imagery at 100% opacity blends automatically to 50%. '
      + 'User layer-panel basemap/label notices ([map-user-change ...]) are already applied; do not repeat them.',
    tools: ['map_list_basemaps', 'map_set_basemap', 'map_set_imagery'],
  },
  {
    id: 'map-visual-review',
    title: 'Visual Review & AOI Markup',
    description: 'Two-release imagery comparison, visual change/markup proposals, annotation settlement, and building footprint AOI refinement.',
    defaultExposure: 'deferred',
    keywords: ['compare', 'markup', 'annotation', 'aoi', 'footprints', '对比', '标注', '批注', '选区'],
    guidance:
      'For marking visible features, cite the latest map_observe id in map_markup and use its WGS84 candidate geometry to draw or refine the AOI (map_refine_aoi returns closed building footprints without merging or claiming a boundary). '
      + 'For two-release comparisons, collect both map_observe images at an unchanged view and overlay composition, call map_compare_views, and inspect both returned images before map_mark_changes; cite comparison_id, report limitations, and never treat publication dates as acquisition or change dates. '
      + 'Candidates remain visual suggestions (confidence labels are self-assessments, never probabilities); apply, dismiss, edit, reorder, or undo via map_edit_annotation.',
    tools: ['map_compare_views', 'map_mark_changes', 'map_markup', 'map_edit_annotation', 'map_refine_aoi'],
  },
  {
    id: 'map-layer-collab',
    title: 'Layer Batch State & Collaboration',
    description: 'Batch layer visibility/opacity/group updates, conditional collaboration patches, and compensating undo.',
    defaultExposure: 'deferred',
    keywords: ['layer', 'patch', 'undo', 'collab', '图层', '补丁', '撤销', '协同'],
    guidance:
      'Use layer_set_state for batched visibility, opacity, and display-group changes in one revision (preserving layer data and styles). '
      + 'Use map_apply_patch for conditional multi-op patches with expected_revision and operation_id, and map_undo for compensating undo as a new revision (undo never rolls back published catalog resources, files, or LBS jobs). Re-read map_get_state on conflicts.',
    tools: ['layer_set_state', 'map_apply_patch', 'map_undo'],
  },
  {
    id: 'geo-analysis',
    title: 'Geodesic Spatial Analysis',
    description: 'Geodesic buffering, area, perimeter, overlay (intersect/union/difference), distance, nearest neighbor, and contours.',
    defaultExposure: 'deferred',
    keywords: ['geo', 'buffer', 'area', 'intersect', 'distance', 'contour', '缓冲区', '面积', '相交', '距离', '等值线'],
    guidance:
      'All coordinates converge to WGS84 lon/lat; pass crs whenever a workspace file uses a projected CRS (such as CGCS2000 zones). '
      + 'For reproducible analysis on registered resources, pass exact versioned refs ({ resource, feature }); geo_buffer with ref publishes a map-loadable artifact (load result geometry immediately with map_add_layer when showing it to the user). '
      + 'All geo_* read/overlay tools are concurrency-safe and parallelizable in spatial_pipeline; geo_buffer is concurrency-safe for workspace path calls and exclusive when publishing via ref.',
    tools: [
      'geo_buffer',
      'geo_area',
      'geo_intersect',
      'geo_distance',
      'geo_union',
      'geo_difference',
      'geo_perimeter',
      'geo_point_line_distance',
      'geo_nearest',
      'geo_contour',
    ],
  },
  {
    id: 'catalog-data',
    title: 'Catalog, Import & Save',
    description: 'Versioned spatial catalog registration, merging, semantic/ref resolution, multi-format import, and session save checkpoints.',
    defaultExposure: 'deferred',
    keywords: ['catalog', 'register', 'merge', 'resolve', 'import', 'save', '目录', '注册', '合并', '导入', '保存'],
    guidance:
      'Register workspace GeoJSON or online Tianditu queries with catalog_register and import CSV/KML/Shapefile with data_import (passing crs for projected inputs). '
      + 'Online POI search (catalog_register with online: { kind: "search", ... } omitting offset) automatically paginates and subdivides dense areas into one complete immutable resource — load it as a single unified layer (never split into per-page layers such as "第 N 页"); use catalog_merge to combine multiple queries, regions, or recovered partial tiles into one resource before displaying or analyzing. '
      + 'Re-registering or re-importing the same name publishes the next immutable res-…@vN version without mutating prior versions. '
      + 'Discover or resolve exact refs with catalog_resolve, and verify/persist durability before checkpointing with map_save.',
    tools: ['catalog_resolve', 'catalog_register', 'catalog_merge', 'map_save', 'data_import'],
  },
  {
    id: 'decision-frame',
    title: 'Decision Frame Planning',
    description: 'Structured spatial decision plan updates tracking interpretation, methods, steps, gaps, and evidence.',
    defaultExposure: 'deferred',
    keywords: ['decision', 'plan', 'methods', 'gaps', '决策', '方案', '规划'],
    guidance:
      'Update the structured decision plan against goal_revision and expected_plan_revision from the spatial snapshot. '
      + 'Each update replaces methods, steps, and gaps wholesale (resend entries that still apply), cites [ev-N] seqs honestly, and never promotes association evidence to a causal claim.',
    tools: ['decision_update'],
  },
  {
    id: 'accessibility-runs',
    title: 'Accessibility Network Runs',
    description: 'Road-network accessibility coverage and service-gap evaluations (submit, poll, cancel).',
    defaultExposure: 'deferred',
    keywords: ['accessibility', 'run', 'road', 'network', 'coverage', '可达性', '路网', '等时圈'],
    guidance:
      'For population-weighted accessibility coverage and service gaps, submit versioned road-network runs with run_submit (pricing impedance over the configured road-network provider with goal_revision, exact population_ref and facility_refs, travel_mode, max_minutes, time_slices, nested study_area/retrieval_extent/support_extent, and observation window). '
      + 'Use run_get for baseline coverage and candidate comparisons. Report missing evidence before recommending a site. Use run_cancel to request cancellation.',
    tools: ['run_get', 'run_submit', 'run_cancel'],
  },
  {
    id: 'spatial-statistics',
    title: 'Spatial Statistics & Patterns',
    description: 'Zonal summary, Moran spatial autocorrelation, Gi* hotspot detection, and spatiotemporal change/cluster/flow patterns.',
    defaultExposure: 'deferred',
    keywords: ['stats', 'hotspot', 'autocorrelation', 'cluster', 'flow', '统计', '热点', '自相关', '聚类', '流向'],
    guidance:
      'Run stats_zonal, stats_autocorrelation, stats_hotspot, pattern_change, pattern_cluster, and pattern_flow on registered catalog resources (res-…@vN). '
      + 'Significance is evaluated with seeded permutation tests and honest not_applicable / limitation reporting; correlation and cluster labels never become causal claims.',
    tools: [
      'stats_zonal',
      'stats_autocorrelation',
      'stats_hotspot',
      'pattern_change',
      'pattern_cluster',
      'pattern_flow',
    ],
  },
  {
    id: 'decision-models',
    title: 'Attribution, Forecast & Allocation',
    description: 'Association, explanation, causal effect estimation, baseline-checked forecasting, scenario comparison, and location allocation.',
    defaultExposure: 'deferred',
    keywords: ['attribution', 'forecast', 'scenario', 'allocate', '归因', '预测', '情景', '选址'],
    guidance:
      'Keep association, model explanation, causal effect, forecasting, scenario comparison, and optimization strictly separate. '
      + 'attribution_effect only claims causal under a declared identification design with passing diagnostics. '
      + 'Forecasts (forecast_validate, forecast_fit, forecast_predict) always compare against a simple baseline with intervals, drift, and out-of-domain flags. '
      + 'Scenario weights in scenario_compare and location_allocate are explicit value inputs (absent weights select a flagged default scenario, never an objective optimum).',
    tools: [
      'attribution_association',
      'attribution_explain',
      'attribution_effect',
      'forecast_validate',
      'forecast_fit',
      'forecast_predict',
      'scenario_compare',
      'location_allocate',
    ],
  },
  {
    id: 'spatial-viz',
    title: 'Cartographic Visualization',
    description: 'Method recommendation, reproducible style artifacts, kernel density, KML export, classification, dual-layer comparison, and grid aggregation.',
    defaultExposure: 'deferred',
    keywords: ['viz', 'classify', 'density', 'kml', 'aggregate', '可视化', '分类', '热力图', '格网'],
    guidance:
      'Call viz_recommend first to select cartographic/analysis methods from actual loaded layer data (heatmaps are descriptive, not hotspot significance). '
      + 'Publish style artifacts with viz_create_style, kernel density surfaces with viz_density, and KML exports with viz_export_kml; restyle or grid-aggregate map layers with viz_classify, viz_compare, and viz_aggregate (rate/density requires denominator_field; manual breaks require breaks_source_ref).',
    tools: [
      'viz_recommend',
      'viz_create_style',
      'viz_density',
      'viz_export_kml',
      'viz_classify',
      'viz_compare',
      'viz_aggregate',
    ],
  },
  {
    id: 'spatial-terrain',
    title: 'Terrain & Visibility',
    description: 'Line-of-sight, viewshed, slope/aspect analysis, and decimated terrain preview layers.',
    defaultExposure: 'deferred',
    keywords: ['terrain', 'viewshed', 'slope', 'los', 'dem', '地形', '视域', '通视', '坡度'],
    guidance:
      'Terrain tools require explicit vertical datum and epoch metadata (no implicit datum defaults). '
      + 'Compute line-of-sight (geo_line_of_sight), viewsheds (terrain_viewshed), and slope (terrain_slope) over registered elevation surfaces, and display bounded terrain previews with terrain_add_layer.',
    tools: ['geo_line_of_sight', 'terrain_viewshed', 'terrain_slope', 'terrain_add_layer'],
  },
  {
    id: 'spatial-stream',
    title: 'Real-Time Stream Workbench',
    description: 'Open, advance, pause, resume, and materialize bounded real-time spatiotemporal stream layers.',
    defaultExposure: 'deferred',
    keywords: ['stream', 'realtime', 'advance', 'materialize', '实时流', '流式图层'],
    guidance:
      'Manage bounded real-time stream layers via stream_open, stream_advance, stream_pause, stream_resume, and stream_materialize. '
      + 'Stream tools run natively outside spatial_pipeline and enforce bounded window and step limits.',
    tools: ['stream_open', 'stream_advance', 'stream_pause', 'stream_resume', 'stream_materialize'],
  },
  {
    id: 'spatial-scale',
    title: 'Distributed-Scale Data Channels',
    description: 'Ingest, read, and scan large tiled or chunked spatial datasets.',
    defaultExposure: 'deferred',
    keywords: ['scale', 'tile', 'chunk', 'ingest', 'scan', '切片', '分块', '大规模'],
    guidance:
      'Use scale_ingest to partition large spatial datasets into chunked/tiled channels, scale_read to inspect headers/chunks, and scale_scan for bounded spatial or attribute scans.',
    tools: ['scale_read', 'scale_scan', 'scale_ingest'],
  },
]

/** Wrap a tool definition with presentation cards and policy-aligned `isConcurrencySafe`. */
function decoratePackToolDefinition(
  baseDefinition: ToolDefinition,
  concurrency: ToolConcurrencyPolicy,
  ensurePresentation: boolean,
): ToolDefinition {
  const presented = ensurePresentation ? withPresentation(baseDefinition) : baseDefinition
  return {
    ...presented,
    isConcurrencySafe: (args: unknown) => evaluateConcurrencyPolicy(concurrency, args),
  }
}

/** Evaluate a concurrency policy, failing closed (`false`) if a predicate throws. */
function evaluateConcurrencyPolicy(policy: ToolConcurrencyPolicy, args: unknown): boolean {
  if (policy === 'safe') return true
  if (policy === 'exclusive') return false
  try {
    return policy(args) === true
  } catch (_error) {
    return false
  }
}

/**
 * Determine whether invoking a spatial tool with `args` is safe to overlap
 * with sibling calls in a batch or pipeline wave.
 * @param name - spatial tool name.
 * @param args - parsed or candidate tool arguments.
 * @returns `true` only when the tool's single-source policy admits concurrent overlap.
 */
export function isSpatialToolConcurrencySafe(name: string, args: unknown = {}): boolean {
  if (!Object.hasOwn(SPATIAL_TOOL_METADATA, name)) return false
  const meta = SPATIAL_TOOL_METADATA[name as SpatialToolName]
  return evaluateConcurrencyPolicy(meta.concurrency, args)
}

/**
 * Build the 14 single-source spatial {@link ToolPack}s, optionally substituting
 * MCP-backed or custom `ToolDefinition`s keyed by tool name while preserving
 * single-source exposure, concurrency, pipeline, summary, keywords, and guidance.
 * @param definitionsByName - optional map of replacement tool definitions (for example MCP-backed wrappers).
 * @returns frozen array of the 14 normalized spatial ToolPacks.
 */
export function createSpatialToolPacks(
  definitionsByName?: Readonly<Record<string, ToolDefinition>>,
): readonly ToolPack[] {
  return Object.freeze(PACK_SEEDS.map((seed) => defineToolPack({
    id: seed.id,
    title: seed.title,
    description: seed.description,
    defaultExposure: seed.defaultExposure,
    keywords: seed.keywords,
    ...(seed.guidance !== undefined ? { guidance: seed.guidance } : {}),
    tools: seed.tools.map((toolName) => {
      const meta = SPATIAL_TOOL_METADATA[toolName]
      const override = definitionsByName !== undefined && Object.hasOwn(definitionsByName, toolName)
        ? definitionsByName[toolName]
        : undefined
      const rawDefinition = override ?? DIRECT_SPATIAL_HANDLERS[toolName]
      const definition = decoratePackToolDefinition(rawDefinition, meta.concurrency, override === undefined)
      return {
        definition,
        exposure: seed.defaultExposure,
        concurrency: meta.concurrency,
        pipeline: meta.pipeline,
        summary: meta.summary,
        keywords: meta.keywords,
      }
    }),
  })))
}

/** The 14 canonical spatial {@link ToolPack}s backed by direct handlers with presentation attached. */
export const SPATIAL_TOOL_PACKS: readonly ToolPack[] = createSpatialToolPacks()
