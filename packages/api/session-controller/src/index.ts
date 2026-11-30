/** Session Remote owner: cold reads, explicit Agent commands, and live control state. */

import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import { isAbsolute, posix, resolve, win32 } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { FsError, type FileSystem } from '@deepseek-ai/dsh-fs'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { errorChain, type ReasoningEffortId, type MessageSource } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-client-file-upload'
import { canOpenNativePath, nativeFileManager, nativeFileApplications, openNativeFileApplication, openNativeAssociatedPath, revealNativePath } from '@deepseek-ai/dsh-native-command'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection-cache'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import { Remote, RemoteError, TypertRemoteService, principalOf, type TypertResourceResolveInput } from '@deepseek-ai/dsh-typert-protocol'
import { canonicalClientTimeZone } from '@deepseek-ai/dsh-util-time'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import {
  ApiSessionAgentController,
  type ApiSessionAgentResult,
} from './agent.ts'
import { SessionCommandController, hasPromptContent } from './commands.ts'
import { SessionControlController } from './control.ts'
import { HistoryController } from './history/controller.ts'
import { StateController } from './state/controller.ts'
import { WebController } from './web/controller.ts'
import { SessionFileReferences } from './file-references.ts'
import {
  BundleLimitError,
  DEFAULT_MAX_BUNDLE_DEPTH,
  DEFAULT_MAX_BUNDLE_ENTRIES,
  type DownloadBundleLimits,
  packDownloadBundle,
  resolveDownloadPlan,
  singleFileAsBundlePlan,
} from './file-download-bundle.ts'
import { ApiSessionList } from './list.ts'
import { buildModelCatalog, hasProviderApiKey } from './catalog.ts'
import { SessionSkillCatalog } from './skill-catalog.ts'
import { SessionMediaReferences } from './media-references.ts'
import { ArchivedSessionGate } from './archived-session-gate.ts'
import type {
  ModelCatalog,
  SessionWorkspacePathApplication,
  SessionAddress,
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionControlFrame,
  SessionCreateRequest,
  SessionCreateValue,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionForkRequest,
  SessionForkValue,
  SessionListRequest,
  SessionListValue,
  SessionOpenWorkspacePathRequest,
  SessionOpenWorkspacePathValue,
  SessionEventsPage, SessionPageRequest, SessionEventFrame, SessionObserveEventRequest,
  SessionProjectionFrame, SessionStateRequest, SessionState, SessionWaitRequest, SessionWaitValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionSearchRequest,
  SessionSearchValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionProjectionsRequest,
  SessionProjectionsValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
} from './types.ts'

export type * from './types.ts'
export { ApiSessionNotFound } from './agent.ts'
export { DEFAULT_MAX_BUNDLE_DEPTH, DEFAULT_MAX_BUNDLE_ENTRIES } from './file-download-bundle.ts'
export { SessionFileReferences } from './file-references.ts'
export { SessionSkillCatalog } from './skill-catalog.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Session business API and Remote namespace owner. */
    sessionController: SessionController
  }
}

/**
 * Extract the Session resource from an ID or a history address.
 *
 * Registers as the `session` kind default, so it applies to every Remote method of
 * every namespace: a top-level `sessionId` parameter, otherwise the first object
 * parameter carrying `sessionId` or an `address`. A new request type whose first
 * object parameter has an unrelated `address` field would be read as an address.
 * @param input - validated wire arguments and their ordered parameter descriptions.
 * @returns the named Session identity, otherwise the first object's Session identity or history address.
 * @throws Error when the request object supplies both sessionId and address.
 */
function resolveSessionResource({ args, parameters }: TypertResourceResolveInput): SessionId | undefined {
  const sessionParameter = parameters.find(parameter => parameter.name === 'sessionId' || parameter.wire === 'sessionId')
  if (sessionParameter !== undefined) return args[sessionParameter.wire] as SessionId | undefined
  for (const parameter of parameters) {
    const value = args[parameter.wire]
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const request = value as { readonly sessionId?: SessionId; readonly address?: SessionAddress }
    const address = request.address
    if (request.sessionId !== undefined && address !== undefined) {
      throw new Error('Session resource request must not contain both sessionId and address')
    }
    return request.sessionId ?? (address === undefined ? undefined
      : address.kind === 'session' ? address.sessionId : address.childSessionId)
  }
  return undefined
}

/** Session Controller deployment policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
}

/** Deployment policy after schema defaults have been applied. */
type ResolvedConfig = Config & { readonly listWorkSliceMs: number }

/** Host integrations replaceable by direct unit tests. */
export interface SessionControllerInternals {
  /** Native default-application handoff. */
  readonly openPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native file-association query. */
  readonly fileApplications?: typeof nativeFileApplications
  /** Explicit registered-application handoff. */
  readonly openFileApplication?: typeof openNativeFileApplication
  /** Native file-manager handoff. */
  readonly revealPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native handoff availability probe. */
  readonly canOpenPath?: () => boolean
}

/** Host service backing the generated `ctx.remote.session` namespace. */
export class SessionController extends TypertRemoteService {
  static inject = [
    'agentDefaultModel',
    'agents',
    'attachments',
    'fileUploads',
    'fs',
    'llm',
    'remoteAccess',
    'sessions',
    'sessionProjections',
    'sessionQuery',
    'typert',
    'typertGateway',
    'workspaceRegistry',
  ]

  static Config: z<Config, ResolvedConfig> = z.object({
    nativeOpen: z.boolean(),
    listWorkSliceMs: z.natural().min(1).default(16),
  })

  private historyController!: HistoryController
  private stateController!: StateController
  private webController!: WebController

  private agents!: ApiSessionAgentController
  private commands!: SessionCommandController
  private controlState!: SessionControlController
  private listState!: ApiSessionList
  private readonly openPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly fileApplications: typeof nativeFileApplications
  private readonly openFileApplication: typeof openNativeFileApplication
  private readonly revealPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly canOpenPath: () => boolean
  private readonly listWorkSliceMs: number
  private readonly promotions = new Set<Promise<void>>()

  /**
   * @param ctx - Host context containing the Session capability assembly.
   * @param config - native-opener and list-scheduling deployment policy.
   * @param internals - host integrations replaceable by direct unit tests.
   */
  constructor(ctx: Context, config: Config, internals: SessionControllerInternals = {}) {
    super(ctx, 'sessionController', { namespace: 'session' })
    this.listWorkSliceMs = SessionController.Config(config).listWorkSliceMs
    this.fileApplications = internals.fileApplications ?? nativeFileApplications
    this.openFileApplication = internals.openFileApplication ?? openNativeFileApplication
    this.openPath = internals.openPath ?? openNativeAssociatedPath
    this.revealPath = internals.revealPath ?? revealNativePath
    this.canOpenPath = internals.canOpenPath
      ?? (() => config.nativeOpen ?? (internals.openPath !== undefined || canOpenNativePath()))
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    ctx.typert.resources.register('session', { resolve: resolveSessionResource })
    this.agents = new ApiSessionAgentController(ctx)
    this.agents.initialize()
    this.commands = new SessionCommandController(ctx, this.agents, process.cwd())
    ctx.effect(() => ctx.fileUploads.registerAgentResolver(async (sessionId) => {
      const result = await this.agents.resolveAgent(sessionId)
      if ('error' in result) throw result.error
      return result.agent
    }), 'session-controller: file-upload Agent resolver')
    this.controlState = new SessionControlController(ctx)
    // Registered before history so reverse-order teardown closes every
    // follower before waiting for already-admitted promotions.
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.promotions])
    }, 'session-controller.promotions')
    // Assistant-stream observation must be live before the list read yields: an Agent's
    // opening frame arriving during that await would otherwise have no listener.
    this.historyController = new HistoryController(ctx)
    this.stateController = new StateController(ctx, this.historyController)
    this.webController = new WebController(ctx, this.historyController, (observation) => { this.promote(observation) })
    this.listState = new ApiSessionList(ctx, this.listWorkSliceMs)
    await this.commands.initialize()
    ctx.fiber.assertActive()
    await this.listState.initialize()
    ctx.fiber.assertActive()
    ctx.plugin(SessionFileReferences)
    ctx.plugin(SessionMediaReferences)
    ctx.plugin(SessionFileDownloads)
    ctx.plugin(SessionSkillCatalog)
    // An archived Session, or a subagent descendant of one, runs no model step
    // until it is restored; what it still runs is stopped by the owners that
    // answer the Workspace registry's archive-admission events.
    ctx.plugin(ArchivedSessionGate)

    ctx.on('session/created', (session) => {
      ctx.emit('api-session/added', this.listState.summaryFor(session))
    })
    ctx.on('session/disposed', (session) => {
      ctx.emit('api-session/removed', session.id)
    })
    const publishAgentAvailability = ({ agent }: { agent: Agent }): undefined => {
      if (ctx.sessions.get(agent.id) === agent.session) {
        ctx.emit('api-session/added', this.listState.summaryFor(agent.session))
      }
    }
    ctx.on('agent/created', publishAgentAvailability)
    ctx.on('agent/disposed', publishAgentAvailability)
    ctx.on('agent/status', ({ agent, status }) => {
      ctx.emit('api-session/status', agent.id, status === 'running')
    })
    ctx.on('agent/error', ({ agent, error }) => {
      ctx.emit('api-session/error', agent.id, errorChain(error))
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
      ctx.emit('api-session/activity', session.id, event.time)
    })
  }

  /**
   * Request background activation through the existing Session Agent controller.
   * @param observation - owned lease disposed by the background task; callers retain their own lease separately.
   */
  private promote(observation: SessionObservation): void {
    const sessionId = observation.header.id
    const task = (async () => {
      using ownedObservation = observation
      const result = await this.agents.resolveObservedAgent(ownedObservation)
      if ('error' in result) this.ctx.emit('api-session/error', sessionId, result.error.message)
    })().catch((error: unknown) => {
      this.ctx.logger.error(`session-controller: background activation for "${sessionId}" failed: ${errorChain(error)}`)
    })
    this.promotions.add(task)
    void task.finally(() => { this.promotions.delete(task) })
  }

  /**
   * Resolve or resume one ordinary Session for another Host API domain.
   * @param sessionId - Session identity whose Agent owns the operation.
   * @returns the live Agent or the stable Session-domain failure.
   */
  resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.agents.resolveAgent(sessionId)
  }

  /**
   * Read all visible Session rows without resuming an Agent.
   * @param _request - reserved empty list request.
   * @param signal - cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  @Remote('list')
  async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue> {
    const items = await this.listState.list(signal)
    return { items: items.filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * Search visible Session content without resuming an Agent. A non-owner
   * receives only the hits whose Session `allows()` admits; `hasMore`
   * describes the bounded result before that filtering.
   * @param request - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  @Remote('search')
  async search(request: SessionSearchRequest, signal: AbortSignal): Promise<SessionSearchValue> {
    const result = await this.listState.search(request.query, signal)
    return { ...result, items: result.items.filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named blank Session while it is reusable.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  @Remote('create')
  create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    return this.commands.create(request)
  }

  /**
   * Select one Session-local model after explicitly resuming the Session; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session, without waiting for default persistence.
   */
  @Remote('selectModel')
  selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    return this.commands.selectModel(request)
  }

  /**
   * Select the first available account model after login when no provider API key is configured.
   * @returns after saving the first available model or retaining the existing default.
   */
  @Remote
  async initializeDefaultModel(): Promise<void> {
    const provider = 'deepseek-account'
    if (await hasProviderApiKey(this.ctx)) return
    const catalog = await buildModelCatalog(this.ctx)
    const model = catalog.groups.find(group => group.id === provider)?.models[0]
    if (model === undefined) throw new RemoteError('session/provider-models-unavailable',
      `provider "${provider}" has no available models`, { provider })
    const selection = { provider, model: model.id,
      ...model.reasoning?.defaultEffort === undefined ? {}
        : { reasoningEffort: brandString<ReasoningEffortId>(model.reasoning.defaultEffort) },
    }
    await this.ctx.agentDefaultModel.saveSelection(selection)
  }

  /**
   * Describe every currently routable model for Host-generation selectors.
   * @returns provider-grouped models, the deployment default, and isolated provider failures.
   */
  @Remote('modelCatalog')
  modelCatalog(): Promise<ModelCatalog> {
    return buildModelCatalog(this.ctx)
  }

  /**
   * Report whether this deployment can hand a Session workspace path to a native desktop.
   * @returns true when the matching open operation is available.
   */
  @Remote
  canOpenWorkspacePath(): boolean {
    return this.canOpenPath()
  }

  /**
   * Describe the serving desktop for authenticated file-action routes.
   * @returns Host name, configured availability, and platform-specific file-manager behavior.
   */
  workspaceDesktop(): { name: string; available: boolean; fileManager: 'finder' | 'explorer' | 'directory' | null } {
    const fileManager = nativeFileManager()
    return { name: hostname(), available: fileManager !== null && this.canOpenPath(), fileManager }
  }

  /**
   * Verify one path through the composed filesystem and open it on the Host desktop.
   * @param request - path after best-effort Session workspace resolution.
   * @param signal - caller lifetime; abort terminates the native command.
   * @returns confirmation after the native opener accepts the path.
   * @throws RemoteError when the request is invalid, has no verified Host mapping, is cancelled, or the opener fails.
   */
  @Remote('openWorkspacePath')
  async openWorkspacePath(
    request: SessionOpenWorkspacePathRequest,
    signal: AbortSignal,
  ): Promise<SessionOpenWorkspacePathValue> {
    try {
      const path = await this.verifyDesktopPath(request.path, signal)
      if (request.action === 'reveal') await this.revealPath(path, signal)
      else if (request.application !== undefined) await this.openFileApplication(path, request.application, signal)
      else await this.openPath(path, signal)
      return { opened: true }
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'path open was aborted', {})
      if (error instanceof RemoteError) throw error
      throw new RemoteError(
        'gateway/internal',
        'path open failed',
        {},
        { cause: error },
      )
    }
  }

  /**
   * Query current file handlers on the serving desktop without activating an Agent.
   * @param request - file path in Host filesystem syntax.
   * @param signal - caller lifetime, propagated to filesystem and desktop queries.
   * @returns OS application names, icons, and default selection; empty when desktop opening is unavailable.
   * @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
   */
  @Remote('workspacePathApplications')
  async workspacePathApplications(
    request: { readonly path: string }, signal: AbortSignal,
  ): Promise<readonly SessionWorkspacePathApplication[]> {
    if (!this.canOpenPath()) return []
    try {
      const path = await this.verifyDesktopPath(request.path, signal)
      return await this.fileApplications(path, signal)
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'application query was aborted', {})
      if (error instanceof RemoteError) throw error
      throw new RemoteError('gateway/internal', 'file application query failed', {}, { cause: error })
    }
  }

  private async verifyDesktopPath(path: string, signal: AbortSignal): Promise<string> {
    if (path.length === 0) throw new RemoteError('gateway/bad-request', 'A non-empty file path is required', {})
    signal.throwIfAborted()
    const hostPath = resolve(path)
    const { fs } = this.ctx
    const mapped = fs.processPathFromHostPath(hostPath)
    if (mapped === undefined || fs.processPath(await fs.resolve(mapped, { signal })) !== hostPath) {
      throw new RemoteError('gateway/bad-request', 'Path has no verified Host path', {})
    }
    signal.throwIfAborted()
    return hostPath
  }

  /**
   * Rename one Session after explicitly resuming it.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  @Remote('rename')
  rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    return this.commands.rename(request)
  }

  /**
   * Fork one cold-readable exact event prefix into a new Session. An omitted
   * boundary selects the latest completed-turn prefix; an open cut receives
   * synthetic fork closers.
   * @param request - source Session, optional exact inclusive event boundary, and migration preflight choice.
   * @returns the new Session identity.
   */
  @Remote('fork')
  async fork(request: SessionForkRequest): Promise<SessionForkValue> {
    if (request.allowMigration === false && this.ctx.sessions.get(request.sessionId) === undefined) {
      const stored = await this.ctx.get('sessionPersistence')?.stat(request.sessionId)
      if (stored?.formatStatus === 'migration-required' && this.ctx.sessions.get(request.sessionId) === undefined) {
        throw new RemoteError('session/migration-required', 'Open the source Session to complete migration before forking', {
          sessionId: request.sessionId,
        })
      }
    }
    return this.commands.fork(request)
  }

  /**
   * Admit one prompt after explicitly resuming its Session.
   * @param request - Session identity, prompt content, source metadata, and delivery mode.
   * @param signal - caller cancellation before prompt admission begins.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  @Remote('prompt')
  async prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue> {
    signal.throwIfAborted()
    if (request.content.length > 0 && !hasPromptContent(request.content)) {
      throw new RemoteError('gateway/bad-request', 'prompt content must include non-whitespace text or an attachment', {})
    }
    const clientTimeZone = request.clientTimeZone === undefined
      ? undefined
      : canonicalClientTimeZone(request.clientTimeZone)
    if (request.clientTimeZone !== undefined && clientTimeZone === undefined) {
      throw new RemoteError(
        'session/invalid-time-zone',
        'clientTimeZone must be UTC or a valid IANA Area/Location name',
        { value: request.clientTimeZone },
      )
    }
    // The caller is recorded only when it is not the owner, so owner messages keep their exact source.
    const principal = principalOf(this.ctx.invocation)
    const source: MessageSource = {
      kind: request.content.length === 0 ? 'retry' : 'user',
      rpcId: request.requestId,
      ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
      ...(principal === undefined ? {} : { principal }),
    }
    return this.commands.prompt(request, source)
  }

  /**
   * Read one image from the attachment store after gateway authorization.
   * @param request - image reference and gateway permission scope; Session existence is not checked.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  @Remote('attachment')
  attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    return this.commands.attachment(request)
  }

  /**
   * Mutate one still-pending queue occurrence, resuming a cold Agent first.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  @Remote('updateQueue')
  updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    return this.commands.updateQueue(request)
  }

  /**
   * Cancel one active Agent turn without dropping its pending inbox.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  @Remote('cancel')
  cancel(request: SessionCancelRequest): SessionCancelValue {
    return this.commands.cancel(request)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @deprecated Use `events`; this entry point remains for existing Web callers.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor; an omitted `throughSeq` selects the observed log end.
   */
  @Remote('page')
  page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.historyController.events(request, signal)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor.
   */
  @Remote
  events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.historyController.events(request, signal)
  }

  /**
   * Subscribe to Session events without reading a snapshot.
   * @param request - Session address.
   * @param signal - subscription cancellation.
   * @returns readiness and subsequent events, without a snapshot.
   */
  @Remote({ mode: 'stream' })
  observeEvent(request: SessionObserveEventRequest, signal: AbortSignal): AsyncIterable<SessionEventFrame> {
    return this.historyController.observeEvent(request, signal)
  }

  /**
   * Subscribe to Session projection changes.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns readiness followed by one projection change frame per committed event.
   */
  @Remote({ mode: 'stream' })
  observeProjections(request: SessionProjectionsRequest, signal: AbortSignal): AsyncIterable<SessionProjectionFrame> {
    return this.historyController.observeProjections(request, signal)
  }

  /**
   * Read passive Session state.
   * @param request - target Session.
   * @param signal - read cancellation.
   * @returns current passive state.
   */
  @Remote
  state(request: SessionStateRequest, signal: AbortSignal): Promise<SessionState> {
    return this.stateController.state(request, signal)
  }

  /**
   * Subscribe to complete Session state replacements.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns complete passive state replacements.
   */
  @Remote({ mode: 'stream' })
  observeState(request: SessionStateRequest, signal: AbortSignal): AsyncIterable<SessionState> {
    return this.stateController.observeState(request, signal)
  }

  /**
   * Wait for Session quiescence or pending input with bounded assistant output.
   * @param request - Session, wait bounds and output window.
   * @param signal - caller cancellation.
   * @returns stopping state and bounded assistant output.
   */
  @Remote
  wait(request: SessionWaitRequest, signal: AbortSignal): Promise<SessionWaitValue> {
    return this.stateController.wait(request, signal)
  }

  /**
   * Follow one Session log from its opening or resume cursor.
   * @param request - durable address and last committed sequence already held by the caller.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns a complete opening snapshot followed by gap-free durable event
   *   frames and optional cursorless assistant-stream frames.
   */
  @Remote({ mode: 'stream' })
  follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    return this.webController.follow(request, signal)
  }

  /**
   * Read exact projections, returning cached hints only when migration is required.
   * @param request - Session whose current values are required.
   * @param signal - cancellation for the Session read.
   * @returns a sequenced baseline, cached hints when migration is deferred, or null when absent.
   */
  @Remote('projections')
  projections(request: SessionProjectionsRequest, signal: AbortSignal): Promise<SessionProjectionsValue> {
    return this.historyController.projections(request, signal)
  }

  /**
   * Stream a complete live-control baseline followed by replacement frames.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns one complete baseline followed by live replacement frames.
   */
  @Remote({ mode: 'stream' })
  async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    for await (const frame of this.controlState.control(signal)) {
      switch (frame.type) {
        case 'baseline': {
          const projections = Object.fromEntries(Object.entries(frame.value.projections)
            .filter(([sessionId]) => this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId as SessionId })))
          yield { type: 'baseline', value: { ...frame.value, projections } }
          break
        }
        case 'projection':
          if (this.ctx.remoteAccess.allows({ kind: 'session', id: frame.sessionId })) yield frame
          break
        /* v8 ignore next -- closed control-frame union. */
        default:
          assertNever(frame)
      }
    }
  }
}

/** Authenticated route that verifies a path and mints a download link. */
export const FILE_DOWNLOAD_LINK_PATH = '/api/file/download-link'

/** Authenticated fallback download route used when no `webServer` is mounted. */
export const FILE_DOWNLOAD_ROUTE_PATH = '/api/file/download'

/** Cookie-free external download prefix mounted on `webServer`. */
export const EXTERNAL_DOWNLOAD_PREFIX = '/downloads'

/** Default lifetime for a minted download link (10 minutes). */
export const DEFAULT_DOWNLOAD_LINK_TTL_MS = 10 * 60 * 1000

/** Default maximum number of active tickets held in memory. */
export const DEFAULT_MAX_DOWNLOAD_TICKETS = 1024

/** Default maximum file byte size served through a download link (256 MiB). */
export const DEFAULT_MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024

const MAX_DOWNLOAD_REQUEST_BODY_BYTES = 16 * 1024
const DOWNLOAD_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/u
const DOWNLOAD_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
} as const

/** One time-limited capability ticket authorizing download of one resolved file or bundle path. */
export interface FileDownloadTicket {
  readonly token: string
  readonly absolutePath: string
  readonly filename: string
  readonly mediaType: string
  /** Whether the download packs companion files or a directory into a ZIP archive on demand. */
  readonly bundled: boolean
  readonly expiresAt: number
}

/** Configuration options for {@link SessionFileDownloads}. */
export interface FileDownloadConfig {
  /** Lifetime of each minted download link in milliseconds. */
  readonly ttlMs?: number
  /** Maximum active tickets kept in memory before evicting expired or oldest entries. */
  readonly maxTickets?: number
  /** Maximum file or archive size in bytes admitted for download. */
  readonly maxDownloadBytes?: number
  /** Maximum regular files included in one on-demand ZIP bundle. */
  readonly maxBundleEntries?: number
  /** Maximum subdirectory depth traversed when bundling a directory. */
  readonly maxBundleDepth?: number
  /** Clock source for deterministic expiry checks. */
  readonly now?: () => number
}

/** Minimal structural surface of the optional host webServer service. */
interface DownloadWebServer {
  register(route: {
    readonly kind: 'prefix'
    readonly path: string
    readonly auth: 'anonymous'
    readonly resource: (request: Request) => Promise<Response>
  }): () => void
}

/** Bounded in-memory store for time-limited download capability tickets. */
export class FileDownloadTicketStore {
  private readonly tickets = new Map<string, FileDownloadTicket>()

  /**
   * @param ttlMs - Ticket lifetime in milliseconds.
   * @param maxTickets - Maximum simultaneous tickets retained.
   * @param now - Clock returning current epoch milliseconds.
   */
  constructor(
    private readonly ttlMs: number = DEFAULT_DOWNLOAD_LINK_TTL_MS,
    private readonly maxTickets: number = DEFAULT_MAX_DOWNLOAD_TICKETS,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Mint and store a new capability ticket for one verified file or bundle target.
   * @param entry - Verified target path, safe download filename, MIME type, and optional bundle flag.
   * @returns The created ticket including its opaque token and expiry timestamp.
   */
  mint(entry: Pick<FileDownloadTicket, 'absolutePath' | 'filename' | 'mediaType'> & { readonly bundled?: boolean }): FileDownloadTicket {
    const current = this.now()
    for (const [token, ticket] of this.tickets) {
      if (ticket.expiresAt <= current) this.tickets.delete(token)
    }
    while (this.tickets.size >= this.maxTickets) {
      const oldest = this.tickets.keys().next().value
      if (oldest === undefined) break
      this.tickets.delete(oldest)
    }
    const token = randomBytes(24).toString('base64url')
    const ticket: FileDownloadTicket = {
      token,
      absolutePath: entry.absolutePath,
      filename: entry.filename,
      mediaType: entry.mediaType,
      bundled: entry.bundled === true,
      expiresAt: current + this.ttlMs,
    }
    this.tickets.set(token, ticket)
    return ticket
  }

  /**
   * Look up a non-expired ticket by its exact token.
   * @param token - Candidate capability token from the request URL.
   * @returns The active ticket, or undefined when missing, malformed, or expired.
   */
  get(token: string): FileDownloadTicket | undefined {
    if (!DOWNLOAD_TOKEN_PATTERN.test(token)) return undefined
    const ticket = this.tickets.get(token)
    if (ticket === undefined) return undefined
    if (ticket.expiresAt <= this.now()) {
      this.tickets.delete(token)
      return undefined
    }
    return ticket
  }

  /** Remove all stored tickets so outstanding links stop working immediately. */
  clear(): void {
    this.tickets.clear()
  }
}

function isWindowsDownloadPath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/u.test(value) || value.startsWith('\\\\')
}

function isAbsoluteDownloadPath(value: string): boolean {
  return isAbsolute(value) || isWindowsDownloadPath(value)
}

function joinDownloadWorkspacePath(cwd: string, relative: string): string {
  return isWindowsDownloadPath(cwd) ? win32.resolve(cwd, relative) : posix.resolve(cwd, relative)
}

function downloadContentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/gu, '_').replace(/["\\;]/gu, '_')
  const fallback = ascii === '' || /^[._]+$/u.test(ascii) ? 'download' : ascii
  if (/^[\x20-\x7E]+$/u.test(filename) && !/["\\;]/u.test(filename)) {
    return `attachment; filename="${filename}"`
  }
  const encoded = encodeURIComponent(filename).replace(/['()*]/gu, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

function downloadJsonError(status: number, code: string, message: string): Response {
  return Response.json({ ok: false, code, message }, { status, headers: DOWNLOAD_SECURITY_HEADERS })
}

function downloadTextError(method: string, status: number, text: string): Response {
  return new Response(method === 'HEAD' ? null : text, { status, headers: DOWNLOAD_SECURITY_HEADERS })
}

function downloadFsErrorStatus(error: FsError): number {
  const statuses: Partial<Record<FsError['code'], number>> = {
    FS_NOT_FOUND: 404,
    FS_NOT_REGULAR_FILE: 403,
    FS_PERMISSION_DENIED: 403,
    FS_SANDBOX_DENIED: 403,
    FS_TOO_LARGE: 413,
    FS_ABORTED: 499,
  }
  return statuses[error.code] ?? 500
}

function tokenFromExternalDownloadPath(pathname: string): string | undefined {
  const marker = `${EXTERNAL_DOWNLOAD_PREFIX}/`
  const index = pathname.indexOf(marker)
  if (index < 0) return undefined
  const tail = pathname.slice(index + marker.length)
  const parts = tail.split('/')
  if (parts.length < 1 || parts.length > 2) return undefined
  const token = parts[0]
  return token !== undefined && DOWNLOAD_TOKEN_PATTERN.test(token) ? token : undefined
}

async function resolveDownloadSessionCwd(ctx: Context, sessionId: string, signal: AbortSignal): Promise<string | undefined> {
  const id = sessionId as SessionId
  const live = ctx.get('sessions')?.get(id)
  if (live?.header.cwd !== undefined && live.header.cwd !== '') return live.header.cwd
  const stored = await ctx.get('sessionPersistence')?.stat(id, { signal })
  if (stored?.header.cwd !== undefined && stored.header.cwd !== '') return stored.header.cwd
  return undefined
}

async function handleMintDownloadLink(
  ctx: Context,
  request: Request,
  store: FileDownloadTicketStore,
  limits: DownloadBundleLimits,
  isExternalMounted: () => boolean,
): Promise<Response> {
  let rawText: string
  try {
    rawText = await request.text()
  } catch {
    return downloadJsonError(400, 'invalid-body', 'Unable to read request body')
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_DOWNLOAD_REQUEST_BODY_BYTES) {
    return downloadJsonError(413, 'body-too-large', 'Request body exceeds size limit')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return downloadJsonError(400, 'invalid-json', 'Request body must be valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return downloadJsonError(400, 'invalid-body', 'Request body must be a JSON object')
  }
  const body = parsed as { readonly path?: unknown; readonly sessionId?: unknown }
  const requestedPath = typeof body.path === 'string' ? body.path.trim() : ''
  if (requestedPath.length === 0 || requestedPath.includes('\0')) {
    return downloadJsonError(400, 'invalid-path', 'A valid file path is required')
  }
  const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
    ? body.sessionId.trim()
    : undefined
  if (sessionId !== undefined) {
    const remoteAccess = ctx.get('remoteAccess')
    if (remoteAccess !== undefined && !remoteAccess.allows({ kind: 'session', id: sessionId as SessionId })) {
      return downloadJsonError(403, 'forbidden', 'Session access denied')
    }
  }
  let candidatePath = requestedPath
  if (!isAbsoluteDownloadPath(candidatePath)) {
    if (sessionId === undefined) {
      return downloadJsonError(400, 'absolute-path-required', 'Absolute path or sessionId is required')
    }
    const cwd = await resolveDownloadSessionCwd(ctx, sessionId, request.signal)
    if (cwd === undefined) {
      return downloadJsonError(400, 'workspace-unavailable', 'Session has no workspace directory for relative path')
    }
    candidatePath = joinDownloadWorkspacePath(cwd, candidatePath)
  }
  try {
    const target = await ctx.fs.resolve(candidatePath, { signal: request.signal })
    const plan = await resolveDownloadPlan(ctx.fs, target, limits, request.signal)
    if (plan.kind === 'not-found') return downloadJsonError(404, 'not-found', 'File not found')
    if (plan.kind === 'not-regular-file') return downloadJsonError(403, 'not-regular-file', 'Target is not a downloadable file or directory')

    const ticket = plan.kind === 'bundle'
      ? store.mint({
        absolutePath: ctx.fs.processPath(target),
        filename: plan.filename,
        mediaType: 'application/zip',
        bundled: true,
      })
      : store.mint({
        absolutePath: ctx.fs.processPath(target),
        filename: plan.filename,
        mediaType: plan.mediaType,
        bundled: false,
      })
    const url = isExternalMounted()
      ? `${EXTERNAL_DOWNLOAD_PREFIX.slice(1)}/${ticket.token}/${encodeURIComponent(ticket.filename)}`
      : `${FILE_DOWNLOAD_ROUTE_PATH.slice(1)}?token=${encodeURIComponent(ticket.token)}`
    return Response.json(
      plan.kind === 'bundle'
        ? { ok: true, url, filename: ticket.filename, expiresAt: ticket.expiresAt, bundled: true, fileCount: plan.entries.length }
        : { ok: true, url, filename: ticket.filename, expiresAt: ticket.expiresAt, bundled: false },
      { status: 200, headers: DOWNLOAD_SECURITY_HEADERS },
    )
  } catch (error: unknown) {
    if (error instanceof BundleLimitError) {
      return downloadJsonError(413, error.code, error.message)
    }
    if (!(error instanceof FsError)) throw error
    return downloadJsonError(downloadFsErrorStatus(error), error.code.toLowerCase(), error.message)
  }
}

async function serveTicketDownload(
  request: Request,
  token: string | undefined,
  store: FileDownloadTicketStore,
  fs: FileSystem,
  limits: DownloadBundleLimits,
): Promise<Response> {
  if (token === undefined) return downloadTextError(request.method, 404, 'download link not found')
  const ticket = store.get(token)
  if (ticket === undefined) return downloadTextError(request.method, 404, 'download link expired or invalid')
  try {
    const target = await fs.resolve(ticket.absolutePath, { signal: request.signal })
    const headers: Record<string, string> = {
      ...DOWNLOAD_SECURITY_HEADERS,
      'Content-Type': ticket.mediaType,
      'Content-Disposition': downloadContentDisposition(ticket.filename),
    }

    if (ticket.bundled) {
      const plan = await resolveDownloadPlan(fs, target, limits, request.signal)
      if (plan.kind === 'not-found') return downloadTextError(request.method, 404, 'not found')
      if (plan.kind === 'not-regular-file') return downloadTextError(request.method, 403, 'not downloadable')
      const bundlePlan = plan.kind === 'bundle' ? plan : singleFileAsBundlePlan(plan, limits.maxBytes)
      if (request.method === 'HEAD') {
        headers['Content-Length'] = String(bundlePlan.archiveBytes)
        return new Response(null, { status: 200, headers })
      }
      const zipBytes = await packDownloadBundle(fs, bundlePlan, limits.maxBytes, request.signal)
      headers['Content-Length'] = String(zipBytes.byteLength)
      return new Response(zipBytes.slice(), { status: 200, headers })
    }

    const info = await fs.stat(target, request.signal)
    if (info === undefined) return downloadTextError(request.method, 404, 'not found')
    if (info.type !== 'file') return downloadTextError(request.method, 403, 'not a regular file')
    if (info.size !== undefined && info.size > limits.maxBytes) {
      return downloadTextError(request.method, 413, 'file exceeds download byte limit')
    }
    if (request.method === 'HEAD') {
      if (info.size !== undefined) headers['Content-Length'] = String(info.size)
      return new Response(null, { status: 200, headers })
    }
    const bytes = await fs.readBytes(target, request.signal, limits.maxBytes)
    headers['Content-Length'] = String(bytes.byteLength)
    return new Response(bytes.slice(), { status: 200, headers })
  } catch (error: unknown) {
    if (error instanceof BundleLimitError) {
      return downloadTextError(request.method, 413, error.code)
    }
    if (!(error instanceof FsError)) throw error
    return downloadTextError(request.method, downloadFsErrorStatus(error), error.code)
  }
}

/**
 * File-download link plugin: mounts authenticated `POST /api/file/download-link`
 * and `GET|HEAD /api/file/download` on `connection.fetch`, plus the cookie-free
 * external `GET|HEAD /downloads/<token>/<filename>` prefix when `webServer` is present.
 * Multi-file GIS companion datasets and directories are packaged into ZIP archives on demand.
 */
export const SessionFileDownloads = {
  inject: ['connection', 'fs', 'attachments'],
  apply(ctx: Context, config: FileDownloadConfig = {}): void {
    const ttlMs = config.ttlMs ?? DEFAULT_DOWNLOAD_LINK_TTL_MS
    const maxTickets = config.maxTickets ?? DEFAULT_MAX_DOWNLOAD_TICKETS
    const maxDownloadBytes = config.maxDownloadBytes
      ?? Math.max(ctx.attachments.imageLimits.maxImageBytes, DEFAULT_MAX_DOWNLOAD_BYTES)
    const bundleLimits: DownloadBundleLimits = {
      maxBytes: maxDownloadBytes,
      maxEntries: config.maxBundleEntries ?? DEFAULT_MAX_BUNDLE_ENTRIES,
      maxDepth: config.maxBundleDepth ?? DEFAULT_MAX_BUNDLE_DEPTH,
    }
    const store = new FileDownloadTicketStore(ttlMs, maxTickets, config.now)
    ctx.effect(() => () => { store.clear() }, 'session-controller: file-download tickets')

    let externalMounted = false
    const injectOptional = Reflect.get(ctx, 'inject') as (
      this: Context,
      deps: readonly string[],
      callback: (child: Context) => void,
    ) => void
    injectOptional.call(ctx, ['webServer'], (webCtx) => {
      const webServer = Reflect.get(webCtx, 'webServer') as DownloadWebServer | undefined
      if (webServer === undefined) return
      webCtx.effect(() => {
        const dispose = webServer.register({
          kind: 'prefix',
          path: EXTERNAL_DOWNLOAD_PREFIX,
          auth: 'anonymous',
          resource: request => serveTicketDownload(
            request,
            tokenFromExternalDownloadPath(new URL(request.url).pathname),
            store,
            ctx.fs,
            bundleLimits,
          ),
        })
        externalMounted = true
        return () => {
          externalMounted = false
          dispose()
        }
      }, 'session-controller: /downloads')
    })

    ctx.effect(() => ctx.connection.fetch.register({
      path: FILE_DOWNLOAD_LINK_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: request => handleMintDownloadLink(ctx, request, store, bundleLimits, () => externalMounted),
    }), 'session-controller: /api/file/download-link')

    ctx.effect(() => ctx.connection.fetch.register({
      path: FILE_DOWNLOAD_ROUTE_PATH,
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: request => serveTicketDownload(
        request,
        new URL(request.url).searchParams.get('token') ?? undefined,
        store,
        ctx.fs,
        bundleLimits,
      ),
    }), 'session-controller: /api/file/download')
  },
}

export default SessionController
