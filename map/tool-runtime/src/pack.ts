/**
 * Pluggable ToolPack declarations, exposure tiers, concurrency policies,
 * pipeline capabilities, and reversible pack registry.
 * @module @map-harness/tool-runtime/pack
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** Exposure tier governing when a tool's schema is surfaced to the model. */
export type ToolExposureTier = 'core' | 'deferred'

/** Concurrency policy governing parallel overlap with sibling tool calls. */
export type ToolConcurrencyPolicy = 'safe' | 'exclusive' | ((args: unknown) => boolean)

/** Spatial pipeline execution capability for a registered tool. */
export type PipelineCapability = 'read' | 'map-mutation' | 'publish' | 'unsupported'

/** Authoring input for a single tool inside {@link defineToolPack}. */
export interface SpatialToolInput {
  /** Underlying Harness tool definition. */
  readonly definition: ToolDefinition
  /** Exposure tier (`core` or `deferred`); defaults to the pack's `defaultExposure`. */
  readonly exposure?: ToolExposureTier
  /** Concurrency policy; defaults to `definition.isConcurrencySafe` or `'exclusive'`. */
  readonly concurrency?: ToolConcurrencyPolicy
  /** Spatial pipeline capability; defaults to `'unsupported'`. */
  readonly pipeline?: PipelineCapability
  /** Single-line summary for compact catalog rendering and search. */
  readonly summary?: string
  /** Search keywords (English or Chinese) indexed by `HybridToolIndex`. */
  readonly keywords?: readonly string[]
  /** Optional usage examples included in active-pack guidance. */
  readonly examples?: readonly string[]
}

/** Normalized, frozen tool specification owned by a {@link ToolPack}. */
export interface SpatialToolSpec {
  /** Underlying Harness tool definition. */
  readonly definition: ToolDefinition
  /** Exposure tier (`core` or `deferred`). */
  readonly exposure: ToolExposureTier
  /** Concurrency policy (`'safe'`, `'exclusive'`, or predicate). */
  readonly concurrency: ToolConcurrencyPolicy
  /** Spatial pipeline execution capability. */
  readonly pipeline: PipelineCapability
  /** Single-line summary for catalog display and search. */
  readonly summary: string
  /** Search keywords indexed by `HybridToolIndex`. */
  readonly keywords: readonly string[]
  /** Optional usage examples included in active-pack guidance. */
  readonly examples?: readonly string[]
}

/** Authoring input for {@link defineToolPack}. */
export interface ToolPackInput {
  /** Unique pack identifier (for example `'geo'`, `'terrain'`, `'mcp:osm'`). */
  readonly id: string
  /** Human-readable pack title. */
  readonly title: string
  /** Short description of the pack's domain and capabilities. */
  readonly description: string
  /** Default exposure tier for tools that omit `exposure` (defaults to `'deferred'`). */
  readonly defaultExposure?: ToolExposureTier
  /** Pack-level search keywords. */
  readonly keywords?: readonly string[]
  /** Dynamic guidance surfaced when the pack is activated in a session. */
  readonly guidance?: string
  /** Tools belonging to this pack. */
  readonly tools: readonly SpatialToolInput[]
}

/** Normalized, immutable ToolPack registered in {@link ToolPackRegistry}. */
export interface ToolPack {
  /** Unique pack identifier. */
  readonly id: string
  /** Human-readable pack title. */
  readonly title: string
  /** Short description of the pack's domain and capabilities. */
  readonly description: string
  /** Default exposure tier for tools in this pack. */
  readonly defaultExposure: ToolExposureTier
  /** Pack-level search keywords. */
  readonly keywords: readonly string[]
  /** Dynamic guidance surfaced when this pack is active in a session. */
  readonly guidance?: string
  /** Normalized tool specifications belonging to this pack. */
  readonly tools: readonly SpatialToolSpec[]
}

/** Derive a concise one-line summary from a tool's description when omitted. */
function defaultSummaryOf(description: string): string {
  const trimmed = description.trim()
  if (trimmed.length === 0) return ''
  const firstLine = trimmed.split(/\r?\n/u, 1)[0]?.trim() ?? trimmed
  const sentenceEnd = firstLine.search(/[.。!?！？](?:\s|$)/u)
  const raw = sentenceEnd >= 0 ? firstLine.slice(0, sentenceEnd + 1) : firstLine
  return raw.length <= 160 ? raw : `${raw.slice(0, 157)}...`
}

/** Normalize one tool input into an immutable {@link SpatialToolSpec}. */
function normalizeToolSpec(
  input: SpatialToolInput,
  defaultExposure: ToolExposureTier,
  packId: string,
): SpatialToolSpec {
  const { definition } = input
  const name = definition.name.trim()
  if (name.length === 0) {
    throw new TypeError(`ToolPack "${packId}" contains a tool with an empty name`)
  }
  const exposure = input.exposure ?? defaultExposure
  const concurrency: ToolConcurrencyPolicy = input.concurrency
    ?? (definition.isConcurrencySafe !== undefined
      ? (args: unknown) => definition.isConcurrencySafe?.(args) === true
      : 'exclusive')
  const pipeline: PipelineCapability = input.pipeline ?? 'unsupported'
  const summary = input.summary !== undefined ? input.summary.trim() : defaultSummaryOf(definition.description)
  const keywords = Object.freeze([...(input.keywords ?? [])].map(k => k.trim()).filter(k => k.length > 0))
  const examples = input.examples !== undefined
    ? Object.freeze([...input.examples].map(e => e.trim()).filter(e => e.length > 0))
    : undefined

  return Object.freeze({
    definition,
    exposure,
    concurrency,
    pipeline,
    summary,
    keywords,
    ...(examples !== undefined ? { examples } : {}),
  })
}

/**
 * Validate and normalize a {@link ToolPackInput} into a frozen {@link ToolPack}.
 * Rejects empty pack ids and duplicate tool names within the same pack.
 * @param input - pack metadata, defaults, and tool definitions.
 * @returns the normalized, immutable ToolPack.
 */
export function defineToolPack(input: ToolPackInput): ToolPack {
  const id = input.id.trim()
  if (id.length === 0) {
    throw new TypeError('ToolPack id must be a non-empty string')
  }
  const title = input.title.trim()
  const description = input.description.trim()
  const defaultExposure: ToolExposureTier = input.defaultExposure ?? 'deferred'
  const keywords = Object.freeze([...(input.keywords ?? [])].map(k => k.trim()).filter(k => k.length > 0))
  const guidance = input.guidance !== undefined ? input.guidance.trim() : undefined

  const seenTools = new Set<string>()
  const tools = input.tools.map((toolInput) => {
    const toolName = toolInput.definition.name
    if (seenTools.has(toolName)) {
      throw new Error(`ToolPack "${id}" declares duplicate tool "${toolName}"`)
    }
    seenTools.add(toolName)
    return normalizeToolSpec(toolInput, defaultExposure, id)
  })

  return Object.freeze({
    id,
    title: title.length > 0 ? title : id,
    description,
    defaultExposure,
    keywords,
    ...(guidance !== undefined && guidance.length > 0 ? { guidance } : {}),
    tools: Object.freeze(tools),
  })
}

/**
 * Registry of {@link ToolPack}s enforcing unique pack ids and globally unique
 * tool names across packs, with reversible effect-style disposal.
 */
export class ToolPackRegistry {
  private readonly packs = new Map<string, ToolPack>()
  private readonly toolToSpec = new Map<string, SpatialToolSpec>()
  private readonly toolToPack = new Map<string, ToolPack>()
  private readonly changeListeners = new Set<() => void>()

  /**
   * Subscribe to pack registration and disposal events.
   * @param listener - invoked synchronously after a pack is added or removed.
   * @returns a disposer that removes this listener.
   */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private notifyChange(): void {
    for (const listener of [...this.changeListeners]) {
      listener()
    }
  }

  /**
   * Register a ToolPack atomically. Rejects duplicate pack ids and any tool name
   * already owned by another registered pack.
   * @param pack - normalized ToolPack to register.
   * @returns an idempotent disposer that unregisters this exact pack registration.
   */
  register(pack: ToolPack): () => void {
    if (this.packs.has(pack.id)) {
      throw new Error(`ToolPack "${pack.id}" is already registered`)
    }
    for (const spec of pack.tools) {
      const existingOwner = this.toolToPack.get(spec.definition.name)
      if (existingOwner !== undefined) {
        throw new Error(
          `tool "${spec.definition.name}" in pack "${pack.id}" conflicts with existing registration in pack "${existingOwner.id}"`,
        )
      }
    }

    this.packs.set(pack.id, pack)
    for (const spec of pack.tools) {
      this.toolToSpec.set(spec.definition.name, spec)
      this.toolToPack.set(spec.definition.name, pack)
    }
    this.notifyChange()

    let active = true
    return () => {
      if (!active) return
      active = false
      if (this.packs.get(pack.id) !== pack) return
      this.packs.delete(pack.id)
      for (const spec of pack.tools) {
        if (this.toolToPack.get(spec.definition.name) === pack) {
          this.toolToSpec.delete(spec.definition.name)
          this.toolToPack.delete(spec.definition.name)
        }
      }
      this.notifyChange()
    }
  }

  /**
   * Look up a registered pack by its id.
   * @param packId - unique pack identifier.
   * @returns the pack, or `undefined` when not registered.
   */
  getPack(packId: string): ToolPack | undefined {
    return this.packs.get(packId)
  }

  /**
   * Look up a registered tool specification by tool name.
   * @param toolName - registered tool name.
   * @returns the specification, or `undefined` when not registered.
   */
  getTool(toolName: string): SpatialToolSpec | undefined {
    return this.toolToSpec.get(toolName)
  }

  /**
   * Look up the owning pack for a registered tool name.
   * @param toolName - registered tool name.
   * @returns the owning pack, or `undefined` when not registered.
   */
  packOfTool(toolName: string): ToolPack | undefined {
    return this.toolToPack.get(toolName)
  }

  /**
   * List all currently registered packs in registration order.
   * @returns an immutable snapshot array of registered packs.
   */
  listPacks(): readonly ToolPack[] {
    return [...this.packs.values()]
  }

  /**
   * List all currently registered tool specifications across all packs.
   * @returns an immutable snapshot array of registered tool specs.
   */
  listTools(): readonly SpatialToolSpec[] {
    return [...this.toolToSpec.values()]
  }

  /**
   * Resolve whether a tool invocation is concurrency-safe for the given arguments.
   * Fails closed (`false`) for unknown tools, `'exclusive'` policies, non-boolean
   * predicate returns, or predicates that throw.
   * @param toolOrName - tool name or specification.
   * @param args - parsed arguments passed to a dynamic concurrency predicate.
   * @returns `true` only when the invocation is safe to overlap with sibling calls.
   */
  resolveConcurrency(toolOrName: string | SpatialToolSpec, args: unknown): boolean {
    const spec = typeof toolOrName === 'string' ? this.toolToSpec.get(toolOrName) : toolOrName
    if (spec === undefined) return false
    const policy = spec.concurrency
    if (policy === 'safe') return true
    if (policy === 'exclusive') return false
    try {
      return policy(args) === true
    } catch (_error) {
      // Fail closed on predicate exceptions so unsafe overlap cannot occur.
      return false
    }
  }
}
