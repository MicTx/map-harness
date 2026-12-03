/**
 * Deterministic `map_observe` image pruning for `@map-harness/spatial-context`:
 * keeps the newest visual observation(s) and any observation pair cited by the
 * active `map_compare_views` comparison live while offloading superseded
 * `map_observe` screenshots through upstream `image/offload` events. User
 * uploaded images (`user/message`) are never touched.
 * @module @map-harness/spatial-context/observation-pruning
 */
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type {
  MAP_OBSERVATION_META_KIND as MapObservationMetaKind,
  VISUAL_COMPARISON_META_KIND as VisualComparisonMetaKind,
} from '@map-harness/map-container'

/** Wire target for upstream `image/offload` events. */
interface ObservationImageOffloadTarget {
  seq: SessionSeq
  imageIndexes: number[]
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Upstream `image/offload` durable event payload. */
    'image/offload': { targets: ObservationImageOffloadTarget[] }
  }
}

// Wire-literal type assertions keep `@map-harness/map-container` type-only so
// `agent.js` never bundles runtime native addons such as `sharp`.
const OBSERVATION_META_KIND: typeof MapObservationMetaKind = 'map-observation'
const COMPARISON_META_KIND: typeof VisualComparisonMetaKind = 'map-visual-comparison'

/** Default number of most-recent `map_observe` results whose images remain live. */
export const DEFAULT_MAX_RETAINED_OBSERVATIONS = 1

/** Optional configuration controlling deterministic observation image pruning. */
export interface ObservationPruningConfig {
  /** Whether automatic pruning runs during `agent/pre-step` (`true` by default). */
  readonly enabled?: boolean
  /** Number of latest `map_observe` results retained un-offloaded (`1` by default). */
  readonly maxRetainedObservations?: number
}

/** Validated observation pruning settings with resolved defaults. */
export interface ResolvedObservationPruningConfig {
  readonly enabled: boolean
  readonly maxRetainedObservations: number
}

/** Outcome summary of one {@link pruneSupersededObservationImages} pass. */
export interface ObservationPruningSummary {
  /** Number of `tool/result` observation events newly offloaded in this pass. */
  readonly offloadedObservations: number
  /** Total image block occurrences offloaded across those events. */
  readonly offloadedImages: number
}

interface ObservationEntry {
  readonly seq: SessionSeq
  readonly observationId: string
  readonly imageIndexes: readonly number[]
  offloaded?: boolean
}

interface PruningCursor {
  generation: number
  position: number
  observations: ObservationEntry[]
  activeComparisonIds: readonly [string, string] | undefined
}

/** Per-context incremental cursor tracker for {@link pruneSupersededObservationImages}. */
export interface ObservationPruningTracker {
  /** Advance cursors for one session and offload superseded observation images. */
  prune(session: Session, config: ResolvedObservationPruningConfig): ObservationPruningSummary
  /** Drop all retained per-session cursors when the owning plugin disposes. */
  clear(): void
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function collectUnOffloadedImageIndexes(content: readonly ContentBlock[]): number[] {
  const indexes: number[] = []
  let imageIndex = 0
  for (const block of content) {
    if (block.type === 'image') {
      if (block.offloaded !== true) indexes.push(imageIndex)
      imageIndex += 1
    }
  }
  return indexes
}

function advanceCursor(cursors: WeakMap<Session, PruningCursor>, session: Session): PruningCursor {
  const surface = session.surface
  const generation = surface.contentGeneration
  let cursor = cursors.get(session)
  if (cursor === undefined || cursor.generation !== generation) {
    cursor = {
      generation,
      position: 0,
      observations: [],
      activeComparisonIds: undefined,
    }
    cursors.set(session, cursor)
  }

  const nodes = surface.nodes
  for (; cursor.position < nodes.length; cursor.position += 1) {
    const seq = nodes[cursor.position]
    if (seq === undefined) continue
    // Session exposes no non-deprecated surface visitor for tool/result metadata; cursor caches un-offloaded image indexes per seq.
    const event = session.eventAt(seq)
    if (event === undefined || event.type !== 'tool/result') continue
    const meta = event.data.meta
    if (!isPlainRecord(meta) || typeof meta.kind !== 'string' || !isPlainRecord(meta.record)) continue

    if (meta.kind === OBSERVATION_META_KIND && typeof meta.record.observationId === 'string') {
      const derived = session.deriveEventMessage(event)
      const imageIndexes = derived == null ? [] : collectUnOffloadedImageIndexes(derived.content)
      cursor.observations.push({
        seq,
        observationId: meta.record.observationId,
        imageIndexes,
        offloaded: imageIndexes.length === 0,
      })
      continue
    }

    if (
      meta.kind === COMPARISON_META_KIND
      && typeof meta.record.beforeObservationId === 'string'
      && typeof meta.record.afterObservationId === 'string'
    ) {
      cursor.activeComparisonIds = [meta.record.beforeObservationId, meta.record.afterObservationId]
    }
  }

  return cursor
}

function pruneWithCursors(
  cursors: WeakMap<Session, PruningCursor>,
  session: Session,
  config: ResolvedObservationPruningConfig,
): ObservationPruningSummary {
  if (!config.enabled) return { offloadedObservations: 0, offloadedImages: 0 }

  const cursor = advanceCursor(cursors, session)
  if (cursor.observations.length <= config.maxRetainedObservations) {
    return { offloadedObservations: 0, offloadedImages: 0 }
  }

  const keepFromIndex = Math.max(0, cursor.observations.length - config.maxRetainedObservations)
  const protectedIds = new Set<string>(cursor.activeComparisonIds ?? [])
  const targets: ObservationImageOffloadTarget[] = []
  let offloadedImages = 0

  for (let index = 0; index < keepFromIndex; index += 1) {
    const entry = cursor.observations[index]
    if (entry === undefined || entry.offloaded === true || protectedIds.has(entry.observationId)) continue
    entry.offloaded = true
    if (entry.imageIndexes.length === 0) continue
    targets.push({ seq: entry.seq, imageIndexes: [...entry.imageIndexes] })
    offloadedImages += entry.imageIndexes.length
  }

  if (targets.length === 0) return { offloadedObservations: 0, offloadedImages: 0 }
  session.append('image/offload', { targets })
  return { offloadedObservations: targets.length, offloadedImages }
}

/**
 * Create a per-context observation pruning tracker holding incremental session cursors.
 * @returns a tracker isolated to the caller's lifetime.
 */
export function createObservationPruningTracker(): ObservationPruningTracker {
  let cursors = new WeakMap<Session, PruningCursor>()
  return {
    prune(session: Session, config: ResolvedObservationPruningConfig): ObservationPruningSummary {
      return pruneWithCursors(cursors, session, config)
    },
    clear(): void {
      cursors = new WeakMap<Session, PruningCursor>()
    },
  }
}

/**
 * Validate and resolve observation pruning configuration over defaults.
 * @param input - optional partial configuration.
 * @returns resolved configuration with defaults applied.
 * @throws {Error} when `maxRetainedObservations` is not a positive integer.
 */
export function resolveObservationPruningConfig(
  input: ObservationPruningConfig | undefined,
): ResolvedObservationPruningConfig {
  if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) {
    throw new TypeError('observationPruning config must be a plain object')
  }
  const enabled = input?.enabled ?? true
  if (typeof enabled !== 'boolean') {
    throw new TypeError(`observationPruning.enabled must be a boolean, received ${String(enabled)}`)
  }
  const maxRetainedObservations = input?.maxRetainedObservations ?? DEFAULT_MAX_RETAINED_OBSERVATIONS
  if (!Number.isSafeInteger(maxRetainedObservations) || maxRetainedObservations < 1) {
    throw new Error(`observationPruning.maxRetainedObservations must be a positive integer, received ${String(maxRetainedObservations)}`)
  }
  return { enabled, maxRetainedObservations }
}

/**
 * Deterministically offload superseded `map_observe` screenshots from the active
 * session surface while retaining the newest {@link ResolvedObservationPruningConfig.maxRetainedObservations}
 * observation(s) and any observations cited by the latest active `map_compare_views`
 * comparison. Uses the supplied tracker's incremental surface cursor when provided
 * and never modifies `user/message` events.
 * @param session - active agent session.
 * @param config - resolved pruning configuration.
 * @param tracker - optional per-context tracker holding incremental session cursors.
 * @returns counts of newly offloaded observation events and image blocks.
 */
export function pruneSupersededObservationImages(
  session: Session,
  config: ResolvedObservationPruningConfig,
  tracker?: ObservationPruningTracker,
): ObservationPruningSummary {
  if (tracker !== undefined) return tracker.prune(session, config)
  return pruneWithCursors(new WeakMap<Session, PruningCursor>(), session, config)
}
