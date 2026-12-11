/**
 * Cordis Service {@link ToolRuntimeService} (`ctx.toolRuntime`) wiring together:
 * - {@link ToolPackRegistry} + {@link HybridToolIndex}
 * - {@link toolActivationProjectionDefinition} on `ctx.sessionProjections`
 * - {@link OrchestratedToolExecutor} on `ctx.tools`
 * - 3 pinned core meta-tools (`tool_search`, `tool_activate`, `spatial_pipeline`)
 * - Step-time activation and `isConcurrencySafe` resolution for registered packs
 * - Self-healing `TOOL_NOT_ACTIVATED` and compact post-action map feedback middleware
 * - Static catalog index prompt section + dynamic post-static active-pack guidance (`order: 4500`)
 * @module @map-harness/tool-runtime/plugin
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { ToolBatchInput, ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import {
  initialToolActivationState,
  isToolActive,
  registerActivationResolver,
  toolActivationProjectionDefinition,
  type ToolActivationState,
  type ToolExposureMode,
} from './activation-projection.ts'
import { OrchestratedToolExecutor, type ExecutionStrategy } from './executor.ts'
import { createExternalMcpToolPack, type ExternalMcpPackOptions, type ExternalMcpService } from './mcp-bridge.ts'
import { createCoreMetaTools } from './meta-tools.ts'
import {
  resolveMapFeedbackPostDecision,
  resolveNotActivatedPostDecision,
  ToolTelemetryCollector,
  type MapFeedbackProvider,
} from './middleware.ts'
import { ToolPackRegistry, type SpatialToolSpec, type ToolPack } from './pack.ts'
import type { MapShadowAdapter } from './pipeline-engine.ts'
import { MAX_PIPELINE_STEPS } from './pipeline-protocol.ts'
import { HybridToolIndex } from './search-index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolRuntime: ToolRuntimeService
  }
}

/** Static system-prompt placement before dynamic active-pack guidance (order 4500). */
const STATIC_CATALOG_SECTION_ORDER = 4400

/** Dynamic post-static prompt placement for currently active ToolPacks. */
const ACTIVE_PACK_GUIDANCE_SECTION_ORDER = 4500

/** Default maximum parallel read/concurrency-safe calls. */
const DEFAULT_MAX_PARALLEL = 10

/** Configuration options for {@link ToolRuntimeService}. */
export interface ToolRuntimeConfig {
  /** Tool exposure mode: `'progressive'` (default) or `'all'`. */
  readonly exposureMode?: ToolExposureMode
  /** Maximum parallel concurrency-safe tool calls per batch/wave (default 10). */
  readonly maxParallel?: number
  /** Maximum steps permitted per `spatial_pipeline` call (default 16). */
  readonly maxPipelineSteps?: number
  /** Whether external MCP connections may be bridged into deferred ToolPacks (default true). */
  readonly enableExternalMcpBridge?: boolean
  /** Initial execution strategy identifier (default `'enhanced-native'`). */
  readonly strategy?: string
}

/** Fully validated, resolved configuration held by {@link ToolRuntimeService}. */
export interface ResolvedToolRuntimeConfig {
  readonly exposureMode: ToolExposureMode
  readonly maxParallel: number
  readonly maxPipelineSteps: number
  readonly enableExternalMcpBridge: boolean
  readonly strategy: string
}

/** Validate and resolve {@link ToolRuntimeConfig}, failing loud on invalid values. */
function resolveConfig(raw: ToolRuntimeConfig | undefined): ResolvedToolRuntimeConfig {
  const exposureMode = raw?.exposureMode ?? 'progressive'
  if (exposureMode !== 'progressive' && exposureMode !== 'all') {
    throw new TypeError(`tool-runtime exposureMode must be "progressive" or "all", got "${String(raw?.exposureMode)}"`)
  }
  const maxParallel = raw?.maxParallel ?? DEFAULT_MAX_PARALLEL
  if (!Number.isSafeInteger(maxParallel) || maxParallel < 1) {
    throw new TypeError(`tool-runtime maxParallel must be a positive integer, got ${String(raw?.maxParallel)}`)
  }
  const maxPipelineSteps = raw?.maxPipelineSteps ?? MAX_PIPELINE_STEPS
  if (!Number.isSafeInteger(maxPipelineSteps) || maxPipelineSteps < 1) {
    throw new TypeError(`tool-runtime maxPipelineSteps must be a positive integer, got ${String(raw?.maxPipelineSteps)}`)
  }
  const enableExternalMcpBridge = raw?.enableExternalMcpBridge ?? true
  if (typeof enableExternalMcpBridge !== 'boolean') {
    throw new TypeError('tool-runtime enableExternalMcpBridge must be a boolean')
  }
  const strategy = raw?.strategy ?? 'enhanced-native'
  if (typeof strategy !== 'string' || strategy.trim().length === 0) {
    throw new TypeError('tool-runtime strategy must be a non-empty string')
  }
  return Object.freeze({
    exposureMode,
    maxParallel,
    maxPipelineSteps,
    enableExternalMcpBridge,
    strategy: strategy.trim(),
  })
}

/** Cordis service providing scalable ToolPack discovery, progressive activation, and pipeline orchestration. */
export class ToolRuntimeService extends Service {
  static inject = ['tools', 'systemPrompt', 'sessionProjections']

  static Config = z.object({
    exposureMode: z.union([z.const('progressive'), z.const('all')]).default('progressive'),
    maxParallel: z.number().step(1).min(1).default(DEFAULT_MAX_PARALLEL),
    maxPipelineSteps: z.number().step(1).min(1).default(MAX_PIPELINE_STEPS),
    enableExternalMcpBridge: z.boolean().default(true),
    strategy: z.string().default('enhanced-native'),
  })

  /** Resolved runtime configuration. */
  readonly config: ResolvedToolRuntimeConfig
  /** Registry of ToolPacks and tool capability specs. */
  readonly registry = new ToolPackRegistry()
  /** Hybrid lexical + bilingual GIS search index bound to {@link registry}. */
  readonly index: HybridToolIndex
  /** Aggregated per-tool and batch telemetry collector. */
  readonly telemetry = new ToolTelemetryCollector()
  /** Pluggable ToolExecutor installed onto `ctx.tools`. */
  readonly executor: OrchestratedToolExecutor

  private activationHandle: ProjectionHandle<ToolActivationState> | undefined
  private mapShadowAdapter: MapShadowAdapter | undefined
  private mapFeedbackProvider: MapFeedbackProvider | undefined
  private readonly pendingCallSeqs = new WeakMap<Session, Map<string, number>>()
  private readonly agentSessions = new WeakMap<object, Session>()
  private readonly sessionById = new Map<string, Session>()

  /**
   * Create and mount `ctx.toolRuntime`.
   * @param ctx - Cordis context providing `tools`, `systemPrompt`, and `sessionProjections`.
   * @param rawConfig - optional runtime configuration.
   */
  constructor(ctx: Context, rawConfig?: ToolRuntimeConfig) {
    super(ctx, 'toolRuntime')
    this.config = resolveConfig(rawConfig)
    this.index = new HybridToolIndex(this.registry)

    this.executor = new OrchestratedToolExecutor(ctx, {
      registry: this.registry,
      index: this.index,
      telemetry: this.telemetry,
      maxParallel: () => this.config.maxParallel,
      initialStrategyId: this.config.strategy,
      isToolActive: (toolName: string, input: ToolBatchInput) => {
        const session = input.agent?.session
        if (session === undefined) {
          const spec = this.registry.getTool(toolName)
          return spec !== undefined && (this.config.exposureMode === 'all' || spec.exposure === 'core')
        }
        return this.isToolActive(session, toolName)
      },
    })
  }

  /** Initialize projection, executor, core meta-tools, middleware, and prompt sections. */
  protected async [Service.init](): Promise<void> {
    this.activationHandle = await this.ctx.sessionProjections.register(toolActivationProjectionDefinition)

    this.ctx.effect(() => registerActivationResolver((sessionId: string) => {
      const session = this.sessionById.get(sessionId)
      if (session !== undefined) {
        return this.activationHandle?.stateOf(session)
      }
      const sessions = this.ctx.get('sessions', false)
      if (sessions !== undefined) {
        for (const candidateId of [sessionId]) {
          const found = sessions.list?.().find(s => s.id === candidateId)
          if (found !== undefined) {
            this.sessionById.set(found.id, found)
            return this.activationHandle?.stateOf(found)
          }
        }
      }
      return undefined
    }), 'tool-runtime.activationResolver')

    this.ctx.effect(() => this.ctx.on('session/created', (session) => {
      this.sessionById.set(session.id, session)
    }), 'tool-runtime.sessionTrackCreated')

    this.ctx.effect(() => this.ctx.on('session/disposed', (session) => {
      this.sessionById.delete(session.id)
      this.pendingCallSeqs.delete(session)
    }), 'tool-runtime.sessionTrackDisposed')

    this.ctx.effect(() => this.ctx.on('session/event', (session, event) => {
      this.sessionById.set(session.id, session)
      if (event.type === 'tool/call') {
        let map = this.pendingCallSeqs.get(session)
        if (map === undefined) {
          map = new Map<string, number>()
          this.pendingCallSeqs.set(session, map)
        }
        map.set(event.data.callId, event.seq)
      }
    }), 'tool-runtime.callSeqTracker')

    for (const agent of this.ctx.get('agents')?.list() ?? []) this.agentSessions.set(agent, agent.session)
    this.ctx.on('agent/created', ({ agent }) => { this.agentSessions.set(agent, agent.session) })
    this.ctx.on('agent/disposed', ({ agent }) => { this.agentSessions.delete(agent) })

    this.ctx.tools.setRoot(new NativeToolRegistry(), (input, run) => this.executor.execute(input, run))

    const [toolSearch, toolActivate, spatialPipeline] = createCoreMetaTools({
      registry: this.registry,
      index: this.index,
      getExposureMode: () => this.config.exposureMode,
      getActivationState: session => this.getActivationState(session),
      getMaxParallel: () => this.config.maxParallel,
      getMaxPipelineSteps: () => this.config.maxPipelineSteps,
      getMapShadowAdapter: () => this.mapShadowAdapter,
      resolveOuterCallSeq: (session, callId) => this.pendingCallSeqs.get(session)?.get(callId),
    })

    for (const coreTool of [toolSearch, toolActivate, spatialPipeline]) {
      this.ctx.tools.register(coreTool)
    }

    // Self-healing TOOL_NOT_ACTIVATED interceptor + compact post-action map feedback hook.
    this.ctx.on('tools/post-execute', async (exec: ToolExecution, result, next) => {
      const notActivatedDecision = resolveNotActivatedPostDecision(exec, result, {
        registry: this.registry,
        index: this.index,
        isToolActive: (callExec) => {
          const session = callExec.agent?.session
          if (session === undefined) {
            const spec = this.registry.getTool(callExec.name)
            return spec !== undefined && (this.config.exposureMode === 'all' || spec.exposure === 'core')
          }
          return this.isToolActive(session, callExec.name)
        },
      })
      if (notActivatedDecision !== undefined) {
        return notActivatedDecision
      }

      const downstream = await next()
      if (downstream.kind !== 'accept') return downstream

      const spec = this.registry.getTool(exec.name)
      const feedbackDecision = resolveMapFeedbackPostDecision(
        {
          exec,
          result,
          ...(spec !== undefined ? { spec } : {}),
        },
        this.mapFeedbackProvider,
      )
      if (feedbackDecision === undefined || feedbackDecision.kind !== 'accept') {
        return downstream
      }

      const mergedContexts = [
        ...(downstream.additionalContexts ?? []),
        ...(feedbackDecision.additionalContexts ?? []),
      ]
      return {
        ...downstream,
        ...(mergedContexts.length > 0 ? { additionalContexts: mergedContexts } : {}),
      }
    })

    // Static cache-friendly catalog index section.
    this.ctx.systemPrompt.section({
      name: 'tool-runtime:catalog-index',
      order: STATIC_CATALOG_SECTION_ORDER,
      interpolate: false,
      text: () => this.renderStaticCatalogSection(),
    })

    // Dynamic post-static active-pack guidance section (order 4500).
    this.ctx.systemPrompt.section({
      name: 'tool-runtime:active-packs',
      order: ACTIVE_PACK_GUIDANCE_SECTION_ORDER,
      interpolate: false,
      text: ({ agent }) => this.renderActivePacksSection(agent?.session),
    })
  }

  /**
   * Register a {@link ToolPack} into `this.registry` and mount all of its tools onto
   * `ctx.tools` with per-Agent activation and `isConcurrencySafe` policies.
   * @param pack - normalized ToolPack to mount.
   * @returns an idempotent disposer removing all tool registrations and the pack.
   */
  registerPack(pack: ToolPack): () => void {
    const unregisterPack = this.registry.register(pack)
    const toolDisposers: (() => void)[] = []

    try {
      for (const spec of pack.tools) {
        const adapted = this.adaptToolDefinition(spec)
        const visible = (scope: object | undefined): boolean => {
          if (scope === undefined || this.config.exposureMode === 'all' || spec.exposure === 'core') return true
          const session = this.agentSessions.get(scope)
          return session !== undefined && this.isToolActive(session, spec.definition.name)
        }
        const disposeTool = this.ctx.tools.include({
          get: (name, scope) => name === adapted.name && visible(scope) ? adapted : undefined,
          getAll: scope => visible(scope) ? [adapted] : [],
        })
        toolDisposers.push(disposeTool)
      }
    } catch (error: unknown) {
      for (const disposeTool of toolDisposers) {
        try {
          disposeTool()
        } catch (_cleanupError) {
          // Best-effort rollback on partial tool registration failure.
        }
      }
      unregisterPack()
      throw error
    }

    let disposed = false
    const disposeAll = (): void => {
      if (disposed) return
      disposed = true
      for (const disposeTool of toolDisposers) {
        disposeTool()
      }
      unregisterPack()
    }

    const disposeEffect = this.ctx.effect(() => disposeAll, `tool-runtime.pack(${pack.id})`)
    return () => {
      disposeAll()
      void disposeEffect()
    }
  }

  /**
   * Bridge an external MCP connection into a deferred {@link ToolPack} and register it.
   * Fails loud when `enableExternalMcpBridge` is `false`.
   * @param connectionId - stable local MCP connection identifier.
   * @param service - external MCP service exposing `catalog`/`tools` and `callTool`.
   * @param options - optional pack naming and exposure overrides.
   * @returns a reversible disposer unregistering the bridged MCP pack and its tools.
   */
  registerMcpPack(
    connectionId: string,
    service: ExternalMcpService,
    options?: ExternalMcpPackOptions,
  ): () => void {
    if (!this.config.enableExternalMcpBridge) {
      throw new Error(`external MCP bridge is disabled in tool-runtime config (connection "${connectionId}")`)
    }
    const pack = createExternalMcpToolPack(connectionId, service, {
      ctx: this.ctx,
      ...options,
    })
    return this.registerPack(pack)
  }

  /**
   * Register a custom {@link ExecutionStrategy} on {@link executor}.
   * @param strategy - strategy implementation to register.
   * @returns a reversible disposer that removes the strategy.
   */
  registerStrategy(strategy: ExecutionStrategy): () => void {
    return this.executor.registerStrategy(strategy)
  }

  /**
   * Install a pluggable {@link MapShadowAdapter} for sequential `map-mutation` steps
   * executed inside `spatial_pipeline`.
   * @param adapter - shadow state adapter implementation.
   * @returns a reversible disposer restoring the previous adapter.
   */
  setMapShadowAdapter(adapter: MapShadowAdapter): () => void {
    const previous = this.mapShadowAdapter
    this.mapShadowAdapter = adapter
    return () => {
      if (this.mapShadowAdapter === adapter) {
        this.mapShadowAdapter = previous
      }
    }
  }

  /**
   * Install a pluggable {@link MapFeedbackProvider} formatting compact post-action map notices.
   * @param provider - feedback formatter callback.
   * @returns a reversible disposer restoring the previous provider.
   */
  setMapFeedbackProvider(provider: MapFeedbackProvider): () => void {
    const previous = this.mapFeedbackProvider
    this.mapFeedbackProvider = provider
    return () => {
      if (this.mapFeedbackProvider === provider) {
        this.mapFeedbackProvider = previous
      }
    }
  }

  /**
   * Read the durable `toolActivation` projection state for a Session.
   * @param session - live Session instance.
   * @returns monotonic ordered `{ activatedPacks, activatedTools }` state.
   */
  getActivationState(session: Session): ToolActivationState {
    this.sessionById.set(session.id, session)
    return this.activationHandle?.stateOf(session) ?? initialToolActivationState()
  }

  /**
   * Check whether a registered tool is currently active for `session`.
   * @param session - target Session instance.
   * @param toolName - registered tool name.
   * @returns `true` if active for the session under current `exposureMode`.
   */
  isToolActive(session: Session, toolName: string): boolean {
    const state = this.getActivationState(session)
    return isToolActive(session.id, toolName, this.registry, this.config.exposureMode, state)
  }

  private adaptToolDefinition(spec: SpatialToolSpec): ToolDefinition {
    return {
      ...spec.definition,
      isConcurrencySafe: (args: unknown) => this.registry.resolveConcurrency(spec, args),
    }
  }

  private renderStaticCatalogSection(): string {
    const packs = this.registry.listPacks()
    const lines: string[] = [
      '## Tool Runtime Catalog',
      `Exposure mode: ${this.config.exposureMode}. Core meta-tools always available: \`tool_search\`, \`tool_activate\`, \`spatial_pipeline\`.`,
    ]
    if (this.config.exposureMode === 'progressive') {
      lines.push('Deferred tools must be discovered with `tool_search` and activated with `tool_activate` before direct or pipeline invocation.')
    }
    if (packs.length > 0) {
      lines.push('Available ToolPacks:')
      for (const pack of packs) {
        const toolCount = pack.tools.length
        const sample = pack.tools.slice(0, 5).map(t => t.definition.name).join(', ')
        const suffix = toolCount > 5 ? `, +${toolCount - 5} more` : ''
        lines.push(`- **${pack.id}** (${pack.title}, ${toolCount} tool${toolCount === 1 ? '' : 's'}): ${pack.description}${sample.length > 0 ? ` [${sample}${suffix}]` : ''}`)
      }
    }
    return lines.join('\n')
  }

  private renderActivePacksSection(session: Session | undefined): string {
    const packs = this.registry.listPacks()
    if (packs.length === 0) return ''

    let activePacks: readonly ToolPack[]
    let activeToolSet: ReadonlySet<string> | undefined

    if (this.config.exposureMode === 'all') {
      activePacks = packs
    } else {
      if (session === undefined) return ''
      const state = this.getActivationState(session)
      if (state.activatedPacks.length === 0 && state.activatedTools.length === 0) {
        return ''
      }
      const packIds = new Set(state.activatedPacks)
      const toolNames = new Set(state.activatedTools)
      activeToolSet = toolNames
      activePacks = packs.filter(pack =>
        packIds.has(pack.id) || pack.tools.some(spec => toolNames.has(spec.definition.name)),
      )
    }

    if (activePacks.length === 0) return ''

    const lines: string[] = ['## Active ToolPack Guidance']
    for (const pack of activePacks) {
      const visibleSpecs = activeToolSet === undefined
        ? pack.tools
        : pack.tools.filter(spec =>
          spec.exposure === 'core'
          || (session !== undefined && this.getActivationState(session).activatedPacks.includes(pack.id))
          || activeToolSet.has(spec.definition.name),
        )
      if (visibleSpecs.length === 0) continue
      lines.push(`### ${pack.id} — ${pack.title}`)
      if (pack.guidance !== undefined && pack.guidance.length > 0) {
        lines.push(pack.guidance)
      }
      for (const spec of visibleSpecs) {
        lines.push(`- \`${spec.definition.name}\` (${spec.pipeline}): ${spec.summary}`)
      }
    }
    return lines.join('\n')
  }
}

export default ToolRuntimeService
