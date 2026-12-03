/**
 * Browser-safe Zod schemas and pure geometry/review helpers shared across
 * observation, visual-proposal, and visual-change protocol modules.
 *
 * @module @map-harness/map-container/protocol/shared-schemas
 */
import { z } from 'zod'
import type { AnnotationGeometry } from './types.ts'
import type { VisualProposalPixelGeometry } from '../visual-proposal-protocol.ts'

/** Maximum coordinate pairs in one candidate's pixel or geographic geometry. */
export const MAX_CANDIDATE_COORDINATES = 1024

const finiteNumber = z.number().finite()
const pixelPoint = z.tuple([finiteNumber, finiteNumber])
const wgs84Point = z.tuple([finiteNumber.min(-180).max(180), finiteNumber.min(-90).max(90)])

/**
 * Measure serialized JSON length in UTF-8 bytes without Node `Buffer`.
 * @param value - JSON-serializable value to measure.
 * @returns UTF-8 byte count of `JSON.stringify(value)`.
 */
export function jsonUtf8ByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

/** Shared strict decoder for persisted observation PNG attachment descriptors. */
export const observationAttachmentSchema = z.object({
  attachmentId: z.string().min(1).max(256),
  mediaType: z.literal('image/png'),
  bytes: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  name: z.string().max(512).optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
}).strict()

/** Shared strict decoder for bounded image-pixel geometry on candidates. */
export const candidatePixelGeometrySchema: z.ZodType<VisualProposalPixelGeometry> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('point'), point: pixelPoint }).strict(),
  z.object({ type: z.literal('polyline'), points: z.array(pixelPoint).min(2).max(MAX_CANDIDATE_COORDINATES) }).strict(),
  z.object({ type: z.literal('polygon'), points: z.array(pixelPoint).min(4).max(MAX_CANDIDATE_COORDINATES) }).strict(),
  z.object({ type: z.literal('bbox'), corners: z.tuple([pixelPoint, pixelPoint, pixelPoint, pixelPoint]) }).strict(),
]) as z.ZodType<VisualProposalPixelGeometry>

/** Shared strict decoder for bounded WGS84 geographic geometry on candidates. */
export const candidateWgs84GeometrySchema: z.ZodType<AnnotationGeometry> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Point'), coordinates: wgs84Point }).strict(),
  z.object({ type: z.literal('LineString'), coordinates: z.array(wgs84Point).min(2).max(MAX_CANDIDATE_COORDINATES) }).strict(),
  z.object({ type: z.literal('Polygon'), coordinates: z.array(z.array(wgs84Point).min(4).max(MAX_CANDIDATE_COORDINATES)).length(1) }).strict(),
]) as z.ZodType<AnnotationGeometry>

/**
 * Verify that candidate review metadata agrees with the candidate status.
 * @param value - candidate review state fields.
 * @returns `true` when review timestamps, actor, and feature id agree with `status`.
 */
export function candidateReviewFieldsValid(value: {
  readonly status: 'proposed' | 'accepted' | 'rejected' | 'agent-applied' | 'agent-dismissed'
  readonly reviewedAt: string | null
  readonly acceptedFeatureId: string | null
  readonly reviewedBy?: 'agent' | undefined
  readonly humanEdited: boolean
}): boolean {
  return (value.status === 'proposed' && value.reviewedAt === null && value.acceptedFeatureId === null && value.reviewedBy === undefined)
    || (value.status === 'accepted' && value.reviewedAt !== null && value.acceptedFeatureId !== null && value.reviewedBy === undefined)
    || (value.status === 'rejected' && value.reviewedAt !== null && value.acceptedFeatureId === null && value.reviewedBy === undefined)
    || (value.status === 'agent-applied' && value.reviewedAt !== null && value.acceptedFeatureId !== null && value.reviewedBy === 'agent' && !value.humanEdited)
    || (value.status === 'agent-dismissed' && value.reviewedAt !== null && value.acceptedFeatureId === null && value.reviewedBy === 'agent' && !value.humanEdited)
}

/**
 * Clone one candidate's WGS84 geometry into a plain GeoJSON carrier shape.
 * @param geometry - validated candidate geometry.
 * @returns fresh plain-JSON GeoJSON geometry object.
 */
export function candidateDisplayGeometry(geometry: AnnotationGeometry): { readonly type: 'Point' | 'LineString' | 'Polygon'; readonly coordinates: unknown } {
  if (geometry.type === 'Point') return { type: 'Point', coordinates: [...geometry.coordinates] }
  if (geometry.type === 'LineString') {
    return { type: 'LineString', coordinates: geometry.coordinates.map(point => [...point]) }
  }
  return { type: 'Polygon', coordinates: geometry.coordinates.map(ring => ring.map(point => [...point])) }
}
