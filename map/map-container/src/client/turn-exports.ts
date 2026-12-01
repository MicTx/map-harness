/** Turn-local export artifacts derived from paired, recorded tool events. */
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { ArtifactRef } from '@map-harness/spatial-catalog'
import { DATA_EXPORT_TOOLS, DATA_META_KIND, decodeDataExportMeta, type DataExportFormat } from '../data-export.ts'

/** One downloadable export version displayed in a turn. */
export interface TurnExport {
  readonly ref: ArtifactRef
  readonly layerId: string | null
  readonly format: DataExportFormat
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    /** Successful exports, unique by exact artifact version within the turn. */
    mapExports: ReadonlyMap<ArtifactRef, TurnExport>
  }
}

interface ExportState {
  readonly turn: number
  readonly pending: ReadonlyMap<SessionEvent<'tool/call'>['data']['callId'], number>
  readonly artifacts: ReadonlyMap<ArtifactRef, TurnExport>
}

function isDownloadableRef(ref: string): ref is ArtifactRef {
  return ref.length <= 256 && /^art-[A-Za-z0-9-]+@v[1-9][0-9]*$/u.test(ref)
}

/** A state-only Conversation definition consumed by the completed-turn tail slot. */
export const turnExportsDefinition: ConversationNodeDefinitionInput<ExportState> = {
  kind: 'mapExports',
  match: {
    'turn/start': event => event.type === 'turn/start' ? { id: String(event.data.turn), role: 'start' } : null,
    'tool/call': event => event.type === 'tool/call' && event.data.name === DATA_EXPORT_TOOLS[0]
      ? { id: String(event.data.turn), role: 'update' } : null,
    'tool/result': event => {
      if (event.type !== 'tool/result' || event.surfaceOp !== 'append') return null
      const { meta } = event.data
      return typeof meta === 'object' && meta !== null && 'kind' in meta && meta.kind === DATA_META_KIND
        ? { id: String(event.data.turn), role: 'update' } : null
    },
  },
  start: (_context, { event }) => {
    if (event.type !== 'turn/start') throw new Error('Map export turn requires turn/start')
    return { turn: event.data.turn, pending: new Map(), artifacts: new Map() }
  },
  update: ({ state }, { event }) => {
    if (event.type === 'tool/call') {
      const pending = new Map(state.pending)
      pending.set(event.data.callId, event.data.step)
      return { ...state, pending }
    }
    if (event.type !== 'tool/result') return state
    const { message, meta, step } = event.data
    const callId = message.source.callId
    if (state.pending.get(callId) !== step) return state
    const pending = new Map(state.pending)
    pending.delete(callId)
    if (message.isError === true) return { ...state, pending }
    const decoded = decodeDataExportMeta(meta)
    if (decoded.status !== 'ok') return { ...state, pending }
    const { format } = decoded.meta
    let artifacts: Map<ArtifactRef, TurnExport> | undefined
    for (const { ref, layerId } of decoded.meta.artifacts) {
      if (!isDownloadableRef(ref) || (artifacts ?? state.artifacts).has(ref)) continue
      artifacts ??= new Map(state.artifacts)
      artifacts.set(ref, { ref, layerId, format })
    }
    return { ...state, pending, artifacts: artifacts ?? state.artifacts }
  },
  buildLocationData: ({ state }, scope, previous) => {
    if (scope !== 'turn' || state === undefined || state.artifacts.size === 0) return null
    if (previous?.kind === 'turn' && previous.key === 'mapExports' && previous.value === state.artifacts) return previous
    return { kind: 'turn', turn: state.turn, key: 'mapExports', value: state.artifacts }
  },
}
