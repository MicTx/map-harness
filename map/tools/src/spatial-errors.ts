/**
 * Stable machine-readable failure codes for map-layer tool errors. Every
 * failure the internal provider reports is an error result whose text starts
 * with one of these codes; the code vocabulary is the contract, the text
 * after it is diagnostics. Codes are protocol constants, not configuration.
 */
import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * The failure families the spatial tools report. `OUTCOME_UNKNOWN` is
 * deliberately absent: the internal provider executes synchronous local
 * handlers only, a canceled or disposed call settles deterministically before
 * the provider answers, and no side effect can be "maybe committed" — the
 * run store reports it as a durable status instead. `OPERATION_NOT_PUBLISHED`
 * arrives with the P1 run tools' retry path, which refuses to resubmit an
 * original call that never produced a run.
 */
export type SpatialErrorCode =
  | 'CRS_UNKNOWN'
  | 'WORKSPACE_ESCAPE'
  | 'RESOURCE_TOO_LARGE'
  | 'INVALID_GEOJSON'
  | 'GEOMETRY_UNSUPPORTED'
  | 'INVALID_ARGUMENT'
  | 'IMPORT_FORMAT_INVALID'
  | 'IMPORT_ENCODING_INVALID'
  | 'CALL_CANCELED'
  | 'SPATIAL_SERVICE_UNAVAILABLE'
  | 'GOAL_REVISION_STALE'
  | 'PLAN_REVISION_CONFLICT'
  | 'UNKNOWN_EVIDENCE_REF'
  | 'BUDGET_EXHAUSTED'
  | 'OPERATION_NOT_PUBLISHED'
  | 'WRITER_UNKNOWN'
  | 'WRITER_OFFLINE'
  | 'WRITER_RELEASED'
  | 'WRITE_PERMISSION_DENIED'
  | 'TERRAIN_VERSION_CONFLICT'
  | 'STREAM_STATE_CONFLICT'
  | 'SOURCE_POLICY_DENIED'
  | 'REFINE_SOURCE_UNAVAILABLE'
  | 'REFINE_SOURCE_INVALID'
  | 'REFINE_NO_FOOTPRINTS'
  | 'SOURCE_NOT_FOUND'
  | 'SOURCE_NOT_CONFIGURED'
  | 'SOURCE_UNAVAILABLE'
  | 'SOURCE_CREDENTIAL_REJECTED'
  | 'SOURCE_TIMEOUT'
  | 'SOURCE_CANCELLED'
  | 'SOURCE_VERSION_UNSUPPORTED'
  | 'SOURCE_RESOURCE_DENIED'
  | 'SOURCE_LIMIT_EXCEEDED'
  | 'SOURCE_READ_ONLY'
  | 'SOURCE_COMBINATION_UNSUPPORTED'
  | 'SOURCE_CHANGED'
  | 'SOURCE_CONFIG_INVALID'
  | 'VISION_UNAVAILABLE'
  | 'UNSUPPORTED_GEOREFERENCE'
  | 'USER_INTERRUPTED'
  | 'EDIT_IN_PROGRESS'
  | 'MAP_BUDGET_EXCEEDED'
  | 'MAP_USE_STOPPED'
  | 'RENDER_FAILED'
  | 'NO_VIEW'
  | 'NOT_READY'
  | 'STALE_OBSERVATION'
  | 'UNKNOWN_OBSERVATION'
  | 'UNKNOWN_COMPARISON'
  | 'COMPARISON_REFUSED'
  | 'INVALID_PROPOSAL'
  | 'PROPOSAL_LIMIT'
  | 'CAPTURE_TIMEOUT'
  | 'CAPTURE_FAILED'
  | 'INVALID_IMAGE'
  | 'CANCELLED'

const SPATIAL_ERROR_CODE_SET: ReadonlySet<string> = new Set<SpatialErrorCode>([
  'CRS_UNKNOWN',
  'WORKSPACE_ESCAPE',
  'RESOURCE_TOO_LARGE',
  'INVALID_GEOJSON',
  'GEOMETRY_UNSUPPORTED',
  'INVALID_ARGUMENT',
  'IMPORT_FORMAT_INVALID',
  'IMPORT_ENCODING_INVALID',
  'CALL_CANCELED',
  'SPATIAL_SERVICE_UNAVAILABLE',
  'GOAL_REVISION_STALE',
  'PLAN_REVISION_CONFLICT',
  'UNKNOWN_EVIDENCE_REF',
  'BUDGET_EXHAUSTED',
  'OPERATION_NOT_PUBLISHED',
  'WRITER_UNKNOWN',
  'WRITER_OFFLINE',
  'WRITER_RELEASED',
  'WRITE_PERMISSION_DENIED',
  'TERRAIN_VERSION_CONFLICT',
  'STREAM_STATE_CONFLICT',
  'SOURCE_POLICY_DENIED',
  'REFINE_SOURCE_UNAVAILABLE',
  'REFINE_SOURCE_INVALID',
  'REFINE_NO_FOOTPRINTS',
  'SOURCE_NOT_FOUND',
  'SOURCE_NOT_CONFIGURED',
  'SOURCE_UNAVAILABLE',
  'SOURCE_CREDENTIAL_REJECTED',
  'SOURCE_TIMEOUT',
  'SOURCE_CANCELLED',
  'SOURCE_VERSION_UNSUPPORTED',
  'SOURCE_RESOURCE_DENIED',
  'SOURCE_LIMIT_EXCEEDED',
  'SOURCE_READ_ONLY',
  'SOURCE_COMBINATION_UNSUPPORTED',
  'SOURCE_CHANGED',
  'SOURCE_CONFIG_INVALID',
  'VISION_UNAVAILABLE',
  'UNSUPPORTED_GEOREFERENCE',
  'USER_INTERRUPTED',
  'EDIT_IN_PROGRESS',
  'MAP_BUDGET_EXCEEDED',
  'MAP_USE_STOPPED',
  'RENDER_FAILED',
  'NO_VIEW',
  'NOT_READY',
  'STALE_OBSERVATION',
  'UNKNOWN_OBSERVATION',
  'UNKNOWN_COMPARISON',
  'COMPARISON_REFUSED',
  'INVALID_PROPOSAL',
  'PROPOSAL_LIMIT',
  'CAPTURE_TIMEOUT',
  'CAPTURE_FAILED',
  'INVALID_IMAGE',
  'CANCELLED',
])

/**
 * Determine whether a string is a valid {@link SpatialErrorCode}.
 * @param code - candidate error code string.
 * @returns `true` when `code` belongs to the spatial error vocabulary.
 */
export function isSpatialErrorCode(code: string): code is SpatialErrorCode {
  return SPATIAL_ERROR_CODE_SET.has(code)
}

/** One map-layer failure with a stable code prefix in its model-visible text. */
export class SpatialError extends HarnessError {
  /** Stable machine-readable failure code. */
  override readonly code: SpatialErrorCode
  constructor(code: SpatialErrorCode, message: string, options?: ErrorOptions) {
    super(`${code}: ${message}`, code, options)
    this.name = 'SpatialError'
    this.code = code
  }
}
