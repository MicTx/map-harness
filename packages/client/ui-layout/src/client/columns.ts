/**
 * Normal column geometry: the right column shrinks, then loses its track,
 * before the center drops below its minimum. The sidebar never concedes here;
 * AppFrame supplies its effective preference after responsive collapse.
 */

/** Resolved widths for one frame. */
export interface Columns { sidebar: number; center: number; rightbar: number }

/** Center width protected while the normal right column is open. */
export const CENTER_MIN = 400
/** Sidebar drag clamp floor. */
export const SIDEBAR_MIN = 264
/** Sidebar drag clamp ceiling. */
export const SIDEBAR_MAX = 420
/** Sidebar width before any user drag. */
export const SIDEBAR_DEFAULT = 280
/** Closed-sidebar rail: a 24px icon column between 16px horizontal paddings. */
export const SIDEBAR_COLLAPSED = 56
/** Frame width below which the sidebar overlays the main content without a rail. */
export const SIDEBAR_DRAWER_BREAKPOINT = 768
/** Viewport width below which the sidebar auto-collapses to the rail (deepsuite
 * LG breakpoint); a manual toggle below it re-expands over the squeezed center
 * (stores.ts narrowExpanded). */
export const SIDEBAR_AUTO_COLLAPSE = 1024
/** Right column drag clamp floor. */
export const RIGHTBAR_MIN = 300
/** Maximum normal right panel width as a fraction of the frame. */
export const RIGHTBAR_MAX_RATIO = 0.7
/** First-open right panel preference as a fraction of the frame. */
export const RIGHTBAR_DEFAULT_RATIO = 0.45
/** Discrete snap states for the narrow Web bottom sheet. */
export type SheetSnap = 'collapsed' | 'half' | 'full'
/** Dynamic viewport height percentages (`dvh`) for each mobile bottom-sheet snap. */
export const SHEET_SNAP_DVH: Readonly<Record<SheetSnap, number>> = {
  collapsed: 16,
  half: 48,
  full: 88,
}
/** Initial snap state when opening a stacked map on a narrow Web frame. */
export const SHEET_DEFAULT_SNAP: SheetSnap = 'half'
/** Ordered snap progression from lowest (collapsed) to tallest (full). */
export const SHEET_SNAP_ORDER: readonly SheetSnap[] = ['collapsed', 'half', 'full']
/** Vertical flick distance in px that steps to the adjacent snap even before midpoint crossing. */
export const SHEET_FLICK_THRESHOLD_PX = 40

/**
 * Resolve the target bottom-sheet snap after a vertical drag release.
 * @param current - snap active when the drag began.
 * @param ratio - dragged height fraction of the frame (`0.16–0.88`).
 * @param deltaY - pointer Y displacement from start (`< 0` dragged upward).
 * @returns resolved discrete snap state.
 */
export function resolveSheetSnap(current: SheetSnap, ratio: number, deltaY: number): SheetSnap {
  let nearest: SheetSnap = 'half'
  if (ratio < 0.32) nearest = 'collapsed'
  else if (ratio > 0.68) nearest = 'full'
  if (nearest !== current || Math.abs(deltaY) < SHEET_FLICK_THRESHOLD_PX) return nearest
  if (current === 'collapsed') return deltaY < 0 ? 'half' : 'collapsed'
  if (current === 'full') return deltaY > 0 ? 'half' : 'full'
  return deltaY < 0 ? 'full' : 'collapsed'
}

/**
 * Clamp a panel width into its contract range.
 * @param px - requested width.
 * @param min - range lower bound.
 * @param max - range upper bound.
 * @returns the clamped width.
 */
export function clampWidth(px: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(px)))
}

/**
 * Solve the three column widths for one viewport frame.
 * @param viewport - available frame width in px.
 * @param sidebar - sidebar width preference in px (0 = closed).
 * @param rightbar - requested right panel width in px (0 = no track).
 * @param collapsedWidth - track width of the closed sidebar; the default keeps
 *   the icon rail, 0 hides the column entirely (macOS desktop).
 * @param centeredSidebar - place an expanded sidebar's edge at the frame midpoint.
 * @returns actual widths after shrinking or removing the right track; only
 *   without that track may the center fall below its minimum, down to zero.
 */
export function computeColumns(
  viewport: number, sidebar: number, rightbar: number, collapsedWidth = SIDEBAR_COLLAPSED, centeredSidebar = false,
): Columns {
  const s = sidebar === 0 ? collapsedWidth : centeredSidebar ? viewport / 2 : clampWidth(sidebar, SIDEBAR_MIN, SIDEBAR_MAX)
  const available = viewport - s - CENTER_MIN
  const r = rightbar === 0 || available < RIGHTBAR_MIN
    ? 0
    : Math.min(available, clampWidth(rightbar, RIGHTBAR_MIN, viewport * RIGHTBAR_MAX_RATIO))
  return { sidebar: s, center: Math.max(0, viewport - s - r), rightbar: r }
}
