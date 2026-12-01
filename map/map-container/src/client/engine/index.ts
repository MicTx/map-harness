/** Public browser-plane engine adapter contracts and built-in engine factories. */
export {
  DEFAULT_MAP_ENGINE_ID,
  HEADLESS_VECTOR_ENGINE_ID,
  createMapEngineRegistry,
  type MapEngineAdapter,
  type MapEngineCapabilities,
  type MapEngineId,
  type MapEngineLoader,
  type MapEngineRegistry,
} from './adapter.ts'
export {
  ARCGIS_ENGINE_CAPABILITIES,
  createArcgisEngineAdapter,
  type ArcgisOccurrenceOptions,
} from './arcgis-adapter.ts'
export {
  VECTOR_TILE_HEADLESS_CAPABILITIES,
  createVectorTileHeadlessAdapter,
  describeHeadlessLayers,
  type VectorTileHeadlessOptions,
  type VectorTileLayerDescriptor,
} from './vector-tile-adapter.ts'
