/** File-action contribution shared by delivery cards and change review. */
import type { PresentedOpenOutcome } from './present-open.ts'
import type { PresentedAction } from '../presented.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Act on one delivered file: native opening through its authorized Session event coordinates, or reads of its Session path. */
    'deliverables.file.actions': {
      kind: 'list'
      scope: 'session'
      owner: {
        /** Authenticated document-relative action route carrying Session event coordinates. */
        readonly actionUrl: string
        /** Path recorded by the owning Session event, resolved by that Session's filesystem. */
        readonly path: string
        /** Whether the Host offers native opening; contributions that only read the file ignore it. */
        readonly available: boolean
        readonly pending: boolean
        /** Execute the selected native action, publish status on the owning file surface, and report what settled. */
        readonly onAction: (action: PresentedAction, application?: string) => Promise<PresentedOpenOutcome>
      }
    }
    /** The same file actions owned by a changed-file review tab. */
    'deliverables.review.file.actions': {
      kind: 'list'
      scope: 'session'
      owner: SlotMap['deliverables.file.actions']['owner']
    }
  }
}
