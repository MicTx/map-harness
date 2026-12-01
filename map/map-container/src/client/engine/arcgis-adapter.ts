/** Thin ArcGIS adapter factory kept free of top-level `@arcgis/core` imports so `client.occurrence.js` stays lazy. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MapContainerState } from '../../registry.ts'
import type { createMapOccurrence } from '../occurrence.ts'
import { DEFAULT_MAP_ENGINE_ID, type MapEngineAdapter, type MapEngineCapabilities } from './adapter.ts'

/** Declared capabilities for the default `@arcgis/core` MapView/SceneView engine. */
export const ARCGIS_ENGINE_CAPABILITIES: MapEngineCapabilities = Object.freeze({
  supports3D: true,
  supportsVectorTiles: true,
  headless: false,
  supportsAnnotations: true,
})

/** Options accepted by the default ArcGIS `MapOccurrence` factory. */
export type ArcgisOccurrenceOptions = Parameters<typeof createMapOccurrence>[3]

/**
 * Wrap the lazy `@arcgis/core` `createMapOccurrence` factory in a `MapEngineAdapter`.
 * @param factory - occurrence factory resolved from the lazy `client.occurrence.js` chunk.
 * @returns `MapEngineAdapter` backed by `@arcgis/core`.
 */
export function createArcgisEngineAdapter(
  factory: typeof createMapOccurrence,
): MapEngineAdapter<ArcgisOccurrenceOptions> {
  return {
    id: DEFAULT_MAP_ENGINE_ID,
    label: 'ArcGIS Core',
    capabilities: ARCGIS_ENGINE_CAPABILITIES,
    createOccurrence(
      getState: () => MapContainerState | undefined,
      sessionId: SessionId,
      occurrenceKey: string,
      options?: ArcgisOccurrenceOptions,
    ) {
      return factory(getState, sessionId, occurrenceKey, options)
    },
  }
}
