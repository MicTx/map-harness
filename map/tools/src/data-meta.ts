/** Build durable export metadata for successful tool results. */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { DATA_META_KIND, DATA_META_SCHEMA_VERSION, MAX_DATA_META_BYTES, type DataExportMeta } from '@map-harness/map-container'
import { SpatialError } from './spatial-errors.ts'

export {
  DATA_META_KIND, DATA_META_SCHEMA_VERSION, MAX_DATA_META_BYTES, DATA_EXPORT_TOOLS, decodeDataExportMeta,
  type DataExportArtifactEntry, type DataExportMeta, type DataExportToolName, type DecodedDataExportMeta,
} from '@map-harness/map-container'

/**
 * Build one durable data-export meta record and enforce its size bound.
 * @param meta - the complete record fields from one canonical tool value.
 * @returns the record as plain JSON for `tool/result.meta`.
 * @throws {SpatialError} with `RESOURCE_TOO_LARGE` when serialization exceeds the bound.
 */
export function buildDataExportMeta(meta: Omit<DataExportMeta, 'schemaVersion' | 'kind'>): JsonValue {
  const record: DataExportMeta = { ...meta, schemaVersion: DATA_META_SCHEMA_VERSION, kind: DATA_META_KIND }
  const serialized = JSON.stringify(record)
  if (serialized.length > MAX_DATA_META_BYTES) {
    throw new SpatialError('RESOURCE_TOO_LARGE', `data-export metadata exceeds the ${MAX_DATA_META_BYTES} byte limit`)
  }
  return JSON.parse(serialized) as JsonValue
}
