/** Cancellable SDK loading for one session-bound map body. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MapContainerState } from '../registry.ts'
import type { MapOccurrence } from './face.ts'
import type { createMapOccurrence } from './occurrence.ts'
import { DEFAULT_MAP_ENGINE_ID, HEADLESS_VECTOR_ENGINE_ID, type MapEngineAdapter, type MapEngineId } from './engine/adapter.ts'
import { createArcgisEngineAdapter } from './engine/arcgis-adapter.ts'
import { createVectorTileHeadlessAdapter, type VectorTileHeadlessOptions } from './engine/vector-tile-adapter.ts'

/** Shape returned by the lazy `client.occurrence.js` chunk loader. */
export interface MapOccurrenceChunkModule {
  readonly createMapOccurrence: typeof createMapOccurrence
  readonly arcgisEngineAdapter?: MapEngineAdapter<Parameters<typeof createMapOccurrence>[3]>
}

/** The component's captured Session and callbacks for one load attempt. */
export interface MapOccurrenceMount {
  readonly sessionId: SessionId
  readonly occurrenceKey: string
  readonly holder: HTMLDivElement
  /** Optional rendering engine selector; defaults to `'arcgis-core'`. */
  readonly engine?: MapEngineId
  /** Optional explicit adapter instance overriding `engine` and `load`. */
  readonly adapter?: MapEngineAdapter<Parameters<typeof createMapOccurrence>[3]> | MapEngineAdapter<VectorTileHeadlessOptions>
  /** @returns the latest projection of this Session, including updates during SDK loading. */
  readonly getState: () => MapContainerState | undefined
  /** @returns the lazy SDK module. */
  readonly load: () => Promise<MapOccurrenceChunkModule>
  readonly options?: Parameters<typeof createMapOccurrence>[3]
  /** @param occurrence - mounted instance, owned until the returned disposer runs. */
  readonly onReady: (occurrence: MapOccurrence) => void
  /** Report an SDK load or mount failure while the component remains mounted. */
  readonly onError: () => void
}

/**
 * Load and mount a Session's map; cancellation before import completion creates no instance.
 * @param input - captured identity and component-owned callbacks.
 * @returns an idempotent disposer, including partial initialization cleanup.
 */
export function mountMapOccurrence(input: MapOccurrenceMount): () => void {
  let cancelled = false
  let occurrence: MapOccurrence | undefined
  const release = (): void => {
    const owned = occurrence
    occurrence = undefined
    owned?.dispose()
  }
  const resolveAdapter = async (): Promise<
    MapEngineAdapter<Parameters<typeof createMapOccurrence>[3]> | MapEngineAdapter<VectorTileHeadlessOptions>
  > => {
    if (input.adapter !== undefined) return input.adapter
    if (input.engine === HEADLESS_VECTOR_ENGINE_ID) {
      return createVectorTileHeadlessAdapter()
    }
    const engine = input.engine ?? DEFAULT_MAP_ENGINE_ID
    if (engine !== DEFAULT_MAP_ENGINE_ID) {
      throw new Error(`Unsupported map engine "${String(engine)}"`)
    }
    const mod = await input.load()
    return mod.arcgisEngineAdapter ?? createArcgisEngineAdapter(mod.createMapOccurrence)
  }
  void resolveAdapter().then(adapter => {
    if (cancelled) return
    occurrence = adapter.id === HEADLESS_VECTOR_ENGINE_ID
      ? adapter.createOccurrence(input.getState, input.sessionId, input.occurrenceKey, {
        ...(input.options?.onViewport === undefined ? {} : { onViewport: input.options.onViewport }),
        ...(input.options?.onControlError === undefined ? {} : { onControlError: input.options.onControlError }),
      })
      : adapter.createOccurrence(input.getState, input.sessionId, input.occurrenceKey, input.options)
    occurrence.mount(input.holder)
    input.onReady(occurrence)
  }).catch((_loadOrMountError: unknown) => {
    release()
    if (!cancelled) input.onError()
  })
  return () => {
    if (cancelled) return
    cancelled = true
    release()
  }
}
