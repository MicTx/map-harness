/** Browser-safe codec for the durable metadata of successful map exports. */
import { z } from 'zod'

/** Wire version of the durable export record. */
export const DATA_META_SCHEMA_VERSION = 1

/** Kind of successful export metadata. */
export const DATA_META_KIND = 'data-export'

/** Maximum serialized length in UTF-16 code units. */
export const MAX_DATA_META_BYTES = 64 * 1024

/** Tools whose successful results can carry the export record. */
export const DATA_EXPORT_TOOLS = ['data_export'] as const

/** One tool that publishes export metadata. */
export type DataExportToolName = typeof DATA_EXPORT_TOOLS[number]

/** The supported map export formats. */
export const DATA_EXPORT_FORMATS = ['geojson', 'csv', 'kml', 'shapefile'] as const

/** Maximum selected feature IDs in a single export request. */
export const MAX_DATA_EXPORT_FEATURE_IDS = 32

/** Maximum length of a selected feature ID in UTF-16 code units. */
export const MAX_DATA_EXPORT_FEATURE_ID_LENGTH = 64

/** One map export format. */
export type DataExportFormat = typeof DATA_EXPORT_FORMATS[number]

/** One published artifact in an export record. */
export interface DataExportArtifactEntry {
  /** Exact artifact version. */
  readonly ref: string
  /** Serializer identity, for example `data-export-shapefile`. */
  readonly algorithm: string
  /** Recorded source identity. */
  readonly sourceRef: string
  /** Source layer id, when the export read a loaded layer. */
  readonly layerId: string | null
  readonly featureCount: number
}

/** A successful export, including only the published entries of a batch. */
export interface DataExportMeta {
  readonly schemaVersion: typeof DATA_META_SCHEMA_VERSION
  readonly kind: typeof DATA_META_KIND
  readonly tool: DataExportToolName
  readonly format: DataExportFormat
  readonly artifacts: readonly DataExportArtifactEntry[]
  readonly limitations: readonly string[]
}

/** Decode outcome for one durable export record. */
export type DecodedDataExportMeta =
  | { readonly status: 'ok'; readonly meta: DataExportMeta }
  | { readonly status: 'refused'; readonly code: 'unknown-schema-version' | 'unknown-kind' | 'invalid-meta' | 'oversized-meta' }

const dataExportMetaSchema = z.object({
  schemaVersion: z.literal(DATA_META_SCHEMA_VERSION),
  kind: z.literal(DATA_META_KIND),
  tool: z.enum(DATA_EXPORT_TOOLS),
  format: z.enum(DATA_EXPORT_FORMATS),
  artifacts: z.array(z.object({
    ref: z.string().min(1),
    algorithm: z.string().min(1),
    sourceRef: z.string().min(1),
    layerId: z.string().nullable(),
    featureCount: z.number().int().nonnegative(),
  })).min(1),
  limitations: z.array(z.string()),
}).strict()

/**
 * Decode version 1 metadata from a Session result.
 * @param meta - logged JSON value.
 * @returns the decoded record, or the refusal code.
 */
export function decodeDataExportMeta(meta: unknown): DecodedDataExportMeta {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
    return { status: 'refused', code: 'invalid-meta' }
  }
  const record = meta as Record<string, unknown>
  if (record.schemaVersion !== DATA_META_SCHEMA_VERSION) return { status: 'refused', code: 'unknown-schema-version' }
  if (record.kind !== DATA_META_KIND) return { status: 'refused', code: 'unknown-kind' }
  if (JSON.stringify(record).length > MAX_DATA_META_BYTES) return { status: 'refused', code: 'oversized-meta' }
  const parsed = dataExportMetaSchema.safeParse(record)
  return parsed.success ? { status: 'ok', meta: parsed.data } : { status: 'refused', code: 'invalid-meta' }
}
