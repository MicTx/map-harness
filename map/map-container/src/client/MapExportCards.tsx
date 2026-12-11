/** Download actions for the exported artifact versions of one completed turn. */
import { useState, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { downloadMapArtifact, type ArtifactDownloadOutcome } from './artifact-download.ts'
import type { TurnExport } from './turn-exports.ts'

type TailProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'mapContainer'>

function ExportCard({ artifact, sessionId, t, useProjection }: Pick<TailProps, 'sessionId' | 't' | 'useProjection'> & { readonly artifact: TurnExport }) {
  const name = useProjection('mapContainer', wire => wire?.layers.find(layer => layer.id === artifact.layerId)?.name) || artifact.ref
  const [state, setState] = useState<'pending' | ArtifactDownloadOutcome | null>(null)
  const pending = state === 'pending'
  const failure = state !== null && state !== 'pending' && !state.ok ? state.code : null
  const download = (): void => {
    if (pending) return
    setState('pending')
    void downloadMapArtifact(sessionId, artifact.ref).then(setState)
  }
  return (
    <div data-map-export-card={artifact.ref}>
      <div data-map-export-label="">
        <span dir="auto">{name}</span>
        <small>{t(`panel.export.format.${artifact.format}`)}</small>
      </div>
      <Button variant="outline" size="sm" type="button" aria-disabled={pending} aria-busy={pending}
        aria-label={t('exportCard.download', { name })} onClick={download}>{t('panel.download.button')}</Button>
      {failure !== null && <span role="alert" data-map-export-error="">{t(`download.error.${failure}`)}</span>}
    </div>
  )
}

/**
 * Render a completed turn's recorded map artifacts after the assistant reply.
 * @param props - turn data, session projection reader, and localized copy.
 * @returns download cards, or null when the turn published no exports.
 */
export function MapExportCards({ turn, sessionId, useProjection, t }: TailProps): ReactNode {
  const artifacts = turn.data.get('mapExports')
  if (artifacts === undefined) return null
  return <div data-map-export-cards="">
    {[...artifacts.values()].map(artifact => <ExportCard key={`${sessionId}:${artifact.ref}`} artifact={artifact}
      sessionId={sessionId} useProjection={useProjection} t={t} />)}
  </div>
}
