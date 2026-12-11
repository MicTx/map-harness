/**
 * The three pinned core meta-tools exposed by `@map-harness/tool-runtime`:
 * - `tool_search`: hybrid exact + BM25 + bilingual GIS synonym discovery (`isConcurrencySafe: () => true`)
 * - `tool_activate`: monotonic session-persisted pack/tool activation emitting `tool-activation` v1 meta
 * - `spatial_pipeline`: dependency-graph batch coordinator emitting `spatial-pipeline-batch` v1 meta
 * @module @map-harness/tool-runtime/meta-tools
 */
import { HarnessError, type ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  TOOL_ACTIVATION_META_KIND,
  TOOL_ACTIVATION_SCHEMA_VERSION,
  isToolActive,
  type ToolActivationState,
  type ToolExposureMode,
} from './activation-projection.ts'
import type { ToolPackRegistry } from './pack.ts'
import {
  executePipelineBatch,
  validatePipelineBatch,
  type MapShadowAdapter,
} from './pipeline-engine.ts'
import {
  MAX_PIPELINE_STEPS,
  SPATIAL_PIPELINE_BATCH_META_KIND,
  SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
  type PipelineAtomicity,
  type PipelineStepInput,
} from './pipeline-protocol.ts'
import type { HybridToolIndex } from './search-index.ts'

/** Dependencies injected into {@link createCoreMetaTools}. */
export interface CoreMetaToolsOptions {
  /** Pack registry holding all registered packs and tools. */
  readonly registry: ToolPackRegistry
  /** Hybrid search index bound to the registry. */
  readonly index: HybridToolIndex
  /** Current exposure mode getter (`'progressive'` or `'all'`). */
  readonly getExposureMode: () => ToolExposureMode
  /** Read current activation state for a session when available. */
  readonly getActivationState: (session: Session) => ToolActivationState | undefined
  /** Maximum parallel read steps per pipeline wave getter. */
  readonly getMaxParallel: () => number
  /** Maximum steps per `spatial_pipeline` call getter. */
  readonly getMaxPipelineSteps: () => number
  /** Optional pluggable MapShadowAdapter getter. */
  readonly getMapShadowAdapter?: () => MapShadowAdapter | undefined
  /** Optional resolver returning the Session seq of an outer `spatial_pipeline` callId. */
  readonly resolveOuterCallSeq?: (session: Session, callId: string) => number | undefined
}

/** Format a JSON object as one text content block. */
function renderJsonText(value: unknown): ContentBlock[] {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/**
 * Create the three pinned core `ToolDefinition`s: `tool_search`, `tool_activate`,
 * and `spatial_pipeline`.
 * @param options - runtime registry, search index, activation reader, and pipeline limits.
 * @returns tuple of the three core tool definitions in canonical order.
 */
export function createCoreMetaTools(
  options: CoreMetaToolsOptions,
): readonly [ToolDefinition, ToolDefinition, ToolDefinition] {
  const toolSearch = defineTool({
    name: 'tool_search',
    description:
      'Search available spatial, map, analysis, and external MCP tools by exact name, pack id, keyword, or Chinese/English GIS concept (for example "buffer", "缓冲区", "terrain", "通视", "hotspot").',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Search query (exact tool name, pack id, keyword, or Chinese/English GIS term).',
      },
      pack_id: {
        type: 'string',
        description: 'Optional pack id filter to restrict or browse tools in one pack.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of matches to return (1-50, default 10).',
      },
      include_active: {
        type: 'boolean',
        description: 'Whether to include tools that are already active (default true).',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          exposureMode: { type: 'string' },
          totalMatches: { type: 'integer' },
          matches: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                packId: { type: 'string' },
                packTitle: { type: 'string' },
                exposure: { type: 'string' },
                active: { type: 'boolean' },
                pipeline: { type: 'string' },
                concurrencySafe: { type: 'boolean' },
                summary: { type: 'string' },
                description: { type: 'string' },
                keywords: { type: 'array', items: { type: 'string' } },
                score: { type: 'number' },
                matchTier: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      render: (_args, value) => renderJsonText(value),
    },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      kind: 'search',
      title: args.pack_id !== undefined
        ? `Search tools (${args.pack_id}): ${args.query}`
        : `Search tools: ${args.query}`,
      rawInput: args.pack_id !== undefined ? { query: args.query, pack_id: args.pack_id } : args.query,
    }),
    presentResult: (args, result) => ({
      card: 'generic',
      title: result.isError
        ? `Tool search failed: ${args.query}`
        : `Tool search: ${args.query}`,
    }),
    async execute(args, exec) {
      const limit = Math.min(50, Math.max(1, args.limit ?? 10))
      const includeActive = args.include_active ?? true
      const exposureMode = options.getExposureMode()
      const session = exec.agent?.session
      const activationState = session !== undefined ? options.getActivationState(session) : undefined

      const checkActive = (toolName: string): boolean => {
        if (session === undefined) {
          const spec = options.registry.getTool(toolName)
          return spec !== undefined && (exposureMode === 'all' || spec.exposure === 'core')
        }
        return isToolActive(session.id, toolName, options.registry, exposureMode, activationState)
      }

      const rawHits = options.index.search(args.query, {
        limit: includeActive ? limit : Math.min(50, limit * 3),
        ...(args.pack_id !== undefined ? { packId: args.pack_id } : {}),
      })

      const filtered = rawHits
        .map((hit) => {
          const active = checkActive(hit.tool.definition.name)
          return { hit, active }
        })
        .filter(({ active }) => includeActive || !active)
        .slice(0, limit)

      return {
        query: args.query,
        exposureMode,
        totalMatches: filtered.length,
        matches: filtered.map(({ hit, active }) => ({
          name: hit.tool.definition.name,
          packId: hit.pack.id,
          packTitle: hit.pack.title,
          exposure: hit.tool.exposure,
          active,
          pipeline: hit.tool.pipeline,
          concurrencySafe: hit.tool.concurrency === 'safe',
          summary: hit.tool.summary,
          description: hit.tool.definition.description,
          keywords: [...hit.tool.keywords],
          score: hit.score,
          matchTier: hit.matchTier,
        })),
      }
    },
  })

  const toolActivate = defineTool({
    name: 'tool_activate',
    description:
      'Activate deferred ToolPacks or individual tools for the current session so their schemas and execution become available on the next step.',
    parameters: {
      packs: {
        type: 'array',
        items: { type: 'string' },
        description: 'List of ToolPack ids to activate (for example ["geo", "terrain"]).',
      },
      tools: {
        type: 'array',
        items: { type: 'string' },
        description: 'List of individual tool names to activate (for example ["geo_buffer"]).',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          activatedPacks: { type: 'array', items: { type: 'string' } },
          activatedTools: { type: 'array', items: { type: 'string' } },
          alreadyActivePacks: { type: 'array', items: { type: 'string' } },
          alreadyActiveTools: { type: 'array', items: { type: 'string' } },
          availableTools: { type: 'array', items: { type: 'string' } },
          guidance: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                packId: { type: 'string' },
                title: { type: 'string' },
                guidance: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      render: (_args, value) => renderJsonText(value),
      presentationMeta: (_args, value) => ({
        kind: TOOL_ACTIVATION_META_KIND,
        schemaVersion: TOOL_ACTIVATION_SCHEMA_VERSION,
        activatedPacks: value.activatedPacks ?? [],
        activatedTools: value.activatedTools ?? [],
      }),
    },
    isConcurrencySafe: () => false,
    presentCall: (args) => {
      const targets = [...(args.packs ?? []), ...(args.tools ?? [])]
      return {
        card: 'generic',
        kind: 'other',
        title: targets.length > 0 ? `Activate tools: ${targets.join(', ')}` : 'Activate tools',
        rawInput: {
          ...(args.packs !== undefined ? { packs: args.packs } : {}),
          ...(args.tools !== undefined ? { tools: args.tools } : {}),
        },
      }
    },
    presentResult: (args, result) => {
      const targets = [...(args.packs ?? []), ...(args.tools ?? [])]
      return {
        card: 'generic',
        title: result.isError
          ? 'Tool activation failed'
          : `Activated: ${targets.join(', ')}`,
      }
    },
    async execute(args, exec) {
      const requestedPacks = [...new Set((args.packs ?? []).map(p => p.trim()).filter(p => p.length > 0))]
      const requestedTools = [...new Set((args.tools ?? []).map(t => t.trim()).filter(t => t.length > 0))]

      if (requestedPacks.length === 0 && requestedTools.length === 0) {
        throw new HarnessError(
          'tool_activate requires at least one pack id in "packs" or tool name in "tools"',
          'INVALID_ARGS',
        )
      }

      for (const packId of requestedPacks) {
        if (options.registry.getPack(packId) === undefined) {
          const available = options.registry.listPacks().map(p => p.id).join(', ') || '(none)'
          throw new HarnessError(
            `unknown tool pack "${packId}"; available packs: ${available}`,
            'UNKNOWN_PACK',
          )
        }
      }

      for (const toolName of requestedTools) {
        if (options.registry.getTool(toolName) === undefined) {
          const hits = options.index.search(toolName, { limit: 3 })
          const hint = hits.length > 0
            ? ` Closest matches: ${hits.map(h => `"${h.tool.definition.name}" (pack "${h.pack.id}")`).join(', ')}.`
            : ''
          throw new HarnessError(`unknown tool "${toolName}".${hint}`, 'UNKNOWN_TOOL')
        }
      }

      const session = exec.agent?.session
      const currentState = session !== undefined ? options.getActivationState(session) : undefined
      const priorPacks = new Set(currentState?.activatedPacks ?? [])
      const priorTools = new Set(currentState?.activatedTools ?? [])

      const alreadyActivePacks = requestedPacks.filter(id => priorPacks.has(id))
      const alreadyActiveTools = requestedTools.filter(name => priorTools.has(name))

      const availableToolSet = new Set<string>(requestedTools)
      const guidance: { packId: string; title: string; guidance: string }[] = []
      const seenGuidancePacks = new Set<string>()

      for (const packId of requestedPacks) {
        const pack = options.registry.getPack(packId)
        if (pack === undefined) continue
        for (const spec of pack.tools) {
          availableToolSet.add(spec.definition.name)
        }
        if (pack.guidance !== undefined && !seenGuidancePacks.has(pack.id)) {
          seenGuidancePacks.add(pack.id)
          guidance.push({ packId: pack.id, title: pack.title, guidance: pack.guidance })
        }
      }

      for (const toolName of requestedTools) {
        const pack = options.registry.packOfTool(toolName)
        if (pack !== undefined && pack.guidance !== undefined && !seenGuidancePacks.has(pack.id)) {
          seenGuidancePacks.add(pack.id)
          guidance.push({ packId: pack.id, title: pack.title, guidance: pack.guidance })
        }
      }

      return {
        activatedPacks: requestedPacks,
        activatedTools: requestedTools,
        alreadyActivePacks,
        alreadyActiveTools,
        availableTools: [...availableToolSet],
        guidance,
      }
    },
  })

  const spatialPipeline = defineTool({
    name: 'spatial_pipeline',
    description:
      `Execute a multi-step spatial workflow DAG (up to ${MAX_PIPELINE_STEPS} steps) with topological parallel waves for concurrency-safe read steps, sequential shadow-revision execution for map mutations, and "$ref" output chaining ("steps.<stepId>.output.<path>").`,
    parameters: {
      steps: {
        type: 'array',
        required: true,
        description: 'Ordered DAG steps; each step specifies id, tool, args, and optional dependsOn.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true, description: 'Unique step id ([A-Za-z0-9_-]+).' },
            tool: { type: 'string', required: true, description: 'Activated tool name to execute.' },
            args: { type: 'object', required: true, additionalProperties: true, description: 'Tool arguments object (may contain { "$ref": "steps.<id>.output.<path>" }).' },
            dependsOn: { type: 'array', items: { type: 'string' }, description: 'Optional explicit step ids that must finish first.' },
          },
        },
      },
      atomicity: {
        type: 'string',
        enum: ['atomic', 'best-effort'],
        description: 'Failure handling policy: "atomic" (default, rolls back shadow mutations on any failure) or "best-effort" (continues independent branches).',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          atomicity: { type: 'string' },
          rolledBack: { type: 'boolean' },
          initialRevision: { type: 'integer' },
          finalRevision: { type: 'integer' },
          stepCount: { type: 'integer' },
          succeededCount: { type: 'integer' },
          failedCount: { type: 'integer' },
          skippedCount: { type: 'integer' },
          committedMeta: { type: 'json' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                tool: { type: 'string' },
                capability: { type: 'string' },
                wave: { type: 'integer' },
                status: { type: 'string' },
                durationMs: { type: 'number' },
                output: { type: 'json' },
                meta: { type: 'json' },
                error: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          batchMeta: {
            type: 'object',
            properties: {
              kind: { type: 'string' },
              schemaVersion: { type: 'integer' },
              outerCallSeq: { type: 'integer' },
              atomicity: { type: 'string' },
              ok: { type: 'boolean' },
              rolledBack: { type: 'boolean' },
              initialRevision: { type: 'integer' },
              finalRevision: { type: 'integer' },
              steps: { type: 'array', items: { type: 'json' } },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      render: (_args, value) => renderJsonText({
        ok: value.ok,
        atomicity: value.atomicity,
        rolledBack: value.rolledBack,
        initialRevision: value.initialRevision,
        finalRevision: value.finalRevision,
        stepCount: value.stepCount,
        succeededCount: value.succeededCount,
        failedCount: value.failedCount,
        skippedCount: value.skippedCount,
        steps: value.steps,
      }),
      presentationMeta: (_args, value) => value.batchMeta as JsonValue,
    },
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: 'generic',
      kind: 'execute',
      title: `Run spatial pipeline (${args.steps.length} step${args.steps.length === 1 ? '' : 's'})`,
      rawInput: {
        atomicity: args.atomicity ?? 'atomic',
        steps: args.steps.map(s => ({ id: s.id, tool: s.tool })),
      },
    }),
    presentResult: (args, result) => ({
      card: 'generic',
      title: result.isError
        ? `Spatial pipeline failed (${args.steps.length} steps)`
        : `Spatial pipeline completed (${args.steps.length} steps)`,
    }),
    async execute(args, exec: ToolRunContext) {
      const session = exec.agent?.session
      const exposureMode = options.getExposureMode()
      const activationState = session !== undefined ? options.getActivationState(session) : undefined

      const checkActive = (toolName: string): boolean => {
        if (session === undefined) {
          const spec = options.registry.getTool(toolName)
          return spec !== undefined && (exposureMode === 'all' || spec.exposure === 'core')
        }
        return isToolActive(session.id, toolName, options.registry, exposureMode, activationState)
      }

      const steps: PipelineStepInput[] = args.steps.map(step => ({
        id: step.id,
        tool: step.tool,
        args: step.args,
        ...(step.dependsOn !== undefined ? { dependsOn: step.dependsOn } : {}),
      }))
      const atomicity: PipelineAtomicity = args.atomicity === 'best-effort' ? 'best-effort' : 'atomic'

      const plan = validatePipelineBatch(
        { steps, atomicity },
        {
          registry: options.registry,
          isToolActive: checkActive,
          maxSteps: options.getMaxPipelineSteps(),
          searchIndex: options.index,
        },
      )

      const outerCallSeq = session !== undefined
        ? options.resolveOuterCallSeq?.(session, exec.callId)
        : undefined

      const mapShadowAdapter = options.getMapShadowAdapter?.()
      const result = await executePipelineBatch(plan, {
        registry: options.registry,
        exec,
        maxParallel: options.getMaxParallel(),
        ...(mapShadowAdapter !== undefined ? { mapShadowAdapter } : {}),
        ...(outerCallSeq !== undefined ? { outerCallSeq } : {}),
      })

      return {
        ok: result.ok,
        atomicity: result.atomicity,
        rolledBack: result.rolledBack,
        initialRevision: result.initialRevision,
        finalRevision: result.finalRevision,
        stepCount: result.stepCount,
        succeededCount: result.succeededCount,
        failedCount: result.failedCount,
        skippedCount: result.skippedCount,
        ...(result.committedMeta !== undefined ? { committedMeta: result.committedMeta } : {}),
        steps: result.steps.map(step => ({
          id: step.id,
          tool: step.tool,
          capability: step.capability,
          wave: step.wave,
          status: step.status,
          durationMs: step.durationMs,
          ...(step.output !== undefined ? { output: step.output } : {}),
          ...(step.meta !== undefined ? { meta: step.meta } : {}),
          ...(step.error !== undefined ? { error: step.error } : {}),
        })),
        batchMeta: {
          kind: SPATIAL_PIPELINE_BATCH_META_KIND,
          schemaVersion: SPATIAL_PIPELINE_BATCH_SCHEMA_VERSION,
          ...(result.batchMeta.outerCallSeq !== undefined ? { outerCallSeq: result.batchMeta.outerCallSeq } : {}),
          atomicity: result.batchMeta.atomicity,
          ok: result.batchMeta.ok,
          rolledBack: result.batchMeta.rolledBack,
          initialRevision: result.batchMeta.initialRevision,
          finalRevision: result.batchMeta.finalRevision,
          steps: result.batchMeta.steps.map(s => ({ ...s }) as JsonValue),
        },
      }
    },
  })

  return [toolSearch, toolActivate, spatialPipeline]
}
