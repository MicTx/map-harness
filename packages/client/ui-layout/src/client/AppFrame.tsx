/**
 * Three-column shell frame, registered into the built-in 'root' slot (the web
 * shell renders only 'root'). Owns the grid tracks (sidebar | center |
 * rightbar), the drag handles (pointer capture + rAF throttle), the column
 * solve (columns.ts), and the child-slot render decisions: the sidebar slot
 * receives live parameters from that solve. The root-scoped main slot selects
 * the Conversation or a global panel. Each column occupant owns its Session
 * binding and reports the geometry it needs.
 *
 * The right column is a track, not a box: its occupant draws its panel anchored
 * to the frame's right edge at the resolved normal width, and the
 * track only decides whether the centre makes room for it. The occupant reports
 * shown/track/fullscreen through `ctx.layout`; fullscreen keeps the reported
 * track but hides the outer resize handle. Everything arrives through the framework
 * shares — zero cordis or framework imports, zero self-made hooks.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { CENTER_MIN, clampWidth, computeColumns, resolveSheetSnap, RIGHTBAR_DEFAULT_RATIO, RIGHTBAR_MAX_RATIO, RIGHTBAR_MIN, SHEET_DEFAULT_SNAP, SHEET_SNAP_DVH, SIDEBAR_AUTO_COLLAPSE, SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT, SIDEBAR_DRAWER_BREAKPOINT, type SheetSnap } from './columns.ts'
import { DocumentTitle } from './DocumentTitle.tsx'
import type { createLayoutStore } from './stores.ts'
import css from './AppFrame.module.css'

/** Browser posture and sidebar occupancy supplied by the root registration. */
export interface AppFrameInjected {
  hooks: {
    foldedLandscape: HostObservable<boolean>
    /** Whether a plugin occupies the `sidebar` slot; an unoccupied frame reserves no sidebar column. */
    sidebarOccupied: HostObservable<boolean>
  }
}

/** Full composed props: runtime, child slots, store, locale, and injected posture. */
export type AppFrameProps =
  & PropsRuntime<'root'>
  & PropsRenderSlots<'sidebar' | 'main' | 'rightbar' | 'shell.bottom' | 'shell.overlay' | 'shell.leading'>
  & PropsStore<ReturnType<typeof createLayoutStore>>
  & PropsLocale<'common'>
  & InjectFace<AppFrameInjected>

/**
 * Inert attribute props. React 18 forwards `inert` only as a string, and React 19 treats an empty
 * string as false; a non-empty string sets the attribute under both. Typed `object` because React 18's
 * DOM types omit `inert` and React 19's declare it boolean.
 */
function inertProps(inert: boolean): object {
  return inert ? { inert: 'inert' } : {}
}

/** Center column grid item (session-body building block). */
function CenterColumn(props: { children?: ReactNode; inert: boolean }) {
  return <div className={css.centerCol} data-center-col="" {...inertProps(props.inert)}>{props.children}</div>
}

/** Publish the live `--sheet-height` token on both frame and document root for plugin avoidance. */
function applySheetHeight(frame: HTMLDivElement | null, value: string): void {
  /* v8 ignore next -- the frame div renders unconditionally whenever sheet handlers run. */
  if (frame !== null) frame.style.setProperty('--sheet-height', value)
  document.documentElement.style.setProperty('--sheet-height', value)
}

/** Subscribe to the main key without subscribing the column frame to each panel id. */
function MainPanel({ usePanelInfo, renderSlot }: Pick<PropsRuntime<'root'>, 'usePanelInfo'> & PropsRenderSlots<'main'>) {
  const panelId = usePanelInfo(info => info.activePanelId)
  return <div className={css.mainPanel} data-global-panel={panelId !== null || undefined}>
    {renderSlot('main', {}, { entryKey: panelId ?? 'conversation' })}
  </div>
}

/**
 * Right column grid item. Zero-width unless the occupant asked for a track; the
 * occupant's panel is positioned against the column's right edge, which never
 * moves, so it can hang over the centre when there is no track.
 */
function RightbarColumn(props: { children?: ReactNode; inert: boolean }) {
  return <div className={css.rightbarCol} data-rightbar-col {...inertProps(props.inert)}>{props.children}</div>
}

interface DragHandleProps {
  axis: 'x' | 'y'
  side: 'sidebar' | 'rightbar' | 'stack'
  left?: number | undefined
  className?: string | undefined
  inert?: boolean | undefined
  role?: 'separator' | undefined
  'aria-orientation'?: 'horizontal' | 'vertical' | undefined
  'aria-label'?: string | undefined
  'aria-valuemin'?: number | undefined
  'aria-valuemax'?: number | undefined
  'aria-valuenow'?: number | undefined
  tabIndex?: number | undefined
  onStart: () => void
  onDrag: (delta: number) => void
  onEnd: (delta: number | null) => void
  onKeyDown?: ((event: React.KeyboardEvent<HTMLDivElement>) => void) | undefined
  children?: ReactNode
}

/**
 * One drag handle: pointer capture, rAF-throttled delta reports against the drag-start origin.
 * A press that never leaves its origin reports nothing, so it cannot replace a
 * width preference with the rendered drag base.
 * `side` keys the hover-reveal CSS to the owning column or stacked split.
 */
function DragHandle(props: DragHandleProps) {
  const [dragging, setDragging] = useState(false)
  const origin = useRef(0)
  const latest = useRef(0)
  const moved = useRef(false)
  const frame = useRef<number | null>(null)
  const capture = useRef<{ element: HTMLDivElement; id: number } | null>(null)
  const axisRef = useRef(props.axis)
  axisRef.current = props.axis
  const callbacks = useRef({ onStart: props.onStart, onDrag: props.onDrag, onEnd: props.onEnd })
  callbacks.current = { onStart: props.onStart, onDrag: props.onDrag, onEnd: props.onEnd }

  const endDrag = useCallback((delta: number | null = null) => {
    const active = capture.current
    if (active === null) return
    capture.current = null
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null }
    if (active.element.hasPointerCapture(active.id)) active.element.releasePointerCapture(active.id)
    setDragging(false)
    callbacks.current.onEnd(delta)
  }, [])
  useEffect(() => () => { endDrag() }, [endDrag])

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || capture.current !== null) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    capture.current = { element: e.currentTarget, id: e.pointerId }
    const coord = axisRef.current === 'y' ? e.clientY : e.clientX
    origin.current = coord
    latest.current = coord
    moved.current = false
    callbacks.current.onStart()
    setDragging(true)
  }, [])
  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id !== e.pointerId) return
    latest.current = axisRef.current === 'y' ? e.clientY : e.clientX
    if (latest.current !== origin.current) moved.current = true
    if (!moved.current) return
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null
      callbacks.current.onDrag(latest.current - origin.current)
    })
  }, [])
  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id !== e.pointerId) return
    const delta = (axisRef.current === 'y' ? e.clientY : e.clientX) - origin.current
    // The stacked sheet handle reads a null delta as a cancelled press, so a release always reports one.
    if (moved.current || delta !== 0) callbacks.current.onDrag(delta)
    endDrag(delta)
  }, [endDrag])
  const onPointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id === e.pointerId) endDrag(null)
  }, [endDrag])

  return (
    <div
      className={props.className ?? css.handle}
      style={props.left === undefined ? undefined : { left: props.left }}
      data-side={props.side}
      data-stack-handle={props.side === 'stack' || undefined}
      data-dragging={dragging || undefined}
      role={props.role}
      aria-orientation={props['aria-orientation']}
      aria-label={props['aria-label']}
      aria-valuemin={props['aria-valuemin']}
      aria-valuemax={props['aria-valuemax']}
      aria-valuenow={props['aria-valuenow']}
      tabIndex={props.tabIndex}
      {...inertProps(props.inert === true)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      onKeyDown={props.onKeyDown}
    >
      {props.children}
    </div>
  )
}

/** The three-column frame (see module doc). */
export function AppFrame({
  useStore,
  useSessions,
  usePanelInfo,
  useFoldedLandscape,
  useSidebarOccupied,
  actions,
  renderSlot,
  t,
}: AppFrameProps) {
  const layoutInfo = useStore(state => state.layoutInfo)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const viewport = layoutInfo.viewportWidth
  const stacked = viewport < SIDEBAR_DRAWER_BREAKPOINT && layoutInfo.rightbarShown
    && !layoutInfo.rightbarTrack && !layoutInfo.rightbarFullscreen
  const foldedLandscape = useFoldedLandscape(matches => matches)
  const sidebarOccupied = useSidebarOccupied(occupied => occupied)

  // Track the frame's own box (not the window): rAF-throttled ResizeObserver.
  useLayoutEffect(() => {
    const el = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (el === null) return
    let raf: number | null = null
    let disposed = false
    const measure = () => {
      const width = el.getBoundingClientRect().width
      if (width > 0) actions.setViewportWidth(width)
    }
    measure()
    const observer = new ResizeObserver(() => {
      if (disposed) return
      raf ??= requestAnimationFrame(() => {
        raf = null
        measure()
      })
    })
    observer.observe(el)
    return () => {
      disposed = true
      observer.disconnect()
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [actions])

  const narrow = viewport < SIDEBAR_AUTO_COLLAPSE
  const windowsTitlebar = document.documentElement.hasAttribute('data-windows-titlebar')
  const drawer = sidebarOccupied && viewport < SIDEBAR_DRAWER_BREAKPOINT && !windowsTitlebar
  const centeredSidebar = foldedLandscape && viewport >= SIDEBAR_DRAWER_BREAKPOINT
  const sidebarCollapsed = !sidebarOccupied || (narrow ? !layoutInfo.narrowExpanded : layoutInfo.sidebar === 0)
  const drawerOpen = drawer && !sidebarCollapsed
  // Entering drawer mode from a collapsed rail hides the backing immediately.
  const [sidebarTransition, setSidebarTransition] = useState({ drawer, collapsed: sidebarCollapsed, instant: true })
  if (sidebarTransition.drawer !== drawer || sidebarTransition.collapsed !== sidebarCollapsed) {
    setSidebarTransition({ drawer, collapsed: sidebarCollapsed, instant: drawer && sidebarCollapsed && sidebarTransition.collapsed })
  }
  const sidebarPreference = sidebarCollapsed
    ? 0
    : layoutInfo.sidebar === 0 ? SIDEBAR_DEFAULT : layoutInfo.sidebar
  const rightbarPreference = layoutInfo.rightbar ?? viewport * RIGHTBAR_DEFAULT_RATIO
  // Desktop reopen controls occupy the frame's shell.leading seat (macOS) or
  // the Windows caption row; neither platform keeps an icon rail.
  const darwin = document.documentElement.dataset.platform === 'darwin'
  const collapsedWidth = !sidebarOccupied || drawer || darwin || windowsTitlebar ? 0 : SIDEBAR_COLLAPSED
  // Opening on a narrow frame collapses the left sidebar. Eligibility must
  // include that space before the occupant's first shown report arrives.
  const normal = computeColumns(
    viewport, !layoutInfo.rightbarShown && narrow ? 0 : sidebarPreference, rightbarPreference, collapsedWidth, centeredSidebar,
  )
  const cols = computeColumns(
    viewport, drawer ? 0 : sidebarPreference, layoutInfo.rightbarTrack ? rightbarPreference : 0, collapsedWidth, centeredSidebar,
  )
  const colsRef = useRef(cols)
  colsRef.current = cols
  const rightbarWidth = useRef(normal.rightbar)
  rightbarWidth.current = normal.rightbar

  // The drag base is the rendered width captured at drag start (grabbing a
  // concession-clamped panel must not jump back to the stored preference);
  // it stays frozen for the whole gesture so dx deltas do not compound.
  const sidebarBase = useRef(0)
  const rightbarBase = useRef(0)
  const sheetBase = useRef(0)
  const sheetFrameHeight = useRef(0)
  const sheetDragRatio = useRef(SHEET_SNAP_DVH[SHEET_DEFAULT_SNAP] / 100)
  const sheetMoved = useRef(false)
  const sheetTapAt = useRef<number | null>(null)
  const sheetSnapRef = useRef(layoutInfo.sheetSnap)
  sheetSnapRef.current = layoutInfo.sheetSnap
  const [keyboardInset, setKeyboardInset] = useState(0)
  // Track-level transitions pause for the whole gesture: eased tracks would
  // detach the column edge from the pointer (AppFrame.module.css).
  const [dragging, setDragging] = useState(false)
  // Track easing is scoped to discrete open/close and fold changes: data-animating
  // goes up when the sidebar presentation or the rightbar track flips and comes down
  // at transition end (timeout as the reduced-motion/covered-frame fallback).
  // Steady-state viewport updates stay instant (AppFrame.module.css), and so
  // does a toggle arriving together with a viewport change — that is the
  // responsive auto-collapse firing mid window-resize, where easing would
  // chase the live window edge. The counter restarts the settle window when a
  // re-toggle interrupts a running transition.
  const [animating, setAnimating] = useState(0)
  const trackToggle = `${sidebarCollapsed}:${layoutInfo.rightbarTrack}:${centeredSidebar}`
  const previousToggle = useRef(trackToggle)
  const previousViewport = useRef(viewport)
  // Arm the transition before child layout effects measure the new column widths.
  const animateTracks = previousViewport.current === viewport && (animating > 0 || previousToggle.current !== trackToggle)
  useLayoutEffect(() => {
    const viewportChanged = previousViewport.current !== viewport
    previousViewport.current = viewport
    if (viewportChanged) {
      previousToggle.current = trackToggle
      setAnimating(0)
      return
    }
    if (previousToggle.current === trackToggle) return
    previousToggle.current = trackToggle
    setAnimating(token => token + 1)
  }, [trackToggle, viewport])
  useEffect(() => {
    if (animating === 0) return
    const frame = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (frame === null) return
    const settle = () => { setAnimating(0) }
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === frame && event.propertyName === 'grid-template-columns') settle()
    }
    frame.addEventListener('transitionend', onTransitionEnd)
    const timer = setTimeout(settle, 600)
    return () => {
      frame.removeEventListener('transitionend', onTransitionEnd)
      clearTimeout(timer)
    }
  }, [animating])
  const onDragEnd = useCallback(() => { setDragging(false) }, [])
  const onSidebarStart = useCallback(() => { sidebarBase.current = colsRef.current.sidebar; setDragging(true) }, [])
  const onSidebarDrag = useCallback((dx: number) => {
    actions.setSidebar(sidebarBase.current + dx)
  }, [actions])
  const onRightbarStart = useCallback(() => { rightbarBase.current = rightbarWidth.current; setDragging(true) }, [])
  const onRightbarDrag = useCallback((dx: number) => {
    actions.setRightbar(rightbarBase.current - dx)
  }, [actions])
  useLayoutEffect(() => {
    if (!drawer) return
    applySheetHeight(frameRef.current, `${SHEET_SNAP_DVH[layoutInfo.sheetSnap]}dvh`)
    return () => {
      document.documentElement.style.removeProperty('--sheet-height')
    }
  }, [drawer, layoutInfo.sheetSnap])
  useEffect(() => {
    if (!drawer) {
      setKeyboardInset(0)
      return
    }
    const visualViewport = window.visualViewport
    if (visualViewport == null) return
    const update = (): void => {
      const inset = Math.max(0, Math.round(window.innerHeight - (visualViewport.height + visualViewport.offsetTop)))
      setKeyboardInset(inset > 100 ? inset : 0)
    }
    update()
    visualViewport.addEventListener('resize', update)
    visualViewport.addEventListener('scroll', update)
    return () => {
      visualViewport.removeEventListener('resize', update)
      visualViewport.removeEventListener('scroll', update)
    }
  }, [drawer])
  const onSheetStart = useCallback(() => {
    const frame = frameRef.current
    /* v8 ignore next -- the frame div renders unconditionally whenever the sheet handle is mounted. */
    if (frame === null) return
    const center = frame.querySelector<HTMLElement>('[data-center-col]')
    /* v8 ignore next -- CenterColumn renders unconditionally inside the frame. */
    if (center === null) return
    sheetBase.current = center.getBoundingClientRect().height
    sheetFrameHeight.current = frame.clientHeight
    sheetDragRatio.current = SHEET_SNAP_DVH[sheetSnapRef.current] / 100
    sheetMoved.current = false
    setDragging(true)
  }, [])
  const onSheetDrag = useCallback((dy: number) => {
    if (Math.abs(dy) >= 4) sheetMoved.current = true
    if (sheetFrameHeight.current <= 0 || !sheetMoved.current) return
    const ratio = Math.min(0.88, Math.max(0.16, (sheetBase.current - dy) / sheetFrameHeight.current))
    sheetDragRatio.current = ratio
    applySheetHeight(frameRef.current, `${Math.round(ratio * sheetFrameHeight.current)}px`)
  }, [])
  const onSheetEnd = useCallback((delta: number | null) => {
    setDragging(false)
    if (delta === null) {
      sheetTapAt.current = null
      applySheetHeight(frameRef.current, `${SHEET_SNAP_DVH[sheetSnapRef.current]}dvh`)
      return
    }
    if (sheetMoved.current) {
      sheetTapAt.current = null
      if (sheetFrameHeight.current <= 0) {
        applySheetHeight(frameRef.current, `${SHEET_SNAP_DVH[sheetSnapRef.current]}dvh`)
        return
      }
      const next = resolveSheetSnap(sheetSnapRef.current, sheetDragRatio.current, delta)
      applySheetHeight(frameRef.current, `${SHEET_SNAP_DVH[next]}dvh`)
      actions.setSheetSnap(next)
      return
    }
    if (sheetSnapRef.current === 'collapsed') {
      sheetTapAt.current = null
      actions.setSheetSnap('half')
      return
    }
    const now = performance.now()
    if (sheetTapAt.current !== null && now - sheetTapAt.current < 350) {
      sheetTapAt.current = null
      actions.setSheetSnap(SHEET_DEFAULT_SNAP)
    } else {
      sheetTapAt.current = now
    }
  }, [actions])
  const onSheetKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const current = sheetSnapRef.current
    let next: SheetSnap
    if (e.key === 'ArrowUp') next = current === 'collapsed' ? 'half' : 'full'
    else if (e.key === 'ArrowDown') next = current === 'full' ? 'half' : 'collapsed'
    else if (e.key === 'Home') next = 'collapsed'
    else if (e.key === 'End') next = 'full'
    else return
    e.preventDefault()
    actions.setSheetSnap(next)
  }, [actions])
  const productTitle = process.env.DSH_CLIENT_TITLE ?? t('brand.localBuild')
  // The rendered template lets the grid solve the squeeze natively: the centre
  // declares its protected minimum and the right column bids up to the clamped
  // preference, so a window resize lands in the same layout pass as the frame
  // edge. The JS solve lags the viewport by a ResizeObserver + rAF frame; when
  // it priced the squeeze itself, the centre column absorbed each width change
  // whole and was corrected two frames later — visible jitter. cols keeps only
  // the discrete decisions (track present, collapse state) and the drag base.
  const rightbarMax = cols.rightbar === 0 ? 0 : clampWidth(rightbarPreference, RIGHTBAR_MIN, viewport * RIGHTBAR_MAX_RATIO)
  const sidebarWidth = drawer
    ? Math.min(layoutInfo.sidebar || SIDEBAR_DEFAULT, Math.max(0, viewport - 48))
    : cols.sidebar
  const sidebarAnimating = animateTracks && !dragging
  const sidebar = useMemo(() => renderSlot('sidebar', {
    collapsed: sidebarCollapsed,
    width: sidebarWidth,
    drawer,
    animating: sidebarAnimating,
  }), [renderSlot, sidebarCollapsed, sidebarWidth, drawer, sidebarAnimating])
  const main = useMemo(() => (
    <MainPanel usePanelInfo={usePanelInfo} renderSlot={renderSlot} />
  ), [usePanelInfo, renderSlot])
  const overlays = useMemo(() => renderSlot('shell.overlay', {}), [renderSlot])
  // The leading seat serves drawers and fully hidden macOS sidebars.
  // Windows native captions keep their controls in the caption row instead.
  // AppFrame.module.css reserves clearance for the seat's rendered controls.
  const leading = useMemo(() => renderSlot('shell.leading', {}), [renderSlot])
  const leadingMounted = drawer || darwin && sidebarCollapsed

  return (
    <div
      ref={frameRef}
      className={css.frame}
      style={{
        ...(windowsTitlebar
          ? { '--dsh-windows-sidebar-width': `${cols.sidebar}px` } : {}),
        '--sheet-height': `${SHEET_SNAP_DVH[layoutInfo.sheetSnap]}dvh`,
        ...(drawer && keyboardInset > 0
          ? { '--dsh-sheet-keyboard-inset': `${keyboardInset}px` } : {}),
        gridTemplateColumns:
          `${cols.sidebar}px minmax(${cols.rightbar === 0 ? 0 : CENTER_MIN}px, 1fr) minmax(0px, ${rightbarMax}px)`,
      } as CSSProperties}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      data-sidebar-drawer={drawer || undefined}
      data-sidebar-instant={drawer && sidebarCollapsed && sidebarTransition.instant || undefined}
      data-rightbar-collapsed={cols.rightbar === 0 || undefined}
      data-rightbar-stacked={stacked || undefined}
      data-rightbar-fullscreen={layoutInfo.rightbarFullscreen || undefined}
      data-rightbar-instant={layoutInfo.rightbarInstant || undefined}
      data-sheet-snap={drawer ? layoutInfo.sheetSnap : undefined}
      data-sheet-keyboard={drawer && keyboardInset > 0 || undefined}
      data-dragging={dragging || undefined}
      data-animating={animateTracks || undefined}
    >
      <DocumentTitle
        productTitle={productTitle}
        useSessions={useSessions}
        usePanelInfo={usePanelInfo}
      />
      {drawer && <div className={css.drawerMask} data-sidebar-mask aria-hidden="true"
        onClick={drawerOpen ? () => { actions.toggleSidebar() } : undefined} />}
      <div className={css.sidebarCol}
        style={drawer ? { width: sidebarWidth } : undefined}
        {...inertProps(drawer && sidebarCollapsed)}>
        {sidebar}
      </div>
      <>
        <CenterColumn inert={drawerOpen}>{main}</CenterColumn>
        <RightbarColumn inert={drawerOpen}>
          {renderSlot('rightbar', { width: normal.rightbar, viewportWidth: viewport, canShow: normal.rightbar > 0 })}
        </RightbarColumn>
      </>
      <div className={css.bottomRow} data-shell-bottom {...inertProps(drawerOpen)}>
        {renderSlot('shell.bottom', {})}
      </div>
      <div className={css.overlayLayer} data-shell-overlay>
        {overlays}
      </div>
      {leadingMounted && (
        <div className={css.leadingSeat} data-shell-leading {...inertProps(drawerOpen)}>
          {leading}
        </div>
      )}
      {/* The collapsed rail is fixed-width: no resize handle while closed. */}
      {!drawer && !centeredSidebar && !sidebarCollapsed && <DragHandle axis="x" side="sidebar" left={cols.sidebar} onStart={onSidebarStart} onDrag={onSidebarDrag} onEnd={onDragEnd} />}
      {layoutInfo.rightbarShown && !layoutInfo.rightbarFullscreen && normal.rightbar > 0 && (
        <DragHandle axis="x" side="rightbar" left={viewport - normal.rightbar} onStart={onRightbarStart} onDrag={onRightbarDrag} onEnd={onDragEnd} />
      )}
      {drawer && (
        <DragHandle
          axis="y"
          side="stack"
          className={css.stackHandle}
          inert={drawerOpen}
          role="separator"
          aria-orientation="horizontal"
          aria-label={t('layout.resizeStack')}
          aria-valuemin={16}
          aria-valuemax={88}
          aria-valuenow={SHEET_SNAP_DVH[layoutInfo.sheetSnap]}
          tabIndex={0}
          onStart={onSheetStart}
          onDrag={onSheetDrag}
          onEnd={onSheetEnd}
          onKeyDown={onSheetKeyDown}
        >
          <span className={css.stackGrip} />
        </DragHandle>
      )}
    </div>
  )
}
