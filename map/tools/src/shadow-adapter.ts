/**
 * `MapShadowAdapter` and `MapFeedbackProvider` bridging `@map-harness/map-tools`
 * with `@map-harness/tool-runtime` `spatial_pipeline` and `tools/post-execute`.
 * @module @map-harness/map-tools/shadow-adapter
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  decodeAgentAnnotationMeta,
  initialMapProjectionState,
  settleAgentAnnotation,
  settleMapResult,
  settleVisualChangeResult,
  settleVisualProposalResult,
  type MapContainerService,
  type MapPendingCall,
  type MapPendingToolName,
  type MapProjectionState,
} from '@map-harness/map-container'
import type { MapFeedbackContext, MapFeedbackProvider } from '@map-harness/tool-runtime'
import type { MapShadowAdapter, MapShadowContext, MapShadowStepOutcome } from '@map-harness/tool-runtime/pipeline'
import { DIRECT_SPATIAL_HANDLERS } from './packs.ts'
import { serviceOf } from './service-context.ts'
import { shadowExecutionOverrides } from './shadow-execution.ts'
import type { SpatialToolName } from './spatial-catalog.ts'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function settleShadowStep(
  toolName: string,
  shadowState: MapProjectionState,
  pendingCall: MapPendingCall,
  outerCallSeq: number,
  meta: JsonValue | null | undefined,
): MapProjectionState {
  if (toolName === 'map_edit_annotation') {
    const decoded = decodeAgentAnnotationMeta(meta)
    if (decoded === undefined) {
      throw new Error(`shadow mutation "${toolName}" did not emit valid agent-annotation metadata`)
    }
    const nextState = settleAgentAnnotation(shadowState, decoded, pendingCall.callId, outerCallSeq)
    if (nextState.revision !== shadowState.revision + 1) {
      const code = nextState.diagnostics.at(-1)?.code ?? 'invalid-meta'
      throw new Error(`shadow mutation "${toolName}" was rejected (${code})`)
    }
    return nextState
  }

  if (toolName === 'map_markup') {
    const nextState = settleVisualProposalResult(shadowState, {
      resultSeq: outerCallSeq,
      pending: pendingCall,
      isError: false,
      meta: meta ?? undefined,
      citedCallSeq: outerCallSeq,
      citedCallSeqs: [outerCallSeq],
    })
    if (nextState.revision !== shadowState.revision + 1) {
      const code = nextState.diagnostics.at(-1)?.code ?? 'invalid-meta'
      throw new Error(`shadow mutation "${toolName}" was rejected (${code})`)
    }
    return nextState
  }

  if (toolName === 'map_mark_changes') {
    const nextState = settleVisualChangeResult(shadowState, {
      resultSeq: outerCallSeq,
      pending: pendingCall,
      isError: false,
      meta: meta ?? undefined,
      citedCallSeq: outerCallSeq,
      citedCallSeqs: [outerCallSeq],
    })
    if (nextState.revision !== shadowState.revision + 1) {
      const code = nextState.diagnostics.at(-1)?.code ?? 'invalid-meta'
      throw new Error(`shadow mutation "${toolName}" was rejected (${code})`)
    }
    return nextState
  }

  if ((toolName === 'map_apply_patch' || toolName === 'map_undo') && (meta === null || meta === undefined)) {
    return shadowState
  }

  const nextState = settleMapResult(shadowState, {
    resultSeq: outerCallSeq,
    pending: pendingCall,
    isError: false,
    meta: meta ?? undefined,
    citedCallSeq: outerCallSeq,
    citedCallSeqs: [outerCallSeq],
  })
  if (nextState.revision !== shadowState.revision + 1) {
    const code = nextState.diagnostics.at(-1)?.code ?? 'invalid-meta'
    throw new Error(`shadow mutation "${toolName}" was rejected (${code})`)
  }
  return nextState
}

/**
 * Create a {@link MapShadowAdapter} that executes real spatial mutation handlers
 * against speculative {@link MapProjectionState} revisions and folds each step
 * via `map-container`'s settlement functions.
 * @param ctx - host or agent Cordis context used as fallback to resolve `map`.
 * @returns a `MapShadowAdapter` ready for `ToolRuntimeService.setMapShadowAdapter`.
 */
export function createMapShadowAdapter(ctx: Context): MapShadowAdapter {
  return {
    createShadow({ session, outerCallSeq, agent }): MapShadowContext {
      const mapService = (agent !== undefined ? serviceOf<MapContainerService>({ agent }, 'map') : undefined)
        ?? (ctx.get('map') as MapContainerService | undefined)
      const state = session !== undefined && mapService !== undefined
        ? mapService.stateOf(session)
        : initialMapProjectionState()
      return {
        state,
        revision: state.revision,
        ...(outerCallSeq !== undefined ? { outerCallSeq } : {}),
      }
    },

    async executeMutation({ step, spec, resolvedArgs, shadow, signal, exec }): Promise<MapShadowStepOutcome> {
      const shadowState = shadow.state as MapProjectionState
      const outerCallSeq = shadow.outerCallSeq ?? 0
      const stepCallId = `${exec.callId}:${step.id}` as typeof exec.callId
      const pendingCall: MapPendingCall = {
        callId: stepCallId,
        callSeq: outerCallSeq,
        name: step.tool as MapPendingToolName,
      }

      const stepExec: ToolRunContext = {
        callId: stepCallId,
        rootCallId: exec.rootCallId,
        name: step.tool,
        arguments: resolvedArgs,
        token: exec.token,
        ...(exec.parent !== undefined ? { parent: exec.parent } : {}),
        signal,
        ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
        ...(exec.toolStep !== undefined ? { toolStep: exec.toolStep } : {}),
        deferContext: context => exec.deferContext(context),
        concludeTurn: () => exec.concludeTurn(),
      }

      const handler = Object.hasOwn(DIRECT_SPATIAL_HANDLERS, step.tool)
        ? DIRECT_SPATIAL_HANDLERS[step.tool as SpatialToolName]
        : spec.definition

      shadowExecutionOverrides.set(stepExec, { state: shadowState, pendingCall })
      let rawOutput: unknown
      try {
        rawOutput = await handler.execute(resolvedArgs, stepExec)
      } finally {
        shadowExecutionOverrides.delete(stepExec)
      }

      const detached = snapshotJsonValue(rawOutput)
      if (detached === undefined) {
        throw new Error(`pipeline step "${step.id}" (${step.tool}) returned non-JSON output`)
      }
      const output = detached as JsonValue
      const meta = handler.output.presentationMeta?.(resolvedArgs, output)
        ?? (isPlainRecord(output) ? (output['meta'] as JsonValue | undefined) : undefined)

      const nextState = settleShadowStep(step.tool, shadowState, pendingCall, outerCallSeq, meta)
      return {
        output,
        ...(meta !== undefined && meta !== null ? { meta } : {}),
        nextState,
        nextRevision: nextState.revision,
      }
    },

    rollback(): void {
      // Speculative MapProjectionState lives strictly in memory; the live session projection is untouched.
    },

    commit(shadow, outcomes): JsonValue | undefined {
      if (outcomes.length === 0) return undefined
      const finalState = shadow.state as MapProjectionState
      return {
        kind: 'map-shadow-commit',
        revision: finalState.revision,
        appliedCount: outcomes.length,
        layerIds: finalState.layers.map(layer => layer.id),
      }
    },
  }
}

/**
 * Create a {@link MapFeedbackProvider} formatting compact post-action map notices
 * for single mutations and `spatial_pipeline` batches.
 * @returns a `MapFeedbackProvider` callback for `ToolRuntimeService.setMapFeedbackProvider`.
 */
export function createMapFeedbackProvider(): MapFeedbackProvider {
  return (context: MapFeedbackContext): string | undefined => {
    const { exec, result, spec } = context
    if (result.isError) return undefined
    const meta = result.meta
    if (!isPlainRecord(meta)) return undefined

    if (meta['kind'] === 'spatial-pipeline-batch') {
      const initialRev = typeof meta['initialRevision'] === 'number' ? meta['initialRevision'] : undefined
      const finalRev = typeof meta['finalRevision'] === 'number' ? meta['finalRevision'] : undefined
      if (meta['rolledBack'] === true) {
        return `Map pipeline rolled back at revision ${String(initialRev ?? 0)}.`
      }
      if (initialRev !== undefined && finalRev !== undefined && finalRev > initialRev) {
        const steps = Array.isArray(meta['steps']) ? meta['steps'] : []
        const mutationCount = steps.filter(step => isPlainRecord(step) && step['capability'] === 'map-mutation' && step['status'] === 'succeeded').length
        return `Map pipeline proposed ${mutationCount} mutation(s) (revision ${initialRev} -> ${finalRev}).`
      }
      return undefined
    }

    if (spec?.pipeline === 'map-mutation') {
      const targetRev = typeof meta['targetRevision'] === 'number' ? meta['targetRevision'] : undefined
      const change = isPlainRecord(meta['change']) ? meta['change'] : undefined
      const op = typeof change?.['op'] === 'string' ? change['op'] : undefined
      if (targetRev !== undefined && op !== undefined) {
        return `Map update proposed by ${exec.name} (${op}, target revision ${targetRev + 1}).`
      }
      if (targetRev !== undefined) {
        return `Map update proposed by ${exec.name} (target revision ${targetRev + 1}).`
      }
    }

    return undefined
  }
}
