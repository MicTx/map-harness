/**
 * Layer, source carrier, AOI outline, symbol, highlight, and label-placement
 * renderer for one live ArcGIS map occurrence.
 */
import EsriMap from '@arcgis/core/Map.js'
import Graphic from '@arcgis/core/Graphic.js'
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer.js'
import FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import WebTileLayer from '@arcgis/core/layers/WebTileLayer.js'
import MapImageLayer from '@arcgis/core/layers/MapImageLayer.js'
import TileLayer, { type TileLayerProperties } from '@arcgis/core/layers/TileLayer.js'
import WMTSLayer from '@arcgis/core/layers/WMTSLayer.js'
import type { BeforeInterceptorCallback, RequestInterceptor } from '@arcgis/core/request/types.js'
import Point from '@arcgis/core/geometry/Point.js'
import Polyline from '@arcgis/core/geometry/Polyline.js'
import Polygon from '@arcgis/core/geometry/Polygon.js'
import SpatialReference from '@arcgis/core/geometry/SpatialReference.js'
import SimpleMarkerSymbol from '@arcgis/core/symbols/SimpleMarkerSymbol.js'
import SimpleLineSymbol from '@arcgis/core/symbols/SimpleLineSymbol.js'
import SimpleFillSymbol from '@arcgis/core/symbols/SimpleFillSymbol.js'
import type MapView from '@arcgis/core/views/MapView.js'
import type SceneView from '@arcgis/core/views/SceneView.js'
import { classifyValue, featureIdOf, measureValueOf, sizeForClass, type ClassifiedValue, type StyleSpec } from '@map-harness/spatial-viz/browser'
import { semanticBlocksOf, shadeOf, type HeatmapBlock, type SingleSymbolStyle } from '@map-harness/map-layers'
import type { MapContainerState, MapLayerRecord } from '../../registry.ts'
import { PUBLIC_SOURCE_PRESETS, type MapSourceRenderDescriptor, type SourceRenderLayer } from '../../source-render-protocol.ts'
import { Gcj02XYZTileLayer } from '../gcj02-tile-layer.ts'
import { geoJsonBbox, type LonLatBbox } from '../bbox.ts'
import { basemapKindFor, KEY_FREE_BASEMAP, viewEngineKey, zoomFromScale } from '../view-policy.ts'
import { createLabelOverlay, type LabelOverlay } from '../label-overlay.ts'
import { LABEL_FIELD_CANDIDATES, clusterUnplaced, labelAnchorOf, labelTextOf, placeLabels, type ClusterBadge, type LabelCandidate } from '../labeling.ts'
import { popupValueOf } from '../popup.ts'
import type { MapRenderFailure } from '../render-receipt.ts'
import { featureColorOf, heatmapStopsOf, overrideTableOf, rgbaOf, singleSymbolOf, type OverridePatch } from '../layer-colors.ts'
import type {
  ActiveTimeFrame,
  AppliedGraphic,
  AppliedLayer,
  ArcgisSymbol,
  GraphicAttribute,
  HeatmapRendererProperties,
  OccurrenceSharedState,
  SourceCarrier,
} from './types.ts'

/** Virtual service-root prefix rewritten only by this occurrence's request interceptor. */
const VIRTUAL_SOURCE_PREFIX = '/__map-source/'

/** Full virtual service-root URL prefix matched by ArcGIS RequestInterceptor. */
export const VIRTUAL_SOURCE_URL_PREFIX = new URL(VIRTUAL_SOURCE_PREFIX, globalThis.location?.href ?? 'https://map-harness.invalid').href

type PublicSourceRenderLayer = Extract<SourceRenderLayer, { readonly transport: 'public-preset' }>
type ControlledSourceRenderLayer = Extract<SourceRenderLayer, { readonly transport: 'controlled' }>

const HIGHLIGHT_COLOR = '#00b8ff'
const HIGHLIGHT_WIDTH = 3
const HIGHLIGHT_MARKER_GROWTH_PX = 4
const HIGHLIGHT_MARKER_RING_PX = 2
const HALO_COLOR = '#ffffff'
const HALO_WIDTH = 2
const CASING_COLOR = 'rgba(255, 255, 255, 0.85)'
const CASING_EXTRA_PX = 2
const FILL_OUTLINE_SHADE = 0.7
const SIZE_DEFAULT_PX = 8
const LINE_DEFAULT_WIDTH = 2.5
const AOI_OUTLINE = semanticBlocksOf('aoi').line
const LABEL_TEXT_COLOR = '#333333'
const LABEL_SHADE = 0.55

/** Any matching preset-request failure raises the source failure bar; the next success resets it. */
const TILE_FAILURE_THRESHOLD = 1

/** Public preset endpoints whose tile traffic this occurrence watches for failures. */
export const PUBLIC_TILE_PRESET_URLS: readonly string[] = Object.values(PUBLIC_SOURCE_PRESETS)
  .filter(preset => preset.adapter === 'arcgis-mapserver')
  .map(preset => preset.url)

/**
 * Project durable GeoJSON properties into the ArcGIS attribute face.
 * @param properties - the admitted feature properties.
 * @param featureId - the stable id used by selection/highlighting.
 * @returns an ArcGIS-safe attribute record.
 */
export function graphicAttributesOf(
  properties: Record<string, unknown> | null | undefined,
  featureId: string,
): Record<string, GraphicAttribute> {
  const attributes: Record<string, GraphicAttribute> = {}
  if (properties !== null && properties !== undefined) {
    for (const [key, value] of Object.entries(properties)) {
      if (key === 'prototype' || Object.hasOwn(Object.prototype, key)) continue
      if (typeof value === 'string') {
        attributes[key] = popupValueOf(value)
      } else if (value === null || typeof value === 'boolean') {
        attributes[key] = value
      } else if (typeof value === 'number' && Number.isFinite(value)) {
        attributes[key] = value
      }
    }
  }
  attributes.__fid = featureId
  return attributes
}

/**
 * A deterministic sync content digest over the display data (FNV-1a on the canonical JSON).
 * @param data - the WGS84 display collection.
 * @returns a 32-bit hex digest usable as a change token.
 */
export function contentDigestOf(data: { features: unknown[] }): string {
  const text = JSON.stringify(data)
  let hash = 0x811c9dc5
  for (let at = 0; at < text.length; at += 1) {
    hash ^= text.charCodeAt(at)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function virtualSourceUrl(layer: ControlledSourceRenderLayer): string {
  const suffix = layer.layerKind === 'wmts' ? '/WMTS' : '/MapServer'
  return `${VIRTUAL_SOURCE_URL_PREFIX}${encodeURIComponent(layer.resourceHref)}${suffix}`
}

function publicCarrierOf(layer: PublicSourceRenderLayer): SourceCarrier {
  const preset = PUBLIC_SOURCE_PRESETS[layer.presetId]
  if (layer.source.tileAdjustment?.kind === 'gcj02') {
    return new Gcj02XYZTileLayer({
      title: layer.source.title,
      urlTemplate: preset.url,
      copyright: layer.source.attribution,
    })
  }
  if (layer.layerKind === 'web-tile') {
    return new WebTileLayer({
      title: layer.source.title,
      urlTemplate: preset.url,
      copyright: layer.source.attribution,
    })
  }
  if (layer.layerKind === 'arcgis-tile') {
    const options: TileLayerProperties & { readonly tileServers: string[] } = {
      title: layer.source.title,
      url: preset.url,
      copyright: layer.source.attribution,
      tileServers: [preset.url],
    }
    return new TileLayer(options)
  }
  return new MapImageLayer({
    title: layer.source.title,
    url: preset.url,
    copyright: layer.source.attribution,
  })
}

function controlledCarrierOf(layer: ControlledSourceRenderLayer): SourceCarrier {
  const url = virtualSourceUrl(layer)
  if (layer.source.tileAdjustment?.kind === 'gcj02') {
    return new Gcj02XYZTileLayer({
      title: layer.source.title,
      urlTemplate: `${layer.resourceHref}&resource=xyz-tile&z={z}&x={x}&y={y}`,
      copyright: layer.source.attribution,
    })
  }
  if (layer.layerKind === 'arcgis-tile') {
    return new TileLayer({ title: layer.source.title, url, copyright: layer.source.attribution })
  }
  if (layer.layerKind === 'arcgis-map-image') {
    return new MapImageLayer({ title: layer.source.title, url, copyright: layer.source.attribution })
  }
  if (layer.layerKind === 'wmts') {
    return new WMTSLayer({
      title: layer.source.title,
      url,
      activeLayer: { id: 'source' },
      serviceMode: 'KVP',
      copyright: layer.source.attribution,
    })
  }
  return new WebTileLayer({
    title: layer.source.title,
    urlTemplate: `${layer.resourceHref}&resource=xyz-tile&z={z}&x={x}&y={y}`,
    copyright: layer.source.attribution,
  })
}

function sourceCarrierOf(layer: SourceRenderLayer): SourceCarrier {
  return layer.transport === 'public-preset' ? publicCarrierOf(layer) : controlledCarrierOf(layer)
}

function legacyCarrier(wkid: number): SourceCarrier {
  if (basemapKindFor(wkid) === 'cached-xyz') {
    return new WebTileLayer({
      title: KEY_FREE_BASEMAP.title,
      urlTemplate: KEY_FREE_BASEMAP.urlTemplate,
      copyright: KEY_FREE_BASEMAP.copyright,
    })
  }
  return new MapImageLayer({
    title: KEY_FREE_BASEMAP.title,
    url: KEY_FREE_BASEMAP.urlTemplate.replace(/\/tile\/\{level\}\/\{row\}\/\{col\}$/u, ''),
    copyright: KEY_FREE_BASEMAP.copyright,
  })
}

/**
 * Attribution lines for the selected raster pair, or the fixed legacy source.
 * @param state - active map container state.
 * @param sourceDescriptor - optional loaded render descriptor.
 * @returns deduplicated attribution string joined with pipes.
 */
export function attributionOf(state: MapContainerState, sourceDescriptor?: MapSourceRenderDescriptor): string {
  const attribution = [
    ...(state.imageryDisplay.earlyVisible && state.imageryDisplay.earlySource !== null
      ? [state.imageryDisplay.earlySource.attribution] : []),
    ...(state.imageryDisplay.recentVisible && state.imageryDisplay.recentOpacity > 0
      ? [state.basemap === null ? KEY_FREE_BASEMAP.copyright : state.basemap.basemap.attribution] : []),
    ...(state.imageryDisplay.labelsVisible
      ? [state.basemap?.labels?.attribution ?? sourceDescriptor?.labels?.source.attribution] : []),
  ].filter((value): value is string => value !== undefined)
  return [...new Set(attribution)].join(' | ')
}

function copyQuery(target: URLSearchParams, source: URLSearchParams, names: readonly string[]): void {
  const allowed = new Map(names.map(name => [name.toLowerCase(), name]))
  for (const [key, value] of source) {
    const name = allowed.get(key.toLowerCase())
    if (name !== undefined) target.set(name, value)
  }
}

/**
 * Rewrite one virtual SDK service request into the fixed controlled resource route.
 * @param params - outgoing ArcGIS request parameters.
 */
export const rewriteVirtualSourceRequest: BeforeInterceptorCallback = params => {
  const incoming = new URL(params.url, globalThis.location?.href ?? 'https://map-harness.invalid')
  const marker = incoming.pathname.endsWith('/WMTS') ? '/WMTS' : '/MapServer'
  const markerAt = incoming.pathname.lastIndexOf(marker)
  if (markerAt <= VIRTUAL_SOURCE_PREFIX.length) return
  const identity = decodeURIComponent(incoming.pathname.slice(VIRTUAL_SOURCE_PREFIX.length, markerAt))
  const suffix = incoming.pathname.slice(markerAt + marker.length)
  const incomingQuery = new URLSearchParams(incoming.search)
  const requestQuery = params.requestOptions.query
  if (requestQuery instanceof URLSearchParams) {
    for (const [key, value] of requestQuery) incomingQuery.set(key, value)
  } else if (requestQuery !== null && requestQuery !== undefined) {
    for (const [key, value] of Object.entries(requestQuery)) {
      if (value !== undefined) incomingQuery.set(key, String(value))
    }
  }
  const query = new URLSearchParams()
  if (marker === '/WMTS') {
    query.set('resource', 'wmts')
    copyQuery(query, incomingQuery, [
      'service', 'version', 'request', 'layer', 'style', 'format',
      'tilematrixset', 'tilematrix', 'tilerow', 'tilecol',
    ])
  } else {
    const tile = /^\/tile\/(\d+)\/(-?\d+)\/(-?\d+)$/u.exec(suffix)
    if (tile !== null) {
      query.set('resource', 'arcgis-tile')
      query.set('level', tile[1]!)
      query.set('row', tile[2]!)
      query.set('col', tile[3]!)
    } else if (suffix === '/export') {
      query.set('resource', 'arcgis-export')
      copyQuery(query, incomingQuery, [
        'bbox', 'bboxsr', 'imagesr', 'size', 'dpi', 'format', 'transparent',
        'f', 'rotation', 'layers',
      ])
    } else if (suffix === '') {
      query.set('resource', 'arcgis-metadata')
      query.set('f', 'json')
    }
  }
  params.requestOptions.query = {}
  const target = new URL(identity, globalThis.location?.href ?? 'https://map-harness.invalid')
  target.searchParams.delete('resource')
  for (const [key, value] of query) target.searchParams.append(key, value)
  params.url = target.href
}

/**
 * Resolve the ArcGIS symbol for one rendered feature under the R4 hierarchy.
 * @param geometryType - GeoJSON geometry family of the feature.
 * @param style - active classification style, or `null` when unstyled.
 * @param classified - classified bucket or category for this feature.
 * @param selected - whether the feature is currently highlighted.
 * @param symbol - resolved single-symbol overrides, if any.
 * @param declaredSymbol - whether the layer declared an explicit symbol.
 * @param override - per-feature override patch, if present.
 * @param legendColor - fallback legend swatch color, if present.
 * @returns the ArcGIS symbol, or `undefined` to defer to defaults.
 */
export function symbolFor(
  geometryType: 'Point' | 'LineString' | 'Polygon',
  style: StyleSpec | null,
  classified: ClassifiedValue,
  selected: boolean,
  symbol: SingleSymbolStyle | undefined,
  declaredSymbol: boolean,
  override: OverridePatch | undefined,
  legendColor: string | undefined,
): ArcgisSymbol | undefined {
  const isClass = typeof classified === 'number'
  const { color, opacity } = featureColorOf(geometryType, style, classified, symbol, declaredSymbol, override, legendColor)
  if (geometryType === 'Point') {
    const block = symbol?.point
    const size = override?.sizePx
      ?? (style?.encoding === 'size'
        ? sizeForClass(isClass ? classified : style.palette.length, style.palette.length)
        : block?.sizePx ?? SIZE_DEFAULT_PX)
    const shape = override?.shape
      ?? (style !== null && classified === 'missing' ? 'x' : block?.shape ?? 'circle')
    return new SimpleMarkerSymbol({
      color: rgbaOf(color, opacity),
      style: shape,
      size: selected ? size + HIGHLIGHT_MARKER_GROWTH_PX : size,
      outline: {
        color: selected ? HIGHLIGHT_COLOR : override?.outlineColor ?? block?.outlineColor ?? HALO_COLOR,
        width: selected ? HIGHLIGHT_MARKER_RING_PX : override?.outlineWidthPx ?? block?.outlineWidthPx ?? HALO_WIDTH,
      },
    }) as ArcgisSymbol
  }
  if (geometryType === 'LineString') {
    const block = symbol?.line
    const pattern = override?.pattern
      ?? (style !== null && classified === 'missing' ? 'dash' : block?.pattern ?? 'solid')
    const width = override?.widthPx ?? block?.widthPx ?? LINE_DEFAULT_WIDTH
    return new SimpleLineSymbol({
      color: selected ? HIGHLIGHT_COLOR : rgbaOf(color, opacity),
      style: pattern,
      width: selected ? Math.max(width + 1, HIGHLIGHT_WIDTH) : width,
      cap: 'round',
      join: 'round',
    }) as ArcgisSymbol
  }
  const block = symbol?.fill
  return new SimpleFillSymbol({
    color: rgbaOf(color, opacity),
    outline: {
      color: selected ? HIGHLIGHT_COLOR : override?.outlineColor ?? block?.outlineColor ?? shadeOf(color, FILL_OUTLINE_SHADE),
      width: selected ? HIGHLIGHT_WIDTH : override?.outlineWidthPx ?? block?.outlineWidthPx ?? 1.2,
      style: style !== null && classified === 'missing' ? 'dash' : 'solid',
    },
  }) as ArcgisSymbol
}

/**
 * The field one layer labels by: the symbol's declared label field, else the first name-like candidate.
 * @param record - layer record metadata.
 * @param entries - rendered entries for field fallback inspection.
 * @returns field name or `null`.
 */
export function labelFieldOf(record: MapLayerRecord, entries: readonly AppliedGraphic[]): string | null {
  const declared = record.symbol !== undefined && record.symbol.presentation === 'single' ? record.symbol.label?.field : undefined
  if (declared !== undefined) return declared
  for (const field of LABEL_FIELD_CANDIDATES) {
    if (entries.some(entry => typeof (entry.graphic.attributes as Record<string, unknown> | null)?.[field] === 'string')) return field
  }
  return null
}

/**
 * The WGS84 envelope a feature card follows.
 * @param geometry - GeoJSON geometry object or null.
 * @param anchor - precomputed label anchor for point features.
 * @returns feature bounding box or `null`.
 */
export function featureBoundsOf(
  geometry: { readonly type?: string; readonly coordinates?: unknown } | null,
  anchor: ReturnType<typeof labelAnchorOf>,
): LonLatBbox | null {
  if (geometry?.type === 'Point' && anchor?.kind === 'point') {
    return { west: anchor.lon, south: anchor.lat, east: anchor.lon, north: anchor.lat }
  }
  return geoJsonBbox(geometry)
}

/**
 * Whether one layer's label visibility range admits the view zoom.
 * @param record - layer record.
 * @param zoom - active zoom level.
 * @returns true when labels should be evaluated.
 */
export function labelZoomAdmits(record: MapLayerRecord, zoom: number): boolean {
  const label = record.symbol !== undefined && record.symbol.presentation === 'single' ? record.symbol.label : undefined
  if (label === undefined) return true
  return (label.minZoom === undefined || zoom >= label.minZoom) && (label.maxZoom === undefined || zoom <= label.maxZoom)
}

/**
 * The translucent casing stroke drawn beneath one line feature.
 * @param main - primary line symbol.
 * @returns casing symbol or `undefined`.
 */
export function casingFor(main: ArcgisSymbol | undefined): ArcgisSymbol | undefined {
  const width = (main as { width?: unknown } | undefined)?.width
  if (typeof width !== 'number') return undefined
  return new SimpleLineSymbol({ color: CASING_COLOR, style: 'solid', width: width + CASING_EXTRA_PX, cap: 'round', join: 'round' }) as ArcgisSymbol
}

/**
 * Build the renderer properties for a heatmap FeatureLayer.
 * @param block - heatmap symbol configuration block.
 * @returns ArcGIS heatmap renderer properties.
 */
export function heatmapRendererOf(block: HeatmapBlock): HeatmapRendererProperties {
  const stops = heatmapStopsOf(block.ramp)
  return {
    type: 'heatmap',
    radius: block.radiusPx,
    ...(block.field === undefined ? {} : { field: block.field }),
    ...(block.minIntensity === undefined ? {} : { minDensity: block.minIntensity }),
    ...(block.maxIntensity === undefined ? {} : { maxDensity: block.maxIntensity }),
    colorStops: stops.map((color, at) => ({ ratio: at / (stops.length - 1), color: at === 0 ? `${color}00` : color })),
  }
}

/**
 * Create the stateful renderer managing live ArcGIS layer carriers, basemaps, AOI outline, highlights, and labels.
 * @param deps - shared occurrence state and callbacks to trigger re-apply, hover clearing, cluster zoom, and capture cancellation.
 * @returns layer renderer controller API.
 */
export function createLayerRenderer(deps: {
  readonly shared: OccurrenceSharedState
  readonly applyCurrentState: () => void
  readonly clearHoverForLayer: (layerId: string) => void
  readonly zoomToCluster: (badge: ClusterBadge) => void
  readonly invalidateActiveRender: () => void
}): {
  readonly layerByName: Map<string, AppliedLayer>
  readonly highlights: Map<string, Set<string>>
  readonly inspectionHighlights: Map<string, Set<string>>
  readonly highlightIds: (layerId: string) => Set<string>
  readonly tileInterceptor: RequestInterceptor
  readonly renderToken: (record: MapLayerRecord) => string
  readonly syncSourceCarriers: (map: EsriMap, state: MapContainerState) => MapRenderFailure[]
  readonly applyLayers: (view: MapView | SceneView, state: MapContainerState) => MapRenderFailure[]
  readonly applyAoi: (view: MapView | SceneView, state: MapContainerState) => void
  readonly placeLabelsNow: () => void
  readonly setHighlight: (layerId: string, ids: ReadonlySet<string>, source?: 'selection' | 'inspection') => void
  readonly clearForDestroy: (liveMaps: ReadonlySet<EsriMap>) => void
  readonly getTimeFrame: () => ActiveTimeFrame | null
  readonly setTimeFrame: (next: ActiveTimeFrame | null) => void
  readonly getAoiLive: () => { readonly graphics: GraphicsLayer; readonly ringKey: string } | undefined
  readonly getLabelOverlay: () => LabelOverlay | undefined
  readonly getPlacedLabelCount: () => number
  readonly getSourceDescriptor: () => MapSourceRenderDescriptor | undefined
  readonly getSourceFailure: () => 'error' | null
  readonly getCombinedSourceFailure: () => 'error' | 'retrying' | null
  readonly getBaseSourceCarrier: () => SourceCarrier | undefined
  readonly getLabelSourceCarrier: () => SourceCarrier | undefined
  readonly getEarlySourceCarrier: () => SourceCarrier | undefined
  readonly retrySource: () => void
  readonly disposeSourceRequests: () => void
} {
  const { shared } = deps
  const layerByName = new Map<string, AppliedLayer>()
  const dataTokens = new Map<string, string>()
  const highlights = new Map<string, Set<string>>()
  const inspectionHighlights = new Map<string, Set<string>>()
  const scheduleSourceRetry = shared.hooks.sourceRetryScheduler ?? globalThis.setTimeout

  let timeFrame: ActiveTimeFrame | null = null
  let aoiLive: { readonly graphics: GraphicsLayer; readonly ringKey: string } | undefined
  let labelOverlay: LabelOverlay | undefined
  let placedLabelCount = 0
  let tileFailures = 0
  let tileFailure: 'error' | null = null
  let sourceDescriptor: MapSourceRenderDescriptor | undefined
  let sourceKey: string | undefined
  let sourceErrorKey: string | undefined
  let sourceRetry: ReturnType<typeof setTimeout> | undefined
  let sourceFailures = 0
  let sourceFailure: 'error' | 'retrying' | null = null
  let lastNotifiedFailure: 'error' | 'retrying' | null = null
  let sourceRequest: { readonly key: string; readonly controller: AbortController } | undefined
  let baseSourceCarrier: SourceCarrier | undefined
  let labelSourceCarrier: SourceCarrier | undefined
  let earlySourceCarrier: SourceCarrier | undefined
  let baseSourceIdentity: string | undefined
  let labelSourceIdentity: string | undefined
  let earlySourceIdentity: string | undefined
  let sourceRetryEpoch = 0

  const notifySourceFailure = (): void => {
    const next = sourceFailure ?? tileFailure
    if (next === lastNotifiedFailure) return
    lastNotifiedFailure = next
    shared.hooks.onSourceFailureChange?.(next)
  }

  const resetTileFailure = (): void => {
    tileFailures = 0
    tileFailure = null
    notifySourceFailure()
  }

  const tileInterceptor: RequestInterceptor = {
    urls: [...PUBLIC_TILE_PRESET_URLS],
    after: () => { resetTileFailure() },
    error: error => {
      if (/abort/i.test(error?.name ?? '')) return
      tileFailures += 1
      if (tileFailures >= TILE_FAILURE_THRESHOLD) {
        tileFailure = 'error'
        notifySourceFailure()
      }
    },
  }

  const highlightIds = (layerId: string): Set<string> => new Set([
    ...(highlights.get(layerId) ?? []),
    ...(inspectionHighlights.get(layerId) ?? []),
  ])

  function featureWithinFrame(state: MapContainerState, layerId: string, feature: { properties?: Record<string, unknown> | null }): boolean {
    if (timeFrame === null) return true
    const binding = state.layers.get(layerId)?.style?.timeBinding
    if (binding === undefined) return true
    const raw = feature.properties?.[binding.timeField]
    const timeMs = typeof raw === 'string' ? Date.parse(raw) : Number.NaN
    return Number.isFinite(timeMs) && timeMs >= timeFrame.startMs && timeMs < timeFrame.endMs
  }

  function renderToken(record: MapLayerRecord): string {
    const dataToken = record.data !== undefined
      ? (record.displayDigest ?? contentDigestOf(record.data))
      : record.dataRef !== undefined
        ? `pending:${record.dataRef.digest}`
        : `imagery:${record.imagery?.urlTemplate ?? 'none'}`
    const streamToken = record.stream === undefined
      ? 'none'
      : `${record.stream.mode}:${record.stream.revision}:${record.stream.paused ? 'paused' : 'live'}`
    return `${dataToken}|${record.style?.styleVersion ?? 'plain'}|${record.symbol?.symbolVersion ?? 'plain'}|${record.overrides?.overridesVersion ?? 'plain'}|${record.terrain?.revision ?? 'none'}|${streamToken}|${timeFrame === null ? 'all' : `${timeFrame.index}:${timeFrame.startMs}-${timeFrame.endMs}`}`
  }

  function ensureSourceDescriptor(state: MapContainerState): void {
    const legacyOnly = state.basemap === null && !state.imageryDisplay.labelsVisible && state.imageryDisplay.earlySource === null
    if (legacyOnly) {
      sourceRequest?.controller.abort()
      if (sourceRetry !== undefined) clearTimeout(sourceRetry)
      sourceRetry = undefined
      sourceRequest = undefined
      sourceDescriptor = undefined
      sourceErrorKey = undefined
      sourceKey = 'legacy'
      sourceFailures = 0
      sourceFailure = null
      notifySourceFailure()
      resetTileFailure()
      return
    }
    const key = JSON.stringify([state.basemap, state.imageryDisplay, state.mode, viewEngineKey(state.view.wkid)])
    if (sourceKey === key && (sourceDescriptor !== undefined || sourceRequest !== undefined || sourceErrorKey === key)) return
    sourceRequest?.controller.abort()
    sourceFailure = null
    notifySourceFailure()
    if (sourceRetry !== undefined) clearTimeout(sourceRetry)
    sourceRetry = undefined
    sourceDescriptor = undefined
    sourceErrorKey = undefined
    sourceKey = key
    const controller = new AbortController()
    sourceRequest = { key, controller }
    const reader = shared.hooks.loadRenderDescriptor
    if (reader === undefined) {
      sourceErrorKey = key
      return
    }
    void reader(shared.sessionId, controller.signal).then(descriptor => {
      if (shared.disposed || sourceRequest?.key !== key || controller.signal.aborted) return
      sourceDescriptor = descriptor
      sourceRequest = undefined
      sourceErrorKey = undefined
      sourceFailures = 0
      sourceFailure = null
      notifySourceFailure()
      if (sourceRetry !== undefined) clearTimeout(sourceRetry)
      sourceRetry = undefined
      shared.renderKey = undefined
      deps.applyCurrentState()
    }).catch(() => {
      const request = sourceRequest
      if (shared.disposed || request?.key !== key || controller.signal.aborted) return
      sourceRequest = undefined
      sourceErrorKey = key
      sourceFailure = 'error'
      notifySourceFailure()
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(sourceFailures, 5))
      sourceFailures += 1
      sourceRetry = scheduleSourceRetry(() => {
        if (shared.disposed || sourceErrorKey !== key) return
        sourceErrorKey = undefined
        sourceFailure = 'retrying'
        notifySourceFailure()
        shared.renderKey = undefined
        deps.applyCurrentState()
      }, delay)
      shared.renderKey = undefined
      deps.applyCurrentState()
    })
  }

  function syncSourceCarriers(map: EsriMap, state: MapContainerState): MapRenderFailure[] {
    ensureSourceDescriptor(state)
    const key = JSON.stringify([state.basemap, state.imageryDisplay, state.mode, viewEngineKey(state.view.wkid)])
    const legacyOnly = state.basemap === null && !state.imageryDisplay.labelsVisible && state.imageryDisplay.earlySource === null
    const descriptor = sourceKey === key ? sourceDescriptor : undefined
    const identityOf = (layer: SourceRenderLayer): string => JSON.stringify([sourceRetryEpoch, layer])
    const reconcile = (
      carrier: SourceCarrier | undefined,
      previous: string | undefined,
      identity: string | undefined,
      create: () => SourceCarrier,
      opacity: number,
    ): SourceCarrier | undefined => {
      if (carrier !== undefined && (identity === undefined || identity !== previous)) {
        map.remove(carrier)
        carrier.destroy()
        carrier = undefined
      }
      if (identity === undefined) return undefined
      if (carrier === undefined) {
        carrier = create()
        map.add(carrier)
      }
      if (carrier.opacity !== opacity) carrier.opacity = opacity
      return carrier
    }
    const early = descriptor?.earlyImagery ?? null
    const base = descriptor?.basemap
    const labels = descriptor?.labels ?? null
    const nextEarlyIdentity = state.imageryDisplay.earlyVisible && early !== null ? identityOf(early) : undefined
    const nextBaseIdentity = !state.imageryDisplay.recentVisible ? undefined
      : legacyOnly ? JSON.stringify([sourceRetryEpoch, 'legacy', state.mode, viewEngineKey(state.view.wkid)])
        : base === undefined ? undefined : identityOf(base)
    const nextLabelIdentity = state.imageryDisplay.labelsVisible && labels !== null ? identityOf(labels) : undefined
    earlySourceCarrier = reconcile(earlySourceCarrier, earlySourceIdentity, nextEarlyIdentity, () => sourceCarrierOf(early!), 1)
    earlySourceIdentity = nextEarlyIdentity
    baseSourceCarrier = reconcile(baseSourceCarrier, baseSourceIdentity, nextBaseIdentity,
      () => legacyOnly ? legacyCarrier(viewEngineKey(state.view.wkid)) : sourceCarrierOf(base!), state.imageryDisplay.recentOpacity)
    baseSourceIdentity = nextBaseIdentity
    labelSourceCarrier = reconcile(labelSourceCarrier, labelSourceIdentity, nextLabelIdentity, () => sourceCarrierOf(labels!), 1)
    labelSourceIdentity = nextLabelIdentity
    const carriers = [earlySourceCarrier, baseSourceCarrier, labelSourceCarrier].filter((carrier): carrier is SourceCarrier => carrier !== undefined)
    carriers.forEach((carrier, index) => {
      if (map.layers.indexOf(carrier) !== index) map.reorder(carrier, index)
    })
    const failures: MapRenderFailure[] = []
    if (state.imageryDisplay.earlyVisible && earlySourceCarrier === undefined) failures.push({ layerId: 'early-imagery', code: 'BASEMAP_FAILED' })
    if (state.imageryDisplay.recentVisible && baseSourceCarrier === undefined) failures.push({ layerId: 'basemap', code: 'BASEMAP_FAILED' })
    const labelsRequired = state.basemap === null || state.basemap.labels !== null
    if (state.imageryDisplay.labelsVisible && labelsRequired && labelSourceCarrier === undefined) {
      failures.push({ layerId: 'labels', code: 'BASEMAP_FAILED' })
    }
    if (!legacyOnly && descriptor === undefined && failures.length === 0) failures.push({ layerId: 'basemap', code: 'BASEMAP_FAILED' })
    return failures
  }

  function carrierKindOf(record: MapLayerRecord): AppliedLayer['kind'] {
    if (record.imagery !== undefined) return 'tile'
    if (record.symbol !== undefined && record.symbol.presentation === 'heatmap') return 'heatmap'
    return 'graphics'
  }

  function heatmapCarrierOf(record: MapLayerRecord): FeatureLayer {
    const block = record.symbol !== undefined && record.symbol.presentation === 'heatmap' ? record.symbol.heatmap : undefined
    const sr = SpatialReference.WGS84
    const features = (record.data as { features?: { geometry?: { type?: string; coordinates?: unknown } | null; properties?: Record<string, unknown> | null }[] } | undefined)?.features ?? []
    const source = features.map((feature, index) => {
      const [x, y] = (feature.geometry?.coordinates ?? [0, 0]) as [number, number]
      const weight = block?.field === undefined ? undefined : feature.properties?.[block.field]
      return new Graphic({
        geometry: new Point({ longitude: x, latitude: y, spatialReference: sr }),
        attributes: {
          __fid: index + 1,
          ...(block?.field === undefined || typeof weight !== 'number' ? {} : { [block.field]: weight }),
        },
      })
    })
    return new FeatureLayer({
      title: record.name,
      source,
      objectIdField: '__fid',
      fields: [
        { name: '__fid', type: 'oid' },
        ...(block?.field === undefined ? [] : [{ name: block.field, type: 'double' as const }]),
      ],
      ...(block === undefined ? {} : { renderer: heatmapRendererOf(block) }),
    })
  }

  function syncLayer(live: AppliedLayer, record: MapLayerRecord, state: MapContainerState): void {
    const token = renderToken(record)
    if (dataTokens.get(record.id) === token) return
    deps.clearHoverForLayer(record.id)
    switch (live.kind) {
      case 'tile': {
        const carrier = live.carrier as WebTileLayer
        if (record.imagery !== undefined) {
          carrier.urlTemplate = record.imagery.urlTemplate
          carrier.copyright = record.imagery.attribution ?? ''
        }
        dataTokens.set(record.id, token)
        return
      }
      case 'heatmap': {
        const carrier = live.carrier as FeatureLayer
        const fresh = heatmapCarrierOf(record)
        carrier.source = fresh.source
        if (record.symbol !== undefined && record.symbol.presentation === 'heatmap') {
          carrier.renderer = heatmapRendererOf(record.symbol.heatmap)
        }
        dataTokens.set(record.id, token)
        live.entries = []
        return
      }
      case 'graphics':
        break
    }
    const graphics = live.carrier as GraphicsLayer
    graphics.removeAll()
    if (record.data === undefined) {
      dataTokens.set(record.id, token)
      live.entries = []
      return
    }
    const style = record.style ?? null
    const symbol = singleSymbolOf(record)
    const overrides = overrideTableOf(record.overrides)
    const legendColor = record.legend?.symbol.color
    const sr = SpatialReference.WGS84
    const entries: AppliedGraphic[] = []
    const casings: Graphic[] = []
    const selected = highlightIds(record.id)
    for (const [index, feature] of record.data.features.entries()) {
      if (!featureWithinFrame(state, record.id, feature)) continue
      const geometry = feature.geometry as { type?: string; coordinates?: unknown } | null
      if (geometry === null || geometry === undefined) continue
      const g = (() => {
        if (geometry.type === 'Point') {
          const [x, y] = geometry.coordinates as [number, number]
          if (record.terrain !== undefined) {
            const elevation = feature.properties?.[record.terrain.elevationField]
            return new Point({
              longitude: x,
              latitude: y,
              ...(typeof elevation === 'number' ? { z: elevation } : {}),
              spatialReference: sr,
            })
          }
          return new Point({ longitude: x, latitude: y, spatialReference: sr })
        }
        if (geometry.type === 'LineString') {
          return new Polyline({ paths: [geometry.coordinates as number[][]], spatialReference: sr })
        }
        if (geometry.type === 'Polygon') {
          return new Polygon({ rings: geometry.coordinates as number[][][], spatialReference: sr })
        }
        return undefined
      })()
      if (g === undefined) continue
      const classified: ClassifiedValue = style === null
        ? 'missing'
        : classifyValue(style, measureValueOf(feature.properties ?? null, style))
      const id = featureIdOf(feature as { id?: unknown }, index)
      const symbolSpec = symbolFor(
        geometry.type as 'Point' | 'LineString' | 'Polygon',
        style,
        classified,
        selected.has(id),
        symbol,
        record.symbol !== undefined,
        overrides.get(id),
        legendColor,
      )
      const attributes = graphicAttributesOf(feature.properties, id)
      const graphic = new Graphic({
        geometry: g,
        attributes,
        ...(symbolSpec === undefined ? {} : { symbol: symbolSpec }),
      })
      if (geometry.type === 'LineString') {
        const casing = casingFor(symbolSpec)
        if (casing !== undefined) casings.push(new Graphic({ geometry: g, attributes, symbol: casing }))
      }
      const anchor = labelAnchorOf(geometry)
      entries.push({ id, geometryType: geometry.type as AppliedGraphic['geometryType'], classified, graphic, anchor, bbox: featureBoundsOf(geometry, anchor) })
    }
    for (const casing of casings) graphics.add(casing)
    for (const entry of entries) graphics.add(entry.graphic)
    live.entries = entries
    dataTokens.set(record.id, token)
  }

  function applyLayers(view: MapView | SceneView, state: MapContainerState): MapRenderFailure[] {
    const failures: MapRenderFailure[] = []
    const map = view.map
    if (map == null) return [{ layerId: null, code: 'VIEW_FAILED' }]
    for (const record of state.layers.values()) {
      try {
        const kind = carrierKindOf(record)
        let live = layerByName.get(record.id)
        if (live !== undefined && live.kind !== kind) {
          map.remove(live.carrier)
          live.carrier.destroy()
          layerByName.delete(record.id)
          dataTokens.delete(record.id)
          live = undefined
        }
        if (live === undefined) {
          const carrier = kind === 'tile'
            ? new WebTileLayer({ title: record.name, urlTemplate: record.imagery?.urlTemplate ?? '', copyright: record.imagery?.attribution ?? '' })
            : kind === 'heatmap'
              ? heatmapCarrierOf(record)
              : new GraphicsLayer({ title: record.name })
          map.add(carrier)
          live = { kind, carrier, name: record.name, entries: [] }
          layerByName.set(record.id, live)
        }
        if (live.carrier.visible !== record.visible) live.carrier.visible = record.visible
        if (live.carrier.opacity !== record.opacity) live.carrier.opacity = record.opacity
        syncLayer(live, record, state)
      } catch {
        dataTokens.delete(record.id)
        failures.push({ layerId: record.id, code: 'LAYER_FAILED' })
      }
    }
    for (const [id, live] of layerByName) {
      if (!state.layers.has(id)) {
        map.remove(live.carrier)
        live.carrier.destroy()
        layerByName.delete(id)
        dataTokens.delete(id)
        highlights.delete(id)
        inspectionHighlights.delete(id)
      }
    }
    const wanted = [...state.layers.keys()].map(id => layerByName.get(id)?.carrier).filter(carrier => carrier !== undefined)
    const slots = wanted.map(carrier => map.layers.indexOf(carrier)).sort((left, right) => left - right)
    wanted.forEach((carrier, at) => {
      const slot = slots[at]
      if (slot !== undefined && map.layers.indexOf(carrier) !== slot) map.reorder(carrier, slot)
    })
    return failures
  }

  function applyAoi(view: MapView | SceneView, state: MapContainerState): void {
    const map = view.map
    if (map == null) return
    const ring = state.aoi?.ring
    const ringKey = ring === undefined ? 'null' : JSON.stringify(ring)
    if (aoiLive !== undefined && aoiLive.ringKey === ringKey) return
    if (aoiLive !== undefined) {
      map.remove(aoiLive.graphics)
      aoiLive.graphics.destroy()
      aoiLive = undefined
    }
    if (ring === undefined || ring.length < 3) return
    const graphics = new GraphicsLayer({ title: state.aoi?.name ?? 'aoi' })
    map.add(graphics)
    const closed = [...ring.map(point => [point[0], point[1]] as number[]), [ring[0]![0], ring[0]![1]]]
    const polygon = new Polygon({ rings: [closed], spatialReference: SpatialReference.WGS84 })
    graphics.add(new Graphic({
      geometry: polygon,
      symbol: new SimpleFillSymbol({
        color: [0, 0, 0, 0],
        outline: { color: AOI_OUTLINE.color, width: AOI_OUTLINE.widthPx, style: 'dash' },
      }) as ArcgisSymbol,
    }))
    aoiLive = { graphics, ringKey }
  }

  function placeLabelsNow(): void {
    const view = shared.mapView
    const state = shared.getState()
    if (view === undefined || view.destroyed || state === undefined || view.map == null) return
    const width = view.width
    const height = view.height
    if (!(width > 0 && height > 0)) return
    const zoom = view.zoom >= 0 ? view.zoom : zoomFromScale(view.scale)
    const candidates: LabelCandidate[] = []
    const ids = [...state.layers.keys()].reverse()
    for (const id of ids) {
      const record = state.layers.get(id)
      const live = layerByName.get(id)
      if (record === undefined || live === undefined || live.kind !== 'graphics' || !record.visible) continue
      if (!labelZoomAdmits(record, zoom)) continue
      const field = labelFieldOf(record, live.entries)
      if (field === null) continue
      const labelSymbol = singleSymbolOf(record)
      const symbolColor = labelSymbol?.point?.color ?? labelSymbol?.line?.color ?? labelSymbol?.fill?.color
      const color = symbolColor === undefined ? LABEL_TEXT_COLOR : shadeOf(symbolColor, LABEL_SHADE)
      for (const entry of live.entries) {
        if (entry.anchor === null) continue
        const text = labelTextOf(entry.graphic.attributes as Record<string, unknown> | null, field)
        if (text === null) continue
        const screen = view.toScreen(new Point({ longitude: entry.anchor.lon, latitude: entry.anchor.lat, spatialReference: SpatialReference.WGS84 }))
        if (screen == null) continue
        const marker = entry.graphic.symbol as { size?: unknown } | null
        candidates.push({
          key: `${id}:${entry.id}`, text, kind: entry.anchor.kind, x: screen.x, y: screen.y,
          markerPx: typeof marker?.size === 'number' ? marker.size : 0,
          color,
          lon: entry.anchor.lon,
          lat: entry.anchor.lat,
        })
      }
    }
    const placed = placeLabels(candidates, { width, height })
    const clusters = clusterUnplaced(placed, candidates, { width, height })
    if (labelOverlay === undefined && shared.holder !== undefined) {
      labelOverlay = createLabelOverlay(shared.holder, {
        ...(shared.hooks.labelClusterCopy === undefined ? {} : { clusterCopy: shared.hooks.labelClusterCopy }),
        onClusterClick: badge => deps.zoomToCluster(badge),
      })
    }
    labelOverlay?.render(placed, clusters)
    placedLabelCount = placed.length
  }

  function setHighlight(layerId: string, ids: ReadonlySet<string>, source: 'selection' | 'inspection' = 'selection'): void {
    const live = layerByName.get(layerId)
    if (live === undefined) return
    ;(source === 'inspection' ? inspectionHighlights : highlights).set(layerId, new Set(ids))
    const state = shared.getState()
    const record = state?.layers.get(layerId)
    if (state === undefined || record === undefined) return
    if (live.kind !== 'graphics') return
    const symbol = singleSymbolOf(record)
    const overrides = overrideTableOf(record.overrides)
    const legendColor = record.legend?.symbol.color
    const selected = highlightIds(layerId)
    for (const entry of live.entries) {
      const resolved = symbolFor(
        entry.geometryType,
        record.style ?? null,
        entry.classified,
        selected.has(entry.id),
        symbol,
        record.symbol !== undefined,
        overrides.get(entry.id),
        legendColor,
      )
      if (resolved === undefined) continue
      entry.graphic.symbol = resolved
    }
    deps.invalidateActiveRender()
    deps.applyCurrentState()
  }

  function clearForDestroy(liveMaps: ReadonlySet<EsriMap>): void {
    if (aoiLive !== undefined) {
      for (const map of liveMaps) map.remove(aoiLive.graphics)
      aoiLive.graphics.destroy()
      aoiLive = undefined
    }
    for (const live of layerByName.values()) {
      for (const map of liveMaps) map.remove(live.carrier)
      live.carrier.destroy()
    }
    layerByName.clear()
    for (const carrier of [baseSourceCarrier, labelSourceCarrier, earlySourceCarrier]) {
      if (carrier === undefined) continue
      for (const map of liveMaps) map.remove(carrier)
      carrier.destroy()
    }
    baseSourceCarrier = undefined
    labelSourceCarrier = undefined
    earlySourceCarrier = undefined
    baseSourceIdentity = undefined
    labelSourceIdentity = undefined
    earlySourceIdentity = undefined
    highlights.clear()
    inspectionHighlights.clear()
    labelOverlay?.dispose()
    labelOverlay = undefined
    placedLabelCount = 0
    dataTokens.clear()
    sourceFailure = null
    resetTileFailure()
  }

  return {
    layerByName,
    highlights,
    inspectionHighlights,
    highlightIds,
    tileInterceptor,
    renderToken,
    syncSourceCarriers,
    applyLayers,
    applyAoi,
    placeLabelsNow,
    setHighlight,
    clearForDestroy,
    getTimeFrame: (): ActiveTimeFrame | null => timeFrame,
    setTimeFrame: (next: ActiveTimeFrame | null): void => {
      timeFrame = next
    },
    getAoiLive: () => aoiLive,
    getLabelOverlay: (): LabelOverlay | undefined => labelOverlay,
    getPlacedLabelCount: (): number => placedLabelCount,
    getSourceDescriptor: (): MapSourceRenderDescriptor | undefined => sourceDescriptor,
    getSourceFailure: (): 'error' | null => sourceFailure === null ? tileFailure : 'error',
    getCombinedSourceFailure: (): 'error' | 'retrying' | null => sourceFailure ?? tileFailure,
    getBaseSourceCarrier: (): SourceCarrier | undefined => baseSourceCarrier,
    getLabelSourceCarrier: (): SourceCarrier | undefined => labelSourceCarrier,
    getEarlySourceCarrier: (): SourceCarrier | undefined => earlySourceCarrier,
    retrySource: (): void => {
      if (shared.disposed) return
      sourceRequest?.controller.abort()
      if (sourceRetry !== undefined) clearTimeout(sourceRetry)
      sourceRetry = undefined
      sourceErrorKey = undefined
      sourceFailures = 0
      sourceFailure = null
      resetTileFailure()
      notifySourceFailure()
      sourceKey = undefined
      sourceRetryEpoch += 1
      shared.renderKey = undefined
      deps.applyCurrentState()
    },
    disposeSourceRequests: (): void => {
      sourceRequest?.controller.abort()
      if (sourceRetry !== undefined) clearTimeout(sourceRetry)
      sourceRetry = undefined
    },
  }
}
