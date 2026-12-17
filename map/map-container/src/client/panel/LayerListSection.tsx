/**
 * Data layer rows, bulk actions, style/opacity dialogs, legend swatches, and
 * paged attribute tables extracted from {@link ../LayerPanel.tsx}.
 *
 * @module @map-harness/map-container/client/panel/LayerListSection
 */
import { useEffect, useMemo, useState, type DragEvent, type MutableRefObject, type ReactNode } from 'react'
import { PanelTableHeader } from './PanelTableHeader.tsx'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SYMBOL_PRESETS } from '@map-harness/map-layers'
import { featureIdOf, MAX_ATTRIBUTE_ROWS } from '@map-harness/spatial-viz/browser'
import { Button, Input, Menu, MenuItemButton, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DATA_EXPORT_FORMATS, MAX_DATA_EXPORT_FEATURE_IDS, MAX_DATA_EXPORT_FEATURE_ID_LENGTH } from '../../data-export.ts'
import type { GeoJsonFeatureCollection } from '../../registry.ts'
import type { MapOccurrence } from '../face.ts'
import { singleSymbolOf } from '../layer-colors.ts'
import type { PanelExportFormat } from '../panel-request.ts'
import {
  PANEL_ATTRIBUTE_PAGE_SIZE,
  PANEL_MAX_ATTRIBUTE_COLUMNS,
  panelAttributesOf,
  panelSymbolColorOf,
  panelSymbolWithColor,
  type PanelLayerFace,
  type PanelLegendRow,
  type PanelRowFace,
} from '../panel-view.ts'
import type { PanelChange } from '../change-submit.ts'
import type { MapContainerWire } from '../state.ts'
import {
  CandidateRow,
  PendingRow,
  rowId,
  type CandidateRowFace,
} from './ProposalAndChangeSection.tsx'

const OPACITY_STEP = 0.05

/**
 * Render the stacked-squares layers glyph.
 * @returns inline SVG glyph.
 */
export function LayersIcon(): ReactNode {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <path d="M8 2 1.5 5.5 8 9l6.5-3.5L8 2Z" />
      <path d="m1.5 8.5 6.5 3.5 6.5-3.5" />
      <path d="m1.5 11 6.5 3.5 6.5-3.5" opacity="0.5" />
    </svg>
  )
}

/**
 * Render the visibility eye toggle button.
 * @param props - visibility state, disabled flag, label, and click callback.
 * @returns button element.
 */
export function EyeButton({ visible, disabled, label, onClick }: {
  readonly visible: boolean
  readonly disabled: boolean
  readonly label: string
  readonly onClick: () => void
}): ReactNode {
  return (
    <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" data-map-panel-eye="" aria-pressed={visible} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
        <circle cx="8" cy="8" r="2" />
        {!visible && <path d="M2.5 13.5 13.5 2.5" />}
      </svg>
    </Button>
  )
}

/**
 * Render the legend swatch list inside a layer operation dialog.
 * @param props - derived legend rows and locale helper.
 * @returns legend section element.
 */
export function LayerLegend({ rows, t }: { readonly rows: readonly PanelLegendRow[]; readonly t: TranslateNS<'mapContainer'> }): ReactNode {
  const labelOf = (row: PanelLegendRow): string => {
    switch (row.kind) {
      case 'symbol': return t(row.geometry === 'Point' ? 'panel.badge.point' : row.geometry === 'LineString' ? 'panel.badge.line' : 'panel.badge.polygon')
      case 'class': return `${t(row.geometry === 'Point' ? 'panel.badge.point' : row.geometry === 'LineString' ? 'panel.badge.line' : 'panel.badge.polygon')} · ${t('workbench.legend.class', { n: String(row.index + 1) })}: [${row.from}, ${row.to}${row.inclusive ? ']' : ')'}`
      case 'missing': return `${t(row.geometry === 'Point' ? 'panel.badge.point' : row.geometry === 'LineString' ? 'panel.badge.line' : 'panel.badge.polygon')} · ${t('workbench.legend.missing')}`
      case 'underflow': return `${t(row.geometry === 'Point' ? 'panel.badge.point' : row.geometry === 'LineString' ? 'panel.badge.line' : 'panel.badge.polygon')} · ${t('panel.legend.underflow')}`
      case 'overflow': return `${t(row.geometry === 'Point' ? 'panel.badge.point' : row.geometry === 'LineString' ? 'panel.badge.line' : 'panel.badge.polygon')} · ${t('panel.legend.overflow')}`
      case 'feature': return t('panel.legend.feature', { id: row.id })
      case 'heatmap': return t('panel.legend.stop', { n: String(row.index + 1) })
    }
  }
  return <section data-map-panel-legend="" aria-label={t('panel.legend')}>
    <span>{t('panel.legend')}</span>
    <ul>{rows.map(row => {
      const rowKey = `${row.kind}-${row.color}-${'index' in row ? String(row.index) : 'id' in row ? row.id : row.geometry}`
      return <li key={rowKey}><span data-map-panel-legend-color="" style={{ background: row.color }} aria-hidden="true" /><span>{labelOf(row)}: {row.color}</span></li>
    })}</ul>
  </section>
}

/** Download only the selected visible-version data; never queue a model action. */
function downloadSelection(collection: GeoJsonFeatureCollection, selection: ReadonlySet<string>): void {
  const seen = new Set<string>()
  const features = collection.features.filter((feature, index) => {
    const id = featureIdOf(feature, index)
    if (!selection.has(id)) return false
    seen.add(id)
    return true
  })
  if (seen.size !== selection.size || features.length !== selection.size) throw new Error('Selection is no longer an exact match')
  const blob = new Blob([JSON.stringify({ type: 'FeatureCollection', features })], { type: 'application/geo+json' })
  const href = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = 'selected-features.geojson'
  try {
    document.body.append(anchor)
    anchor.click()
  } finally {
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(href), 0)
  }
}

/**
 * Render the paged attribute table for one data layer.
 * @param props - layer face, wire state, paging, and feature zoom callback.
 * @returns table view element.
 */
export function AttributeTable({ layer, wire, t, page, onPage, onFeature }: {
  readonly layer: PanelLayerFace
  readonly wire: MapContainerWire
  readonly t: TranslateNS<'mapContainer'>
  readonly page: number
  readonly onPage: (page: number) => void
  readonly onFeature: (featureId: string) => void
}): ReactNode {
  const wireLayer = wire.layers.find(item => item.id === layer.id)
  const attributes = useMemo(() => (wireLayer === undefined ? null : panelAttributesOf(wireLayer)), [wireLayer])
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set())
  const [exportFailed, setExportFailed] = useState(false)
  const data = wireLayer?.data as GeoJsonFeatureCollection | null | undefined
  const collection = layer.ref === null ? null : data
  const canSelect = collection != null && Array.isArray(collection.features)
  const exportSelected = (): void => {
    if (!canSelect) return
    try {
      downloadSelection(collection, selection)
      setExportFailed(false)
    } catch (_error: unknown) {
      setExportFailed(true)
    }
  }
  if (attributes === null || attributes.empty) return <p data-map-panel-attributes="">{t('panel.attributeEmpty')}</p>
  const pages = Math.max(Math.ceil(attributes.rows.length / PANEL_ATTRIBUTE_PAGE_SIZE), 1)
  const currentPage = Math.min(page, pages - 1)
  const rows = attributes.rows.slice(currentPage * PANEL_ATTRIBUTE_PAGE_SIZE, (currentPage + 1) * PANEL_ATTRIBUTE_PAGE_SIZE)
  return (
    <div data-map-panel-attributes="">
      {canSelect && (
        <div>
          <Button variant="outline" size="sm" type="button" data-map-panel-export-features=""
            disabled={selection.size === 0} onClick={exportSelected}>{t('panel.export.features')}</Button>
          <span role="status">{t('panel.attributeSelectionCount', { count: String(selection.size), max: String(MAX_DATA_EXPORT_FEATURE_IDS) })}</span>
          {exportFailed && <p role="alert">{t('panel.export.featuresFailed')}</p>}
        </div>
      )}
      <div data-map-panel-table="">
        <table>
          <thead>
            <tr>
              {canSelect && <th scope="col">{t('panel.attributeSelectColumn')}</th>}
              <th scope="col">{t('panel.attributeFeature')}</th>
              {attributes.columns.map(column => <th key={column} scope="col">{column}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, offset) => (
              <tr key={`${row.id}-${currentPage * PANEL_ATTRIBUTE_PAGE_SIZE + offset}`} onClick={() => onFeature(row.id)}>
                {canSelect && <td>
                  <input type="checkbox" aria-label={t('panel.attributeSelect', { id: row.id })}
                    checked={selection.has(row.id)}
                    disabled={row.id.trim().length === 0 || row.id.length > MAX_DATA_EXPORT_FEATURE_ID_LENGTH
                      || (!selection.has(row.id) && selection.size >= MAX_DATA_EXPORT_FEATURE_IDS)}
                    onClick={event => event.stopPropagation()}
                    onChange={event => {
                      const checked = event.currentTarget.checked
                      setSelection(previous => {
                        const next = new Set(previous)
                        if (!checked) next.delete(row.id)
                        else if (next.size < MAX_DATA_EXPORT_FEATURE_IDS) next.add(row.id)
                        return next
                      })
                    }} />
                </td>}
                <td>
                  <Button variant="outline" size="sm" type="button" aria-label={t('panel.attributeLocate', { id: row.id })} onClick={event => { event.stopPropagation(); onFeature(row.id) }}>{row.id}</Button>
                </td>
                {row.cells.map((cell, at) => <td key={attributes.columns[at] ?? String(at)}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div data-map-panel-pager="">
        <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-label={t('panel.attributePrevPage')} disabled={currentPage === 0} onClick={() => onPage(Math.max(currentPage - 1, 0))}>‹</Button>
        <span>{t('panel.attributePage', { page: String(currentPage + 1), pages: String(pages) })}</span>
        <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-label={t('panel.attributeNextPage')} disabled={currentPage >= pages - 1} onClick={() => onPage(Math.min(currentPage + 1, pages - 1))}>›</Button>
      </div>
      {attributes.columnOverflow > 0 && <p role="note">{t('panel.columnOverflow', { max: String(PANEL_MAX_ATTRIBUTE_COLUMNS), count: String(attributes.columnOverflow) })}</p>}
      {attributes.rowOverflow > 0 && <p role="note">{t('panel.rowOverflow', { max: String(MAX_ATTRIBUTE_ROWS), count: String(attributes.rowOverflow) })}</p>}
    </div>
  )
}

/**
 * Render the operation modal for one data layer: opacity, style presets, hex color, reorder, export, and removal.
 * @param props - layer face and editing/export callbacks.
 * @returns modal element.
 */
export function LayerDialog({ layer, t, canWrite, canExport, operationPending, onClose, opacity, onOpacityDraft, onOpacityCommit, onPreset, onColor, onMove, onTable, tableOpen, onExport, onDownload, onRemove }: {
  readonly layer: PanelLayerFace
  readonly t: TranslateNS<'mapContainer'>
  readonly canWrite: boolean
  readonly canExport: boolean
  readonly operationPending: boolean
  readonly onClose: () => void
  readonly opacity: number
  readonly onOpacityDraft: (value: number) => void
  readonly onOpacityCommit: (value: number) => void
  readonly onPreset: (preset: { readonly id: string; readonly label: string }) => void
  readonly onColor: (symbol: import('@map-harness/map-layers').SymbolStyle) => void
  readonly onMove: (step: -1 | 1) => void
  readonly onTable: () => void
  readonly tableOpen: boolean
  readonly onExport: (format: PanelExportFormat) => void
  readonly onDownload: (ref: string) => void
  readonly onRemove: () => void
}): ReactNode {
  const [confirmRemove, setConfirmRemove] = useState(false)
  const resolvedSymbol = singleSymbolOf(layer)
  const editable = layer.style === undefined && resolvedSymbol !== undefined
  const initial = resolvedSymbol === undefined ? '#4264fb' : panelSymbolColorOf(layer, resolvedSymbol) ?? '#4264fb'
  const [draft, setDraft] = useState(initial)
  const [colorError, setColorError] = useState<string | null>(null)
  useEffect(() => {
    setDraft(initial)
    setColorError(null)
  }, [initial])
  const applyColor = (): void => {
    const color = draft.trim().toLowerCase()
    if (!/^#[0-9a-f]{6}$/u.test(color)) {
      setColorError(t('panel.color.invalid'))
      return
    }
    setColorError(null)
    const symbol = resolvedSymbol
    if (symbol === undefined) {
      setColorError(t('panel.colorPresetOnly'))
      return
    }
    onColor(panelSymbolWithColor(symbol, color))
  }
  return (
    <Modal open title={layer.name} closeLabel={t('panel.close')} onClose={onClose} className="map-layer-dialog" contentClassName="map-layer-dialog-content">
      <div data-map-panel-menu="" role="group" aria-label={t('panel.more', { name: layer.name })}>
        <div data-map-layer-dialog-summary="">
          <Tag>{t(`panel.badge.${layer.badge}` as const)}</Tag>
          <span>{t('panel.featureCount', { count: String(layer.featureCount) })}</span>
        </div>
        {layer.chip !== null && layer.chip.rows.length > 0 && <LayerLegend rows={layer.chip.rows} t={t} />}
        <label data-map-panel-field="">
          <span>{t('panel.opacity')}</span>
          <input
            type="range"
            min={0}
            max={1}
            step={OPACITY_STEP}
            value={opacity}
            disabled={!canWrite}
            aria-label={t('panel.opacityOf', { name: layer.name })}
            onChange={event => onOpacityDraft(Number(event.target.value))}
            onPointerUp={() => onOpacityCommit(opacity)}
            onKeyUp={() => onOpacityCommit(opacity)}
          />
          <output>{Math.round(opacity * 100)}%</output>
        </label>
        {layer.badge !== 'imagery' && (
          <div data-map-panel-field="">
            <span>{t('panel.style')}</span>
            <div data-map-panel-presets="">
              {SYMBOL_PRESETS.map(preset => {
                const color = preset.symbol.presentation === 'heatmap' ? undefined : (preset.symbol.point?.color ?? preset.symbol.line?.color ?? preset.symbol.fill?.color)
                return (
                  <Button variant="ghost" size="sm" key={preset.id} type="button" data-map-panel-preset="" disabled={!canWrite} title={preset.label} aria-label={preset.label} onClick={() => onPreset(preset)}>
                    <span style={{ background: color ?? 'transparent' }} />
                  </Button>
                )
              })}
            </div>
          </div>
        )}
        {editable && (
          <div data-map-panel-field="" data-map-panel-color-field="">
            <span>{t('panel.color')}</span>
            <div data-map-panel-color-row="">
              <input type="color" value={draft} disabled={!canWrite} aria-label={t('panel.colorPicker', { name: layer.name })} onChange={event => { setDraft(event.currentTarget.value); setColorError(null) }} />
              <Input value={draft} maxLength={7} disabled={!canWrite} aria-label={t('panel.colorHex', { name: layer.name })} onInput={event => { setDraft(event.currentTarget.value); setColorError(null) }} />
              <Button size="sm" disabled={!canWrite} onClick={applyColor}>{t('panel.colorApply')}</Button>
            </div>
            {colorError !== null && <small role="alert" data-map-panel-color-error="">{colorError}</small>}
          </div>
        )}
        {!editable && <small data-map-panel-color-disabled="">{t('panel.colorPresetOnly')}</small>}
        <div data-map-panel-menu-items="">
          <Button variant="outline" size="sm" type="button" disabled={!canWrite} onClick={() => onMove(-1)}>{t('panel.moveUp')}</Button>
          <Button variant="outline" size="sm" type="button" disabled={!canWrite} onClick={() => onMove(1)}>{t('panel.moveDown')}</Button>
          <Button variant="outline" size="sm" type="button" aria-expanded={tableOpen} onClick={onTable}>{t('panel.attributes')}</Button>
          {layer.ref !== null && <Button variant="outline" size="sm" type="button" aria-label={t('panel.download', { ref: layer.ref })} onClick={() => onDownload(layer.ref ?? '')}>{t('panel.download.button')}</Button>}
        </div>
        {canExport && (
          <div data-map-panel-field="">
            <span>{t('panel.export.button')}</span>
            <div data-map-panel-chips="">
              {DATA_EXPORT_FORMATS.map(format => (
                <Button variant="outline" size="sm" key={format} type="button" disabled={operationPending} onClick={() => onExport(format)}>{t(`panel.export.format.${format}` as const)}</Button>
              ))}
            </div>
          </div>
        )}
        <div data-map-panel-menu-items="">
          {confirmRemove
            ? (
              <>
                <Button variant="outline" size="sm" type="button" data-danger="" disabled={!canWrite} aria-label={t('panel.removeConfirm', { name: layer.name })} onClick={onRemove}>{t('panel.removeConfirm.button')}</Button>
                <Button variant="outline" size="sm" type="button" onClick={() => setConfirmRemove(false)}>{t('panel.removeCancel')}</Button>
              </>
            )
            : <Button variant="outline" size="sm" type="button" data-danger="" disabled={!canWrite} onClick={() => setConfirmRemove(true)}>{t('panel.remove.button')}</Button>}
        </div>
      </div>
    </Modal>
  )
}

/**
 * Render one layer row with drag handle, swatch, visibility toggle, and attribute/dialog triggers.
 * @param props - row state and layer mutation callbacks.
 * @returns table row element.
 */
export function LayerRow({ layer, wire, t, canWrite, canExport, operationPending, menuOpen, onMenu, tableOpen, onTable, attributePage, onAttributePage, dragging, dropTarget, onDragStart, onDragEnd, onDragOver, onDrop, onToggle, onZoom, onFeature, onMove, opacity, onOpacityDraft, onOpacityCommit, onPreset, onColor, onExport, onDownload, onRemove }: {
  readonly layer: PanelLayerFace
  readonly wire: MapContainerWire
  readonly t: TranslateNS<'mapContainer'>
  readonly canWrite: boolean
  readonly canExport: boolean
  readonly operationPending: boolean
  readonly menuOpen: boolean
  readonly onMenu: () => void
  readonly tableOpen: boolean
  readonly onTable: () => void
  readonly attributePage: number
  readonly onAttributePage: (page: number) => void
  readonly dragging: boolean
  readonly dropTarget: boolean
  readonly onDragStart: () => void
  readonly onDragEnd: () => void
  readonly onDragOver: () => void
  readonly onDrop: (event: DragEvent) => void
  readonly onToggle: () => void
  readonly onZoom: () => void
  readonly onFeature: (featureId: string) => void
  readonly onMove: (step: -1 | 1) => void
  readonly opacity: number
  readonly onOpacityDraft: (value: number) => void
  readonly onOpacityCommit: (value: number) => void
  readonly onPreset: (preset: { readonly id: string; readonly label: string }) => void
  readonly onColor: (symbol: import('@map-harness/map-layers').SymbolStyle) => void
  readonly onExport: (format: PanelExportFormat) => void
  readonly onDownload: (ref: string) => void
  readonly onRemove: () => void
}): ReactNode {
  return (
    <div
      data-map-panel-layer=""
      role="row"
      data-hidden={layer.visible ? undefined : ''}
      data-dragging={dragging ? '' : undefined}
      data-drop-target={dropTarget ? '' : undefined}
      onDragOver={event => { event.preventDefault(); event.stopPropagation(); onDragOver() }}
      onDrop={event => { event.stopPropagation(); onDrop(event) }}
    >
      <div data-map-panel-row="" data-mapbox-panel-row="" data-state={layer.visible ? 'visible' : 'hidden'}>
        <span role="cell" data-map-panel-main-cell="">
        <span
          data-map-panel-handle=""
          draggable={canWrite}
          role="img"
          aria-label={t('panel.drag', { name: layer.name })}
          title={t('panel.drag', { name: layer.name })}
          onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', layer.id); onDragStart() }}
          onDragEnd={onDragEnd}
        >
          ⋮⋮
        </span>
        <Button variant="ghost" size="sm" type="button" data-map-panel-swatch="" data-kind={layer.badge} data-editable="" title={t('panel.colorOf', { name: layer.name })} aria-label={t('panel.colorOf', { name: layer.name })} onClick={event => { event.currentTarget.focus(); onMenu() }}>
          {layer.chip === null ? <span data-map-panel-type="" role="img" aria-label={t('panel.badge.imagery')}>{t('panel.badge.imagery')}</span>
            : layer.chip.colors.length === 0
              ? <span data-map-panel-type="" role="img" aria-label={t(`panel.badge.${layer.badge}` as const)}>{t(`panel.badge.${layer.badge}` as const)}</span>
              : <span data-map-panel-badge="" aria-hidden="true">{layer.chip.colors.map((color, index) => <span key={`${color}:${String(index)}`} style={{ background: color }} />)}</span>}
        </Button>
        <span data-map-panel-identity="">
          <span data-map-panel-name-row="">
            <span data-map-panel-name="" title={layer.name}>{layer.name}</span>
            <small data-map-panel-state="" data-state={layer.visible ? 'visible' : 'hidden'}>
              {t(layer.visible ? 'panel.state.visible' : 'panel.state.hidden')}
            </small>
          </span>
          {layer.chip !== null && (layer.style !== undefined || layer.symbol?.presentation === 'heatmap') && (
            <span data-map-panel-chip="" aria-label={t('panel.legend')}>
              {layer.symbol?.presentation === 'heatmap'
                ? <span data-map-panel-ramp="" aria-hidden="true">{layer.chip.colors.map((color, index) => <span key={`${color}:${String(index)}`} style={{ background: color }} />)}</span>
                : layer.chip.rows.filter(row => row.kind === 'class').map(row => <span key={`${String(row.index)}:${row.color}`} role="img" aria-label={t('workbench.legend.class', { n: String(row.index + 1) })} style={{ background: row.color }} />)}
            </span>
          )}
        </span>
        </span>
        <span role="cell" data-map-panel-action-cell="">
        <EyeButton visible={layer.visible} disabled={!canWrite} label={t(layer.visible ? 'panel.hide' : 'panel.show', { name: layer.name })} onClick={onToggle} />
        <span data-map-panel-actions="">
          <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-label={t('panel.zoomTo')} title={t('panel.zoomTo')} onClick={onZoom}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><circle cx="8" cy="8" r="5" /><path d="M8 1v3M8 12v3M1 8h3M12 8h3" /></svg>
          </Button>
          <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-haspopup="dialog" aria-expanded={menuOpen} aria-label={t('panel.more', { name: layer.name })} title={t('panel.more', { name: layer.name })} onClick={event => { event.currentTarget.focus(); onMenu() }}>⋯</Button>
        </span>
        </span>
      </div>

      {menuOpen && <div role="cell"><LayerDialog layer={layer} t={t} canWrite={canWrite} canExport={canExport} operationPending={operationPending} onClose={onMenu} opacity={opacity} onOpacityDraft={onOpacityDraft} onOpacityCommit={onOpacityCommit} onPreset={onPreset} onColor={onColor} onMove={onMove} onTable={onTable} tableOpen={tableOpen} onExport={onExport} onDownload={onDownload} onRemove={onRemove} /></div>}

      {tableOpen && <div role="cell"><AttributeTable key={layer.ref ?? layer.id} layer={layer} wire={wire} t={t} page={attributePage}
        onPage={onAttributePage} onFeature={onFeature} /></div>}
    </div>
  )
}

/** Props for {@link LayerListSection}. */
export interface LayerListSectionProps {
  readonly wire: MapContainerWire
  readonly t: TranslateNS<'mapContainer'>
  readonly faces: readonly PanelLayerFace[]
  readonly allRows: readonly PanelRowFace[]
  readonly pendingRows: readonly CandidateRowFace[]
  readonly rows: readonly PanelRowFace[]
  readonly search: string
  readonly onSearch: (value: string) => void
  readonly canWrite: boolean
  readonly canExport: boolean
  readonly busy: boolean
  readonly unifiedSurface: boolean
  readonly listRef: MutableRefObject<HTMLDivElement | null>
  readonly listOverflows: boolean
  readonly dialogFor: string | null
  readonly setDialogFor: (id: string | null) => void
  readonly tableFor: string | null
  readonly setTableFor: (id: string | null) => void
  readonly attributePage: number
  readonly setAttributePage: (page: number) => void
  readonly occurrence: () => MapOccurrence | null
  readonly write: (change: PanelChange, summary: string, onApplied?: () => void) => void
  readonly setVisible: (layers: readonly PanelLayerFace[], visible: boolean) => void
  readonly setVisibleAll: (visible: boolean) => void
  readonly clearAll: () => Promise<void>
  readonly moveLayer: (layerId: string, beforeId: string | null, step?: -1 | 1) => void
  readonly requestExport: (layer: PanelLayerFace, format: PanelExportFormat) => void
  readonly download: (ref: string) => void
  readonly previewCandidate: (row: CandidateRowFace) => void
  readonly acceptCandidate: (row: CandidateRowFace) => void
  readonly rejectCandidate: (row: CandidateRowFace) => void
}

/**
 * Render the AI/business data layer list section with search, bulk visibility/clear, pending candidates, and layer rows.
 * @param props - layer faces and interaction callbacks.
 * @returns layer list section markup.
 */
export function LayerListSection({
  wire, t, faces, allRows, pendingRows, rows, search, onSearch, canWrite, canExport, busy,
  unifiedSurface, listRef, listOverflows, dialogFor, setDialogFor, tableFor,
  setTableFor, attributePage, setAttributePage, occurrence, write, setVisible, setVisibleAll,
  clearAll, moveLayer, requestExport, download, previewCandidate, acceptCandidate, rejectCandidate,
}: LayerListSectionProps): ReactNode {
  const [confirmClear, setConfirmClear] = useState(false)
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [opacityDraft, setOpacityDraft] = useState<{ readonly layerId: string; readonly value: number } | null>(null)

  const onDrop = (event: DragEvent, beforeId: string | null): void => {
    event.preventDefault()
    const id = dragging
    setDragging(null)
    setDropTarget(null)
    if (id !== null && id !== beforeId) moveLayer(id, beforeId)
  }

  return (
    <>
      {(faces.length > 4 || search !== '') && (
        <Input
          type="search"
          data-map-panel-search=""
          className="map-panel-search"
          aria-label={t('panel.search.label')}
          placeholder={t('panel.search.label')}
          value={search}
          onInput={event => onSearch(event.currentTarget.value)}
        />
      )}

      {faces.length > 0 && (
        <div data-map-panel-bulk="" role="group" aria-label={t('panel.bulkScope', { count: String(faces.length) })}>
          <Button variant="outline" size="sm" type="button" disabled={!canWrite} onClick={() => setVisibleAll(true)}>{t('panel.showAll')}</Button>
          <Button variant="outline" size="sm" type="button" disabled={!canWrite} onClick={() => setVisibleAll(false)}>{t('panel.hideAll')}</Button>
          <span data-map-panel-bulk-count="">{t('panel.bulkScope', { count: String(faces.length) })}</span>
          <div data-map-panel-bulk-menu="">
            <Menu
              open={bulkMenuOpen}
              onClose={() => setBulkMenuOpen(false)}
              align="end"
              portal
              anchor={(
                <Button variant="ghost" size="sm" type="button" data-map-panel-icon="" aria-haspopup="menu" aria-expanded={bulkMenuOpen}
                  aria-label={t('panel.bulkMore')} title={t('panel.bulkMore')}
                  onClick={() => setBulkMenuOpen(previous => !previous)}>⋯</Button>
              )}
            >
              <MenuItemButton danger disabled={!canWrite} onSelect={() => { setBulkMenuOpen(false); setConfirmClear(true) }}>
                {t('panel.clearAll.withCount', { count: String(faces.length) })}
              </MenuItemButton>
            </Menu>
          </div>
        </div>
      )}

      {confirmClear && (
        <div data-map-panel-bulk-confirm="" role="group" aria-label={t('panel.clearAll.confirm', { count: String(faces.length) })}>
          <span>{t('panel.clearAll.confirm', { count: String(faces.length) })}</span>
          <Button variant="outline" size="sm" type="button" data-danger="" disabled={!canWrite} onClick={() => { setConfirmClear(false); void clearAll() }}>{t('panel.clearAll.confirm.button')}</Button>
          <Button variant="outline" size="sm" type="button" onClick={() => setConfirmClear(false)}>{t('panel.removeCancel')}</Button>
        </div>
      )}

      <div ref={listRef} data-map-panel-list="" data-overflow={!unifiedSurface && listOverflows ? '' : undefined} onDragOver={event => { if (dragging !== null) event.preventDefault() }} onDrop={event => onDrop(event, null)}>
        {pendingRows.length > 0 && (
          <section data-map-panel-pending="" aria-label={t('panel.pending.title', { count: String(pendingRows.length) })}>
            <header data-map-panel-pending-head="">
              <span>{t('panel.pending.title', { count: String(pendingRows.length) })}</span>
              <small>{t('panel.pending.hint')}</small>
            </header>
            <div role="table" aria-label={t('panel.pending.title', { count: String(pendingRows.length) })} data-map-panel-table-list="">
              <PanelTableHeader t={t} />
              <div role="rowgroup">
                {pendingRows.map(row => (
                  <PendingRow
                    key={rowId(row)}
                    row={row}
                    t={t}
                    canWrite={canWrite}
                    onPreview={() => previewCandidate(row)}
                    onConfirm={() => acceptCandidate(row)}
                    onCancel={() => rejectCandidate(row)}
                    onOpen={() => setDialogFor(rowId(row))}
                  />
                ))}
              </div>
            </div>
          </section>
        )}
        {rows.length === 0 && pendingRows.length === 0 && <p data-map-panel-empty="">{t(allRows.length === 0 ? 'panel.noLayers' : 'panel.noMatches')}</p>}
        <div role="table" aria-label={t('panel.tab.layers')} data-map-panel-table-list="">
          <PanelTableHeader t={t} />
          <div role="rowgroup">
            {rows.map(row => {
              if (row.kind !== 'layer') return <CandidateRow key={rowId(row)} row={row} t={t} onOpen={() => setDialogFor(rowId(row))} />
              const layer = row.layer
              return (
                <LayerRow
                  key={layer.id}
                  layer={layer}
                  wire={wire}
                  t={t}
                  canWrite={canWrite}
                  canExport={canExport}
                  operationPending={busy}
                  menuOpen={dialogFor === layer.id}
                  onMenu={() => setDialogFor(dialogFor === layer.id ? null : layer.id)}
                  tableOpen={tableFor === layer.id}
                  onTable={() => { setTableFor(tableFor === layer.id ? null : layer.id); setAttributePage(0); setDialogFor(null) }}
                  attributePage={attributePage}
                  onAttributePage={setAttributePage}
                  dragging={dragging === layer.id}
                  dropTarget={dropTarget === layer.id}
                  onDragStart={() => setDragging(layer.id)}
                  onDragEnd={() => { setDragging(null); setDropTarget(null) }}
                  onDragOver={() => { if (dragging !== null && dragging !== layer.id) setDropTarget(layer.id) }}
                  onDrop={event => onDrop(event, layer.id)}
                  onToggle={() => setVisible([layer], !layer.visible)}
                  onZoom={() => occurrence()?.focusLayer(layer.id)}
                  onFeature={featureId => occurrence()?.focusFeature(layer.id, featureId)}
                  onMove={step => moveLayer(layer.id, null, step)}
                  opacity={opacityDraft?.layerId === layer.id ? opacityDraft.value : layer.opacity}
                  onOpacityDraft={value => setOpacityDraft({ layerId: layer.id, value })}
                  onOpacityCommit={value => {
                    setOpacityDraft(null)
                    if (Math.abs(value - layer.opacity) < 1e-9) return
                    write(
                      { op: 'set-layer-state', states: [{ layerId: layer.id, opacity: value }] },
                      t('panel.summary.opacity', { name: layer.name, value: String(Math.round(value * 100)) }),
                    )
                  }}
                  onPreset={preset => {
                    write(
                      { op: 'set-symbol-preset', layerId: layer.id, preset: preset.id },
                      t('panel.summary.preset', { name: layer.name, preset: preset.label }),
                    )
                  }}
                  onColor={symbol => {
                    write({ op: 'set-symbol-style', layerId: layer.id, symbol }, t('panel.summary.color', { name: layer.name }))
                  }}
                  onExport={format => requestExport(layer, format)}
                  onDownload={ref => download(ref)}
                  onRemove={() => {
                    write({ op: 'remove-layer', layerId: layer.id }, t('panel.summary.remove', { name: layer.name }), () => setDialogFor(null))
                  }}
                />
              )
            })}
          </div>
        </div>
      </div>
    </>
  )
}
