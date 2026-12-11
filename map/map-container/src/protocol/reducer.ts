/**
 * Pure projection state reducers for tool calls, paired results, annotations,
 * user-initiated changes, and historical comparison preparation.
 *
 * @module @map-harness/map-container/protocol/reducer
 */
import { overridesVersionOf, type FeatureOverride, type FeatureOverrides, type SymbolStyle } from '@map-harness/map-layers'
import { initialMapInteractionState } from '../interaction-protocol.ts'
import {
  mapObservationRecordSchema,
  type MapObservationRecord,
} from '../observation-protocol.ts'
import {
  MAX_ACTIVE_VISUAL_PROPOSALS,
  VISUAL_PROPOSAL_META_KIND,
  decodeVisualProposalMeta,
  visualProposalPairingCode,
  type VisualProposalRecord,
} from '../visual-proposal-protocol.ts'
import { visualProposalLayerOf } from '../visual-proposal-layer.ts'
import { visualChangeLayerOf } from '../visual-change-layer.ts'
import { decodeVisualChangeMeta, visualChangePairingCode, type VisualChangeRecord } from '../comparison-protocol.ts'
import type { GeoJsonFeature, GeoJsonFeatureCollection, MapViewRecord } from '../registry.ts'
import type { WaybackComparison } from '../wayback-comparison.ts'
import { waybackReleaseOf } from '../wayback.ts'
import {
  ANNOTATION_FEATURE_ID,
  ANNOTATION_TIMESTAMP,
  MAP_PROJECTION_STATE_VERSION,
  MAX_ANNOTATION_FEATURES,
  MAX_ANNOTATION_TOTAL_COORDINATES,
  MAX_MAP_DIAGNOSTICS,
  MAX_MAP_LAYERS,
  MAX_MAP_OBSERVATION_HISTORY,
  MAX_MAP_OPERATION_RECORDS,
  MAX_OPERATION_SUMMARY_CHARS,
  MAX_PROJECTION_STATE_BYTES,
  MAX_VISUAL_CHANGE_CANDIDATES,
  USER_ANNOTATION_LAYER_ID,
  VISUAL_CHANGE_LAYER_ID,
  VISUAL_PROPOSAL_LAYER_ID,
  utf8ByteLength,
  type MapPendingToolName,
  SPATIAL_PIPELINE_TOOL_NAME,
} from './constants.ts'
import {
  MapChangeValidationError,
  type AgentAnnotationMeta,
  type AnnotationGeometry,
  type AnnotationUserChange,
  type BaseMapChange,
  type FeatureOverridesChangeEntry,
  type LayerStateEntry,
  type MapChange,
  type MapDiagnosticCode,
  type MapOperationPostState,
  type MapOperationRecord,
  type MapProjectedLayer,
  type MapProjectionState,
  type ObservationCandidateVerdict,
  type SettleMapResultInput,
  type StyleChangeEntry,
  type SymbolStyleChangeEntry,
  type VisualChangeUserChange,
  type VisualProposalUserChange,
} from './types.ts'
import {
  aoiDigestOf,
  applyChangeLayers,
  basemapIdentity,
  featureIdsOf,
  imageryDisplayIdentity,
  isAllPointLayer,
  layerDigestOf,
  mapChangeAllowedForTool,
  namesProtectedAnnotationLayer,
  sourceCallSeqMatches,
  stableDigestOf,
  undoTargetMatches,
  validateAnnotationGeometry,
  validateMapChangeCandidate,
} from './validation.ts'
import { changeSchema, decodeMapChangeMeta, mapProjectionStateSchema } from './schemas.ts'

function withDiagnostic(
  state: MapProjectionState,
  seq: number,
  code: MapDiagnosticCode,
): MapProjectionState {
  const diagnostics = [...state.diagnostics, { seq, code }]
  return { ...state, diagnostics: diagnostics.slice(-MAX_MAP_DIAGNOSTICS) }
}

/**
 * The initial plain-JSON state for a fresh session's container.
 * @returns initial {@link MapProjectionState} at revision 0.
 */
export function initialMapProjectionState(): MapProjectionState {
  return {
    interaction: initialMapInteractionState(),
    stateVersion: MAP_PROJECTION_STATE_VERSION,
    layers: [],
    view: { center: [104.9, 36.4], zoom: 4, wkid: 4326 },
    mode: 'map',
    basemap: null,
    imageryDisplay: {
      labelsVisible: true,
      recentVisible: true,
      recentOpacity: 1,
      earlyVisible: false,
      earlySource: null,
    },
    waybackComparison: null,
    aoi: null,
    revision: 0,
    lastCallId: null,
    pendingCalls: [],
    observationRequest: null,
    latestObservation: null,
    observationHistory: [],
    comparisons: [],
    visualProposals: [],
    visualChanges: [],
    diagnostics: [],
    operations: [],
  }
}

/**
 * Validate and settle one observation record without mutating the input projection.
 * @param state - current authoritative projection.
 * @param record - untrusted record to pair and fold.
 * @returns the candidate state or its bounded refusal code.
 */
export function observationCandidateOf(
  state: MapProjectionState,
  record: MapObservationRecord,
): ObservationCandidateVerdict {
  const request = state.observationRequest
  if (request === null || request.callId !== record.callId || request.requestSeq !== record.requestSeq
    || request.revision !== record.mapRevision || state.revision !== request.revision) {
    return { ok: false, code: 'observation-pairing' }
  }
  const parsedRecord = mapObservationRecordSchema.safeParse(record)
  if (!parsedRecord.success) return { ok: false, code: 'invalid-meta' }
  if (parsedRecord.data.basemap !== undefined
    && JSON.stringify(parsedRecord.data.basemap) !== JSON.stringify(state.basemap)) {
    return { ok: false, code: 'observation-pairing' }
  }
  const history = [...state.observationHistory, parsedRecord.data].slice(-MAX_MAP_OBSERVATION_HISTORY)
  const candidate = { ...state, observationRequest: null, latestObservation: parsedRecord.data, observationHistory: history }
  if (utf8ByteLength(candidate) > MAX_PROJECTION_STATE_BYTES) {
    return { ok: false, code: 'observation-oversized' }
  }
  const parsedCandidate = mapProjectionStateSchema.safeParse(candidate)
  if (!parsedCandidate.success) return { ok: false, code: 'invalid-meta' }
  return { ok: true, state: parsedCandidate.data }
}

function pruneVisualProposals(
  combined: readonly VisualProposalRecord[],
  operations: readonly MapOperationRecord[],
): readonly VisualProposalRecord[] {
  const limit = MAX_ACTIVE_VISUAL_PROPOSALS * 3
  if (combined.length <= limit) return combined
  const undoPinned = new Set<string>()
  for (const operation of operations) {
    const proposalId = operation.annotationInverse?.visualProposal?.proposalId
    if (proposalId !== undefined) undoPinned.add(proposalId)
  }
  let excess = combined.length - limit
  const retained: VisualProposalRecord[] = []
  for (const proposal of combined) {
    if (excess > 0 && proposal.status !== 'proposed' && !undoPinned.has(proposal.proposalId)) {
      excess -= 1
      continue
    }
    retained.push(proposal)
  }
  return retained
}

/**
 * Fold one accepted visual-proposal batch into candidate records and derive the read-only layer.
 * @param state - accepted projection state with the pending call removed.
 * @param input - settled result identity, error flag, durable meta, and citation.
 * @returns the next state.
 */
export function settleVisualProposalResult(
  state: MapProjectionState,
  input: SettleMapResultInput,
): MapProjectionState {
  const { resultSeq, pending, isError, meta, citedCallSeq, citedCallSeqs } = input
  if (pending.name !== 'map_markup') return state
  if (isError) return meta === undefined ? state : withDiagnostic(state, resultSeq, 'failed-result')
  if (meta === undefined) return state
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)
    || (meta as { kind?: unknown }).kind !== VISUAL_PROPOSAL_META_KIND) {
    return withDiagnostic(state, resultSeq, 'unknown-kind')
  }
  const decoded = decodeVisualProposalMeta(meta)
  if (decoded.status !== 'ok') return withDiagnostic(state, resultSeq, decoded.code)
  const citations = citedCallSeqs ?? (citedCallSeq === undefined ? undefined : [citedCallSeq])
  if (citations !== undefined && (citations.length !== 1 || citations[0] !== pending.callSeq)) {
    return withDiagnostic(state, resultSeq, 'call-pairing')
  }
  if (decoded.meta.record.proposals.some(proposal => state.visualProposals.some(existing => existing.proposalId === proposal.proposalId))) {
    return withDiagnostic(state, resultSeq, 'duplicate-op')
  }
  const code = visualProposalPairingCode(state, decoded.meta, pending.callId, pending.callSeq, state.visualProposals)
  if (code !== null) return withDiagnostic(state, resultSeq, code)
  const proposals = pruneVisualProposals([...state.visualProposals, ...decoded.meta.record.proposals], state.operations)
  const derived = visualProposalLayerOf(proposals)
  const ordinary = state.layers.filter(layer => layer.role !== 'visual-proposal'
    && layer.id !== VISUAL_PROPOSAL_LAYER_ID)
  const layers = derived === undefined ? ordinary : [derived, ...ordinary]
  const next: MapProjectionState = {
    ...state,
    layers,
    visualProposals: proposals,
    revision: state.revision + 1,
    lastCallId: pending.callId,
  }
  return mapProjectionStateSchema.safeParse(next).success ? next : withDiagnostic(state, resultSeq, 'visual-proposal-limit')
}

/**
 * Fold one complete accepted visual-change batch into candidate records and derive the read-only layer.
 * @param state - accepted projection state with the pending call removed.
 * @param input - settled result identity, error flag, durable meta, and citation.
 * @returns the next state.
 */
export function settleVisualChangeResult(
  state: MapProjectionState,
  input: SettleMapResultInput,
): MapProjectionState {
  const { resultSeq, pending, isError, meta, citedCallSeq, citedCallSeqs } = input
  if (pending.name !== 'map_mark_changes') return state
  if (isError) return meta === undefined ? state : withDiagnostic(state, resultSeq, 'failed-result')
  if (meta === undefined) return state
  const decoded = decodeVisualChangeMeta(meta)
  if (decoded.status !== 'ok') return withDiagnostic(state, resultSeq, decoded.code === 'unknown-kind' ? 'unknown-kind' : 'comparison-pairing')
  const citations = citedCallSeqs ?? (citedCallSeq === undefined ? undefined : [citedCallSeq])
  if (citations !== undefined && (citations.length !== 1 || citations[0] !== pending.callSeq)) {
    return withDiagnostic(state, resultSeq, 'call-pairing')
  }
  if (decoded.meta.record.changes.some(change => state.visualChanges.some(existing => existing.changeId === change.changeId))) {
    return withDiagnostic(state, resultSeq, 'duplicate-op')
  }
  const code = visualChangePairingCode(state, decoded.meta, pending.callId, pending.callSeq, state.visualChanges)
  if (code !== null) return withDiagnostic(state, resultSeq, code)
  const changes = [...state.visualChanges, ...decoded.meta.record.changes].slice(-MAX_VISUAL_CHANGE_CANDIDATES)
  const derived = visualChangeLayerOf(changes)
  const ordinary = state.layers.filter(layer => layer.role !== 'visual-change' && layer.id !== VISUAL_CHANGE_LAYER_ID)
  const layers = derived === undefined ? ordinary : [derived, ...ordinary]
  const next: MapProjectionState = {
    ...state,
    layers,
    visualChanges: changes,
    revision: state.revision + 1,
    lastCallId: pending.callId,
  }
  return mapProjectionStateSchema.safeParse(next).success ? next : withDiagnostic(state, resultSeq, 'comparison-limit')
}

function foldRefusalFor(state: MapProjectionState, change: MapChange): 'capacity' | 'style-layer-unknown' | 'layer-unknown' | 'feature-unknown' | 'invalid-meta' | 'annotation-protected' | 'visual-proposal-protected' | null {
  const protectedLayer = namesProtectedAnnotationLayer(change)
  if (protectedLayer === 'annotation') return 'annotation-protected'
  if (protectedLayer === 'visual-proposal') return 'visual-proposal-protected'
  if (change.op === 'patch') {
    let working = state
    for (const nested of change.changes) {
      const refusal = foldRefusalFor(working, nested)
      if (refusal !== null) return refusal
      working = applyChangeLayers(working, nested)
    }
    return null
  }
  if (change.op === 'add-layer') {
    const replacing = state.layers.some(layer => layer.id === change.layer.id)
    if (!replacing && state.layers.length >= MAX_MAP_LAYERS) return 'capacity'
    if (change.layer.symbol !== undefined && change.layer.symbol.presentation === 'heatmap'
      && !isAllPointLayer(change.layer)) return 'invalid-meta'
    return null
  }
  if (change.op === 'remove-layer') {
    return state.layers.some(layer => layer.id === change.layerId) ? null : 'layer-unknown'
  }
  if (change.op === 'set-imagery-display') {
    const display = change.display
    return Number.isFinite(display.recentOpacity) && display.recentOpacity >= 0 && display.recentOpacity <= 1
      && (display.earlySource === null || waybackReleaseOf(display.earlySource) !== null)
      && (!display.earlyVisible || display.earlySource !== null)
      ? null : 'invalid-meta'
  }
  if (change.op === 'set-style') {
    return change.styles.every(entry => state.layers.some(layer => layer.id === entry.layerId)) ? null : 'style-layer-unknown'
  }
  if (change.op === 'set-layer-state') {
    return change.states.every(entry => state.layers.some(layer => layer.id === entry.layerId)) ? null : 'layer-unknown'
  }
  if (change.op === 'set-symbol-style') {
    for (const entry of change.entries) {
      const layer = state.layers.find(candidate => candidate.id === entry.layerId)
      if (layer === undefined) return 'layer-unknown'
      if (entry.symbol !== null && entry.symbol.presentation === 'heatmap'
        && (layer.style !== undefined || !isAllPointLayer(layer))) return 'invalid-meta'
    }
    return null
  }
  if (change.op === 'set-feature-overrides') {
    for (const entry of change.entries) {
      const layer = state.layers.find(candidate => candidate.id === entry.layerId)
      if (layer === undefined) return 'layer-unknown'
      if (entry.overrides === null) continue
      if (layer.data !== undefined || layer.dataRef === undefined) {
        const known = featureIdsOf(layer)
        for (const override of entry.overrides) {
          for (const id of override.featureIds) {
            if (!known.has(id)) return 'feature-unknown'
          }
        }
      }
    }
    return null
  }
  if (change.op === 'reorder-layers') {
    const current = state.layers.filter(layer => layer.role !== 'user-annotation').map(layer => layer.id).sort().join('|')
    const proposed = [...change.layerIds].sort().join('|')
    return current === proposed ? null : 'style-layer-unknown'
  }
  return null
}

function mergePost(target: MapOperationPostState, addendum: MapOperationPostState): void {
  const mutable = target as {
    layers?: { id: string; digest: string }[]
    absentIds?: string[]
    order?: string[]
    view?: MapViewRecord
    mode?: 'map' | 'scene'
    basemapDigest?: string | null
    aoiDigest?: string | null
    styleVersions?: { layerId: string; styleVersion: string }[]
    layerStates?: { layerId: string; visible: boolean; opacity: number; group: string | null }[]
    symbolVersions?: { layerId: string; symbolVersion: string }[]
    overridesVersions?: { layerId: string; overridesVersion: string }[]
  }
  if (addendum.layers !== undefined) mutable.layers = [...(mutable.layers ?? []), ...addendum.layers]
  if (addendum.absentIds !== undefined) mutable.absentIds = [...(mutable.absentIds ?? []), ...addendum.absentIds]
  if (addendum.order !== undefined) mutable.order = [...addendum.order]
  if (addendum.view !== undefined) mutable.view = addendum.view
  if (addendum.mode !== undefined) mutable.mode = addendum.mode
  if (addendum.basemapDigest !== undefined) mutable.basemapDigest = addendum.basemapDigest
  if (addendum.aoiDigest !== undefined) mutable.aoiDigest = addendum.aoiDigest
  if (addendum.styleVersions !== undefined) mutable.styleVersions = [...(mutable.styleVersions ?? []), ...addendum.styleVersions]
  if (addendum.layerStates !== undefined) mutable.layerStates = [...(mutable.layerStates ?? []), ...addendum.layerStates]
  if (addendum.symbolVersions !== undefined) mutable.symbolVersions = [...(mutable.symbolVersions ?? []), ...addendum.symbolVersions]
  if (addendum.overridesVersions !== undefined) mutable.overridesVersions = [...(mutable.overridesVersions ?? []), ...addendum.overridesVersions]
}

function inverseAndPostOf(
  pre: MapProjectionState,
  change: MapChange,
): { inverse: MapChange | null; post: MapOperationPostState; summary: string } {
  switch (change.op) {
    case 'add-layer': {
      const replaced = pre.layers.find(layer => layer.id === change.layer.id)
      const inverse: MapChange = replaced === undefined
        ? { op: 'remove-layer', layerId: change.layer.id }
        : { op: 'add-layer', layer: replaced }
      const featureCount = change.layer.featureCount
        ?? change.layer.dataRef?.featureCount
        ?? (change.layer.data as { features?: unknown[] } | null)?.features?.length
        ?? 0
      return {
        inverse,
        post: { layers: [{ id: change.layer.id, digest: layerDigestOf(change.layer) }] },
        summary: `${replaced === undefined ? 'add-layer' : 'replace-layer'} ${change.layer.id} (${featureCount} features)`,
      }
    }
    case 'remove-layer': {
      const removed = pre.layers.find(layer => layer.id === change.layerId)
      return {
        inverse: removed === undefined ? null : { op: 'add-layer', layer: removed },
        post: { absentIds: [change.layerId] },
        summary: `remove-layer ${change.layerId}`,
      }
    }
    case 'set-view':
      return {
        inverse: { op: 'set-view', view: pre.view },
        post: { view: change.view },
        summary: `set-view [${change.view.center[0]}, ${change.view.center[1]}] z${change.view.zoom}`,
      }
    case 'set-mode':
      return {
        inverse: { op: 'set-mode', mode: pre.mode },
        post: { mode: change.mode },
        summary: `set-mode ${change.mode}`,
      }
    case 'set-style': {
      const priorStyles: StyleChangeEntry[] = []
      const styleVersions: { layerId: string; styleVersion: string }[] = []
      for (const entry of change.styles) {
        const prior = pre.layers.find(layer => layer.id === entry.layerId)?.style
        priorStyles.push({ layerId: entry.layerId, style: prior ?? null })
        if (entry.style !== null) styleVersions.push({ layerId: entry.layerId, styleVersion: entry.style.styleVersion })
      }
      return {
        inverse: { op: 'set-style', styles: priorStyles },
        post: { styleVersions },
        summary: `set-style ${change.styles.map(entry => entry.layerId).join(', ')}`,
      }
    }
    case 'reorder-layers':
      return {
        inverse: { op: 'reorder-layers', layerIds: pre.layers.map(layer => layer.id) },
        post: { order: [...change.layerIds] },
        summary: `reorder-layers (${change.layerIds.length})`,
      }
    case 'set-aoi':
      return {
        inverse: { op: 'set-aoi', aoi: pre.aoi },
        post: { aoiDigest: aoiDigestOf(change.aoi) },
        summary: change.aoi === null ? 'set-aoi (clear)' : `set-aoi ${change.aoi.name ?? '(unnamed)'}`,
      }
    case 'set-basemap':
      return {
        inverse: { op: 'set-basemap', selection: pre.basemap },
        post: { basemapDigest: basemapIdentity(change.selection) },
        summary: change.selection === null
          ? 'set-basemap (legacy default)'
          : `set-basemap ${change.selection.basemap.id}${change.selection.labels === null ? '' : ` + ${change.selection.labels.id}`}`,
      }
    case 'set-imagery-display':
      return {
        inverse: { op: 'set-imagery-display', display: pre.imageryDisplay },
        post: { imageryDisplayDigest: imageryDisplayIdentity(change.display) },
        summary: `set-imagery-display labels:${change.display.labelsVisible ? 'on' : 'off'} recent:${change.display.recentVisible ? 'on' : 'off'}@${change.display.recentOpacity} early:${change.display.earlyVisible ? 'on' : 'off'}`,
      }
    case 'set-layer-state': {
      const priorStates: LayerStateEntry[] = []
      const layerStates: { layerId: string; visible: boolean; opacity: number; group: string | null }[] = []
      for (const entry of change.states) {
        const layer = pre.layers.find(candidate => candidate.id === entry.layerId)
        if (layer === undefined) throw new Error(`fold set-layer-state lost layer ${entry.layerId}`)
        priorStates.push({
          layerId: entry.layerId,
          ...(entry.visible === undefined ? {} : { visible: layer.visible }),
          ...(entry.opacity === undefined ? {} : { opacity: layer.opacity }),
          ...(entry.group === undefined ? {} : { group: layer.group ?? null }),
        })
        layerStates.push({
          layerId: entry.layerId,
          visible: entry.visible ?? layer.visible,
          opacity: entry.opacity ?? layer.opacity,
          group: entry.group === undefined ? layer.group ?? null : entry.group,
        })
      }
      return {
        inverse: { op: 'set-layer-state', states: priorStates },
        post: { layerStates },
        summary: `set-layer-state ${change.states.map(entry => entry.layerId).join(', ')}`,
      }
    }
    case 'set-symbol-style': {
      const priorEntries: SymbolStyleChangeEntry[] = []
      const symbolVersions: { layerId: string; symbolVersion: string }[] = []
      for (const entry of change.entries) {
        const layer = pre.layers.find(candidate => candidate.id === entry.layerId)
        if (layer === undefined) throw new Error(`fold set-symbol-style lost layer ${entry.layerId}`)
        priorEntries.push({ layerId: entry.layerId, symbol: layer.symbol ?? null })
        if (entry.symbol !== null) symbolVersions.push({ layerId: entry.layerId, symbolVersion: entry.symbol.symbolVersion })
      }
      return {
        inverse: { op: 'set-symbol-style', entries: priorEntries },
        post: { symbolVersions },
        summary: `set-symbol-style ${change.entries.map(entry => entry.layerId).join(', ')}`,
      }
    }
    case 'set-feature-overrides': {
      const priorEntries: FeatureOverridesChangeEntry[] = []
      const overridesVersions: { layerId: string; overridesVersion: string }[] = []
      for (const entry of change.entries) {
        const layer = pre.layers.find(candidate => candidate.id === entry.layerId)
        if (layer === undefined) throw new Error(`fold set-feature-overrides lost layer ${entry.layerId}`)
        priorEntries.push({ layerId: entry.layerId, overrides: layer.overrides === undefined ? null : [...layer.overrides.entries] })
        if (entry.overrides !== null) overridesVersions.push({ layerId: entry.layerId, overridesVersion: overridesVersionOf(entry.overrides) })
      }
      return {
        inverse: { op: 'set-feature-overrides', entries: priorEntries },
        post: { overridesVersions },
        summary: `set-feature-overrides ${change.entries.map(entry => entry.layerId).join(', ')}`,
      }
    }
    case 'patch': {
      let working = pre
      const inverses: BaseMapChange[] = []
      const post: MapOperationPostState = {}
      const nestedSummaries: string[] = []
      for (const nested of change.changes) {
        const nestedResult = inverseAndPostOf(working, nested)
        if (nestedResult.inverse === null) return { inverse: null, post: {}, summary: `patch (non-invertible at: ${nestedResult.summary})` }
        inverses.unshift(nestedResult.inverse as BaseMapChange)
        mergePost(post, nestedResult.post)
        nestedSummaries.push(nestedResult.summary)
        working = applyChangeLayers(working, nested)
      }
      const summary = `patch ${change.changes.length} ops: ${nestedSummaries.join(', ')}`
      const inverse: MapChange = inverses.length === 1
        ? inverses[0] as BaseMapChange
        : { op: 'patch', changes: inverses }
      return {
        inverse,
        post,
        summary: summary.length > MAX_OPERATION_SUMMARY_CHARS ? `${summary.slice(0, MAX_OPERATION_SUMMARY_CHARS - 1)}…` : summary,
      }
    }
  }
}

function withOperationRecord(
  state: MapProjectionState,
  entry: MapOperationRecord,
): MapProjectionState | undefined {
  let operations = [...state.operations, entry].slice(-MAX_MAP_OPERATION_RECORDS)
  let next: MapProjectionState = { ...state, operations }
  while (utf8ByteLength(next) > MAX_PROJECTION_STATE_BYTES && operations.length > 1) {
    operations = operations.slice(1)
    next = { ...next, operations }
  }
  if (utf8ByteLength(next) > MAX_PROJECTION_STATE_BYTES && entry.inverse !== null) {
    const { annotationInverse: _droppedAnnotationInverse, ...entryWithoutAnnotationInverse } = entry
    const boundedEntry: MapOperationRecord = { ...entryWithoutAnnotationInverse, inverse: null }
    operations = [...state.operations, boundedEntry].slice(-MAX_MAP_OPERATION_RECORDS)
    next = { ...state, operations }
    while (utf8ByteLength(next) > MAX_PROJECTION_STATE_BYTES && operations.length > 1) {
      operations = operations.slice(1)
      next = { ...next, operations }
    }
  }
  return utf8ByteLength(next) > MAX_PROJECTION_STATE_BYTES ? undefined : next
}

/**
 * Fold one prepared historical comparison under the shared ledger bound and byte budget.
 * @param state - the accepted state.
 * @param pair - the prepared early/recent pair with its query identity.
 * @param operationId - the user change operation id.
 * @param seq - seq of the committing event.
 * @returns the next state, or undefined when the change cannot fit the budget.
 */
export function withWaybackComparison(
  state: MapProjectionState,
  pair: WaybackComparison,
  operationId: string,
  seq: number,
): MapProjectionState | undefined {
  const revision = state.revision + 1
  return withOperationRecord({ ...state, revision, waybackComparison: pair }, {
    index: (state.operations.at(-1)?.index ?? 0) + 1,
    operationId,
    undoOf: null,
    writerId: 'user',
    callId: `user:${operationId}`,
    resultSeq: seq,
    revision,
    summary: 'prepare historical comparison',
    inverse: null,
    post: { requestDigest: stableDigestOf({ op: 'set-wayback-comparison', pair }) },
  })
}

function decodeLegacyMapChangeMeta(name: MapPendingToolName, meta: unknown, callSeq: number): MapChange | undefined {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined
  const record = meta as Record<string, unknown>
  if (record.schemaVersion !== undefined) return undefined
  let change: MapChange | undefined
  switch (name) {
    case 'map_add_layer': {
      const layer = record.layer
      if (typeof layer !== 'object' || layer === null) return undefined
      const legacy = layer as Record<string, unknown>
      if (typeof legacy.id !== 'string' || legacy.id.length === 0) return undefined
      change = {
        op: 'add-layer',
        layer: {
          id: legacy.id,
          name: typeof legacy.name === 'string' ? legacy.name : legacy.id,
          data: legacy.data as GeoJsonFeatureCollection,
          sourceCrs: typeof legacy.sourceCrs === 'string' ? legacy.sourceCrs : 'EPSG:4326',
          opacity: typeof legacy.opacity === 'number' ? legacy.opacity : 1,
          visible: typeof legacy.visible === 'boolean' ? legacy.visible : true,
          sourceCallSeq: callSeq,
        },
      }
      break
    }
    case 'map_remove_layer':
      change = typeof record.layer_id === 'string' && record.layer_id.length > 0
        ? { op: 'remove-layer', layerId: record.layer_id }
        : undefined
      break
    case 'map_set_view': {
      const view = record.view
      if (typeof view !== 'object' || view === null || !Array.isArray((view as Record<string, unknown>).center)) {
        return undefined
      }
      const legacy = view as { center: unknown[]; zoom?: unknown; wkid?: unknown }
      const [lon, lat] = legacy.center
      if (typeof lon !== 'number' || typeof lat !== 'number') return undefined
      change = {
        op: 'set-view',
        view: {
          center: [lon, lat],
          zoom: typeof legacy.zoom === 'number' ? legacy.zoom : 0,
          wkid: typeof legacy.wkid === 'number' ? legacy.wkid : 4326,
        },
      }
      break
    }
    case 'map_set_mode':
      change = record.mode === 'map' || record.mode === 'scene' ? { op: 'set-mode', mode: record.mode } : undefined
      break
    case 'viz_classify':
    case 'viz_compare':
    case 'map_apply_patch':
    case 'map_undo':
    case 'map_use':
    default:
      // Post-P0a tools always emit versioned metas and never decode through the legacy path.
      change = undefined
      break
  }
  if (change === undefined) return undefined
  return changeSchema.safeParse(change).success ? change : undefined
}

/**
 * Settle one paired mutation result into the authoritative state.
 * @param state - the accepted state with the pending entry already removed.
 * @param input - the settled result's identity, error flag, meta, and citation.
 * @returns the next state.
 */
export function settleMapResult(state: MapProjectionState, input: SettleMapResultInput): MapProjectionState {
  const { resultSeq, pending, isError, meta, citedCallSeq, citedCallSeqs } = input
  if (isError) {
    if (meta === undefined) return state
    return withDiagnostic(state, resultSeq, 'failed-result')
  }
  if (meta === undefined) return state
  if (pending.name === SPATIAL_PIPELINE_TOOL_NAME) return withDiagnostic(state, resultSeq, 'call-pairing')
  const decoded = decodeMapChangeMeta(meta)
  if (decoded.status === 'ok') {
    const { meta: record } = decoded
    if (record.operationId !== undefined
      && state.operations.some(applied => applied.operationId === record.operationId)) {
      return withDiagnostic(state, resultSeq, 'duplicate-op')
    }
    const citations = citedCallSeqs ?? (citedCallSeq === undefined ? undefined : [citedCallSeq])
    if (record.sourceCallSeq !== pending.callSeq
      || (citations !== undefined && (citations.length !== 1 || citations[0] !== pending.callSeq))
      || !sourceCallSeqMatches(record.change, pending.callSeq)
      || !mapChangeAllowedForTool(pending.name, record.change)
      || (pending.name === 'map_undo'
        ? !undoTargetMatches(state, record.change, record.undoOf, pending.callSeq)
        : record.undoOf !== undefined)) {
      return withDiagnostic(state, resultSeq, 'call-pairing')
    }
    if (record.targetRevision !== state.revision) {
      return withDiagnostic(state, resultSeq, 'stale-revision')
    }
    try {
      validateMapChangeCandidate(state, record.change)
    } catch (error) {
      if (error instanceof MapChangeValidationError) return withDiagnostic(state, resultSeq, error.code)
      return withDiagnostic(state, resultSeq, 'invalid-meta')
    }
    const refusal = foldRefusalFor(state, record.change)
    if (refusal !== null) {
      return withDiagnostic(state, resultSeq, refusal)
    }
    const { inverse, post, summary } = inverseAndPostOf(state, record.change)
    const nextRevision = state.revision + 1
    const ledger: MapOperationRecord = {
      index: (state.operations[state.operations.length - 1]?.index ?? 0) + 1,
      operationId: record.operationId ?? null,
      undoOf: record.undoOf ?? null,
      writerId: record.writerId ?? null,
      callId: pending.callId,
      resultSeq,
      revision: nextRevision,
      summary,
      inverse,
      post,
    }
    const settled = withOperationRecord(
      { ...applyChangeLayers(state, record.change), revision: nextRevision, lastCallId: pending.callId },
      ledger,
    )
    return settled ?? withDiagnostic(state, resultSeq, 'oversized-meta')
  }
  const legacy = decodeLegacyMapChangeMeta(pending.name, meta, pending.callSeq)
  if (legacy !== undefined) {
    if (!mapChangeAllowedForTool(pending.name, legacy) || !sourceCallSeqMatches(legacy, pending.callSeq)) {
      return withDiagnostic(state, resultSeq, 'call-pairing')
    }
    try {
      validateMapChangeCandidate(state, legacy)
    } catch (error) {
      if (error instanceof MapChangeValidationError) return withDiagnostic(state, resultSeq, error.code)
      return withDiagnostic(state, resultSeq, 'invalid-meta')
    }
    const legacyRefusal = foldRefusalFor(state, legacy)
    if (legacyRefusal !== null) return withDiagnostic(state, resultSeq, legacyRefusal)
    const { inverse, post, summary } = inverseAndPostOf(state, legacy)
    const nextRevision = state.revision + 1
    const ledger: MapOperationRecord = {
      index: (state.operations[state.operations.length - 1]?.index ?? 0) + 1,
      operationId: null,
      undoOf: null,
      writerId: null,
      callId: pending.callId,
      resultSeq,
      revision: nextRevision,
      summary,
      inverse,
      post,
    }
    const settled = withOperationRecord(
      { ...applyChangeLayers(state, legacy), revision: nextRevision, lastCallId: pending.callId },
      ledger,
    )
    return settled ?? withDiagnostic(state, resultSeq, 'oversized-meta')
  }
  return withDiagnostic(state, resultSeq, decoded.code)
}

function annotationLayerOf(state: MapProjectionState): MapProjectedLayer | undefined {
  return state.layers.find(layer => layer.role === 'user-annotation')
}

function annotationDigestOf(layer: MapProjectedLayer | undefined): string | null {
  return layer === undefined ? null : stableDigestOf(layer)
}

function annotationClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function annotationOverridePatchOf(geometry: AnnotationGeometry, symbol: SymbolStyle): FeatureOverride['patch'] {
  if (symbol.presentation !== 'single') throw new MapChangeValidationError('annotation-limit', 'annotation styles must be single-symbol')
  const block = geometry.type === 'Point' ? symbol.point : geometry.type === 'LineString' ? symbol.line : symbol.fill
  if (block === undefined) throw new MapChangeValidationError('annotation-limit', 'the annotation style has no block for its geometry')
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(block)) {
    if (value !== undefined) patch[key] = value
  }
  if (Object.keys(patch).length === 0) throw new MapChangeValidationError('annotation-limit', 'an annotation style override may not be empty')
  return patch as FeatureOverride['patch']
}

function annotationOverrideWith(
  layer: MapProjectedLayer,
  featureId: string,
  symbol: SymbolStyle | null,
): FeatureOverrides | undefined {
  const entries = (layer.overrides?.entries ?? [])
    .map(entry => ({ ...entry, featureIds: entry.featureIds.filter(id => id !== featureId) }))
    .filter(entry => entry.featureIds.length > 0)
  if (symbol !== null) {
    const feature = layer.data?.features.find(candidate => candidate.id === featureId)
    if (feature === undefined) throw new MapChangeValidationError('annotation-unknown', `unknown annotation ${featureId}`)
    entries.push({ featureIds: [featureId], patch: annotationOverridePatchOf(feature.geometry as AnnotationGeometry, symbol) })
  }
  if (entries.length > 16) throw new MapChangeValidationError('annotation-limit', 'at most sixteen annotation features may carry custom styles')
  return entries.length === 0 ? undefined : { overridesVersion: overridesVersionOf(entries), entries }
}

function annotationCoordinateCountOf(layer: MapProjectedLayer | undefined): number {
  if (layer === undefined) return 0
  let count = 0
  for (const feature of layer.data?.features ?? []) {
    const geometry = feature.geometry
    if (geometry?.type === 'Point') count += 1
    else if (geometry?.type === 'LineString') count += (geometry.coordinates as unknown[]).length
    else if (geometry?.type === 'Polygon') count += ((geometry.coordinates as unknown[][])[0]?.length ?? 0)
  }
  return count
}

function annotationContextOf(input: { readonly sessionId?: string; readonly at?: string; readonly featureId?: string }): { readonly sessionId: string; readonly at: string; readonly featureId: string } {
  if (input.sessionId === undefined || input.sessionId.length === 0 || input.sessionId.length > 128
    || input.at === undefined || !ANNOTATION_TIMESTAMP.test(input.at)
    || input.featureId === undefined || !ANNOTATION_FEATURE_ID.test(input.featureId)) {
    throw new MapChangeValidationError('invalid-meta', 'annotation notices require host identity and timestamp context')
  }
  return { sessionId: input.sessionId, at: input.at, featureId: input.featureId }
}

function annotationLayerAfterChange(
  layer: MapProjectedLayer | undefined,
  change: AnnotationUserChange,
  context: { readonly sessionId: string; readonly at: string; readonly featureId: string; readonly operationId: string },
): MapProjectedLayer | undefined {
  if (change.op === 'annotation-create') {
    if (context.sessionId.length === 0 || context.sessionId.length > 128 || !ANNOTATION_TIMESTAMP.test(context.at)
      || !ANNOTATION_FEATURE_ID.test(context.featureId)) {
      throw new MapChangeValidationError('invalid-meta', 'annotation creation requires host identity and timestamp context')
    }
    const priorFeatures = layer?.data?.features ?? []
    if (priorFeatures.length >= MAX_ANNOTATION_FEATURES) {
      throw new MapChangeValidationError('annotation-limit', `a session retains at most ${MAX_ANNOTATION_FEATURES} annotations`)
    }
    const coordinateCount = validateAnnotationGeometry(change.geometry)
    if (annotationCoordinateCountOf(layer) + coordinateCount > MAX_ANNOTATION_TOTAL_COORDINATES) {
      throw new MapChangeValidationError('annotation-limit', 'the annotation coordinate budget is full')
    }
    if (priorFeatures.some(feature => feature.id === context.featureId)) {
      throw new MapChangeValidationError('annotation-unknown', 'the derived annotation feature id already exists')
    }
    const properties = {
      name: change.name,
      ...(change.description === undefined ? {} : { description: change.description }),
      dshRole: 'user-annotation',
      dshAuthor: 'user',
      dshSource: 'manual',
      dshCreateOperationId: context.operationId,
      dshUpdateOperationId: context.operationId,
      dshCreatedAt: context.at,
      dshUpdatedAt: context.at,
    }
    const features: GeoJsonFeature[] = [
      ...priorFeatures,
      { type: 'Feature', id: context.featureId, geometry: annotationClone(change.geometry), properties },
    ]
    const data: GeoJsonFeatureCollection = { type: 'FeatureCollection', features }
    const created: MapProjectedLayer = layer === undefined ? {
      id: USER_ANNOTATION_LAYER_ID,
      name: 'User annotations',
      role: 'user-annotation',
      data,
      sourceCrs: 'EPSG:4326',
      opacity: 1,
      visible: true,
      sourceCallSeq: 0,
      displayDigest: stableDigestOf(data),
    } : { ...layer, data, displayDigest: stableDigestOf(data) }
    if (change.symbol === undefined) return created
    const overrides = annotationOverrideWith(created, context.featureId, change.symbol)
    return overrides === undefined ? created : { ...created, overrides }
  }
  if (layer === undefined || layer.data === undefined) throw new MapChangeValidationError('annotation-unknown', 'the session has no annotations')
  const layerData = layer.data
  if (change.op === 'annotation-delete') {
    const ids = new Set(change.featureIds)
    const features = layerData.features.filter(feature => typeof feature.id === 'string' && !ids.has(feature.id))
    if (ids.size !== change.featureIds.length || layerData.features.length - features.length !== ids.size) {
      throw new MapChangeValidationError('annotation-unknown', 'delete names a missing or duplicate annotation')
    }
    if (features.length === 0) return undefined
    const deleted = new Set(change.featureIds)
    const entries = layer.overrides?.entries
      .map(entry => ({ ...entry, featureIds: entry.featureIds.filter(id => !deleted.has(id)) }))
      .filter(entry => entry.featureIds.length > 0) ?? []
    const data: GeoJsonFeatureCollection = { type: 'FeatureCollection', features }
    const { overrides: _previousOverrides, ...withoutOverrides } = layer
    return {
      ...withoutOverrides,
      data,
      displayDigest: stableDigestOf(data),
      ...(entries.length === 0 ? {} : { overrides: { overridesVersion: overridesVersionOf(entries), entries } }),
    }
  }
  if (change.op !== 'annotation-update') throw new MapChangeValidationError('invalid-meta', 'unsupported annotation operation')
  const feature = layerData.features.find(candidate => candidate.id === change.featureId)
  if (feature === undefined) throw new MapChangeValidationError('annotation-unknown', `unknown annotation ${change.featureId}`)
  const priorProperties = feature.properties as Record<string, string>
  if (change.expectedUpdatedAt !== priorProperties.dshUpdatedAt) {
    throw new MapChangeValidationError('stale-revision', 'the annotation changed after this edit started')
  }
  const geometry = change.geometry === undefined ? feature.geometry : annotationClone(change.geometry)
  if (change.geometry !== undefined) {
    const previousCount = validateAnnotationGeometry(feature.geometry as AnnotationGeometry)
    const nextCount = validateAnnotationGeometry(change.geometry)
    if (annotationCoordinateCountOf(layer) - previousCount + nextCount > MAX_ANNOTATION_TOTAL_COORDINATES) {
      throw new MapChangeValidationError('annotation-limit', 'the annotation coordinate budget is full')
    }
  }
  const properties = {
    ...priorProperties,
    ...(change.name === undefined ? {} : { name: change.name }),
    ...(Object.hasOwn(change, 'description') ? { description: change.description } : {}),
    dshUpdateOperationId: context.operationId,
    dshUpdatedAt: context.at,
  }
  const updatedFeature = { ...feature, geometry, properties }
  const features = layerData.features.map(candidate => candidate.id === change.featureId ? updatedFeature : candidate)
  const data: GeoJsonFeatureCollection = { type: 'FeatureCollection', features }
  const overrides = Object.hasOwn(change, 'symbol')
    ? annotationOverrideWith({ ...layer, data }, change.featureId, change.symbol ?? null)
    : layer.overrides
  const { overrides: _oldOverrides, ...layerWithoutOverrides } = layer
  return {
    ...layerWithoutOverrides,
    data,
    displayDigest: stableDigestOf(data),
    ...(overrides === undefined ? {} : { overrides }),
  }
}

function settleAnnotationUserChange(
  state: MapProjectionState,
  input: {
    readonly seq: number
    readonly operationId: string
    readonly targetRevision: number
    readonly change: AnnotationUserChange
    readonly sessionId?: string
    readonly at?: string
    readonly featureId?: string
    readonly writerId?: 'user' | 'agent'
    readonly callId?: string
  },
): MapProjectionState {
  const priorLayer = annotationLayerOf(state)
  let nextLayer = priorLayer
  let undoOf: number | null = null
  if (input.change.op === 'annotation-undo') {
    const undoOperationId = input.change.operationId
    const target = state.operations.find(operation => operation.operationId === undoOperationId)
    if (target === undefined || (input.writerId !== 'agent' && target.writerId !== 'user')
      || target.annotationInverse === undefined || target.annotationInverse === null
      || target.annotationInverse.visualProposal !== undefined || target.annotationInverse.visualChange !== undefined) {
      return withDiagnostic(state, input.seq, 'annotation-unknown')
    }
    if (target.post.annotationDigest !== annotationDigestOf(priorLayer)) {
      return withDiagnostic(state, input.seq, 'stale-revision')
    }
    if (target.annotationInverse.order !== undefined) {
      const currentOrder = state.layers.map(layer => layer.id)
      if (JSON.stringify(target.post.order) !== JSON.stringify(currentOrder)
        || JSON.stringify([...target.annotationInverse.order].sort()) !== JSON.stringify([...currentOrder].sort())) {
        return withDiagnostic(state, input.seq, 'stale-revision')
      }
    }
    nextLayer = target.annotationInverse.layer === null ? undefined : target.annotationInverse.layer
    undoOf = target.index
  } else {
    const context = { ...annotationContextOf(input), operationId: input.operationId }
    nextLayer = annotationLayerAfterChange(priorLayer, input.change, context)
  }
  const ordinaryLayers = state.layers.filter(layer => layer.role !== 'user-annotation')
  let layers = nextLayer === undefined ? ordinaryLayers : [nextLayer, ...ordinaryLayers]
  if (priorLayer !== undefined && nextLayer !== undefined) {
    layers = state.layers.map(layer => layer.id === USER_ANNOTATION_LAYER_ID ? nextLayer : layer)
  }
  if (input.change.op === 'annotation-undo') {
    const operationId = input.change.operationId
    const target = state.operations.find(operation => operation.operationId === operationId)
    const order = target?.annotationInverse?.order
    if (order !== undefined) {
      layers = order.map(id => {
        const layer = layers.find(entry => entry.id === id)
        if (layer === undefined) throw new MapChangeValidationError('stale-revision', `annotation undo lost layer ${id}`)
        return layer
      })
    }
  }
  const nextRevision = state.revision + 1
  let summary: string
  switch (input.change.op) {
    case 'annotation-create':
      summary = `annotation-create ${input.change.name}`
      break
    case 'annotation-update':
      summary = `annotation-update ${input.change.featureId}`
      break
    case 'annotation-delete':
      summary = `annotation-delete (${input.change.featureIds.length})`
      break
    default:
      summary = `annotation-undo ${input.change.operationId}`
      break
  }
  const undoOperationId = input.change.op === 'annotation-undo' ? input.change.operationId : undefined
  const undoTarget = undoOperationId === undefined ? undefined
    : state.operations.find(operation => operation.operationId === undoOperationId)
  const operation: MapOperationRecord = {
    index: (state.operations[state.operations.length - 1]?.index ?? 0) + 1,
    operationId: input.operationId,
    undoOf,
    writerId: input.writerId ?? 'user',
    callId: input.callId ?? input.operationId,
    resultSeq: input.seq,
    revision: nextRevision,
    summary: summary.slice(0, 160),
    inverse: null,
    annotationInverse: {
      layer: priorLayer === undefined ? null : annotationClone(priorLayer),
      ...(undoTarget?.annotationInverse?.order === undefined ? {} : { order: state.layers.map(layer => layer.id) }),
    },
    post: {
      annotationDigest: annotationDigestOf(nextLayer),
      ...(undoTarget?.annotationInverse?.order === undefined ? {} : { order: layers.map(layer => layer.id) }),
      requestDigest: stableDigestOf(input.change),
    },
  }
  const settled = withOperationRecord({ ...state, layers, revision: nextRevision }, operation)
  const parsedSettled = mapProjectionStateSchema.safeParse(settled)
  if (settled === undefined || !parsedSettled.success) {
    return withDiagnostic(state, input.seq, 'annotation-limit')
  }
  return settled
}

function rebuildCandidateLayers(
  previous: readonly MapProjectedLayer[],
  ordinary: readonly MapProjectedLayer[],
  proposals: readonly VisualProposalRecord[],
  changes: readonly VisualChangeRecord[],
): MapProjectedLayer[] {
  const remaining = [...ordinary]
  const proposal = visualProposalLayerOf(proposals)
  const change = visualChangeLayerOf(changes)
  const rebuilt: MapProjectedLayer[] = []
  for (const prior of previous) {
    const next = prior.role === 'visual-proposal' ? proposal : prior.role === 'visual-change' ? change
      : remaining.find(layer => layer.id === prior.id)
    if (next !== undefined) {
      rebuilt.push(next)
      const index = remaining.findIndex(layer => layer.id === next.id)
      if (index >= 0) remaining.splice(index, 1)
    }
  }
  if (proposal !== undefined && !rebuilt.some(layer => layer.id === proposal.id)) rebuilt.unshift(proposal)
  if (change !== undefined && !rebuilt.some(layer => layer.id === change.id)) rebuilt.unshift(change)
  return [...rebuilt, ...remaining]
}

/**
 * Settle an agent annotation result without impersonating a user notice.
 * @param state - accepted map state.
 * @param meta - validated agent annotation metadata.
 * @param callId - paired tool-call identity.
 * @param seq - result sequence.
 * @returns the updated state, or an unchanged revision with a diagnostic.
 */
export function settleAgentAnnotation(state: MapProjectionState, meta: AgentAnnotationMeta, callId: string, seq: number): MapProjectionState {
  if (state.operations.some(operation => operation.operationId === meta.operationId)) return state
  if (state.revision !== meta.targetRevision) return withDiagnostic(state, seq, 'stale-revision')
  try {
    const change = meta.change
    if (change.op === 'annotation-undo') {
      const target = state.operations.find(operation => operation.operationId === change.operationId)
      const inverse = target?.annotationInverse
      if (inverse?.visualProposal !== undefined || inverse?.visualChange !== undefined) {
        const priorProposal = inverse.visualProposal
        const priorChange = inverse.visualChange
        const current = priorProposal !== undefined
          ? state.visualProposals.find(entry => entry.proposalId === priorProposal.proposalId)
          : state.visualChanges.find(entry => entry.changeId === priorChange?.changeId)
        if (current === undefined || target?.post.visualDecisionDigest !== stableDigestOf(current)
          || target.post.annotationDigest !== annotationDigestOf(annotationLayerOf(state))) {
          return withDiagnostic(state, seq, 'stale-revision')
        }
        const proposals = priorProposal === undefined ? state.visualProposals
          : state.visualProposals.map(entry => entry.proposalId === priorProposal.proposalId ? priorProposal : entry)
        const changes = priorChange === undefined ? state.visualChanges
          : state.visualChanges.map(entry => entry.changeId === priorChange.changeId ? priorChange : entry)
        let layers = state.layers.filter(layer => layer.role !== 'visual-proposal' && layer.role !== 'visual-change')
        const currentAnnotation = annotationLayerOf(state)
        if (inverse.layer === null) layers = layers.filter(layer => layer.role !== 'user-annotation')
        else if (currentAnnotation === undefined) layers = [annotationClone(inverse.layer), ...layers]
        else layers = layers.map(layer => layer.id === USER_ANNOTATION_LAYER_ID ? annotationClone(inverse.layer as MapProjectedLayer) : layer)
        layers = rebuildCandidateLayers(state.layers, layers, proposals, changes)
        const revision = state.revision + 1
        const settled = withOperationRecord({ ...state, layers, visualProposals: proposals, visualChanges: changes, revision }, {
          index: (state.operations.at(-1)?.index ?? 0) + 1,
          operationId: meta.operationId, undoOf: target.index, writerId: 'agent', callId, resultSeq: seq, revision,
          summary: `annotation-undo ${change.operationId}`, inverse: null,
          annotationInverse: {
            layer: annotationLayerOf(state) === undefined ? null : annotationClone(annotationLayerOf(state) as MapProjectedLayer),
            ...(priorProposal === undefined ? {} : { visualProposal: current as VisualProposalRecord }),
            ...(priorChange === undefined ? {} : { visualChange: current as VisualChangeRecord }),
          },
          post: {
            annotationDigest: annotationDigestOf(inverse.layer ?? undefined),
            visualDecisionDigest: stableDigestOf(priorProposal ?? priorChange), requestDigest: stableDigestOf(change),
          },
        })
        return settled !== undefined && mapProjectionStateSchema.safeParse(settled).success
          ? settled : withDiagnostic(state, seq, 'annotation-limit')
      }
    }
    if (change.op === 'annotation-layer-style' || change.op === 'annotation-layer-order') {
      const previous = annotationLayerOf(state)
      if (previous === undefined) return withDiagnostic(state, seq, 'annotation-unknown')
      let layers: readonly MapProjectedLayer[]
      if (change.op === 'annotation-layer-style') {
        if (change.symbol?.presentation === 'heatmap'
          && (previous.style !== undefined || !isAllPointLayer(previous))) return withDiagnostic(state, seq, 'invalid-meta')
        const { symbol: _previousSymbol, ...withoutSymbol } = previous
        const updated = change.symbol === null ? withoutSymbol : { ...withoutSymbol, symbol: change.symbol }
        layers = state.layers.map(layer => layer.id === previous.id ? updated : layer)
      } else {
        const current = state.layers.map(layer => layer.id)
        if (change.layerIds.length !== current.length || new Set(change.layerIds).size !== current.length
          || change.layerIds.some(id => !current.includes(id))) return withDiagnostic(state, seq, 'style-layer-unknown')
        layers = change.layerIds.map(id => {
          const layer = state.layers.find(entry => entry.id === id)
          if (layer === undefined) throw new MapChangeValidationError('stale-revision', `annotation reorder lost layer ${id}`)
          return layer
        })
      }
      const nextLayer = layers.find(layer => layer.id === USER_ANNOTATION_LAYER_ID)
      const revision = state.revision + 1
      const settled = withOperationRecord({ ...state, layers, revision }, {
        index: (state.operations.at(-1)?.index ?? 0) + 1,
        operationId: meta.operationId, undoOf: null, writerId: 'agent', callId, resultSeq: seq, revision,
        summary: change.op, inverse: null,
        annotationInverse: {
          layer: annotationClone(previous),
          ...(change.op === 'annotation-layer-order' ? { order: state.layers.map(layer => layer.id) } : {}),
        },
        post: {
          annotationDigest: annotationDigestOf(nextLayer),
          ...(change.op === 'annotation-layer-order' ? { order: layers.map(layer => layer.id) } : {}),
          requestDigest: stableDigestOf(change),
        },
      })
      return settled !== undefined && mapProjectionStateSchema.safeParse(settled).success
        ? settled : withDiagnostic(state, seq, 'annotation-limit')
    }
    if (change.op === 'visual-proposal-apply' || change.op === 'visual-proposal-dismiss'
      || change.op === 'visual-change-apply' || change.op === 'visual-change-dismiss') {
      const proposalChange = 'proposalId' in change
      const apply = change.op.endsWith('-apply')
      const prior = proposalChange
        ? state.visualProposals.find(entry => entry.proposalId === change.proposalId)
        : state.visualChanges.find(entry => entry.changeId === change.changeId)
      if (prior === undefined || prior.status !== 'proposed') {
        return withDiagnostic(state, seq, proposalChange ? 'visual-proposal-unknown' : 'comparison-unknown')
      }
      const featureId = apply ? meta.featureId : undefined
      if (apply && featureId === undefined) return withDiagnostic(state, seq, 'invalid-meta')
      const reviewed = {
        ...prior, status: apply ? 'agent-applied' as const : 'agent-dismissed' as const,
        reviewedAt: meta.at, reviewedBy: 'agent' as const, humanEdited: false, acceptedFeatureId: featureId ?? null,
      }
      const proposals = proposalChange
        ? state.visualProposals.map(entry => entry.proposalId === change.proposalId ? reviewed as VisualProposalRecord : entry)
        : state.visualProposals
      const changes = proposalChange
        ? state.visualChanges
        : state.visualChanges.map(entry => entry.changeId === change.changeId ? reviewed as VisualChangeRecord : entry)
      let layers = state.layers.filter(layer => layer.role !== 'visual-proposal' && layer.role !== 'visual-change')
      if (apply) {
        const previous = annotationLayerOf(state)
        const created = annotationLayerAfterChange(previous, {
          op: 'annotation-create', geometry: prior.geometry, name: prior.category,
          ...(prior.note === '' ? {} : { description: prior.note }),
        }, { sessionId: meta.sessionId, at: meta.at, featureId: featureId as string, operationId: meta.operationId })
        if (created === undefined || created.data === undefined) return withDiagnostic(state, seq, 'invalid-meta')
        const features = created.data.features.map(feature => feature.id === featureId
          ? { ...feature, properties: { ...feature.properties, dshAuthor: 'agent', dshSource: proposalChange ? 'visual-proposal' : 'visual-change' } }
          : feature)
        const data: GeoJsonFeatureCollection = { type: 'FeatureCollection', features }
        const annotation = { ...created, data, displayDigest: stableDigestOf(data) }
        layers = previous === undefined ? [annotation, ...layers]
          : layers.map(layer => layer.id === USER_ANNOTATION_LAYER_ID ? annotation : layer)
      }
      layers = rebuildCandidateLayers(state.layers, layers, proposals, changes)
      const revision = state.revision + 1
      const settled = withOperationRecord({ ...state, layers, visualProposals: proposals, visualChanges: changes, revision }, {
        index: (state.operations.at(-1)?.index ?? 0) + 1,
        operationId: meta.operationId, undoOf: null, writerId: 'agent', callId, resultSeq: seq, revision,
        summary: change.op, inverse: null,
        annotationInverse: {
          layer: annotationLayerOf(state) === undefined ? null : annotationClone(annotationLayerOf(state) as MapProjectedLayer),
          ...(proposalChange ? { visualProposal: prior as VisualProposalRecord } : { visualChange: prior as VisualChangeRecord }),
        },
        post: {
          annotationDigest: annotationDigestOf(layers.find(layer => layer.role === 'user-annotation')),
          visualDecisionDigest: stableDigestOf(reviewed), requestDigest: stableDigestOf(change),
        },
      })
      return settled !== undefined && mapProjectionStateSchema.safeParse(settled).success
        ? settled : withDiagnostic(state, seq, 'annotation-limit')
    }
    return settleAnnotationUserChange(state, {
      seq, operationId: meta.operationId, targetRevision: meta.targetRevision,
      change, sessionId: meta.sessionId, at: meta.at,
      featureId: change.op === 'annotation-update' ? change.featureId : 'ann-000000000000000000000000',
      writerId: 'agent', callId,
    })
  } catch (error) {
    if (error instanceof MapChangeValidationError) return withDiagnostic(state, seq, error.code)
    throw error
  }
}

function applyCandidateAnnotation(
  state: MapProjectionState,
  layers: MapProjectedLayer[],
  create: AnnotationUserChange,
  context: { readonly sessionId: string; readonly at: string; readonly featureId: string; readonly operationId: string },
): { readonly ok: true; readonly layers: MapProjectedLayer[] } | { readonly ok: false; readonly code: MapDiagnosticCode } {
  try {
    const annotationNext = annotationLayerAfterChange(annotationLayerOf(state), create, context)
    const ordinary = layers.filter(layer => layer.role !== 'user-annotation' && layer.id !== USER_ANNOTATION_LAYER_ID)
    return { ok: true, layers: annotationNext === undefined ? ordinary : [annotationNext, ...ordinary] }
  } catch (error) {
    if (error instanceof MapChangeValidationError) return { ok: false, code: error.code }
    return { ok: false, code: 'invalid-meta' }
  }
}

/**
 * Settle one user map change written directly from the UI panel.
 * @param state - the accepted state.
 * @param input - the committing event seq, operation id, target revision, and lowered change.
 * @returns the next state.
 */
export function settleUserChange(
  state: MapProjectionState,
  input: {
    readonly seq: number
    readonly operationId: string
    readonly targetRevision: number
    readonly change: MapChange | AnnotationUserChange | VisualProposalUserChange | VisualChangeUserChange
    readonly sessionId?: string
    readonly at?: string
    readonly featureId?: string
  },
): MapProjectionState {
  const { seq, operationId, targetRevision, change } = input
  if (state.operations.some(applied => applied.operationId === operationId)) return state
  if (targetRevision !== state.revision) return withDiagnostic(state, seq, 'stale-revision')
  if (change.op === 'annotation-create' || change.op === 'annotation-update'
    || change.op === 'annotation-delete' || change.op === 'annotation-undo') {
    try {
      return settleAnnotationUserChange(state, { ...input, change: input.change as AnnotationUserChange })
    } catch (error) {
      if (error instanceof MapChangeValidationError) return withDiagnostic(state, seq, error.code)
      return withDiagnostic(state, seq, 'invalid-meta')
    }
  }
  if (change.op === 'visual-proposal-accept' || change.op === 'visual-proposal-reject') {
    const proposal = state.visualProposals.find(candidate => candidate.proposalId === change.proposalId)
    if (proposal === undefined || proposal.status !== 'proposed' || change.expectedRevision !== state.revision) {
      return withDiagnostic(state, seq, 'visual-proposal-unknown')
    }
    const reviewedAt = input.at ?? new Date().toISOString()
    const humanEdited = change.op === 'visual-proposal-accept'
      && (change.name !== undefined || change.description !== undefined || change.geometry !== undefined)
    const acceptedFeatureId = change.op === 'visual-proposal-accept' ? input.featureId ?? undefined : undefined
    if (change.op === 'visual-proposal-accept' && acceptedFeatureId === undefined) return withDiagnostic(state, seq, 'invalid-meta')
    const reviewed: VisualProposalRecord = {
      ...proposal,
      status: change.op === 'visual-proposal-accept' ? 'accepted' : 'rejected',
      reviewedAt,
      humanEdited,
      acceptedFeatureId: acceptedFeatureId ?? null,
    }
    const nextProposals = state.visualProposals.map(candidate => candidate.proposalId === proposal.proposalId ? reviewed : candidate)
    let layers = state.layers.filter(layer => layer.role !== 'visual-proposal' && layer.id !== VISUAL_PROPOSAL_LAYER_ID)
    if (change.op === 'visual-proposal-accept') {
      const updated = applyCandidateAnnotation(state, layers, {
        op: 'annotation-create',
        geometry: change.geometry ?? proposal.geometry,
        name: change.name ?? proposal.category,
        ...(change.description !== undefined ? { description: change.description } : proposal.note === '' ? {} : { description: proposal.note }),
      }, { sessionId: input.sessionId ?? '', at: reviewedAt, featureId: acceptedFeatureId as string, operationId })
      if (!updated.ok) return withDiagnostic(state, seq, updated.code)
      layers = updated.layers
    }
    const derived = visualProposalLayerOf(nextProposals)
    if (derived !== undefined) layers = [derived, ...layers]
    const nextRevision = state.revision + 1
    const next: MapProjectionState = {
      ...state,
      layers,
      visualProposals: nextProposals,
      revision: nextRevision,
    }
    const operation: MapOperationRecord = {
      index: (state.operations.at(-1)?.index ?? 0) + 1,
      operationId,
      undoOf: null,
      writerId: 'user',
      callId: operationId,
      resultSeq: seq,
      revision: nextRevision,
      summary: `${change.op} ${change.proposalId}`,
      inverse: null,
      annotationInverse: { layer: annotationLayerOf(state) ?? null },
      post: { annotationDigest: annotationDigestOf(annotationLayerOf(next)), requestDigest: stableDigestOf(change) },
    }
    const settled = withOperationRecord(next, operation)
    return settled !== undefined && mapProjectionStateSchema.safeParse(settled).success
      ? settled
      : withDiagnostic(state, seq, 'visual-proposal-limit')
  }
  if (change.op === 'visual-change-accept' || change.op === 'visual-change-reject') {
    const candidate = state.visualChanges.find(entry => entry.changeId === change.changeId)
    if (candidate === undefined || candidate.status !== 'proposed' || change.expectedRevision !== state.revision) {
      return withDiagnostic(state, seq, 'comparison-unknown')
    }
    const reviewedAt = input.at ?? new Date().toISOString()
    const humanEdited = change.op === 'visual-change-accept'
      && (change.name !== undefined || change.description !== undefined || change.geometry !== undefined)
    const acceptedFeatureId = change.op === 'visual-change-accept' ? input.featureId ?? undefined : undefined
    if (change.op === 'visual-change-accept' && acceptedFeatureId === undefined) return withDiagnostic(state, seq, 'invalid-meta')
    const reviewed: VisualChangeRecord = {
      ...candidate,
      status: change.op === 'visual-change-accept' ? 'accepted' : 'rejected',
      reviewedAt,
      humanEdited,
      acceptedFeatureId: acceptedFeatureId ?? null,
    }
    const nextChanges = state.visualChanges.map(entry => entry.changeId === candidate.changeId ? reviewed : entry)
    let layers = state.layers.filter(layer => layer.role !== 'visual-change' && layer.id !== VISUAL_CHANGE_LAYER_ID)
    if (change.op === 'visual-change-accept') {
      const updated = applyCandidateAnnotation(state, layers, {
        op: 'annotation-create',
        geometry: change.geometry ?? candidate.geometry,
        name: change.name ?? candidate.category,
        ...(change.description !== undefined ? { description: change.description } : candidate.note === '' ? {} : { description: candidate.note }),
      }, { sessionId: input.sessionId ?? '', at: reviewedAt, featureId: acceptedFeatureId as string, operationId })
      if (!updated.ok) return withDiagnostic(state, seq, updated.code)
      layers = updated.layers
    }
    const derived = visualChangeLayerOf(nextChanges)
    if (derived !== undefined) layers = [derived, ...layers]
    const nextRevision = state.revision + 1
    const next: MapProjectionState = { ...state, layers, visualChanges: nextChanges, revision: nextRevision }
    const operation: MapOperationRecord = {
      index: (state.operations.at(-1)?.index ?? 0) + 1,
      operationId,
      undoOf: null,
      writerId: 'user',
      callId: operationId,
      resultSeq: seq,
      revision: nextRevision,
      summary: `${change.op} ${change.changeId}`,
      inverse: null,
      annotationInverse: { layer: annotationLayerOf(state) ?? null },
      post: { annotationDigest: annotationDigestOf(annotationLayerOf(next)), requestDigest: stableDigestOf(change) },
    }
    const settled = withOperationRecord(next, operation)
    return settled !== undefined && mapProjectionStateSchema.safeParse(settled).success
      ? settled
      : withDiagnostic(state, seq, 'comparison-limit')
  }
  const mapChange = change as MapChange
  try {
    validateMapChangeCandidate(state, mapChange)
  } catch (error) {
    if (error instanceof MapChangeValidationError) return withDiagnostic(state, seq, error.code)
    return withDiagnostic(state, seq, 'invalid-meta')
  }
  const refusal = foldRefusalFor(state, mapChange)
  if (refusal !== null) return withDiagnostic(state, seq, refusal)
  const { inverse, post, summary } = inverseAndPostOf(state, mapChange)
  const nextRevision = state.revision + 1
  const ledger: MapOperationRecord = {
    index: (state.operations[state.operations.length - 1]?.index ?? 0) + 1,
    operationId,
    undoOf: null,
    writerId: 'user',
    callId: operationId,
    resultSeq: seq,
    revision: nextRevision,
    summary,
    inverse,
    post: { ...post, requestDigest: stableDigestOf(mapChange) },
  }
  const settled = withOperationRecord({ ...applyChangeLayers(state, mapChange), revision: nextRevision }, ledger)
  return settled ?? withDiagnostic(state, seq, 'oversized-meta')
}
