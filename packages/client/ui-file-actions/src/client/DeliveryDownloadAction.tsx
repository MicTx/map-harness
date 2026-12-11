/** Visible original-file download beside a delivery card's native opening control. */
import { useRef, useState } from 'react'
import { IconDownloadOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-deliverables/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { SessionFiles } from './session-files.ts'
import css from './DeliveryDownloadAction.module.css'

/** Session-file download supplied by the plugin; it reports its own outcome and never rejects. */
export interface DeliveryDownloadInjected {
  readonly download: SessionFiles['downloadSessionFile']
}

/**
 * Download the delivered original through its Session, independent of native opening support.
 * @param props - viewed Session, recorded path, the shared download operation, and localized copy.
 * @returns an icon button that stays disabled while its download is in flight.
 */
export function DeliveryDownloadAction(
  props: Pick<PropsRuntime<'deliverables.file.actions'>, 'path' | 'sessionId'>
  & PropsLocale<'fileActions'> & InjectFace<DeliveryDownloadInjected>,
) {
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const label = props.t('card.download', { name: pathPartsOf(props.path).name })
  return (
    <Tooltip portal label={label} side="bottom" delayMs={500}>
      <button type="button" className={css.download} aria-label={label} disabled={pending} aria-busy={pending || undefined}
        data-delivery-download onClick={() => {
          if (inFlight.current) return
          inFlight.current = true
          setPending(true)
          void props.download(props.sessionId, props.path).finally(() => { inFlight.current = false; setPending(false) })
        }}>
        <IconDownloadOutlineRegular size={13} />
      </button>
    </Tooltip>
  )
}
