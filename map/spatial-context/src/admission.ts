/** Host-owned snapshot admission over the current frame, map, and governance facts. */
import type { Context } from '@deepseek-ai/cordis'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@map-harness/map-container'
import type { BudgetConfig } from './budget.ts'
import { provisionalFrameOf, type SpatialContextState } from './protocol.ts'
import { composeBudgetNotice, composeSnapshot, type RefAvailability, type SnapshotInputs } from './snapshot.ts'
import { VisibleSnapshotIndex } from './visible-snapshots.ts'

const MAP_BASEMAP_TITLE = 'Esri World Imagery 影像'

interface ViewportRegistry {
  viewportOf(sessionId: Session['id']): SnapshotInputs['userViewport']
}

interface CatalogRouter {
  forSession(sessionId: Session['id']): { refStateOf(ref: string): Promise<RefAvailability> }
}

/**
 * Build a host admission policy with a discardable index for each Session object.
 * @param ctx - host context providing optional map, viewport and catalog facts.
 * @param frameOf - the host's authoritative frame reader.
 * @returns a policy that returns admitted text without committing it. Catalog
 * lookups are awaited only when a mounted catalog has candidate refs to check.
 */
export function createSnapshotAdmission(
  ctx: Context,
  frameOf: (session: Session) => SpatialContextState | undefined,
): (
  session: Session,
  claimed: readonly UserMessage[],
  budget: BudgetConfig,
  mapSession?: Session,
) => string | undefined | Promise<string | undefined> {
  const indexes = new WeakMap<Session, VisibleSnapshotIndex>()
  return function admitSnapshot(
    session: Session,
    claimed: readonly UserMessage[],
    budget: BudgetConfig,
    mapSession: Session = session,
  ): string | undefined | Promise<string | undefined> {
    const state = frameOf(session)
    if (state === undefined) return undefined
    const usedBytes = state.budget.contextBytes
    const nowMs = Date.now()
    const frame = provisionalFrameOf(state, claimed, nowMs)
    const mapState = ctx.get('map', false)?.stateOf(mapSession)
    const viewport: ViewportRegistry | undefined = ctx.get('mapViewport')
    const userViewport = viewport?.viewportOf(mapSession.id)
    const basemapTitle = mapState?.basemap?.basemap.title ?? MAP_BASEMAP_TITLE
    const labelsTitle = mapState?.basemap?.labels?.title
    const inputs: SnapshotInputs = {
      frame,
      mapRevision: mapState?.revision,
      mapLayerCount: mapState?.layers.length,
      mapLayers: mapState?.layers ?? [],
      mapView: mapState?.view,
      ...(userViewport === undefined ? {} : { userViewport }),
      ...(mapState === undefined ? {} : {
        mapEnvironment: { mode: mapState.mode, basemap: labelsTitle === undefined ? basemapTitle : `${basemapTitle} + ${labelsTitle}` },
        mapProposals: mapState.visualProposals.map(proposal => ({ id: proposal.proposalId, name: proposal.category, status: proposal.status })),
        mapChanges: mapState.visualChanges.map(change => ({ id: change.changeId, name: change.category, status: change.status })),
      }),
      mapAoi: mapState?.aoi,
      budget,
      nowMs,
    }

    function compose(input: SnapshotInputs): string | undefined {
      let index = indexes.get(session)
      if (index === undefined) {
        index = new VisibleSnapshotIndex()
        indexes.set(session, index)
      }
      const visible = index.read(session)
      const snapshot = composeSnapshot(input, visible)
      if (snapshot === undefined || visible.hasDigest(snapshot.digest)) return undefined
      const notice = composeBudgetNotice(frame.goal?.goalRevision ?? 0, budget.maxContextBytes)
      if (usedBytes + snapshot.bytes + notice.bytes <= budget.maxContextBytes) return snapshot.text
      if (usedBytes + notice.bytes <= budget.maxContextBytes && !visible.hasDigest(notice.digest)) return notice.text
      return undefined
    }

    const catalog: CatalogRouter | undefined = ctx.get('spatialCatalog')
    if (catalog === undefined || frame.resources.length === 0) return compose(inputs)
    const view = catalog.forSession(session.id)
    const refs = new Set(frame.resources.map(resource => resource.ref))
    return Promise.all([...refs].map(async ref => [ref, await view.refStateOf(ref)] as const)).then(entries => {
      const availability = new Map(entries)
      return compose({ ...inputs, refAvailability: ref => availability.get(ref) ?? 'unknown' })
    })
  }
}
