/**
 * Drag and 8-way edge/corner resize geometry hook for the resident map panel card.
 */
import { useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react'
import { constrainPanel, resizePanel, type PanelRect, type ResizeDirection } from '../panel-geometry.ts'

function dragAnchorOf(panel: HTMLElement | null): Element | null {
  if (panel === null) return null
  const container = panel.closest('[data-map-container]')
  const offsetParent = panel.offsetParent
  if (container !== null && offsetParent instanceof Element && container.contains(offsetParent)) return offsetParent
  return container
}

function panelBounds(anchor: Element): { readonly width: number; readonly height: number } {
  const rect = anchor.getBoundingClientRect()
  return { width: Math.floor(rect.width), height: Math.floor(rect.height) }
}

/**
 * Manage panel position/size state, ResizeObserver containment, and pointer drag/resize gestures.
 * @param panelRef - ref to the panel `<section>` root element.
 * @param unifiedSurface - whether the panel renders as the draggable unified floating card.
 * @param open - whether the panel body is expanded.
 * @returns active constrained rect (or `null` before first measurement) and pointer-down gesture starter.
 */
export function usePanelGeometry(
  panelRef: MutableRefObject<HTMLElement | null>,
  unifiedSurface: boolean,
  open: boolean,
): {
  readonly panelRect: PanelRect | null
  readonly startPanelGesture: (event: ReactPointerEvent<HTMLElement>, direction: ResizeDirection | null) => void
} {
  const [panelRect, setPanelRect] = useState<PanelRect | null>(null)
  const panelRectRef = useRef<PanelRect | null>(null)
  panelRectRef.current = panelRect
  const userPositionedRef = useRef(false)
  const gestureCleanup = useRef<(() => void) | null>(null)

  const startPanelGesture = (event: ReactPointerEvent<HTMLElement>, direction: ResizeDirection | null): void => {
    if (event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (direction === null && target?.closest('input, select, a, button:not([role="tab"])') != null) return
    const startedOnTab = direction === null && target?.closest('button[role="tab"]') != null
    const moveThreshold = startedOnTab ? 6 : 4
    const panel = panelRef.current
    const anchor = dragAnchorOf(panel)
    if (panel === null || anchor === null) return
    const view = panel.ownerDocument.defaultView
    if (view === null) return
    const measured = panel.getBoundingClientRect()
    const anchorRect = anchor.getBoundingClientRect()
    const origin = constrainPanel({
      x: measured.left - anchorRect.left, y: measured.top - anchorRect.top,
      width: panelRect?.width ?? measured.width, height: panelRect?.height ?? (open ? measured.height : Math.min(320, anchorRect.height)),
    }, panelBounds(anchor))
    const start = { x: event.clientX, y: event.clientY }
    const pointerId = event.pointerId
    const restore = panelRect
    const wasUserPositioned = userPositionedRef.current
    let moved = false
    const stopTabClick = (clickEvent: MouseEvent): void => {
      clickEvent.preventDefault()
      clickEvent.stopPropagation()
    }
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = moveEvent.clientX - start.x
      const dy = moveEvent.clientY - start.y
      if (!moved && Math.abs(dx) < moveThreshold && Math.abs(dy) < moveThreshold) return
      if (!moved && startedOnTab) view.addEventListener('click', stopTabClick, { capture: true, once: true })
      moved = true
      userPositionedRef.current = true
      const bounds = panelBounds(anchor)
      const boundedOrigin = constrainPanel(origin, bounds)
      const next = direction === null
        ? constrainPanel({ ...boundedOrigin, x: boundedOrigin.x + dx, y: boundedOrigin.y + dy }, bounds)
        : resizePanel(boundedOrigin, direction, dx, dy, bounds)
      panelRectRef.current = next
      setPanelRect(next)
    }
    const cleanup = (): void => {
      view.removeEventListener('pointermove', onMove)
      view.removeEventListener('pointerup', onFinish)
      view.removeEventListener('pointercancel', onFinish)
      view.removeEventListener('blur', cleanup)
      if (startedOnTab) view.setTimeout(() => view.removeEventListener('click', stopTabClick, true), 0)
      gestureCleanup.current = null
    }
    const onFinish = (finishEvent: PointerEvent): void => {
      if (finishEvent.pointerId !== pointerId) return
      if (finishEvent.type === 'pointercancel') {
        userPositionedRef.current = wasUserPositioned
        panelRectRef.current = restore
        setPanelRect(restore)
      }
      cleanup()
    }
    gestureCleanup.current?.()
    gestureCleanup.current = cleanup
    view.addEventListener('pointermove', onMove)
    view.addEventListener('pointerup', onFinish)
    view.addEventListener('pointercancel', onFinish)
    view.addEventListener('blur', cleanup)
  }

  useEffect(() => () => gestureCleanup.current?.(), [])
  useEffect(() => {
    if (!unifiedSurface || !open || panelRectRef.current !== null) return
    const panel = panelRef.current
    const anchor = dragAnchorOf(panel)
    if (panel === null || anchor === null) return
    const bounds = anchor.getBoundingClientRect()
    const rect = panel.getBoundingClientRect()
    if (bounds.width <= 420 || bounds.height <= 0 || rect.width <= 0 || rect.height <= 0) return
    const initial = constrainPanel({ x: rect.left - bounds.left, y: rect.top - bounds.top, width: rect.width, height: rect.height }, panelBounds(anchor))
    panelRectRef.current = initial
    setPanelRect(previous => previous ?? initial)
  }, [open, unifiedSurface, panelRef])
  useEffect(() => {
    const panel = panelRef.current
    const anchor = dragAnchorOf(panel)
    if (panel === null || anchor === null || typeof globalThis.ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const bounds = anchor.getBoundingClientRect()
      if (bounds.width <= 0 || bounds.height <= 0) return
      if (bounds.width <= 420 && !userPositionedRef.current) {
        panelRectRef.current = null
        setPanelRect(previous => (previous === null ? null : null))
        return
      }
      setPanelRect(previous => {
        if (previous === null) return null
        const next = constrainPanel(previous, panelBounds(anchor))
        return next.x === previous.x && next.y === previous.y && next.width === previous.width && next.height === previous.height ? previous : next
      })
    })
    observer.observe(anchor)
    return () => observer.disconnect()
  }, [open, unifiedSurface, panelRef])

  return { panelRect, startPanelGesture }
}
