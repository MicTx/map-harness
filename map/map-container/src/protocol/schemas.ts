/**
 * Zod schemas and durable `map-change` meta decoding for the `mapContainer` protocol.
 *
 * @module @map-harness/map-container/protocol/schemas
 */
import { z } from 'zod'
import { isSupportedDisplayWkid, validateGeoJsonValue } from '@map-harness/spatial-catalog'
import {
  parseBasemapSelection,
  parseBasemapSource,
  validateFeatureOverrides,
  validateGroupName,
  validateImagerySpec,
  validateSymbolStyle,
  type BasemapSelection,
  type BasemapSource,
  type FeatureOverrides,
  type ImagerySpec,
  type SymbolStyle,
} from '@map-harness/map-layers'
import { decodeCheckpoint, type StreamCheckpoint } from '@map-harness/spatial-realtime'
import { validateStyleSpec } from '@map-harness/spatial-viz'
import { MAX_ACTIVE_VISUAL_PROPOSALS, visualProposalRecordSchema } from '../visual-proposal-protocol.ts'
import { mapInteractionStateSchema } from '../interaction-protocol.ts'
import { mapObservationRecordSchema } from '../observation-protocol.ts'
import { mapComparisonRecordSchema, visualChangeRecordSchema } from '../comparison-protocol.ts'
import { isWaybackComparison, type WaybackComparison } from '../wayback-comparison.ts'
import { waybackReleaseOf } from '../wayback.ts'
import type { GeoJsonFeatureCollection, MapLayerStream } from '../registry.ts'
import {
  DECODABLE_META_VERSIONS,
  DISPLAY_GEOMETRY_SET,
  MAP_META_KIND,
  MAP_META_SCHEMA_VERSION,
  MAP_MUTATION_TOOL_NAMES,
  SPATIAL_PIPELINE_TOOL_NAME,
  SPATIAL_PIPELINE_BATCH_META_KIND,
  SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
  MAP_PENDING_TOOL_NAMES,
  MAP_PROJECTION_STATE_VERSION,
  MAX_AOI_RING_POINTS,
  MAX_CHANGE_META_BYTES,
  MAX_FEATURE_OVERRIDE_ENTRIES,
  MAX_LAYER_STATE_ENTRIES,
  MAX_MAP_DIAGNOSTICS,
  MAX_MAP_LAYERS,
  MAX_MAP_OBSERVATION_HISTORY,
  MAX_MAP_OPERATION_RECORDS,
  MAX_PATCH_CHANGES,
  MAX_PENDING_MAP_CALLS,
  MAX_PROJECTION_STATE_BYTES,
  MAX_SYMBOL_STYLE_ENTRIES,
  MAX_VISUAL_CHANGE_CANDIDATES,
  MAX_VISUAL_COMPARISONS,
  utf8ByteLength,
} from './constants.ts'
import type {
  DecodedMapChangeMeta,
  DecodedMapChangeRecord,
  ImageryDisplayState,
  MapAoi,
  MapChange,
  MapProjectedLayer,
  MapProjectionState,
} from './types.ts'
import { annotationLayerIssue } from './validation.ts'

const viewRecordSchema = z.object({
  center: z.tuple([z.number(), z.number()]),
  zoom: z.number(),
  wkid: z.number().int(),
  scale: z.number().finite().positive().exactOptional(),
  rotation: z.number().finite().exactOptional(),
}).strict().check((view) => {
  const [lon, lat] = view.value.center
  if (!Number.isFinite(lon) || lon < -180 || lon > 180 || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    view.issues.push({ code: 'custom', message: 'view center must be finite WGS84 lon/lat', input: view.value, path: ['center'] })
  }
  if (!Number.isFinite(view.value.zoom) || view.value.zoom < 0 || view.value.zoom > 24) {
    view.issues.push({ code: 'custom', message: 'view zoom must be finite in [0, 24]', input: view.value, path: ['zoom'] })
  }
  if (!isSupportedDisplayWkid(view.value.wkid)) {
    view.issues.push({ code: 'custom', message: `unsupported display WKID ${view.value.wkid}`, input: view.value, path: ['wkid'] })
  }
})

const styleSpecSchema = z.object({
  methodVersion: z.literal('spatial-viz@1'),
  field: z.string().min(1),
  unit: z.string().min(1),
  measure: z.enum(['total', 'rate', 'density']),
  seriesIdentity: z.enum(['observed', 'forecast', 'scenario']),
  denominatorField: z.string().min(1).exactOptional(),
  encoding: z.enum(['fill', 'size']),
  classification: z.enum(['quantile', 'equal-interval', 'manual']),
  breaks: z.array(z.number()).min(1).max(11),
  domain: z.object({ min: z.number(), max: z.number() }).strict(),
  palette: z.array(z.string()),
  missingColor: z.string(),
  overflowColor: z.string(),
  missingLabel: z.string().min(1),
  timeBinding: z.object({
    timeField: z.string().min(1),
    timezone: z.string().min(1),
    granularity: z.enum(['hour', 'day', 'week', 'month']),
    window: z.object({ from: z.string(), to: z.string() }).strict(),
  }).strict().exactOptional(),
  breaksSourceRef: z.string().min(1).exactOptional(),
  unifiedDomain: z.boolean().exactOptional(),
  styleVersion: z.string().min(1),
}).strict().check((style) => {
  for (const issue of validateStyleSpec(style.value)) {
    style.issues.push({
      code: 'custom',
      message: `style ${issue.field} rejected: ${issue.code}`,
      input: style.value,
      path: ['style', issue.field],
    })
  }
})

const styleChangeEntrySchema = z.object({
  layerId: z.string().min(1),
  style: styleSpecSchema.nullable(),
}).strict()

const symbolStyleSchema = z.custom<SymbolStyle>(
  value => validateSymbolStyle(value).length === 0,
  { message: 'symbol payload rejected by the map-layers contract validator' },
)

const featureOverridesSchema = z.custom<FeatureOverrides>(
  value => validateFeatureOverrides(value).length === 0,
  { message: 'overrides payload rejected by the map-layers contract validator' },
)

const imagerySpecSchema = z.custom<ImagerySpec>(
  value => validateImagerySpec(value).length === 0,
  { message: 'imagery payload rejected by the map-layers contract validator' },
)

const featureOverrideEntrySchema = z.object({
  featureIds: z.array(z.string().min(1)).min(1),
  patch: z.record(z.string(), z.unknown()),
}).strict()

const layerStateChangeSchema = z.object({
  op: z.literal('set-layer-state'),
  states: z.array(z.object({
    layerId: z.string().min(1),
    visible: z.boolean().exactOptional(),
    opacity: z.number().min(0).max(1).exactOptional(),
    group: z.string().min(1).max(64).nullable().exactOptional(),
  }).strict().check((entry) => {
    if (entry.value.visible === undefined && entry.value.opacity === undefined && entry.value.group === undefined) {
      entry.issues.push({ code: 'custom', message: 'each set-layer-state entry needs at least one field', input: entry.value, path: [] })
    }
    if (entry.value.group !== undefined && entry.value.group !== null && validateGroupName(entry.value.group) !== null) {
      entry.issues.push({ code: 'custom', message: 'group names must be 1..64 display characters', input: entry.value, path: ['group'] })
    }
  })).min(1).max(MAX_LAYER_STATE_ENTRIES).check((states) => {
    const seen = new Set<string>()
    for (const entry of states.value) {
      if (seen.has(entry.layerId)) {
        states.issues.push({ code: 'custom', message: `duplicate set-layer-state entry for layer ${entry.layerId}`, input: states.value, path: [] })
        break
      }
      seen.add(entry.layerId)
    }
  }),
}).strict()

const symbolStyleChangeSchema = z.object({
  op: z.literal('set-symbol-style'),
  entries: z.array(z.object({
    layerId: z.string().min(1),
    symbol: symbolStyleSchema.nullable(),
  }).strict()).min(1).max(MAX_SYMBOL_STYLE_ENTRIES),
}).strict()

const featureOverridesChangeSchema = z.object({
  op: z.literal('set-feature-overrides'),
  entries: z.array(z.object({
    layerId: z.string().min(1),
    overrides: z.array(featureOverrideEntrySchema).min(1).nullable(),
  }).strict()).min(1).max(MAX_FEATURE_OVERRIDE_ENTRIES),
}).strict()

const mapAoiSchema: z.ZodType<MapAoi> = z.object({
  name: z.string().min(1).max(200).exactOptional(),
  ring: z.array(z.tuple([z.number(), z.number()])).min(3).max(MAX_AOI_RING_POINTS),
}).strict().check((aoi) => {
  for (const [index, [lon, lat]] of aoi.value.ring.entries()) {
    if (!Number.isFinite(lon) || lon < -180 || lon > 180 || !Number.isFinite(lat) || lat < -90 || lat > 90) {
      aoi.issues.push({
        code: 'custom',
        message: `aoi ring point ${index} is not finite WGS84 lon/lat`,
        input: aoi.value,
        path: ['ring', index],
      })
      break
    }
  }
})

const basemapSelectionSchema = z.custom<BasemapSelection>(
  value => parseBasemapSelection(value).ok,
  { message: 'basemap selection rejected by the map-layers selection validator' },
)

const imageryDisplaySchema: z.ZodType<ImageryDisplayState> = z.object({
  labelsVisible: z.boolean(),
  recentVisible: z.boolean(),
  recentOpacity: z.number().min(0).max(1),
  earlyVisible: z.boolean(),
  earlySource: z.custom<BasemapSource>(value => {
    const parsed = parseBasemapSource(value)
    return parsed.ok && waybackReleaseOf(parsed.value) !== null
  }, { message: 'invalid fixed Wayback imagery source' }).nullable(),
}).strict().check((display) => {
  if (display.value.earlyVisible && display.value.earlySource === null) {
    display.issues.push({
      code: 'custom',
      message: 'visible early imagery requires a fixed Wayback release source',
      input: display.value,
      path: ['earlySource'],
    })
  }
})

const setBasemapChangeSchema = z.object({
  op: z.literal('set-basemap'),
  selection: basemapSelectionSchema.nullable(),
}).strict()

const setImageryDisplayChangeSchema = z.object({
  op: z.literal('set-imagery-display'),
  display: imageryDisplaySchema,
}).strict()

const waybackComparisonSchema = z.custom<WaybackComparison>(isWaybackComparison, { message: 'invalid historical comparison' })

const reorderChangeSchema = z.object({
  op: z.literal('reorder-layers'),
  layerIds: z.array(z.string().min(1)).min(1).max(MAX_PATCH_CHANGES * 8),
}).strict()

const setAoiChangeSchema = z.object({
  op: z.literal('set-aoi'),
  aoi: mapAoiSchema.nullable(),
}).strict()

const projectedLayerTerrainSchema = z.object({
  surfaceRef: z.string().min(1),
  revision: z.string().min(1),
  verticalDatum: z.string().min(1),
  verticalUnits: z.string().min(1),
  epoch: z.string().min(1),
  elevationField: z.string().min(1),
  gridColumns: z.number().int().positive(),
  gridRows: z.number().int().positive(),
  sourcePointCount: z.number().int().positive(),
}).strict()

const projectedLayerStreamSchema: z.ZodType<MapLayerStream> = z.object({
  streamId: z.string().min(1),
  scenarioRef: z.string().min(1),
  scenarioRevision: z.string().min(1),
  mode: z.enum(['realtime', 'materialized']),
  methodVersion: z.string().min(1),
  windowSizeMs: z.number().positive(),
  allowedLatenessMs: z.number().nonnegative(),
  watermarkMs: z.number().nullable(),
  lagMs: z.number().nullable(),
  paused: z.boolean(),
  revision: z.number().int().nonnegative(),
  closedWindows: z.number().int().nonnegative(),
  gapWindows: z.number().int().nonnegative(),
  lateRevisions: z.number().int().nonnegative(),
  duplicatesDropped: z.number().int().nonnegative(),
  offlineBatches: z.number().int().nonnegative(),
  checkpoint: z.custom<StreamCheckpoint>(),
  materialized: z.array(z.object({
    exportDigest: z.string().min(1),
    artifactRef: z.string().min(1),
  }).strict()).exactOptional(),
}).strict().check((stream) => {
  const value = stream.value as MapLayerStream
  const decoded = decodeCheckpoint(value.checkpoint)
  if (decoded.status === 'refused') {
    stream.issues.push({
      code: 'custom',
      message: `stream checkpoint refused (${decoded.code}); the workbench could not resume`,
      input: value,
      path: ['stream', 'checkpoint'],
    })
  }
  if (value.mode === 'materialized' && (value.materialized === undefined || value.materialized.length === 0)) {
    stream.issues.push({
      code: 'custom',
      message: 'a materialized stream layer must cite at least one materialization pin',
      input: value,
      path: ['stream', 'materialized'],
    })
  }
})

const mapLayerDataRefSchema = z.object({
  kind: z.literal('catalog-artifact'),
  ref: z.string().min(1),
  digest: z.string().min(1),
  byteLength: z.number().int().nonnegative(),
  mediaType: z.literal('application/geo+json'),
  bbox: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]).exactOptional(),
  featureCount: z.number().int().nonnegative().exactOptional(),
}).strict()

const projectedLayerSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  role: z.enum(['user-annotation', 'visual-proposal', 'visual-change']).exactOptional(),
  data: z.custom<GeoJsonFeatureCollection>().exactOptional(),
  dataRef: mapLayerDataRefSchema.exactOptional(),
  featureCount: z.number().int().nonnegative().exactOptional(),
  bbox: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]).exactOptional(),
  sourceCrs: z.string(),
  opacity: z.number().min(0).max(1),
  visible: z.boolean(),
  sourceCallSeq: z.number().int().nonnegative(),
  displayDigest: z.string().min(1).exactOptional(),
  artifactRef: z.string().min(1).exactOptional(),
  resourceRef: z.string().min(1).exactOptional(),
  legend: z.object({
    title: z.string(),
    symbol: z.object({ color: z.string(), outline: z.string() }).strict(),
  }).strict().exactOptional(),
  style: styleSpecSchema.exactOptional(),
  symbol: symbolStyleSchema.exactOptional(),
  overrides: featureOverridesSchema.exactOptional(),
  group: z.string().min(1).max(64).exactOptional(),
  imagery: imagerySpecSchema.exactOptional(),
  terrain: projectedLayerTerrainSchema.exactOptional(),
  stream: projectedLayerStreamSchema.exactOptional(),
}).strict().check((layer) => {
  if (layer.value.role === 'user-annotation') {
    const issue = annotationLayerIssue(layer.value as MapProjectedLayer)
    if (issue !== null) {
      layer.issues.push({ code: 'custom', message: issue, input: layer.value, path: ['role'] })
    }
  }
  const hasInlineData = layer.value.data !== undefined
  const hasDataRef = layer.value.dataRef !== undefined
  const hasImagery = layer.value.imagery !== undefined
  if (hasInlineData && hasDataRef) {
    layer.issues.push({
      code: 'custom',
      message: 'a layer carries either inline GeoJSON data or an external dataRef, never both',
      input: layer.value,
      path: ['dataRef'],
    })
  }
  if ((hasInlineData || hasDataRef) === hasImagery) {
    layer.issues.push({
      code: 'custom',
      message: 'a layer carries exactly one payload: GeoJSON data (inline or dataRef) or an imagery identity',
      input: layer.value,
      path: ['data'],
    })
  }
  if (hasDataRef) {
    const ref = layer.value.dataRef!
    if (layer.value.artifactRef !== ref.ref && layer.value.resourceRef !== ref.ref) {
      layer.issues.push({
        code: 'custom',
        message: 'an externalized dataRef layer must cite its ref as artifactRef or resourceRef',
        input: layer.value,
        path: ['dataRef', 'ref'],
      })
    }
    if (layer.value.displayDigest === undefined) {
      layer.issues.push({
        code: 'custom',
        message: 'an externalized dataRef layer must carry its displayDigest',
        input: layer.value,
        path: ['displayDigest'],
      })
    }
  }
  if (hasInlineData) {
    try {
      validateGeoJsonValue(layer.value.data, {
        enforceWgs84Range: true,
        allowedGeometryTypes: DISPLAY_GEOMETRY_SET,
      })
    } catch (error) {
      layer.issues.push({
        code: 'custom',
        message: error instanceof Error ? error.message : 'layer data failed GeoJSON admission',
        input: layer.value,
        path: ['data'],
      })
    }
  }
  if (layer.value.symbol !== undefined && layer.value.symbol.presentation === 'heatmap' && layer.value.style !== undefined) {
    layer.issues.push({
      code: 'custom',
      message: 'a heatmap presentation cannot coexist with a classification style',
      input: layer.value,
      path: ['symbol'],
    })
  }
  if (layer.value.group !== undefined && validateGroupName(layer.value.group) !== null) {
    layer.issues.push({
      code: 'custom',
      message: 'group names must be 1..64 display characters',
      input: layer.value,
      path: ['group'],
    })
  }
  if (layer.value.terrain !== undefined && layer.value.resourceRef !== layer.value.terrain.surfaceRef) {
    layer.issues.push({
      code: 'custom',
      message: 'a terrain layer must cite the bound surface ref as its resourceRef',
      input: layer.value,
      path: ['layer', 'terrain', 'surfaceRef'],
    })
  }
  if (layer.value.stream !== undefined && layer.value.id !== layer.value.stream.streamId) {
    layer.issues.push({
      code: 'custom',
      message: 'a stream layer id must equal its streamId',
      input: layer.value,
      path: ['layer', 'stream', 'streamId'],
    })
  }
  if (layer.value.stream !== undefined && layer.value.resourceRef !== layer.value.stream.scenarioRef) {
    layer.issues.push({
      code: 'custom',
      message: 'a stream layer must cite the bound scenario ref as its resourceRef',
      input: layer.value,
      path: ['layer', 'stream', 'scenarioRef'],
    })
  }
})

const baseChangeSchemas = [
  z.object({ op: z.literal('add-layer'), layer: projectedLayerSchema }).strict(),
  z.object({ op: z.literal('remove-layer'), layerId: z.string().min(1) }).strict(),
  z.object({ op: z.literal('set-view'), view: viewRecordSchema }).strict(),
  z.object({ op: z.literal('set-mode'), mode: z.enum(['map', 'scene']) }).strict(),
  setBasemapChangeSchema,
  setImageryDisplayChangeSchema,
  z.object({ op: z.literal('set-style'), styles: z.array(styleChangeEntrySchema).min(1).max(8) }).strict(),
  layerStateChangeSchema,
  symbolStyleChangeSchema,
  featureOverridesChangeSchema,
  reorderChangeSchema,
  setAoiChangeSchema,
] as const

const patchChangeSchema = z.object({
  op: z.literal('patch'),
  changes: z.array(z.discriminatedUnion('op', baseChangeSchemas)).min(1).max(MAX_PATCH_CHANGES),
}).strict()

/** Zod schema validating one individual or patched candidate {@link MapChange}. */
export const changeSchema: z.ZodType<MapChange> = z.discriminatedUnion('op', [
  ...baseChangeSchemas,
  patchChangeSchema,
]).check((change) => {
  if (change.value.op === 'add-layer') {
    const { layer } = change.value
    if ((layer.artifactRef !== undefined || layer.resourceRef !== undefined) && layer.displayDigest === undefined) {
      change.issues.push({
        code: 'custom',
        message: 'a layer with catalog identity must carry its displayDigest',
        input: layer,
        path: ['change', 'layer', 'displayDigest'],
      })
    }
  }
  if (change.value.op === 'patch') {
    for (const nested of change.value.changes) {
      if (nested.op === 'add-layer') {
        const { layer } = nested
        if ((layer.artifactRef !== undefined || layer.resourceRef !== undefined) && layer.displayDigest === undefined) {
          change.issues.push({
            code: 'custom',
            message: 'a layer with catalog identity must carry its displayDigest',
            input: nested,
            path: ['change', 'changes'],
          })
        }
      }
    }
  }
}) as z.ZodType<MapChange>

/** Durable map-change meta schema admitting v1–v8 records read-only and v9 externalized layers natively. */
export const mapChangeMetaSchema: z.ZodType<DecodedMapChangeRecord> = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(MAP_META_SCHEMA_VERSION)]),
  kind: z.literal(MAP_META_KIND),
  sourceCallSeq: z.number().int().nonnegative(),
  targetRevision: z.number().int().nonnegative(),
  change: changeSchema,
  operationId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_.:-]+$/).exactOptional(),
  undoOf: z.number().int().nonnegative().exactOptional(),
  writerId: z.string().min(1).max(64).exactOptional(),
}).strict().check((meta) => {
  const viewChanges = meta.value.change.op === 'patch' ? meta.value.change.changes : [meta.value.change]
  if (meta.value.schemaVersion < 7 && viewChanges.some(change => change.op === 'set-view'
    && (change.view.scale !== undefined || change.view.rotation !== undefined))) {
    meta.issues.push({ code: 'custom', message: 'exact camera fields require meta version 7', input: meta.value, path: ['schemaVersion'] })
  }
  const carriesStyle = meta.value.change.op === 'set-style'
    || (meta.value.change.op === 'patch' && meta.value.change.changes.some(nested => nested.op === 'set-style'))
  if (carriesStyle && meta.value.schemaVersion < 3) {
    meta.issues.push({
      code: 'custom',
      message: 'set-style changes require meta schema version 3 or later',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
  const carriesCollabChange = meta.value.change.op === 'patch'
    || meta.value.change.op === 'reorder-layers'
    || meta.value.change.op === 'set-aoi'
  if ((carriesCollabChange || meta.value.operationId !== undefined || meta.value.undoOf !== undefined || meta.value.writerId !== undefined)
    && meta.value.schemaVersion < 4) {
    meta.issues.push({
      code: 'custom',
      message: 'collaboration-plane changes and identity fields require meta schema version 4 or later',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
  const carriesLayerStateChange = meta.value.change.op === 'set-layer-state'
    || meta.value.change.op === 'set-symbol-style'
    || meta.value.change.op === 'set-feature-overrides'
    || (meta.value.change.op === 'patch' && meta.value.change.changes.some(nested =>
      nested.op === 'set-layer-state' || nested.op === 'set-symbol-style' || nested.op === 'set-feature-overrides'))
  if (carriesLayerStateChange && meta.value.schemaVersion < 5) {
    meta.issues.push({
      code: 'custom',
      message: 'layer-state changes require meta schema version 5 or later',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
  if (meta.value.change.op === 'set-basemap' && meta.value.schemaVersion < 6) {
    meta.issues.push({
      code: 'custom',
      message: 'set-basemap changes require meta schema version 6',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
  const carriesImageryDisplayChange = meta.value.change.op === 'set-imagery-display'
    || (meta.value.change.op === 'patch' && meta.value.change.changes.some(nested => nested.op === 'set-imagery-display'))
  if (carriesImageryDisplayChange && meta.value.schemaVersion < 8) {
    meta.issues.push({
      code: 'custom',
      message: 'set-imagery-display changes require meta schema version 8',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
  const layersOf = (change: typeof meta.value.change): readonly unknown[] | undefined => {
    if (change.op === 'add-layer') return [change.layer]
    if (change.op === 'patch') return change.changes.filter(nested => nested.op === 'add-layer').map(nested => nested.layer)
    return undefined
  }
  const carriesDataRef = layersOf(meta.value.change)?.some(layer =>
    layer !== null && typeof layer === 'object' && 'dataRef' in layer && layer.dataRef !== undefined)
  if (carriesDataRef && meta.value.schemaVersion < 9) {
    meta.issues.push({
      code: 'custom',
      message: 'externalized dataRef layers require meta schema version 9',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
  const carriesTerrain = layersOf(meta.value.change)?.some(layer =>
    layer !== null && typeof layer === 'object' && 'terrain' in layer && layer.terrain !== undefined)
  if (carriesTerrain && meta.value.schemaVersion < 4) {
    meta.issues.push({
      code: 'custom',
      message: 'terrain layer identities require meta schema version 4 or later',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
  const carriesStream = layersOf(meta.value.change)?.some(layer =>
    layer !== null && typeof layer === 'object' && 'stream' in layer && layer.stream !== undefined)
  if (carriesStream && meta.value.schemaVersion < 4) {
    meta.issues.push({
      code: 'custom',
      message: 'stream workbench identities require meta schema version 4 or later',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
  const carriesPresentationField = layersOf(meta.value.change)?.some(layer => {
    if (layer === null || typeof layer !== 'object') return false
    return ('symbol' in layer && layer.symbol !== undefined)
      || ('overrides' in layer && layer.overrides !== undefined)
      || ('group' in layer && layer.group !== undefined)
      || ('imagery' in layer && layer.imagery !== undefined)
  })
  if (carriesPresentationField && meta.value.schemaVersion < 5) {
    meta.issues.push({
      code: 'custom',
      message: 'layer presentation fields and imagery identities require meta schema version 5 or later',
      input: meta.value,
      path: ['schemaVersion'],
    })
  }
})

/** Per-step durable metadata summary stored inside {@link SpatialPipelineBatchMeta}. */
export interface PipelineBatchStepMeta {
  readonly id: string
  readonly tool: string
  readonly capability: 'read' | 'map-mutation' | 'publish' | 'unsupported'
  readonly wave: number
  readonly status: 'succeeded' | 'failed' | 'skipped'
  readonly durationMs: number
  readonly meta?: unknown
  readonly error?: string
}

/** Durable `tool/result.meta` payload emitted by `spatial_pipeline`. */
export interface SpatialPipelineBatchMeta {
  readonly kind: typeof SPATIAL_PIPELINE_BATCH_META_KIND
  readonly schemaVersion: typeof SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION
  readonly outerCallSeq?: number
  readonly atomicity: 'atomic' | 'best-effort'
  readonly ok: boolean
  readonly rolledBack: boolean
  readonly initialRevision: number
  readonly finalRevision: number
  readonly steps: readonly PipelineBatchStepMeta[]
}

/** Decode outcome for one `spatial-pipeline-batch` meta payload. */
export type DecodedSpatialPipelineBatchMeta =
  | { readonly status: 'ok'; readonly meta: SpatialPipelineBatchMeta }
  | { readonly status: 'refused'; readonly code: 'unknown-kind' | 'unknown-schema-version' | 'invalid-meta' }

/** Zod validator for durable `spatial-pipeline-batch` v1 result metadata. */
export const spatialPipelineBatchMetaSchema: z.ZodType<SpatialPipelineBatchMeta> = z.object({
  kind: z.literal(SPATIAL_PIPELINE_BATCH_META_KIND),
  schemaVersion: z.literal(SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION),
  outerCallSeq: z.number().int().nonnegative().exactOptional(),
  atomicity: z.enum(['atomic', 'best-effort']),
  ok: z.boolean(),
  rolledBack: z.boolean(),
  initialRevision: z.number().int().nonnegative(),
  finalRevision: z.number().int().nonnegative(),
  steps: z.array(z.object({
    id: z.string().min(1),
    tool: z.string().min(1),
    capability: z.enum(['read', 'map-mutation', 'publish', 'unsupported']),
    wave: z.number().int().nonnegative(),
    status: z.enum(['succeeded', 'failed', 'skipped']),
    durationMs: z.number().nonnegative(),
    meta: z.unknown().exactOptional(),
    error: z.string().exactOptional(),
  }).readonly()).readonly(),
}).readonly()

/**
 * Decode and validate an untrusted `spatial-pipeline-batch` v1 metadata record.
 * @param meta - raw `tool/result.meta` payload.
 * @returns decoded batch metadata or a bounded refusal code.
 */
export function decodeSpatialPipelineBatchMeta(meta: unknown): DecodedSpatialPipelineBatchMeta {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
    return { status: 'refused', code: 'invalid-meta' }
  }
  const record = meta as { kind?: unknown; schemaVersion?: unknown }
  if (record.kind !== SPATIAL_PIPELINE_BATCH_META_KIND) {
    return { status: 'refused', code: 'unknown-kind' }
  }
  if (record.schemaVersion === undefined || typeof record.schemaVersion !== 'number') {
    return { status: 'refused', code: 'invalid-meta' }
  }
  if (record.schemaVersion !== SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION) {
    return { status: 'refused', code: 'unknown-schema-version' }
  }
  const parsed = spatialPipelineBatchMetaSchema.safeParse(meta)
  if (!parsed.success) {
    return { status: 'refused', code: 'invalid-meta' }
  }
  return { status: 'ok', meta: parsed.data }
}

/** Persisted projection state schema: validates cache rows and restore seeds. */
export const mapProjectionStateSchema = z.object({
  interaction: mapInteractionStateSchema,
  stateVersion: z.literal(MAP_PROJECTION_STATE_VERSION),
  layers: z.array(projectedLayerSchema).max(MAX_MAP_LAYERS),
  view: viewRecordSchema,
  mode: z.enum(['map', 'scene']),
  basemap: basemapSelectionSchema.nullable(),
  imageryDisplay: imageryDisplaySchema,
  waybackComparison: waybackComparisonSchema.nullable(),
  aoi: mapAoiSchema.nullable(),
  revision: z.number().int().nonnegative(),
  lastCallId: z.string().nullable(),
  pendingCalls: z.array(z.object({
    callId: z.string().min(1),
    callSeq: z.number().int().nonnegative(),
    name: z.enum([...MAP_MUTATION_TOOL_NAMES, ...MAP_PENDING_TOOL_NAMES, SPATIAL_PIPELINE_TOOL_NAME]),
  }).strict()).max(MAX_PENDING_MAP_CALLS),
  diagnostics: z.array(z.object({
    seq: z.number().int().nonnegative(),
    code: z.enum([
      'failed-result',
      'unknown-schema-version',
      'unknown-kind',
      'invalid-meta',
      'oversized-meta',
      'call-pairing',
      'stale-revision',
      'capacity',
      'pending-overflow',
      'style-layer-unknown',
      'layer-unknown',
      'feature-unknown',
      'invalid-view',
      'duplicate-op',
      'observation-pairing',
      'observation-oversized',
      'annotation-limit',
      'geometry-invalid',
      'annotation-unknown',
      'annotation-protected',
      'visual-proposal-pairing',
      'visual-proposal-limit',
      'visual-proposal-unknown',
      'visual-proposal-protected',
      'comparison-pairing',
      'comparison-limit',
      'comparison-unknown',
      'comparison-protected',
    ]),
  }).strict()).max(MAX_MAP_DIAGNOSTICS),
  operations: z.array(z.object({
    index: z.number().int().nonnegative(),
    operationId: z.string().nullable(),
    undoOf: z.number().int().nonnegative().nullable(),
    writerId: z.string().nullable(),
    callId: z.string(),
    resultSeq: z.number().int().nonnegative(),
    revision: z.number().int().nonnegative(),
    summary: z.string(),
    inverse: z.unknown().nullable(),
    annotationInverse: z.unknown().nullable().optional(),
    post: z.unknown(),
  }).strict()).max(MAX_MAP_OPERATION_RECORDS),
  observationRequest: z.object({
    callId: z.string().min(1),
    requestSeq: z.number().int().nonnegative(),
    revision: z.number().int().nonnegative(),
    expiresAtMs: z.number(),
  }).nullable(),
  latestObservation: mapObservationRecordSchema.nullable(),
  observationHistory: z.array(mapObservationRecordSchema).max(MAX_MAP_OBSERVATION_HISTORY),
  comparisons: z.array(mapComparisonRecordSchema).max(MAX_VISUAL_COMPARISONS),
  visualProposals: z.array(visualProposalRecordSchema).max(MAX_ACTIVE_VISUAL_PROPOSALS * 3),
  visualChanges: z.array(visualChangeRecordSchema).max(MAX_VISUAL_CHANGE_CANDIDATES),
}).strict().check((state) => {
  if (utf8ByteLength(state.value) > MAX_PROJECTION_STATE_BYTES) {
    state.issues.push({ code: 'custom', message: `map projection exceeds the ${MAX_PROJECTION_STATE_BYTES} byte limit`, input: state.value, path: [] })
  }
}) as z.ZodType<MapProjectionState>

/**
 * Decode one durable meta value (step 1 of 3); unknown versions refuse with their code.
 * @param meta - the untrusted `tool/result.meta` value from the log.
 * @returns the decoded record, or the refusal code.
 */
export function decodeMapChangeMeta(meta: unknown): DecodedMapChangeMeta {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
    return { status: 'refused', code: 'invalid-meta' }
  }
  const record = meta as Record<string, unknown>
  if (!DECODABLE_META_VERSIONS.includes(record.schemaVersion as 1 | 2)) {
    return { status: 'refused', code: 'unknown-schema-version' }
  }
  if (record.kind !== MAP_META_KIND) {
    return { status: 'refused', code: 'unknown-kind' }
  }
  if (utf8ByteLength(record) > MAX_CHANGE_META_BYTES) {
    return { status: 'refused', code: 'oversized-meta' }
  }
  const parsed = mapChangeMetaSchema.safeParse(record)
  if (!parsed.success) return { status: 'refused', code: 'invalid-meta' }
  return { status: 'ok', meta: parsed.data }
}
