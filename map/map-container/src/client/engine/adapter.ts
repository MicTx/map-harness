/** Engine-neutral browser map adapter interface and registry (`arcgis-core` default + headless implementations). */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MapContainerState } from '../../registry.ts'
import type { MapOccurrence } from '../face.ts'

/** Default ArcGIS runtime engine identifier. */
export const DEFAULT_MAP_ENGINE_ID = 'arcgis-core'

/** Lightweight headless vector-tile adapter identifier. */
export const HEADLESS_VECTOR_ENGINE_ID = 'vector-tile-headless'

/** Built-in rendering engine identifier. */
export type MapEngineId = typeof DEFAULT_MAP_ENGINE_ID | typeof HEADLESS_VECTOR_ENGINE_ID

/** Capability flags declared by a map rendering engine implementation. */
export interface MapEngineCapabilities {
  readonly supports3D: boolean
  readonly supportsVectorTiles: boolean
  readonly headless: boolean
  readonly supportsAnnotations: boolean
}

/** Strategy interface decoupling `MapOccurrence` construction from a specific rendering SDK. */
export interface MapEngineAdapter<TOptions = unknown> {
  readonly id: MapEngineId
  readonly label: string
  readonly capabilities: MapEngineCapabilities
  /**
   * Create a session-bound map occurrence backed by this engine.
   * @param getState - live reader returning the latest map container state.
   * @param sessionId - owning session identifier.
   * @param occurrenceKey - UI container key for the mounted tab.
   * @param options - optional engine-specific lifecycle callbacks.
   * @returns a disposable `MapOccurrence` controller.
   */
  createOccurrence(
    getState: () => MapContainerState | undefined,
    sessionId: SessionId,
    occurrenceKey: string,
    options?: TOptions,
  ): MapOccurrence
}

/** Lazy or synchronous loader returning a concrete `MapEngineAdapter`. */
export type MapEngineLoader<TOptions = unknown> = () => Promise<MapEngineAdapter<TOptions>> | MapEngineAdapter<TOptions>

/** Registry mapping engine identifiers to lazy or eager adapter loaders. */
export interface MapEngineRegistry<TOptions = unknown> {
  /**
   * Register an engine loader under `id`.
   * @param id - built-in engine identifier.
   * @param loader - sync or async adapter factory.
   */
  register(id: MapEngineId, loader: MapEngineLoader<TOptions>): void
  /**
   * Resolve a registered loader by id, defaulting to `'arcgis-core'`.
   * @param id - optional requested engine identifier; defaults to `DEFAULT_MAP_ENGINE_ID`.
   * @returns registered loader for the requested engine.
   */
  resolve(id?: MapEngineId): MapEngineLoader<TOptions>
  /**
   * Check whether an engine identifier is registered.
   * @param id - engine identifier to test.
   * @returns true when registered.
   */
  has(id: MapEngineId): boolean
  /**
   * Return registered engine identifiers in insertion order.
   * @returns array of registered engine ids.
   */
  list(): readonly MapEngineId[]
  /**
   * Remove a previously registered engine loader.
   * @param id - engine identifier to remove.
   * @returns true if removed.
   */
  unregister(id: MapEngineId): boolean
}

/**
 * Create an isolated `MapEngineRegistry` pre-populated with optional initial entries.
 * @param initial - optional `[engineId, loader]` pairs to seed the registry.
 * @returns registry instance for resolving engine adapters.
 */
export function createMapEngineRegistry<TOptions = unknown>(
  initial: ReadonlyArray<readonly [MapEngineId, MapEngineLoader<TOptions>]> = [],
): MapEngineRegistry<TOptions> {
  const entries = new Map<MapEngineId, MapEngineLoader<TOptions>>(initial)
  return {
    register(id, loader) {
      entries.set(id, loader)
    },
    resolve(id = DEFAULT_MAP_ENGINE_ID) {
      const found = entries.get(id)
      if (found === undefined) {
        throw new Error(`Unknown map engine "${id}"`)
      }
      return found
    },
    has(id) {
      return entries.has(id)
    },
    list() {
      return [...entries.keys()]
    },
    unregister(id) {
      return entries.delete(id)
    },
  }
}
