/**
 * Observation capture identity, claim/readiness/submit lifecycle, and
 * deadline configuration for one live ArcGIS map occurrence.
 */
import type MapView from '@arcgis/core/views/MapView.js'
import type SceneView from '@arcgis/core/views/SceneView.js'
import type { MapContainerState } from '../../registry.ts'
import type { MapSourceRenderDescriptor } from '../../source-render-protocol.ts'
import type { CaptureError, CaptureResult } from '../face.ts'
import type { LabelOverlay } from '../label-overlay.ts'
import {
  cancelObservation,
  captureViewOf,
  claimObservation,
  declineObservation,
  isCaptureDeadlineError,
  loadImageElement,
  observationSources,
  runCaptureTransaction,
  runCaptureWithUpdatingRetry,
  sameCaptureIdentity,
  sameCaptureIdentityOutsideUpdating,
  submitObservation,
  waitForCaptureFrame,
  type CaptureIdentity,
} from '../observation-capture.ts'
import { viewportSnapshotOf, type ViewSnapshot } from '../view-policy.ts'
import { attributionOf } from './layer-renderer.ts'
import type { OccurrenceSharedState } from './types.ts'

/** How long one SDK capture may take before the face reports `capture-timeout`. */
const CAPTURE_TIMEOUT_MS = 5_000

/** The active capture deadline; tests shorten it to exercise the hang path. */
let captureTimeoutMs = CAPTURE_TIMEOUT_MS

/**
 * Shorten or restore the capture deadline so tests exercise the real hang
 * path without waiting the production deadline out.
 * @param ms - the new deadline in milliseconds.
 */
export function setCaptureTimeoutForTest(ms: number): void {
  if (Number.isFinite(ms) && ms >= 0) captureTimeoutMs = ms
}

/**
 * Read the active visual capture timeout in milliseconds.
 * @returns active capture deadline in milliseconds.
 */
export function getCaptureTimeoutMs(): number {
  return captureTimeoutMs
}

/**
 * Return a refused capture as a plain coded object rejection rather than an Error.
 * @param error - typed capture refusal payload.
 * @returns rejected promise carrying the capture refusal.
 */
export function captureFailure(error: CaptureError): Promise<never> {
  return Promise.reject(error)
}

/**
 * Compute an FNV-1a digest of the rendered-source set including viewport dimensions.
 * @param state - active map container state.
 * @param width - viewport width in CSS pixels.
 * @param height - viewport height in CSS pixels.
 * @param sourceDescriptor - active source render descriptor, if loaded.
 * @returns unsigned hex digest string.
 */
export function sourceDigestOf(
  state: MapContainerState,
  width: number,
  height: number,
  sourceDescriptor?: MapSourceRenderDescriptor,
): string {
  const parts = [`w${width}x${height}`, JSON.stringify([state.basemap ?? 'legacy', state.imageryDisplay, sourceDescriptor])]
  for (const layer of state.layers.values()) {
    parts.push(`${layer.id}:${layer.visible ? 1 : 0}:${layer.opacity}:${layer.displayDigest ?? layer.resourceRef ?? ''}:${layer.imagery === undefined ? 'v' : 'i'}`)
  }
  let hash = 0x811c9dc5
  const text = parts.join('\n')
  for (let at = 0; at < text.length; at += 1) {
    hash ^= text.charCodeAt(at)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}

/**
 * Create the observation capture bridge managing live view capture and claim/submit transactions.
 * @param deps - shared occurrence state and readers for active label overlays and source descriptors.
 * @returns observation bridge API.
 */
export function createObservationBridge(deps: {
  readonly shared: OccurrenceSharedState
  readonly getLabelOverlay: () => LabelOverlay | undefined
  readonly getSourceDescriptor: () => MapSourceRenderDescriptor | undefined
}): {
  readonly captureIdentityOf: (state: MapContainerState) => CaptureIdentity | null
  readonly invalidateObservationAttempt: () => void
  readonly captureLiveView: () => Promise<CaptureResult>
  readonly maybeCaptureObservation: () => Promise<void>
} {
  const { shared } = deps

  function invalidateObservationAttempt(): void {
    const active = shared.observationAttempt
    if (active !== undefined && !active.controller.signal.aborted) {
      active.controller.abort(new DOMException('map observation identity changed', 'AbortError'))
    }
  }

  function captureIdentityOf(state: MapContainerState): CaptureIdentity | null {
    const active = shared.mapView ?? shared.sceneView
    if (shared.disposed || active === undefined || active.destroyed) return null
    const center = active.center
    const extent = active.extent
    const rotation = 'rotation' in active ? active.rotation : null
    const padding = active.padding ?? null
    return {
      viewId: shared.viewId ?? '',
      generation: shared.generation,
      mapRevision: state.revision,
      cameraEpoch: shared.cameraEpoch,
      gestureEpoch: shared.gestureEpoch,
      sourceDigest: sourceDigestOf(state, active.width, active.height, deps.getSourceDescriptor()),
      renderedRevision: shared.receipt.status === 'rendered' ? shared.receipt.renderedRevision : null,
      layersHealthy: shared.receipt.failedLayers.length === 0,
      cameraSignature: JSON.stringify({
        center: center == null ? null : [center.x, center.y],
        extent: extent == null ? null : [extent.xmin, extent.ymin, extent.xmax, extent.ymax],
        wkid: active.spatialReference?.wkid ?? null,
        scale: active.scale,
        zoom: active.zoom,
        rotation,
      }),
      layoutSignature: JSON.stringify({
        width: active.width,
        height: active.height,
        padding,
        epoch: shared.layoutEpoch,
      }),
      paintSignature: JSON.stringify({
        stationary: active.stationary,
        suspended: active.suspended,
        status: shared.receipt.status,
        revision: shared.receipt.renderedRevision,
        failedLayers: shared.receipt.failedLayers,
      }),
      renderUpdateEpoch: shared.renderUpdateEpoch,
      updating: active.updating,
    }
  }

  async function captureLiveView(): Promise<CaptureResult> {
    const mode = shared.mapView !== undefined ? 'map' : 'scene'
    const view = shared.mapView ?? shared.sceneView
    if (shared.disposed || view === undefined || view.destroyed) return captureFailure({ code: 'no-view' })
    const viewport: ViewSnapshot | null = viewportSnapshotOf(view, mode) ?? null
    const state = shared.getState()
    if (state === undefined) return captureFailure({ code: 'capture-failed', detail: 'no container state' })
    const frozen = captureIdentityOf(state)
    if (frozen === null) return captureFailure({ code: 'no-view' })
    const timeoutMs = getCaptureTimeoutMs()
    const controller = new AbortController()
    const expiresAtMs = Date.now() + timeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort(new DOMException('capture deadline expired', 'TimeoutError'))
        reject({ code: 'capture-timeout' } satisfies CaptureError)
      }, timeoutMs)
    })
    try {
      const product = await Promise.race([
        runCaptureTransaction(
          captureViewOf(view), mode,
          () => {
            const liveState = shared.getState()
            return liveState === undefined
              ? { ...frozen, viewId: '', sourceDigest: 'disposed' }
              : captureIdentityOf(liveState) ?? { ...frozen, viewId: '', sourceDigest: 'disposed' }
          },
          frozen, deps.getLabelOverlay()?.labels ?? [], attributionOf(state, deps.getSourceDescriptor()), loadImageElement,
          { signal: controller.signal, expiresAtMs },
        ),
        timeout,
      ])
      if ('refusal' in product) {
        if (product.refusal === 'no-view') return await captureFailure({ code: 'no-view' })
        return await captureFailure({ code: 'capture-failed', detail: product.detail ?? product.refusal })
      }
      return { dataUrl: `data:image/png;base64,${product.pngBase64}`, viewport }
    } catch (error: unknown) {
      if (isCaptureDeadlineError(error)) {
        throw { code: 'capture-timeout' } satisfies CaptureError
      }
      if (typeof error === 'object' && error !== null && 'code' in error) throw error
      return await captureFailure({ code: 'capture-failed', detail: error instanceof Error ? error.message : String(error) })
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  async function maybeCaptureObservation(): Promise<void> {
    const initial = shared.getState()
    const request = initial?.observationRequest
    if (shared.disposed || request === null || request === undefined) return
    if (initial?.interaction?.stopped != null || (shared.mapUseStoppedTurn !== null && shared.mapUseStoppedTurn === initial?.interaction?.turnStartSeq)) return
    if (shared.lastObservationSeq === request.requestSeq) return
    const existing = shared.observationAttempt
    if (existing !== undefined) {
      if (existing.requestSeq === request.requestSeq) {
        const live = shared.getState()
        if (existing.frozen !== undefined && live !== undefined) {
          const currentIdentity = captureIdentityOf(live)
          if (currentIdentity === null || !sameCaptureIdentityOutsideUpdating(currentIdentity, existing.frozen)) {
            invalidateObservationAttempt()
          }
        }
        return
      }
      invalidateObservationAttempt()
    }
    const identity = { sessionId: shared.sessionId, callId: request.callId, requestSeq: request.requestSeq }
    const controller = new AbortController()
    const attemptState: NonNullable<OccurrenceSharedState['observationAttempt']> = {
      requestSeq: request.requestSeq,
      identity,
      controller,
      expiresAtMs: request.expiresAtMs,
      terminal: false,
    }
    shared.observationAttempt = attemptState
    const timeout = setTimeout(() => {
      if (!controller.signal.aborted) controller.abort(new DOMException('map observation deadline expired', 'TimeoutError'))
    }, Math.max(0, request.expiresAtMs - Date.now()))
    const operation = { signal: controller.signal, expiresAtMs: request.expiresAtMs }
    let token: string | undefined
    const decline = async (code: 'no-view' | 'not-ready' | 'stale' | 'policy' | 'capture-failed'): Promise<void> => {
      if (token === undefined || controller.signal.aborted) return
      attemptState.terminal = await declineObservation(identity, token, code, controller.signal, attemptState.expiresAtMs)
    }
    const readRequestedState = (): MapContainerState | undefined => {
      const live = shared.getState()
      const pending = live?.observationRequest
      if (shared.disposed || shared.observationAttempt !== attemptState || controller.signal.aborted || live === undefined
        || pending == null || live.interaction?.stopped != null
        || (shared.mapUseStoppedTurn !== null && shared.mapUseStoppedTurn === live.interaction?.turnStartSeq)
        || pending.callId !== request.callId || pending.requestSeq !== request.requestSeq
        || pending.revision !== request.revision || pending.expiresAtMs !== request.expiresAtMs
        || live.revision !== request.revision) return undefined
      return live
    }
    try {
      let claim = await claimObservation({ ...identity, revision: request.revision, expiresAtMs: request.expiresAtMs }, controller.signal)
      while (claim.status === 'full') {
        for (let frame = 0; frame < 6; frame += 1) await waitForCaptureFrame(operation)
        if (readRequestedState() === undefined) return
        claim = await claimObservation({ ...identity, revision: request.revision, expiresAtMs: request.expiresAtMs }, controller.signal)
      }
      if (claim.status !== 'claimed') return
      token = claim.token
      attemptState.token = token
      let frozen: CaptureIdentity | undefined
      let captureState: MapContainerState | undefined
      let active: MapView | SceneView | undefined
      let sources: ReturnType<typeof observationSources>['sources'] = []

      while (true) {
        controller.signal.throwIfAborted()
        if (Date.now() >= request.expiresAtMs) throw new DOMException('map observation deadline expired', 'TimeoutError')
        const liveState = readRequestedState()
        if (liveState === undefined) {
          await decline('stale')
          return
        }
        if (shared.holder === undefined) {
          await decline('no-view')
          return
        }
        active = shared.mapView ?? shared.sceneView
        if (active === undefined || active.destroyed) {
          await waitForCaptureFrame(operation)
          continue
        }
        if (shared.receipt.status === 'failed' || (shared.receipt.status === 'unavailable' && shared.receipt.reason !== 'not-mounted')) {
          await decline('not-ready')
          return
        }
        frozen = captureIdentityOf(liveState) ?? undefined
        const ready = frozen !== undefined
          && shared.receipt.status === 'rendered'
          && shared.receipt.renderedRevision === request.revision
          && frozen.layersHealthy
          && active.stationary === true && !active.updating && !active.suspended
        if (!ready) {
          await waitForCaptureFrame(operation)
          continue
        }
        if (frozen === undefined) continue
        const expected = observationSources([...liveState.layers.values()].map(layer => ({
          id: layer.id,
          visible: layer.visible,
          opacity: layer.opacity,
          ...(layer.displayDigest === undefined ? {} : { displayDigest: layer.displayDigest }),
          ...(layer.imagery === undefined ? {} : { imagery: layer.imagery }),
        })), liveState.basemap, liveState.imageryDisplay, deps.getSourceDescriptor()?.labels?.source ?? null)
        sources = expected.sources
        captureState = liveState
        attemptState.frozen = frozen
        break
      }

      if (active === undefined || frozen === undefined || captureState === undefined) {
        await decline('no-view')
        return
      }
      const initialIdentity = frozen
      const capturedView = active
      const captureView = captureViewOf(capturedView)
      const mode = shared.mapView !== undefined ? 'map' : 'scene'
      const attribution = attributionOf(captureState, deps.getSourceDescriptor())
      const probe = (): CaptureIdentity => {
        const liveState = readRequestedState()
        if (liveState === undefined) return { ...initialIdentity, viewId: '', sourceDigest: 'stale-request' }
        return captureIdentityOf(liveState) ?? { ...initialIdentity, viewId: '', sourceDigest: 'disposed' }
      }
      let captureFrozen = initialIdentity
      const product = await runCaptureWithUpdatingRetry(
        initialIdentity,
        probe,
        () => readRequestedState() !== undefined,
        () => capturedView.stationary === true && !capturedView.updating && !capturedView.suspended
          && shared.receipt.status === 'rendered' && shared.receipt.renderedRevision === request.revision
          && shared.receipt.failedLayers.length === 0,
        (retryIdentity, readIdentity) => {
          captureFrozen = retryIdentity
          return runCaptureTransaction(
            captureView,
            mode,
            readIdentity,
            retryIdentity,
            deps.getLabelOverlay()?.labels ?? [],
            attribution,
            loadImageElement,
            operation,
          )
        },
        operation,
      )
      frozen = captureFrozen
      attemptState.frozen = frozen
      if ('refusal' in product) {
        await decline(product.refusal === 'no-context' ? 'capture-failed' : product.refusal)
        return
      }
      controller.signal.throwIfAborted()
      if (Date.now() >= operation.expiresAtMs) throw new DOMException('map observation deadline expired', 'TimeoutError')
      if (!sameCaptureIdentity(frozen, probe())) {
        await decline('stale')
        return
      }
      const submitted = await submitObservation({ ...identity, revision: request.revision, token }, {
        renderedRevision: request.revision,
        viewId: frozen.viewId,
        generation: frozen.generation,
        cameraEpoch: frozen.cameraEpoch,
        gestureEpoch: frozen.gestureEpoch,
        imageSize: product.imageSize,
        mapContentRect: product.mapContentRect,
        cssViewSize: product.cssViewSize,
        camera: product.camera,
        georeference: product.georeference,
        sources,
        includedOverlays: ['labels', 'attribution'],
        pngBase64: product.pngBase64,
      }, controller.signal)
      if (submitted.ok) {
        attemptState.terminal = true
      } else {
        const code = submitted.code === 'oversized'
          ? 'oversized'
          : submitted.code === 'malformed'
            ? 'invalid-image'
            : submitted.code === 'stale-revision'
              ? 'stale'
              : 'capture-failed'
        attemptState.terminal = await declineObservation(identity, token, code, controller.signal, attemptState.expiresAtMs)
      }
    } catch (error: unknown) {
      if (isCaptureDeadlineError(error)) {
        if (!controller.signal.aborted) controller.abort(error)
      } else if (!controller.signal.aborted) await decline('capture-failed')
    } finally {
      if (token !== undefined && !attemptState.terminal) {
        if (controller.signal.reason instanceof DOMException
          && controller.signal.reason.message === 'map observation identity changed') {
          attemptState.terminal = await declineObservation(identity, token, 'stale', controller.signal, attemptState.expiresAtMs)
        } else {
          attemptState.terminal = await cancelObservation(identity, token, attemptState.expiresAtMs)
        }
      }
      clearTimeout(timeout)
      if (attemptState.terminal) shared.lastObservationSeq = request.requestSeq
      if (shared.observationAttempt === attemptState) shared.observationAttempt = undefined
    }
  }

  return {
    captureIdentityOf,
    invalidateObservationAttempt,
    captureLiveView,
    maybeCaptureObservation,
  }
}
