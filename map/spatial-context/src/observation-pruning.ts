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
  offloaded?: boolean
}

interface PruningCursor {
  generation: number
  position: number
  observations: ObservationEntry[]
  activeComparisonIds: readonly [string, string] | undefined
}

const pruningCursors = new WeakMap<Session, PruningCursor>()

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

function advanceCursor(session: Session): PruningCursor {
  const surface = session.surface
  const generation = surface.contentGeneration
  let cursor = pruningCursors.get(session)
  if (cursor === undefined || cursor.generation !== generation) {
    cursor = {
      generation,
      position: 0,
      observations: [],
      activeComparisonIds: undefined,
    }
    pruningCursors.set(session, cursor)
  }

  const nodes = surface.nodes
  for (; cursor.position < nodes.length; cursor.position += 1) {
    const seq = nodes[cursor.position]
    if (seq === undefined) continue
    const event = session.eventAt(seq)
    if (event === undefined || event.type !== 'tool/result') continue
    const meta = event.data.meta
    if (!isPlainRecord(meta) || typeof meta.kind !== 'string' || !isPlainRecord(meta.record)) continue

    if (meta.kind === OBSERVATION_META_KIND && typeof meta.record.observationId === 'string') {
      cursor.observations.push({ seq, observationId: meta.record.observationId })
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

/**
 * Validate and resolve observation pruning configuration over defaults.
 * @param input - optional partial configuration.
 * @returns resolved configuration with defaults applied.
 * @throws {Error} when `maxRetainedObservations` is not a positive integer.
 */
export function resolveObservationPruningConfig(
  input: ObservationPruningConfig | undefined,
): ResolvedObservationPruningConfig {
  const enabled = input?.enabled ?? true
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
 * comparison. Uses a per-session incremental surface cursor and never modifies
 * `user/message` events.
 * @param session - active agent session.
 * @param config - resolved pruning configuration.
 * @returns counts of newly offloaded observation events and image blocks.
 */
export function pruneSupersededObservationImages(
  session: Session,
  config: ResolvedObservationPruningConfig,
): ObservationPruningSummary {
  if (!config.enabled) return { offloadedObservations: 0, offloadedImages: 0 }

  const cursor = advanceCursor(session)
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
    const event = session.eventAt(entry.seq)
    if (event === undefined || event.type !== 'tool/result') {
      entry.offloaded = true
      continue
    }
    const derived = session.deriveEventMessage(event)
    if (derived == null) {
      entry.offloaded = true
      continue
    }
    const imageIndexes = collectUnOffloadedImageIndexes(derived.content)
    entry.offloaded = true
    if (imageIndexes.length === 0) continue
    targets.push({ seq: entry.seq, imageIndexes })
    offloadedImages += imageIndexes.length
  }

  if (targets.length === 0) return { offloadedObservations: 0, offloadedImages: 0 }
  session.append('image/offload', { targets })
  return { offloadedObservations: targets.length, offloadedImages }
}
