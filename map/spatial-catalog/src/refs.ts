/**
 * Catalog identity vocabulary: branded ids, ref-string grammar, and the
 * digest helpers every catalog record derives from its bytes. Ref strings are
 * the model-visible identity form — `<kind>-<id>@v<version>` — and the only
 * handle a caller needs to read back an exact published version.
 *
 * @module @map-harness/spatial-catalog/refs
 */
import { createHash, randomUUID } from 'node:crypto'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { CatalogError } from './errors.ts'

/** A logical resource identity: one dataset across its versions. */
export type ResourceId = Branded<'spatial.resource-id'>

/** One published artifact identity. */
export type ArtifactId = Branded<'spatial.artifact-id'>

/** A stable within-version feature identity (`f-<hash16>`). */
export type FeatureRef = Branded<'spatial.feature-ref'>

/** A publish operation identity derived from the owning session call. */
export type OperationRef = Branded<'spatial.operation-ref'>

/** Model-visible ref string for one exact resource version (`res-…@vN`). */
export type ResourceRef = Branded<'spatial.resource-ref'>

/** Model-visible ref string for one exact artifact version (`art-…@vN`). */
export type ArtifactRef = Branded<'spatial.artifact-ref'>

/**
 * Mint a fresh logical resource id for an unnamed register call.
 * @returns newly generated branded resource id.
 */
export function newResourceId(): ResourceId {
  return brandString<ResourceId>(`res-${randomUUID()}`)
}

/**
 * Mint a fresh artifact id for one publish operation.
 * @returns newly generated branded artifact id.
 */
export function newArtifactId(): ArtifactId {
  return brandString<ArtifactId>(`art-${randomUUID()}`)
}

/**
 * Derive the logical resource id from an explicit registered name.
 * @param name - human-readable logical resource name.
 * @returns deterministic branded resource id.
 */
export function resourceIdFromName(name: string): ResourceId {
  return brandString<ResourceId>(`res-${sha256Hex(name).slice(0, 24)}`)
}

/**
 * Derive one publish operation's identity from its owning session call.
 * `operationSlot` discriminates multiple publications owned by one call
 * (for example a whole-map `data_export` publishing one artifact per layer);
 * slot 0 keeps the exact seed single-publication calls always used, so
 * persisted operation refs stay derivable across the change.
 * @param kind - publication kind (`register` or `artifact`).
 * @param sessionId - owning session identifier.
 * @param sourceCallSeq - seq of the owning accepted `tool/call`.
 * @param operationSlot - zero-based publication slot within the call.
 * @returns deterministic branded operation ref.
 */
export function operationRefOf(kind: 'register' | 'artifact', sessionId: string, sourceCallSeq: number, operationSlot = 0): OperationRef {
  const seed = operationSlot === 0
    ? `${kind}:${sessionId}:${sourceCallSeq}`
    : `${kind}:${sessionId}:${sourceCallSeq}:${operationSlot}`
  return brandString<OperationRef>(`op-${sha256Hex(seed).slice(0, 24)}`)
}

/**
 * Compute the UTF-8 sha256 hex digest of one string.
 * @param text - input string to digest.
 * @returns lowercase hexadecimal sha256 digest.
 */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Compute the sha256 hex digest of one byte range.
 * @param bytes - input bytes to digest.
 * @returns lowercase hexadecimal sha256 digest.
 */
export function sha256BytesHex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Format one exact resource-version ref string.
 * @param resourceId - logical resource identifier.
 * @param version - resource version number.
 * @returns formatted branded resource ref (`<resourceId>@v<version>`).
 */
export function formatResourceRef(resourceId: ResourceId, version: number): ResourceRef {
  return brandString<ResourceRef>(`${resourceId}@v${version}`)
}

/**
 * Format one exact artifact-version ref string.
 * @param artifactId - logical artifact identifier.
 * @param version - artifact version number.
 * @returns formatted branded artifact ref (`<artifactId>@v<version>`).
 */
export function formatArtifactRef(artifactId: ArtifactId, version: number): ArtifactRef {
  return brandString<ArtifactRef>(`${artifactId}@v${version}`)
}

/** One parsed catalog ref: which object and which exact version. */
export type ParsedCatalogRef =
  | { readonly kind: 'resource'; readonly id: ResourceId; readonly version: number; readonly text: ResourceRef }
  | { readonly kind: 'artifact'; readonly id: ArtifactId; readonly version: number; readonly text: ArtifactRef }

/**
 * Parse one model-visible catalog ref string into its exact identity.
 * @param ref - candidate ref such as `res-abc@v2` or `art-def@v1`.
 * @returns the parsed identity.
 * @throws {CatalogError} `CATALOG_INVALID_INPUT` when the text is not a
 *   well-formed ref; the vocabulary never guesses a head version.
 */
export function parseCatalogRef(ref: string): ParsedCatalogRef {
  const match = /^(res|art)-[A-Za-z0-9-]+@v([1-9][0-9]*)$/.exec(ref)
  if (match === null) {
    throw new CatalogError('CATALOG_INVALID_INPUT', `"${truncate(ref)}" is not a catalog ref of the form res-…@vN or art-…@vN`)
  }
  if (match[1] === 'res') {
    const id = brandString<ResourceId>(ref.slice(0, ref.indexOf('@')))
    return { kind: 'resource', id, version: Number(match[2]), text: brandString<ResourceRef>(ref) }
  }
  const id = brandString<ArtifactId>(ref.slice(0, ref.indexOf('@')))
  return { kind: 'artifact', id, version: Number(match[2]), text: brandString<ArtifactRef>(ref) }
}

/** Bound echoed input inside error diagnostics. */
function truncate(text: string): string {
  return text.length > 80 ? `${text.slice(0, 77)}…` : text
}

/**
 * The storage row id one exact ref corresponds to: `<id>@vN` → `<id>-vN`.
 * @param ref - a well-formed catalog ref string.
 * @returns the row id stored in `catalog_resources`/`artifacts`.
 */
export function rowIdOfRef(ref: string): string {
  const at = ref.indexOf('@v')
  if (at === -1) throw new CatalogError('CATALOG_INVALID_INPUT', `"${truncate(ref)}" is not a versioned catalog ref`)
  return `${ref.slice(0, at)}-v${ref.slice(at + 2)}`
}
