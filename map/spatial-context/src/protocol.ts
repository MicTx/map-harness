/**
 * The `decisionFrame` protocol: the plain-JSON persisted state of the
 * spatial-context projection and the pure fold every accepted session event
 * passes through.
 *
 * Commit discipline: the state only folds accepted session events. A GoalContract advances on every accepted real
 * `user/message` (`source.kind === 'user'`); a PlanState revision folds only
 * from a successful, paired, first-settled `decision_update` result whose
 * versioned `decision-change` record cites the current goal and plan
 * revisions; evidence folds only from settled spatial tool results with a
 * decodable record — failed results fold as bounded `failed-tool` entries,
 * and unknown versions are read-only diagnostics. Snapshot injections fold
 * only from snapshot `user/message` events that actually entered the
 * surface, so an injection is never confirmed by composition alone.
 *
 * @module @map-harness/spatial-context/protocol
 */
import { z } from 'zod'
import {
  bounded,
  checkPlanUpdate,
  DECISION_FRAME_STATE_VERSION,
  evidenceIdOf,
  isUserAuthoritySource,
  MAX_EVIDENCE_ENTRIES,
  MAX_EVIDENCE_METRICS,
  MAX_EVIDENCE_TEXT_CHARS,
  MAX_FRAME_DIAGNOSTICS,
  MAX_GOAL_QUESTION_CHARS,
  MAX_INJECTION_RECORDS,
  MAX_PENDING_FRAME_CALLS,
  MAX_RESOURCE_CANDIDATES,
  MAX_SEEN_TOOLS,
  questionIdOf,
  type DecisionFrame,
  type EvidenceEntry,
  type EvidenceMetric,
  type FrameDiagnosticCode,
  type GoalContract,
  type InjectionRecord,
  type PlanGap,
  type PlanState,
  type ResourceCandidate,
} from './frame.ts'
import {
  foldConsumption,
  foldContextBytes,
  foldGapRetry,
  foldStep,
  initialBudgetLedger,
  type BudgetLedger,
} from './budget.ts'
import {
  decodeDecisionChangeMeta,
  readAnalysisResult,
  readCatalogResult,
  readDecisionModelResult,
  readRunResult,
  readScaleResult,
  readSaveReceipt,
  readStatResult,
  readTerrainResult,
  readTerrainSlopeResult,
  readVizStyleResult,
  type AnalysisFamilyRead,
} from './records.ts'

/**
 * The plugin name every injected snapshot message cites as its source
 * plugin. The fold recognizes exactly this name; look-alike sources never
 * confirm injections.
 */
export const SPATIAL_CONTEXT_PLUGIN_NAME = '@map-harness/spatial-context'

export { DECISION_FRAME_STATE_VERSION }

/** The fixed spatial tool names whose calls/results the frame folds. Pinned to the map-tools unified catalog by a parity test. */
export const FRAME_SPATIAL_TOOL_NAMES = [
  'map_add_layer',
  'map_draw',
  'map_remove_layer',
  'map_set_view',
  'map_fit_view',
  'map_set_mode',
  'map_set_basemap',
  'map_set_imagery',
  'map_list_basemaps',
  'map_get_state',
  'map_locate',
  'map_observe',
  'map_compare_views',
  'map_use',
  'map_markup',
  'map_edit_annotation',
  'map_refine_aoi',
  'map_mark_changes',
  'map_apply_patch',
  'map_undo',
  'layer_set_state',
  'layer_set_style',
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
  'geo_line_of_sight',
  'terrain_add_layer',
  'terrain_viewshed',
  'terrain_slope',
  'catalog_register',
  'catalog_merge',
  'catalog_resolve',
  'data_import',
  'data_export',
  'map_save',
  'decision_update',
  'run_submit',
  'run_get',
  'run_cancel',
  'stats_zonal',
  'stats_autocorrelation',
  'stats_hotspot',
  'pattern_change',
  'pattern_cluster',
  'pattern_flow',
  'attribution_association',
  'attribution_explain',
  'attribution_effect',
  'forecast_validate',
  'forecast_fit',
  'forecast_predict',
  'scenario_compare',
  'location_allocate',
  'viz_recommend',
  'viz_create_style',
  'viz_density',
  'viz_export_kml',
  'viz_classify',
  'viz_compare',
  'viz_aggregate',
  'stream_open',
  'stream_advance',
  'stream_pause',
  'stream_resume',
  'stream_materialize',
  'scale_ingest',
  'scale_read',
  'scale_scan',
] as const

/** One spatial tool name the frame folds. */
export type FrameSpatialToolName = typeof FRAME_SPATIAL_TOOL_NAMES[number]

/** Batch pipeline coordinator tool name tracked in `pendingCalls`. */
export const SPATIAL_PIPELINE_TOOL_NAME = 'spatial_pipeline' as const

/** Durable `tool/result.meta` kind produced by `spatial_pipeline`. */
export const SPATIAL_PIPELINE_BATCH_META_KIND = 'spatial-pipeline-batch' as const

/** Current wire schema version for {@link SpatialPipelineBatchMeta}. */
export const SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION = 1 as const

/** Any tool name tracked in `pendingCalls`: spatial tools plus `spatial_pipeline`. */
export type PendingFrameToolName = FrameSpatialToolName | typeof SPATIAL_PIPELINE_TOOL_NAME

/** Maximum serialized spatial meta bytes retained per fold diagnostic line. */
const MAX_LIMITATION_LINES = 8

/** Maximum characters of one folded limitation/diagnostic line. */
const MAX_LIMITATION_CHARS = 200

/** One unsettled spatial call between its `tool/call` and `tool/result`. */
export interface PendingFrameCall {
  readonly callId: string
  /** Seq of the accepted `tool/call`. */
  readonly callSeq: number
  readonly name: PendingFrameToolName
}

/**
 * The plain-JSON persisted state of the `decisionFrame` projection
 * (cache-writeable by contract): the authoritative DecisionFrame plus the
 * fold bookkeeping (pending calls, budget ledger).
 */
export interface SpatialContextState extends DecisionFrame {
  /** Self-describing persisted-state generation; the unit's `stateVersion` equals it. */
  readonly stateVersion: typeof DECISION_FRAME_STATE_VERSION
  readonly pendingCalls: readonly PendingFrameCall[]
  readonly budget: BudgetLedger
}

/**
 * Build the initial plain-JSON state for a fresh session.
 * @returns fresh `SpatialContextState` with empty ledgers and zero budget counters.
 */
export function initialSpatialContextState(): SpatialContextState {
  return {
    stateVersion: DECISION_FRAME_STATE_VERSION,
    goal: null,
    plan: null,
    evidence: [],
    resources: [],
    injections: [],
    diagnostics: [],
    seenTools: [],
    hasObservedMap: false,
    pendingCalls: [],
    budget: initialBudgetLedger(),
  }
}

/** Persisted projection state schema: validates cache rows and restore seeds. */
export const spatialContextStateSchema: z.ZodType<SpatialContextState> = z.object({
  stateVersion: z.literal(DECISION_FRAME_STATE_VERSION),
  goal: z.object({
    questionId: z.string().min(1),
    goalRevision: z.number().int().positive(),
    question: z.string().max(MAX_GOAL_QUESTION_CHARS),
    sourceSeq: z.number().int().nonnegative(),
    sourceKind: z.literal('user-message'),
    acceptedAt: z.number().int().nonnegative(),
  }).strict().nullable(),
  plan: z.object({
    planRevision: z.number().int().positive(),
    goalRevision: z.number().int().nonnegative(),
    questionId: z.string().min(1),
    interpretation: z.string().exactOptional(),
    methods: z.array(z.object({
      name: z.string().min(1),
      rationale: z.string().exactOptional(),
    }).strict()),
    steps: z.array(z.string()),
    gaps: z.array(z.object({
      id: z.string().min(1),
      description: z.string(),
      status: z.enum(['open', 'blocked', 'resolved']),
    }).strict()),
    sourceSeq: z.number().int().nonnegative(),
  }).strict().nullable(),
  evidence: z.array(z.object({
    evidenceId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    kind: z.enum(['analysis-result', 'catalog-result', 'map-save-receipt', 'failed-tool', 'decision-change']),
    tool: z.string().min(1),
    status: z.enum(['succeeded', 'partial', 'unknown', 'not_applicable', 'failed']),
    ref: z.string().exactOptional(),
    contentDigest: z.string().exactOptional(),
    scanFeatures: z.number().int().nonnegative().exactOptional(),
    limitations: z.array(z.string()),
    metrics: z.array(z.object({
      name: z.string().min(1).max(MAX_EVIDENCE_TEXT_CHARS),
      value: z.union([z.number(), z.string().max(MAX_EVIDENCE_TEXT_CHARS)]).nullable(),
      unit: z.string().min(1).max(MAX_EVIDENCE_TEXT_CHARS).exactOptional(),
    }).strict()).min(1).max(MAX_EVIDENCE_METRICS).exactOptional(),
    claimLevel: z.string().min(1).max(MAX_EVIDENCE_TEXT_CHARS).exactOptional(),
    goalRevision: z.number().int().positive().exactOptional(),
  }).strict()),
  resources: z.array(z.object({
    ref: z.string().min(1),
    contentDigest: z.string().min(1),
    schemaDigest: z.string().min(1),
    nativeCrs: z.string(),
    featureCount: z.number().int().nonnegative(),
    authorization: z.string(),
    presentedAt: z.number().int().nonnegative(),
  }).strict()),
  injections: z.array(z.object({
    seq: z.number().int().nonnegative(),
    digest: z.string().min(1),
    form: z.enum(['baseline', 'increment']),
    bytes: z.number().int().nonnegative(),
  }).strict()),
  diagnostics: z.array(z.object({
    seq: z.number().int().nonnegative(),
    code: z.enum([
      'failed-result',
      'unknown-schema-version',
      'unknown-kind',
      'invalid-meta',
      'oversized-meta',
      'call-pairing',
      'goal-revision-stale',
      'plan-revision-conflict',
      'unknown-evidence-ref',
      'pending-overflow',
    ]),
  }).strict()),
  seenTools: z.array(z.string().min(1)),
  hasObservedMap: z.boolean(),
  pendingCalls: z.array(z.object({
    callId: z.string().min(1),
    callSeq: z.number().int().nonnegative(),
    name: z.enum([...FRAME_SPATIAL_TOOL_NAMES, SPATIAL_PIPELINE_TOOL_NAME]),
  }).strict()),
  budget: z.object({
    stepsUsed: z.number().int().nonnegative(),
    metaBytes: z.number().int().nonnegative(),
    contextBytes: z.number().int().nonnegative(),
    scanFeatures: z.number().int().nonnegative(),
    gapRetries: z.record(z.string(), z.number().int().nonnegative()),
  }).strict(),
}).strict()

/** Append one diagnostic, dropping the oldest beyond the bound. */
function withDiagnostic(state: SpatialContextState, seq: number, code: FrameDiagnosticCode): SpatialContextState {
  const diagnostics = [...state.diagnostics, { seq, code }]
  return { ...state, diagnostics: bounded(diagnostics, MAX_FRAME_DIAGNOSTICS) }
}

/** Drop the oldest beyond the bound on bounded lists (pure helper). */
function withEntry<T>(entries: readonly T[], entry: T, max: number): readonly T[] {
  return bounded([...entries, entry], max)
}

/** Extract the bounded text of one user message from its text blocks. */
function textOfContent(content: readonly { readonly type: string; readonly text?: string }[]): string {
  const text = content
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join('\n')
  return text.length > MAX_GOAL_QUESTION_CHARS ? text.slice(0, MAX_GOAL_QUESTION_CHARS) : text
}

/** Extract the first tool-result block of one `tool/result` event. */
function toolResultBlockOf(event: { readonly data: { readonly message: { readonly toolCallId?: string; readonly isError?: boolean; readonly content: readonly unknown[] } } }):
  | { readonly toolCallId: string; readonly isError: boolean }
  | undefined {
  if (typeof event.data.message.toolCallId === 'string') {
    return { toolCallId: event.data.message.toolCallId, isError: event.data.message.isError === true }
  }
  for (const candidate of event.data.message.content) {
    if (typeof candidate === 'object' && candidate !== null && 'type' in candidate
      && (candidate as { type: unknown }).type === 'tool-result'
      && 'toolCallId' in candidate && typeof (candidate as { toolCallId: unknown }).toolCallId === 'string') {
      const block = candidate as { toolCallId: string; isError?: boolean }
      return { toolCallId: block.toolCallId, isError: block.isError === true }
    }
  }
  return undefined
}

/** Fold one accepted real user message into a new GoalContract (pure). */
function foldGoal(state: SpatialContextState, event: {
  readonly seq: number
  readonly time: number
  readonly data: {
    readonly source: { readonly kind: string }
    readonly content: readonly { readonly type: string; readonly text?: string }[]
  }
}): SpatialContextState {
  if (!isUserAuthoritySource(event.data.source)) return state
  const question = textOfContent(event.data.content)
  if (question.trim().length === 0) return state
  const goal: GoalContract = {
    questionId: questionIdOf(event.seq),
    goalRevision: (state.goal?.goalRevision ?? 0) + 1,
    question,
    sourceSeq: event.seq,
    sourceKind: 'user-message',
    acceptedAt: event.time,
  }
  return { ...state, goal }
}

/** Parsed header of one injected snapshot message. */
export interface SnapshotHeader {
  readonly kind: 'baseline' | 'increment'
  /** Goal revision the snapshot was composed against. */
  readonly goal: number
  /** Content digest of the snapshot body. */
  readonly digest: string
}

/**
 * Parse the versioned header line of one injected snapshot text. Returns
 * `undefined` for anything the current writer did not produce.
 * @param text - the full injected snapshot text.
 * @returns the parsed snapshot header, or `undefined` when invalid.
 */
export function parseSnapshotHeader(text: string): SnapshotHeader | undefined {
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? text.length : text.indexOf('\n'))
  const match = /^spatial-context\/snapshot v1 kind=(baseline|increment) goal=(\d+) digest=([0-9a-f]{16})$/.exec(firstLine)
  if (match === null) return undefined
  const kind = match[1]
  const goal = match[2]
  const digest = match[3]
  if (kind === undefined || goal === undefined || digest === undefined) return undefined
  return { kind: kind as 'baseline' | 'increment', goal: Number(goal), digest }
}

/** Fold one accepted snapshot injection (confirmed only by actual entry). */
function foldInjection(state: SpatialContextState, event: {
  readonly seq: number
  readonly data: {
    readonly source: { readonly kind: string; readonly plugin?: string }
    readonly content: readonly { readonly type: string; readonly text?: string }[]
  }
}): SpatialContextState {
  const source = event.data.source
  if (!((source.kind === 'spatial-context' || source.kind === 'plugin') && source.plugin === SPATIAL_CONTEXT_PLUGIN_NAME)) return state
  const text = textOfContent(event.data.content)
  const header = parseSnapshotHeader(text)
  if (header === undefined) return state
  const bytes = Buffer.byteLength(text, 'utf8')
  const record: InjectionRecord = { seq: event.seq, digest: header.digest, form: header.kind, bytes }
  const injections = withEntry(state.injections, record, MAX_INJECTION_RECORDS)
  return { ...state, injections, budget: foldContextBytes(state.budget, bytes) }
}

/** Append one seen tool name to the bounded first-seen list. */
function recordSeenTool(seenTools: readonly string[], name: string): readonly string[] {
  return seenTools.includes(name) ? seenTools : bounded([...seenTools, name], MAX_SEEN_TOOLS)
}

/** Track one accepted spatial tool call (pending until its result settles). */
function foldToolCall(state: SpatialContextState, event: {
  readonly seq: number
  readonly data: { readonly callId: string; readonly name: string }
}): SpatialContextState {
  const isSpatialTool = (FRAME_SPATIAL_TOOL_NAMES as readonly string[]).includes(event.data.name)
  const isPipeline = event.data.name === SPATIAL_PIPELINE_TOOL_NAME
  if (!isSpatialTool && !isPipeline) return state
  const seenTools = isSpatialTool ? recordSeenTool(state.seenTools, event.data.name) : state.seenTools
  const hasObservedMap = state.hasObservedMap || event.data.name === 'map_observe'
  const entry: PendingFrameCall = {
    callId: event.data.callId,
    callSeq: event.seq,
    name: event.data.name as PendingFrameToolName,
  }
  const next: SpatialContextState = { ...state, seenTools, hasObservedMap }
  if (state.pendingCalls.length + 1 > MAX_PENDING_FRAME_CALLS) {
    // Damaged or adversarial logs must not grow pending calls without bound:
    // evict the oldest into a bounded diagnostic; its later result settles
    // as unpaired and changes nothing.
    return withDiagnostic({ ...next, pendingCalls: [...state.pendingCalls.slice(1), entry] }, event.seq, 'pending-overflow')
  }
  return { ...next, pendingCalls: [...state.pendingCalls, entry] }
}

/**
 * Append one evidence entry to the bounded ledger, stamped with the goal
 * revision current at settlement so a later goal can label it.
 */
function admitEvidence(state: SpatialContextState, entry: EvidenceEntry): readonly EvidenceEntry[] {
  const stamped = state.goal === null ? entry : { ...entry, goalRevision: state.goal.goalRevision }
  return withEntry(state.evidence, stamped, MAX_EVIDENCE_ENTRIES)
}

/** Clip one evidence text to the bounded width. */
function clipped(text: string): string {
  return text.length > MAX_EVIDENCE_TEXT_CHARS ? text.slice(0, MAX_EVIDENCE_TEXT_CHARS) : text
}

/**
 * The bounded headline values one record contributes: the first
 * MAX_EVIDENCE_METRICS in the record's own order, names, string values, and
 * units clipped, and a non-finite number recorded as `null`.
 */
function boundedMetrics(metrics: readonly EvidenceMetric[] | undefined): { readonly metrics?: readonly EvidenceMetric[] } {
  if (metrics === undefined || metrics.length === 0) return {}
  return {
    metrics: metrics.slice(0, MAX_EVIDENCE_METRICS).map(metric => ({
      name: clipped(metric.name),
      value: typeof metric.value === 'string' ? clipped(metric.value) : (metric.value === null || Number.isFinite(metric.value) ? metric.value : null),
      ...(metric.unit === undefined || metric.unit === '' ? {} : { unit: clipped(metric.unit) }),
    })),
  }
}

/** Bounded limitation lines folded from a record's own list or an error text. */
function boundedLimitations(lines: readonly string[]): readonly string[] {
  return bounded(
    lines.filter(line => line.trim().length > 0).map(line => line.length > MAX_LIMITATION_CHARS ? line.slice(0, MAX_LIMITATION_CHARS) : line),
    MAX_LIMITATION_LINES,
  )
}

/** The plan candidate a decoded decision-change record carries, as the fold applies it. */
function planOfUpdate(
  goal: GoalContract,
  planRevision: number,
  sourceSeq: number,
  update: {
    readonly interpretation?: string
    readonly methods?: readonly { readonly name: string; readonly rationale?: string }[]
    readonly steps?: readonly string[]
    readonly gaps?: readonly PlanGap[]
  },
): PlanState {
  return {
    planRevision,
    goalRevision: goal.goalRevision,
    questionId: goal.questionId,
    ...(update.interpretation === undefined ? {} : { interpretation: update.interpretation }),
    methods: update.methods ?? [],
    steps: update.steps ?? [],
    gaps: update.gaps ?? [],
    sourceSeq,
  }
}

/** Per-step durable metadata summary stored inside `spatial-pipeline-batch` v1. */
export interface FramePipelineStepMeta {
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
export interface FramePipelineBatchMeta {
  readonly kind: typeof SPATIAL_PIPELINE_BATCH_META_KIND
  readonly schemaVersion: typeof SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION
  readonly outerCallSeq?: number
  readonly atomicity: 'atomic' | 'best-effort'
  readonly ok: boolean
  readonly rolledBack: boolean
  readonly initialRevision: number
  readonly finalRevision: number
  readonly steps: readonly FramePipelineStepMeta[]
}

const framePipelineBatchMetaSchema: z.ZodType<FramePipelineBatchMeta> = z.object({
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

/** Inputs to settling one paired spatial `tool/result` (mirrors the map protocol). */
export interface SettleFrameResultInput {
  /** Seq of the `tool/result` event being folded. */
  readonly resultSeq: number
  /** The pending entry the result settles (already removed by the caller). */
  readonly pending: PendingFrameCall
  /** Whether the result block is an error result. */
  readonly isError: boolean
  /** The durable `tool/result.meta` value, when the event carried one. */
  readonly meta: unknown
  /** The call seq the event itself cites (`sourceEventSeqs[0]`), when present. */
  readonly citedCallSeq: number | undefined
  /** Optional explicit evidence identifier (used when multiple batch steps share one result seq). */
  readonly evidenceId?: string
}

/**
 * Settle one paired `spatial_pipeline` batch result: validate `spatial-pipeline-batch` v1,
 * record `seenTools` for executed spatial steps, sequentially fold each succeeded step with
 * non-null `meta` using step-scoped evidence ids, and account for total batch meta bytes once.
 */
function settlePipelineBatchResult(state: SpatialContextState, input: SettleFrameResultInput): SpatialContextState {
  const { resultSeq, pending, isError, meta, citedCallSeq } = input
  if (isError) {
    const entry: EvidenceEntry = {
      evidenceId: input.evidenceId ?? evidenceIdOf(resultSeq),
      seq: resultSeq,
      kind: 'failed-tool',
      tool: pending.name,
      status: 'failed',
      limitations: [typeof meta === 'object' && meta !== null ? 'failed tool result; any carried meta is not applicable' : 'failed tool result'],
    }
    return { ...state, evidence: admitEvidence(state, entry) }
  }
  if (meta === undefined) return state
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
    return withDiagnostic(state, resultSeq, 'invalid-meta')
  }
  const header = meta as { kind?: unknown; schemaVersion?: unknown }
  if (header.kind !== SPATIAL_PIPELINE_BATCH_META_KIND) {
    return withDiagnostic(state, resultSeq, 'unknown-kind')
  }
  if (typeof header.schemaVersion === 'number' && header.schemaVersion !== SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION) {
    return withDiagnostic(state, resultSeq, 'unknown-schema-version')
  }
  const parsed = framePipelineBatchMetaSchema.safeParse(meta)
  if (!parsed.success) {
    return withDiagnostic(state, resultSeq, 'invalid-meta')
  }
  const batch = parsed.data
  if (batch.outerCallSeq !== undefined && batch.outerCallSeq !== pending.callSeq) {
    return withDiagnostic(state, resultSeq, 'call-pairing')
  }
  if (citedCallSeq !== undefined && citedCallSeq !== pending.callSeq) {
    return withDiagnostic(state, resultSeq, 'call-pairing')
  }
  const batchMetaBytes = Buffer.byteLength(JSON.stringify(meta), 'utf8')
  if (!batch.ok || batch.rolledBack) {
    return { ...state, budget: foldConsumption(state.budget, batchMetaBytes, 0) }
  }

  let current = state
  for (const step of batch.steps) {
    const isSpatialTool = (FRAME_SPATIAL_TOOL_NAMES as readonly string[]).includes(step.tool)
    if (step.status !== 'skipped' && isSpatialTool) {
      current = { ...current, seenTools: recordSeenTool(current.seenTools, step.tool) }
    }
    if (step.status !== 'succeeded' || step.meta === undefined || step.meta === null || !isSpatialTool) {
      continue
    }
    const stepPending: PendingFrameCall = {
      callId: pending.callId,
      callSeq: pending.callSeq,
      name: step.tool as FrameSpatialToolName,
    }
    current = settleFrameResult(current, {
      resultSeq,
      pending: stepPending,
      isError: false,
      meta: step.meta,
      citedCallSeq: pending.callSeq,
      evidenceId: evidenceIdOf(resultSeq, step.id),
    })
  }
  const foldedStepMetaBytes = current.budget.metaBytes - state.budget.metaBytes
  const envelopeBytes = Math.max(0, batchMetaBytes - foldedStepMetaBytes)
  if (envelopeBytes > 0) {
    current = { ...current, budget: foldConsumption(current.budget, envelopeBytes, 0) }
  }
  return current
}

/**
 * Settle one paired spatial result (pure): fold evidence, plan, resources,
 * budget consumption, and diagnostics per the record kind. Error results
 * fold a bounded `failed-tool` entry and never apply a domain record;
 * decode refusals and conflict checks record a bounded read-only diagnostic
 * and keep prior state.
 * @param state - the state with the pending entry already removed.
 * @param input - the settled result's identity, error flag, meta, citation.
 * @returns the next state.
 */
export function settleFrameResult(state: SpatialContextState, input: SettleFrameResultInput): SpatialContextState {
  if (input.pending.name === SPATIAL_PIPELINE_TOOL_NAME) {
    return settlePipelineBatchResult(state, input)
  }
  const { resultSeq, pending, isError, meta, citedCallSeq } = input
  const evidenceId = input.evidenceId ?? evidenceIdOf(resultSeq)
  if (isError) {
    const entry: EvidenceEntry = {
      evidenceId,
      seq: resultSeq,
      kind: 'failed-tool',
      tool: pending.name,
      status: 'failed',
      limitations: [typeof meta === 'object' && meta !== null ? 'failed tool result; any carried meta is not applicable' : 'failed tool result'],
    }
    return { ...state, evidence: admitEvidence(state, entry) }
  }
  if (meta === undefined) return state
  const metaBytes = Buffer.byteLength(JSON.stringify(meta) ?? 'null', 'utf8')
  if (pending.name === 'decision_update') {
    return settleDecisionChange(state, resultSeq, pending, meta, citedCallSeq, metaBytes)
  }
  if (pending.name.startsWith('geo_') && pending.name !== 'geo_line_of_sight') {
    return settleAnalysis(state, resultSeq, pending, meta, metaBytes, evidenceId)
  }
  if (pending.name.startsWith('catalog_')) {
    return settleCatalog(state, resultSeq, pending, meta, metaBytes, evidenceId)
  }
  if (pending.name === 'map_save') {
    return settleSave(state, resultSeq, pending, meta, metaBytes, evidenceId)
  }
  // The wider analysis families fold through their real meta protocols: the
  // bounded family readers decode the exact producer record, and the ledger
  // entry carries the record's own status and refs — never an invented one.
  const familyReader = familyReaderOf(pending.name)
  if (familyReader !== undefined) {
    return settleFamily(state, resultSeq, pending, meta, metaBytes, familyReader, evidenceId)
  }
  // Map mutations fold their meta bytes into the budget (display copies are
  // the largest metas) but leave evidence to the mapContainer projection.
  return { ...state, budget: foldConsumption(state.budget, metaBytes, 0) }
}

/** Resolve the family reader one wider analysis tool's meta decodes through. */
function familyReaderOf(name: string): ((meta: unknown) => AnalysisFamilyRead | undefined) | undefined {
  if (name.startsWith('stats_') || name.startsWith('pattern_')) return readStatResult
  if (name.startsWith('attribution_') || name.startsWith('forecast_') || name === 'scenario_compare' || name === 'location_allocate') return readDecisionModelResult
  if (name === 'viz_create_style') return readVizStyleResult
  if (name.startsWith('run_')) return readRunResult
  if (name === 'geo_line_of_sight' || name === 'terrain_viewshed') return readTerrainResult
  if (name === 'terrain_slope') return readTerrainSlopeResult
  if (name.startsWith('scale_')) return readScaleResult
  return undefined
}

/** Fold one wider analysis-family record: real status and refs, or a diagnostic. */
function settleFamily(
  state: SpatialContextState,
  resultSeq: number,
  pending: PendingFrameCall,
  meta: unknown,
  metaBytes: number,
  reader: (meta: unknown) => AnalysisFamilyRead | undefined,
  evidenceId: string,
): SpatialContextState {
  const read = reader(meta)
  if (read === undefined) {
    return withDiagnostic(state, resultSeq, 'invalid-meta')
  }
  const ref = read.ref ?? read.artifactRefs[0]
  const pendingRun = pending.name.startsWith('run_') && read.status === 'unknown'
  const limitations = pendingRun
    ? boundedLimitations(['作业未终态，不计成功', ...read.limitations])
    : boundedLimitations(read.limitations)
  const entry: EvidenceEntry = {
    evidenceId,
    seq: resultSeq,
    kind: 'analysis-result',
    tool: pending.name,
    status: read.status ?? 'succeeded',
    ...(ref !== undefined ? { ref } : {}),
    limitations,
    ...boundedMetrics(read.metrics),
    ...(read.claimLevel === undefined ? {} : { claimLevel: clipped(read.claimLevel) }),
  }
  const next: SpatialContextState = { ...state, evidence: admitEvidence(state, entry) }
  return { ...next, budget: foldConsumption(next.budget, metaBytes, 0) }
}

/** Fold one decision-change record: conflict checks first, then the plan write. */
function settleDecisionChange(
  state: SpatialContextState,
  resultSeq: number,
  pending: PendingFrameCall,
  meta: unknown,
  citedCallSeq: number | undefined,
  metaBytes: number,
): SpatialContextState {
  const decoded = decodeDecisionChangeMeta(meta)
  if (decoded.status !== 'ok') {
    return withDiagnostic(state, resultSeq, diagnosticCodeOf(decoded.code))
  }
  const record = decoded.meta
  if (record.sourceCallSeq !== pending.callSeq
    || (citedCallSeq !== undefined && citedCallSeq !== pending.callSeq)) {
    return withDiagnostic(state, resultSeq, 'call-pairing')
  }
  const refusal = checkPlanUpdate(state, {
    goalRevision: record.goalRevision,
    expectedPlanRevision: record.expectedPlanRevision,
    evidenceRefs: record.evidenceRefs,
  })
  if (refusal !== undefined) {
    return withDiagnostic(state, resultSeq, refusal)
  }
  const goal = state.goal as GoalContract
  const nextPlanRevision = (state.plan?.planRevision ?? 0) + 1
  let next: SpatialContextState = {
    ...state,
    plan: planOfUpdate(goal, nextPlanRevision, resultSeq, record.update),
  }
  for (const gap of record.update.gaps ?? []) {
    next = { ...next, budget: foldGapRetry(next.budget, gap.id, gap.status) }
  }
  return { ...next, budget: foldConsumption(next.budget, metaBytes, 0) }
}

/** Fold one analysis-result record into evidence and scan accounting. */
function settleAnalysis(
  state: SpatialContextState,
  resultSeq: number,
  pending: PendingFrameCall,
  meta: unknown,
  metaBytes: number,
  evidenceId: string,
): SpatialContextState {
  const read = readAnalysisResult(meta)
  if (read === undefined) {
    return withDiagnostic(state, resultSeq, 'invalid-meta')
  }
  const firstRefInput = read.inputs.find((input): input is Extract<typeof input, { resourceRef: string }> => 'resourceRef' in input)
  const entry: EvidenceEntry = {
    evidenceId,
    seq: resultSeq,
    kind: 'analysis-result',
    tool: pending.name,
    status: 'succeeded',
    ...(firstRefInput !== undefined ? { ref: firstRefInput.resourceRef } : {}),
    scanFeatures: read.inputs.length,
    limitations: boundedLimitations(read.limitations),
    ...boundedMetrics(read.metrics),
  }
  const next: SpatialContextState = { ...state, evidence: admitEvidence(state, entry) }
  return { ...next, budget: foldConsumption(next.budget, metaBytes, read.inputs.length) }
}

/** Fold one catalog-result record into resource candidates and evidence. */
function settleCatalog(
  state: SpatialContextState,
  resultSeq: number,
  pending: PendingFrameCall,
  meta: unknown,
  metaBytes: number,
  evidenceId: string,
): SpatialContextState {
  const read = readCatalogResult(meta)
  if (read === undefined) {
    return withDiagnostic(state, resultSeq, 'invalid-meta')
  }
  let resources = state.resources
  for (const resource of read.resources) {
    const candidate: ResourceCandidate = { ...resource, presentedAt: resultSeq }
    resources = [...resources.filter(existing => existing.ref !== candidate.ref), candidate]
  }
  resources = bounded(resources, MAX_RESOURCE_CANDIDATES)
  const first = read.resources[0]
  const entry: EvidenceEntry = {
    evidenceId,
    seq: resultSeq,
    kind: 'catalog-result',
    tool: pending.name,
    status: 'succeeded',
    ...(first !== undefined ? { ref: first.ref, contentDigest: first.contentDigest } : {}),
    limitations: [],
  }
  const settled: SpatialContextState = { ...state, resources, evidence: admitEvidence(state, entry) }
  return { ...settled, budget: foldConsumption(settled.budget, metaBytes, 0) }
}

/** Fold one map-save receipt into evidence. */
function settleSave(
  state: SpatialContextState,
  resultSeq: number,
  pending: PendingFrameCall,
  meta: unknown,
  metaBytes: number,
  evidenceId: string,
): SpatialContextState {
  const read = readSaveReceipt(meta)
  if (read === undefined) {
    return withDiagnostic(state, resultSeq, 'invalid-meta')
  }
  const entry: EvidenceEntry = {
    evidenceId,
    seq: resultSeq,
    kind: 'map-save-receipt',
    tool: pending.name,
    status: read.saved ? 'succeeded' : 'failed',
    limitations: [
      read.saved
        ? `durable through seq ${read.durableThroughSeq}, map revision ${read.revision}`
        : `save not completed; accepted state preserved at revision ${read.revision}`,
    ],
  }
  const settled: SpatialContextState = { ...state, evidence: admitEvidence(state, entry) }
  return { ...settled, budget: foldConsumption(settled.budget, metaBytes, 0) }
}

/** Map a record decode refusal code onto the fold diagnostic vocabulary. */
function diagnosticCodeOf(code: 'unknown-schema-version' | 'unknown-kind' | 'invalid-meta' | 'oversized-meta'): FrameDiagnosticCode {
  return code
}

/** Remove one pending frame call by id and settle its result into the DecisionFrame. */
function settlePendingFrameCall(
  state: SpatialContextState,
  resultSeq: number,
  callId: string,
  isError: boolean,
  meta: unknown,
  citedCallSeq: number | undefined,
): SpatialContextState {
  const index = state.pendingCalls.findIndex(pending => pending.callId === callId)
  if (index === -1) return state
  const pending = state.pendingCalls[index] as PendingFrameCall
  const withoutPending = { ...state, pendingCalls: state.pendingCalls.filter((_, at) => at !== index) }
  return settleFrameResult(withoutPending, { resultSeq, pending, isError, meta, citedCallSeq })
}

/** Unwrap a proxied `spatial_tool_call` payload to the target tool name for frame call tracking. */
function unwrapSpatialToolName(name: string, rawArguments: unknown): string {
  if (name !== 'spatial_tool_call') return name
  let parsed: unknown = rawArguments
  if (typeof rawArguments === 'string') {
    try {
      parsed = JSON.parse(rawArguments)
    } catch (malformedProxyArguments) {
      void malformedProxyArguments
      return name
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return name
  const target = (parsed as { readonly name?: unknown }).name
  return typeof target === 'string' && target.length > 0 ? target : name
}

/**
 * The pure `decisionFrame` fold over one accepted session event.
 * @param state - the current persisted projection state.
 * @param event - the accepted session event to fold.
 * @returns the next projection state.
 */
export function foldSpatialContextEvent(state: SpatialContextState, event: {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: object
  readonly sourceEventSeqs?: readonly number[]
}): SpatialContextState {
  if (event.type === 'user/message') {
    const data = event.data as {
      source: { kind: string; plugin?: string }
      content: readonly { type: string; text?: string }[]
    }
    const afterGoal = foldGoal(state, { seq: event.seq, time: event.time, data })
    return foldInjection(afterGoal, { seq: event.seq, data })
  }
  if (event.type === 'step/end') {
    return { ...state, budget: foldStep(state.budget) }
  }
  if (event.type === 'tool/call') {
    const data = event.data as { callId: string; name: string; arguments?: unknown }
    return foldToolCall(state, { seq: event.seq, data: { callId: data.callId, name: unwrapSpatialToolName(data.name, data.arguments) } })
  }
  if (event.type === 'tool/ptc-dispatch-start') {
    if (!('subCallId' in event.data) || typeof event.data.subCallId !== 'string'
      || !('name' in event.data) || typeof event.data.name !== 'string') return state
    return foldToolCall(state, { seq: event.seq, data: { callId: event.data.subCallId, name: event.data.name } })
  }
  if (event.type === 'tool/result') {
    const data = event.data as {
      message: { content: readonly unknown[] }
      meta?: unknown
    }
    const block = toolResultBlockOf({ data })
    if (block === undefined) return state
    return settlePendingFrameCall(state, event.seq, block.toolCallId, block.isError, data.meta, event.sourceEventSeqs?.[0])
  }
  if (event.type === 'tool/ptc-dispatch') {
    if (!('subCallId' in event.data) || typeof event.data.subCallId !== 'string') return state
    const isError = 'isError' in event.data && event.data.isError === true
    const meta = 'meta' in event.data ? event.data.meta : undefined
    return settlePendingFrameCall(state, event.seq, event.data.subCallId, isError, meta, undefined)
  }
  return state
}

/**
 * The provisional frame a pre-step composes from: the accepted state plus
 * the currently claimed real user messages folded as goal candidates. The
 * claimed messages have not entered the log yet — they carry no seq — so the
 * provisional goal cites a pending identity, and the persistent GoalContract
 * still changes only when the loop actually appends the message and the
 * projection folds it (compose from this turn's accepted input without
 * pre-committing the target).
 * @param state - the authoritative accepted state.
 * @param claimed - the messages the pre-step claimed, in claim order.
 * @param nowMs - wall time for the provisional goal's acceptance stamp.
 * @returns a state view for composition only; never persisted.
 */
export function provisionalFrameOf(
  state: SpatialContextState,
  claimed: readonly {
    readonly source: { readonly kind: string }
    readonly content: readonly { readonly type: string; readonly text?: string }[]
  }[],
  nowMs: number,
): SpatialContextState {
  let next = state
  let pending = 0
  for (const message of claimed) {
    if (!isUserAuthoritySource(message.source)) continue
    const question = textOfContent(message.content)
    if (question.trim().length === 0) continue
    pending += 1
    const goal: GoalContract = {
      questionId: 'q-pending',
      goalRevision: (next.goal?.goalRevision ?? 0) + 1,
      question,
      sourceSeq: PENDING_GOAL_SOURCE_SEQ,
      sourceKind: 'user-message',
      acceptedAt: nowMs,
    }
    next = { ...next, goal }
  }
  return next
}

/** The sentinel source seq of a goal composed from a claimed-but-unadmitted message. */
export const PENDING_GOAL_SOURCE_SEQ = -1
