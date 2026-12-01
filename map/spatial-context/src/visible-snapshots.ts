/** Incremental index of original spatial snapshot messages on a Session surface. */
import type { Session } from '@deepseek-ai/dsh-session'
import { SPATIAL_CONTEXT_PLUGIN_NAME } from './protocol.ts'
import { VisibleSnapshots } from './snapshot.ts'

/** One Session's cursor and index. Either can be discarded and rebuilt from committed messages. */
export class VisibleSnapshotIndex {
  private generation = -1
  private position = 0
  private snapshots = new VisibleSnapshots()

  /**
   * Consume surface additions, or rebuild after existing content changes.
   * @param session - the Session instance that owns this index.
   * @returns the current lookup index, borrowed for synchronous composition.
   */
  read(session: Session): VisibleSnapshots {
    const surface = session.surface
    const generation = surface.contentGeneration
    if (this.generation !== generation) {
      this.generation = generation
      this.position = 0
      this.snapshots = new VisibleSnapshots()
    }
    const snapshots = this.snapshots
    this.position = session.visitSurfaceUserMessages(this.position, event => {
      const { content } = event.data
      const source: { readonly kind: string; readonly plugin?: string } = event.data.source
      if ((source.kind !== 'spatial-context' && source.kind !== 'plugin') || source.plugin !== SPATIAL_CONTEXT_PLUGIN_NAME) return
      const text = content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
      snapshots.add(event.seq, text)
    })
    return snapshots
  }
}
