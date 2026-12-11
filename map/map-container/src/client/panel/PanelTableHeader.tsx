/**
 * Shared visually-hidden table header row used by panel list tables.
 * @module @map-harness/map-container/client/panel/PanelTableHeader
 */
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'

/**
 * Render the visually-hidden column headers (`name`, `actions`) for panel ARIA tables.
 * @param props - `mapContainer` translation helper.
 * @returns ARIA rowgroup element.
 */
export function PanelTableHeader({ t }: { readonly t: TranslateNS<'mapContainer'> }): ReactNode {
  return (
    <div role="rowgroup" data-map-panel-visually-hidden="">
      <div role="row">
        <span role="columnheader">{t('panel.table.name')}</span>
        <span role="columnheader">{t('panel.table.actions')}</span>
      </div>
    </div>
  )
}
