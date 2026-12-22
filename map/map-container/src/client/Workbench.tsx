/**
 * The visualization workbench panel: the deterministic time axis
 * (play/pause/step driven entirely by this component's timers — never a model
 * channel), the class histogram whose bars brush the shared selection, the
 * paginated attribute table, and the fixed-revision export.
 *
 * All four surfaces derive from one selection filter (style version + data
 * identity + pinned frame + brush), so the map highlight, the table, the
 * chart, and the export cannot disagree. Copy is locale-owned; point classes
 * graduate by size — the non-color encoding.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  Button,
  IconCheckOutlineMedium,
  IconChevronLeftOutlineMedium,
  IconChevronRightOutlineMedium,
  IconPauseOutlineMedium,
  IconPlayOutlineMedium,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  MAX_ATTRIBUTE_ROWS,
  attributeRowsOf,
  axisAdvance,
  axisGoto,
  axisPause,
  axisPlay,
  axisStep,
  createTimeAxis,
  currentFrame,
  dataRefOf,
  exportManifestOf,
  featureIdOf,
  filterRevisionOf,
  formatFrameLabel,
  framesOf,
  histogramOf,
  legendOf,
  measureValueOf,
  selectFeatureIds,
  selectionFilterOf,
  TimelineError,
  type StyleSpec,
  type TimeAxisState,
  type WorkbenchFeature,
} from '@map-harness/spatial-viz/browser'
import type { MapContainerWire } from './state.ts'
import type { MapOccurrence } from './face.ts'

/** Rows one attribute-table page shows. */
const TABLE_PAGE_SIZE = 8

/** The play-driver tick in ms; a UI cadence, not a protocol value. */
const PLAY_TICK_MS = 1200

/** Format one class bound for labels: six decimals, trailing zeros trimmed. */
function fmt(value: number): string {
  const rounded = Math.round(value * 1e6) / 1e6
  return String(rounded)
}

/** One styled layer face for the workbench: the layer plus its derived legend. */
interface StyledLayer {
  readonly id: string
  readonly name: string
  readonly style: StyleSpec
  readonly features: readonly WorkbenchFeature[]
  readonly dataRef: string
}

/** Collect the styled layers in layer order with their derived legends' inputs. */
function styledLayersOf(wire: MapContainerWire): StyledLayer[] {
  const styled: StyledLayer[] = []
  for (const layer of wire.layers) {
    if (layer.style === undefined || layer.visible === false) continue
    const dataRef = dataRefOf(layer)
    if (dataRef === null) continue
    const data = layer.data as { features?: WorkbenchFeature[] } | null | undefined
    if (data === undefined || data === null || !Array.isArray(data.features)) continue
    styled.push({
      id: layer.id,
      name: layer.name,
      style: layer.style,
      features: data.features,
      dataRef,
    })
  }
  return styled
}

type WorkbenchProps = {
  readonly wire: MapContainerWire
  readonly occurrence: () => MapOccurrence | null
  readonly t: TranslateNS<'mapContainer'>
}

/**
 * Offer analysis only for visible layers with local features and a stable data reference.
 * @param props - Map state and live selection target.
 * @returns A disclosure that releases the map selection and timer when closed.
 */
export function PanelWorkbench(props: WorkbenchProps): ReactNode {
  const layers = useMemo(() => styledLayersOf(props.wire), [props.wire])
  const [selected, setSelected] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const active = layers.find(layer => layer.id === selected) ?? layers[0]
  if (!active) return null
  return (
    <div data-map-analysis="">
      <Button type="button" variant="ghost" size="sm" data-map-analysis-toggle=""
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <IconChevronRightOutlineMedium size={16} />
        <span>{props.t('workbench.layer', { name: active.name })}</span>
      </Button>
      {expanded && layers.length > 1 && (
        <select aria-label={props.t('workbench.chooseLayer')} value={active.id}
          onChange={event => setSelected(event.currentTarget.value)}>
          {layers.map(layer => <option key={layer.id} value={layer.id}>{layer.name}</option>)}
        </select>
      )}
      {expanded && <WorkbenchContent key={JSON.stringify([active.id, active.dataRef, active.style.styleVersion])}
        {...props} active={active} styledLayers={layers} />}
    </div>
  )
}

/**
 * Render the workbench panel under the map.
 * @param props - the projection wire, the occurrence getter, and the locale seat.
 * @returns the workbench region.
 */
export function Workbench(props: WorkbenchProps): ReactNode {
  const styledLayers = useMemo(() => styledLayersOf(props.wire), [props.wire])
  const active = styledLayers[0]
  const identity = active === undefined ? 'empty' : JSON.stringify([active.id, active.dataRef, active.style.styleVersion])
  return <WorkbenchContent key={identity} {...props} active={active} styledLayers={styledLayers} />
}

function WorkbenchContent({ wire, occurrence, t, active, styledLayers }: WorkbenchProps & { readonly active: StyledLayer | undefined; readonly styledLayers: readonly StyledLayer[] }): ReactNode {
  const binding = active?.style.timeBinding

  // ── time axis ────────────────────────────────────────────────────────
  const [axisError, setAxisError] = useState<string | null>(null)
  const [axis, setAxis] = useState<TimeAxisState | null>(null)
  const axisBindingKey = binding === undefined ? '' : `${binding.timeField}|${binding.timezone}|${binding.granularity}|${binding.window.from}|${binding.window.to}`
  const observedRef = useRef('')
  useEffect(() => {
    if (binding === undefined || active === undefined) {
      observedRef.current = ''
      setAxis(null)
      setAxisError(null)
      return
    }
    const observed = active.features.map(feature => {
      const raw = feature.properties?.[binding.timeField]
      return typeof raw === 'string' ? Date.parse(raw) : Number.NaN
    })
    // Frames derive from the frozen feature set: recompute only when the
    // binding, data identity, or observed timestamps change.
    const observedDigest = observed.map(value => (Number.isFinite(value) ? String(value) : 'NaN')).join(',')
    const observedKey = `${axisBindingKey}|${active.dataRef}|${active.features.length}|${observedDigest}`
    if (observedRef.current === observedKey) return
    observedRef.current = observedKey
    try {
      setAxis(createTimeAxis(framesOf(binding, observed)))
      setAxisError(null)
    } catch (error) {
      setAxis(null)
      setAxisError(error instanceof TimelineError ? error.code : 'unknown')
    }
  }, [axisBindingKey, active])

  useEffect(() => {
    if (axis === null || !axis.playing) return
    const tick = setTimeout(() => {
      const next = axisAdvance(axis)
      if (next.index !== axis.index) setSelectedIds(new Set())
      setAxis(next)
    }, PLAY_TICK_MS)
    return () => clearTimeout(tick)
  }, [axis])

  const [axisTouched, setAxisTouched] = useState(false)
  const frame = axis === null ? null : currentFrame(axis) ?? null
  let frameText = t('workbench.timeline.all')
  if (axisTouched && frame !== null && binding !== undefined) {
    frameText = formatFrameLabel(frame, binding.timezone, binding.granularity)
    if (!frame.occupied) frameText += ` · ${t('workbench.timeline.unoccupied')}`
  }
  const changeAxis = (update: (previous: TimeAxisState) => TimeAxisState): void => {
    setAxisTouched(true)
    setSelectedIds(new Set())
    setAxis(previous => previous === null ? previous : update(previous))
  }

  // ── brush + shared selection ─────────────────────────────────────────
  const [brush, setBrush] = useState<{ min: number; max: number } | null>(null)
  const barsRef = useRef<HTMLDivElement>(null)
  // Loading a temporal layer shows the full set; the axis pins the map only
  // after the user actually drives it (step/play/slider).
  const frameIndex = axis?.index ?? 0
  const pinnedFrame = axisTouched ? frame : null
  const selection = useMemo(() => {
    if (active === undefined) return { filter: null, ids: [] as string[], revision: null as string | null }
    const filter = selectionFilterOf({
      style: active.style,
      dataRef: active.dataRef,
      frame: pinnedFrame === null ? null : { index: frameIndex, startMs: pinnedFrame.startMs, endMs: pinnedFrame.endMs, occupied: pinnedFrame.occupied },
      brush,
    })
    return { filter, ids: selectFeatureIds(active.features, filter, active.style, binding ?? null), revision: filterRevisionOf(filter) }
  }, [active, pinnedFrame, frameIndex, brush, binding])

  // Push the pinned frame and the shared selection onto the live map.
  const occurrenceRef = useRef(occurrence)
  occurrenceRef.current = occurrence
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set())
  const hasConstraint = brush !== null || pinnedFrame !== null
  const selectionIds = selectedIds.size > 0
    ? selection.ids.filter(id => selectedIds.has(id))
    : hasConstraint ? selection.ids : []
  const selectionKey = JSON.stringify(selectionIds)
  const toggleSelected = (id: string): void => {
    setSelectedIds(previous => {
      const live = new Set(selection.ids)
      const next = new Set([...previous].filter(stored => live.has(stored)))
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  useEffect(() => {
    // Without a brush or a pinned frame the filter matches everything, which
    // is not a highlight: only constrained selections reach the map.
    occurrenceRef.current()?.setHighlight(active?.id ?? '', new Set(selectionIds))
  }, [active?.id, selectionKey, occurrence])

  useEffect(() => {
    occurrenceRef.current()?.setTimeFrame(pinnedFrame === null ? null : { index: frameIndex, startMs: pinnedFrame.startMs, endMs: pinnedFrame.endMs })
  }, [pinnedFrame?.startMs, pinnedFrame?.endMs, frameIndex, occurrence])

  useEffect(() => () => {
    const live = occurrenceRef.current()
    if (active !== undefined) live?.setHighlight(active.id, new Set())
    live?.setTimeFrame(null)
  }, [active?.id])

  // ── attribute table ──────────────────────────────────────────────────
  const [page, setPage] = useState(0)
  const table = useMemo(() => {
    if (active === undefined) return null
    const fields = [active.style.field, ...(active.style.denominatorField === undefined ? [] : [active.style.denominatorField])]
    const matching = new Set(selection.ids)
    const features = active.features.flatMap((feature, index) => {
      const id = featureIdOf(feature, index)
      return matching.has(id) ? [{ ...feature, id }] : []
    })
    return attributeRowsOf(features, fields)
  }, [active, selection.ids])
  const totalPages = table === null ? 0 : Math.max(Math.ceil(table.rows.length / TABLE_PAGE_SIZE), 1)
  const currentPage = Math.min(page, Math.max(totalPages - 1, 0))
  const pageRows = table === null ? [] : table.rows.slice(currentPage * TABLE_PAGE_SIZE, (currentPage + 1) * TABLE_PAGE_SIZE)
  const changePage = (delta: -1 | 1): void => {
    const next = currentPage + delta
    if (next >= 0 && next < totalPages) setPage(next)
  }

  // ── export ───────────────────────────────────────────────────────────
  const [exportStatus, setExportStatus] = useState<{ readonly ok: boolean; readonly text: string } | null>(null)
  const exportView = (): void => {
    const receipt = occurrenceRef.current()?.getRenderReceipt()
    if (active === undefined || receipt?.status !== 'rendered' || receipt.renderedRevision !== wire.revision) {
      setExportStatus({ ok: false, text: t('workbench.export.renderBlocked') })
      return
    }
    const failures = styledLayers
      .filter(layer => layer.features.length === 0)
      .map(layer => ({ kind: 'data' as const, layerId: layer.id, detail: 'the layer carries no features' }))
    const manifest = exportManifestOf({
      mapRevision: wire.revision,
      frame: pinnedFrame === null
        ? null
        : { ...pinnedFrame, index: frameIndex, timezone: binding?.timezone ?? 'UTC', granularity: binding?.granularity ?? 'day' },
      filterRevision: selection.revision,
      layers: styledLayers.map(layer => ({
        layerId: layer.id,
        name: layer.name,
        styleVersion: layer.style.styleVersion,
        dataRef: layer.dataRef.startsWith('display:') ? null : layer.dataRef,
        displayDigest: layer.dataRef.startsWith('display:') ? layer.dataRef.slice('display:'.length) : null,
        featureCount: layer.features.length,
      })),
      failures,
    })
    let url: string | undefined
    try {
      const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
      url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `map-export-r${manifest.mapRevision}${manifest.filterRevision === null ? '' : `-${manifest.filterRevision}`}.json`
      anchor.click()
      const revokedUrl = url
      url = undefined
      setTimeout(() => URL.revokeObjectURL(revokedUrl), 0)
      setExportStatus({
        ok: true,
        text: t('workbench.export.done', { revision: String(manifest.mapRevision), filter: manifest.filterRevision ?? '—' }),
      })
    } catch (_downloadError: unknown) {
      // The manifest status stands on its own when the environment refuses
      // programmatic downloads (kiosk profiles, sandboxed iframes).
      if (url !== undefined) URL.revokeObjectURL(url)
      setExportStatus({ ok: false, text: t('workbench.export.failed', { revision: String(manifest.mapRevision) }) })
    }
  }

  if (active === undefined) {
    return null
  }
  const legend = legendOf(active.style)
  const bins = histogramOf(legend, active.style, active.features.map(feature => measureValueOf(feature.properties ?? null, active.style)))
  const maxCount = Math.max(...bins.map(bin => bin.count), 1)
  const playLabel = t(axis?.playing ? 'workbench.timeline.pause' : 'workbench.timeline.play')
  const prevFrameLabel = t('workbench.timeline.prev')
  const nextFrameLabel = t('workbench.timeline.next')
  const prevPageLabel = t('workbench.table.prevPage')
  const nextPageLabel = t('workbench.table.nextPage')
  const clearLabel = t('workbench.chart.clear')

  return (
    <div
      data-map-workbench=""
      role="region"
      aria-label={t('workbench.title')}
    >
      {selectionIds.length > 0 && (
        <p data-workbench-status="" role="status" aria-live="polite">
          {t('workbench.table.selected', { count: String(selectionIds.length) })}
        </p>
      )}

      {binding !== undefined && axis !== null && (
        <section data-workbench-timeline="" aria-label={t('workbench.timeline.title')}>
          <h3>
            {t('workbench.timeline.title')}
            {axisTouched && <span data-workbench-meta="">{t('workbench.timeline.frame', { n: String(axis.index + 1), total: String(axis.frames.length) })}</span>}
          </h3>
          <p data-workbench-frame="" aria-live="polite">{frameText}</p>
          <div data-workbench-timeline-controls="" role="group" aria-label={t('workbench.timeline.title')}>
            <div data-workbench-transport="">
              <Tooltip label={prevFrameLabel} side="top" portal>
                <button className="map-workbench-control" type="button" aria-label={prevFrameLabel} onClick={() => changeAxis(previous => axisStep(previous, -1))}>
                  <IconChevronLeftOutlineMedium />
                </button>
              </Tooltip>
              <Tooltip label={playLabel} side="top" portal>
                <button className="map-workbench-control" data-workbench-play="" type="button" aria-label={playLabel} onClick={() => axis.playing ? setAxis(axisPause(axis)) : changeAxis(axisPlay)}>
                  {axis.playing ? <IconPauseOutlineMedium /> : <IconPlayOutlineMedium />}
                </button>
              </Tooltip>
              <Tooltip label={nextFrameLabel} side="top" portal>
                <button className="map-workbench-control" type="button" aria-label={nextFrameLabel} onClick={() => changeAxis(previous => axisStep(previous, 1))}>
                  <IconChevronRightOutlineMedium />
                </button>
              </Tooltip>
            </div>
            <input
              className="map-workbench-range"
              type="range"
              aria-label={t('workbench.timeline.title')}
              aria-valuetext={frameText}
              min={0}
              max={Math.max(axis.frames.length - 1, 0)}
              value={axis.index}
              onChange={event => {
                const index = event.currentTarget.valueAsNumber
                changeAxis(previous => axisGoto(previous, index))
              }}
            />
          </div>
        </section>
      )}
      {axisError !== null && (
        <p data-workbench-error="" role="alert">{t('workbench.timeline.error', { code: axisError })}</p>
      )}

      <section data-workbench-chart="" aria-label={t('workbench.chart.title')}>
        <h3>{t('workbench.chart.title')}</h3>
        <div ref={barsRef} data-workbench-bars="" role="group" aria-label={t('workbench.chart.title')}>
          {bins.filter(bin => bin.kind === 'class').map((bin, at) => {
            const n = String((bin.classIndex ?? 0) + 1)
            const from = bin.from ?? 0
            const to = bin.to ?? 0
            const textLabel = t('workbench.chart.bar', { n, count: String(bin.count), from: fmt(from), to: fmt(to) })
            const brushed = brush !== null && brush.min === bin.from
            const barStyle = {
              '--map-workbench-fill-height': `${Math.max((bin.count / maxCount) * 100, 5)}%`,
              '--map-workbench-bar-bg': bin.color,
            } as CSSProperties
            return (
              <Tooltip key={at} label={textLabel} side="top" portal>
                <button
                  className="map-workbench-control"
                  type="button"
                  data-workbench-filter=""
                  aria-label={textLabel}
                  aria-pressed={brushed}
                  onClick={() => {
                    setSelectedIds(new Set())
                    setBrush(previous => previous !== null && previous.min === bin.from ? null : { min: from, max: to })
                  }}
                  style={barStyle}
                >
                  <span data-workbench-filter-count="" aria-hidden="true">
                    {bin.count}
                  </span>
                  <span data-workbench-filter-track="" aria-hidden="true" />
                  <span data-workbench-filter-label="" aria-hidden="true">
                    {brushed && <IconCheckOutlineMedium />}
                    {t('workbench.legend.class', { n })}
                  </span>
                </button>
              </Tooltip>
            )
          })}
        </div>
        <ul data-workbench-bin-summary="" role="list">
          {bins.map(bin => {
            if (bin.kind === 'class') return null
            const keys = {
              underflow: 'workbench.chart.binUnderflow',
              overflow: 'workbench.chart.binOverflow',
              missing: 'workbench.chart.binMissing',
            } as const
            return <li key={bin.kind}>{t(keys[bin.kind], { count: String(bin.count) })}</li>
          })}
        </ul>
        {brush !== null && (
          <div data-workbench-brush-summary="">
            <span>{t('workbench.chart.brush', { from: fmt(brush.min), to: fmt(brush.max) })}</span>
            <button className="map-workbench-control" type="button" onClick={event => {
              if (event.currentTarget.matches(':focus-visible')) {
                barsRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
              }
              setSelectedIds(new Set())
              setBrush(null)
            }}>{clearLabel}</button>
          </div>
        )}
      </section>

      {table !== null && (
        <section data-workbench-table="" aria-label={t('workbench.table.title')}>
          <h3>{t('workbench.table.title')}</h3>
          <table aria-label={t('workbench.table.title')}>
            <caption className="visually-hidden">{t('workbench.table.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('workbench.table.featureColumn')}</th>
                <th scope="col">{active.style.field}</th>
                {active.style.denominatorField !== undefined && <th scope="col">{active.style.denominatorField}</th>}
              </tr>
            </thead>
            <tbody>
              {pageRows.map(row => (
                <tr key={row.id}>
                  <td>
                    <button
                      className="map-workbench-control"
                      data-workbench-row-select=""
                      type="button"
                      aria-label={t('workbench.table.select', { id: row.id })}
                      aria-pressed={selectedIds.has(row.id)}
                      onClick={() => toggleSelected(row.id)}
                    >
                      <span data-workbench-row-check="" aria-hidden="true">{selectedIds.has(row.id) && <IconCheckOutlineMedium />}</span>
                      {row.id}
                    </button>
                  </td>
                  <td>{row.values[0] === null ? t('workbench.legend.missing') : String(row.values[0])}</td>
                  {active.style.denominatorField !== undefined && <td>{row.values[1] === null ? '—' : String(row.values[1])}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          <div data-workbench-table-pager="" role="group" aria-label={t('workbench.table.title')}>
            <Tooltip label={prevPageLabel} side="top" portal>
              <button className="map-workbench-control" type="button" aria-label={prevPageLabel} aria-disabled={currentPage === 0} onClick={() => changePage(-1)}>
                <IconChevronLeftOutlineMedium />
              </button>
            </Tooltip>
            <span data-workbench-meta="" role="status">{t('workbench.table.page', { page: String(currentPage + 1), pages: String(totalPages) })}</span>
            <Tooltip label={nextPageLabel} side="top" portal>
              <button className="map-workbench-control" type="button" aria-label={nextPageLabel} aria-disabled={currentPage >= totalPages - 1} onClick={() => changePage(1)}>
                <IconChevronRightOutlineMedium />
              </button>
            </Tooltip>
          </div>
          {table.truncated > 0 && (
            <p role="note">{t('workbench.table.truncated', { max: String(MAX_ATTRIBUTE_ROWS) })}</p>
          )}
        </section>
      )}

      <section data-workbench-export="" aria-label={t('workbench.export.button')}>
        <button type="button" data-workbench-export-button="" aria-label={t('workbench.export.button')} onClick={exportView}>
          {t('workbench.export.button')}
        </button>
        {exportStatus !== null && (
          <p role="status" data-workbench-export-status="" data-ok={exportStatus.ok ? '' : undefined}>{exportStatus.text}</p>
        )}
      </section>

      <section data-workbench-history="" aria-label={t('workbench.history.title')}>
        <h3>
          {t('workbench.history.title')}
          {wire.aoi !== null ? ` · ${t('workbench.aoi.set')}${wire.aoi.name === undefined ? '' : `: ${wire.aoi.name}`}` : ` · ${t('workbench.aoi.none')}`}
        </h3>
        <ol>
          {wire.operations.slice(-8).map(op => (
            <li key={op.index} data-workbench-history-entry="">
              {t('workbench.history.entry', {
                revision: String(op.revision),
                summary: op.summary,
                writer: op.writerId ?? t('workbench.history.system'),
              })}
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}
