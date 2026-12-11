/**
 * Wire protocol, static schemas, `$ref` syntax, and batch metadata for
 * dependency-graph `spatial_pipeline` execution.
 * @module @map-harness/tool-runtime/pipeline-protocol
 */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import type { PipelineCapability } from './pack.ts'

/** Durable `tool/result.meta` kind produced by `spatial_pipeline`. */
export const SPATIAL_PIPELINE_BATCH_META_KIND = 'spatial-pipeline-batch'

/** Current wire schema version for {@link SpatialPipelineBatchMeta}. */
export const SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION = 1

/** Default upper bound on steps per `spatial_pipeline` call. */
export const MAX_PIPELINE_STEPS = 16

/** Atomicity policy for a `spatial_pipeline` batch. */
export type PipelineAtomicity = 'atomic' | 'best-effort'

/** Execution status recorded per step in {@link SpatialPipelineBatchMeta}. */
export type PipelineStepStatus = 'succeeded' | 'failed' | 'skipped'

/** Valid pattern for step identifiers referenced by `steps.<stepId>.output...`. */
export const STEP_ID_PATTERN = /^[A-Za-z0-9_-]+$/u

/** Valid `$ref` grammar: `steps.<stepId>.output` or `steps.<stepId>.output.<dot.or.index.path>`. */
const STEP_REF_PATTERN = /^steps\.([A-Za-z0-9_-]+)\.output(?:\.(.+))?$/u

/** One step entry submitted to `spatial_pipeline`. */
export interface PipelineStepInput {
  /** Unique identifier within the batch (`[A-Za-z0-9_-]+`). */
  readonly id: string
  /** Registered and activated tool name (cannot be `'spatial_pipeline'`). */
  readonly tool: string
  /** Tool arguments object; may contain `{ "$ref": "steps.<id>.output.<path>" }` nodes. */
  readonly args: Record<string, unknown>
  /** Optional explicit ordering dependencies in addition to `$ref` dependencies. */
  readonly dependsOn?: readonly string[]
}

/** Input payload accepted by `spatial_pipeline`. */
export interface SpatialPipelineInput {
  /** Ordered step definitions forming a DAG. */
  readonly steps: readonly PipelineStepInput[]
  /** Rollback/continuation policy on failure (default `'atomic'`). */
  readonly atomicity?: PipelineAtomicity
}

/** Per-step durable metadata summary stored inside {@link SpatialPipelineBatchMeta}. */
export interface PipelineStepMetaEntry {
  readonly id: string
  readonly tool: string
  readonly capability: PipelineCapability
  readonly wave: number
  readonly status: PipelineStepStatus
  readonly durationMs: number
  readonly meta?: unknown
  readonly error?: string
}

/** Durable `tool/result.meta` payload emitted by `spatial_pipeline`. */
export interface SpatialPipelineBatchMeta {
  readonly kind: typeof SPATIAL_PIPELINE_BATCH_META_KIND
  readonly schemaVersion: typeof SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION
  readonly outerCallSeq?: number
  readonly atomicity: PipelineAtomicity
  readonly ok: boolean
  readonly rolledBack: boolean
  readonly initialRevision: number
  readonly finalRevision: number
  readonly steps: readonly PipelineStepMetaEntry[]
}

/** Zod validator for {@link PipelineStepInput}. */
export const pipelineStepInputSchema: z.ZodType<PipelineStepInput> = z.object({
  id: z.string().min(1).regex(STEP_ID_PATTERN),
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
  dependsOn: z.array(z.string().min(1)).readonly().exactOptional(),
}).readonly()

/** Zod validator for {@link SpatialPipelineInput}. */
export const spatialPipelineInputSchema: z.ZodType<SpatialPipelineInput> = z.object({
  steps: z.array(pipelineStepInputSchema).min(1).max(MAX_PIPELINE_STEPS).readonly(),
  atomicity: z.enum(['atomic', 'best-effort']).exactOptional(),
}).readonly()

/** Zod validator for durable `spatial-pipeline-batch` v1 result metadata. */
export const spatialPipelineBatchMetaSchema: z.ZodType<SpatialPipelineBatchMeta> = z.object({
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

/** Parsed `$ref` reference targeting a previous step's output. */
export interface ParsedStepRef {
  readonly raw: string
  readonly stepId: string
  readonly segments: readonly (string | number)[]
}

/** Parse dot and bracket path segments (for example `features[0].geometry.rings.0`). */
function parsePathSegments(path: string): readonly (string | number)[] | undefined {
  if (path.length === 0) return undefined
  const segments: (string | number)[] = []
  for (const part of path.split('.')) {
    if (part.length === 0) return undefined
    // Support `foo[0][1]` as well as `foo.0.bar`.
    const bracketRe = /^([^[\]]+)?((?:\[\d+\])+)$/u
    const bracketMatch = bracketRe.exec(part)
    if (bracketMatch !== null) {
      const head = bracketMatch[1]
      const tail = bracketMatch[2]
      if (head !== undefined && head.length > 0) {
        segments.push(head)
      }
      if (tail !== undefined) {
        for (const indexMatch of tail.matchAll(/\[(\d+)\]/gu)) {
          const idxStr = indexMatch[1]
          if (idxStr === undefined) return undefined
          segments.push(Number(idxStr))
        }
      }
      continue
    }
    if (part.includes('[') || part.includes(']')) return undefined
    if (/^\d+$/u.test(part)) {
      segments.push(Number(part))
    } else {
      segments.push(part)
    }
  }
  return segments
}

/**
 * Parse a `$ref` string of the form `steps.<stepId>.output` or
 * `steps.<stepId>.output.<dot.or.index.path>`.
 * @param ref - raw `$ref` string.
 * @returns parsed step id and path segments, or `undefined` when malformed.
 */
export function parseStepRef(ref: string): ParsedStepRef | undefined {
  const match = STEP_REF_PATTERN.exec(ref)
  if (match === null) return undefined
  const stepId = match[1]
  if (stepId === undefined) return undefined
  const path = match[2]
  if (path === undefined) {
    return { raw: ref, stepId, segments: [] }
  }
  const segments = parsePathSegments(path)
  if (segments === undefined) return undefined
  return { raw: ref, stepId, segments }
}

/** Check whether an arbitrary value is a `{ $ref: string }` reference node. */
function isRefObject(value: unknown): value is { readonly $ref: string } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length === 1 && keys[0] === '$ref' && typeof (value as Record<string, unknown>)['$ref'] === 'string'
}

/**
 * Recursively scan a step's `args` object for `{ "$ref": ... }` nodes.
 * @param args - step arguments to inspect.
 * @returns parsed references and any malformed `$ref` strings encountered.
 */
export function extractStepRefs(args: unknown): {
  readonly refs: readonly ParsedStepRef[]
  readonly invalidRefs: readonly string[]
} {
  const refs: ParsedStepRef[] = []
  const invalidRefs: string[] = []
  const seen = new Set<object>()

  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return
    if (seen.has(node)) return
    seen.add(node)

    if (isRefObject(node)) {
      const parsed = parseStepRef(node.$ref)
      if (parsed === undefined) {
        invalidRefs.push(node.$ref)
      } else {
        refs.push(parsed)
      }
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    for (const val of Object.values(node)) {
      walk(val)
    }
  }

  walk(args)
  return { refs, invalidRefs }
}

/** Resolve one parsed reference against completed step outputs. */
function lookupStepOutputPath(
  ref: ParsedStepRef,
  completedOutputs: ReadonlyMap<string, JsonValue>,
): JsonValue {
  if (!completedOutputs.has(ref.stepId)) {
    throw new Error(`pipeline reference "${ref.raw}" targets unavailable or incomplete step "${ref.stepId}"`)
  }
  let current: unknown = completedOutputs.get(ref.stepId)
  for (const segment of ref.segments) {
    if (current === null || typeof current !== 'object') {
      throw new Error(`pipeline reference "${ref.raw}" cannot traverse primitive at segment "${String(segment)}"`)
    }
    if (Array.isArray(current)) {
      const idx = typeof segment === 'number' ? segment : (/^\d+$/u.test(segment) ? Number(segment) : -1)
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        throw new Error(`pipeline reference "${ref.raw}" index "${String(segment)}" is out of bounds`)
      }
      current = current[idx]
      continue
    }
    const key = String(segment)
    const record = current as Record<string, unknown>
    if (!Object.hasOwn(record, key)) {
      throw new Error(`pipeline reference "${ref.raw}" missing property "${key}"`)
    }
    current = record[key]
  }
  return structuredClone(current) as JsonValue
}

/**
 * Recursively resolve all `{ "$ref": "steps.<stepId>.output.<dot.or.index.path>" }`
 * nodes inside `args` using `completedOutputs`.
 * @param args - raw step arguments object.
 * @param completedOutputs - map of completed step ids to their canonical JSON outputs.
 * @returns a deep-cloned arguments object with all references substituted.
 */
export function resolveStepArgs(
  args: Record<string, unknown>,
  completedOutputs: ReadonlyMap<string, JsonValue>,
): Record<string, unknown> {
  const resolveNode = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node
    if (isRefObject(node)) {
      const parsed = parseStepRef(node.$ref)
      if (parsed === undefined) {
        throw new Error(`invalid pipeline $ref "${node.$ref}"`)
      }
      return lookupStepOutputPath(parsed, completedOutputs)
    }
    if (Array.isArray(node)) {
      return node.map(item => resolveNode(item))
    }
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(node)) {
      Object.defineProperty(out, key, {
        value: resolveNode(value),
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    return out
  }

  return resolveNode(args) as Record<string, unknown>
}
