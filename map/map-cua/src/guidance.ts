/**
 * Model-facing instructions for operating the session map through CUA. The two
 * kinds differ only in how they spell a call: raw `cua` requests or the object
 * API of standalone `cua_run_code` programs.
 * @module @map-harness/map-cua/guidance
 */

const facts = `The session map is one application (id "map", display name "Session map") with one window ("main"), served in-process: no desktop, helper process, or system mouse and keyboard is involved, so actions never interrupt the user.

Work observe → act → verify:
- Select the map once with getApp and reuse the returned appHandle for every later call of the session.
- Read element state with getState and take a screenshot before any coordinate input. Absolute x and y are pixels of the latest screenshot; relative x and y are integer thousandths (0–999) of that screenshot. Both modes need a screenshot first and fail with SCREENSHOT_REQUIRED until one exists.
- Element ids look like [el-…] and come from the latest getState. Each read of a new map revision issues a new snapshotId; performAction, invoke, and listActions must cite the latest one, and an id the current snapshot no longer contains fails with STALE_SNAPSHOT. Read state again instead of guessing.
- Prefer the least disruptive action. Element actions (toggle-visibility, zoom-to, select, delete on layers, annotations, and the basemap; zoom-in and zoom-out on the window) through invoke or performAction come before pointer input; keys come before drags.
- Replies are dispatch evidence only ({ dispatched: true }). A click dispatches a read-only hit test, and camera actions (keys, scroll, drag, zoom-to) propose a candidate revision; neither reply carries the outcome. Observe again (screenshot or getState) before acting further, and never replay uncertain input without a fresh observation.
- Keys: ArrowLeft, ArrowRight, ArrowUp, and ArrowDown pan the viewport one step; "+", "=", and ZoomIn zoom in; "-", "_", and ZoomOut zoom out; Escape finishes continuous use. Enter is unbound because the map has no selection to confirm; every other key fails with UNSUPPORTED_KEY.
- Not served: launchApp, activate, show, setValue, selectText, typeText, and paste fail with UNSUPPORTED_METHOD. sendKeyEvent fails with UNSUPPORTED_ACTION because the map binds whole presses, so use pressKey. Pointer input cannot target an element id; use screenshot coordinates.
- Finish a continuous map session by pressing Escape.`

/** Raw `cua` tool call forms for the operations the map serves. */
const rawCalls = `Call forms (method, params): getApp { selector: "map" }; findApps { query: string | null }; listWindows, listApps, getCapabilities, and screenshot { appHandle, windowId: "main" }; getState { appHandle, windowId: "main", details?, showDiff?, maxElements?, maxDepth? }; click, scroll, mouseMove { appHandle, windowId: "main", x, y, relative? }; drag { appHandle, windowId: "main", fromX, fromY, toX, toY, relative? }; pressKey { appHandle, key, modifiers? }; toggleMouse { appHandle, windowId: "main", mouseButton, direction }; listActions and invoke { appHandle, windowId: "main", snapshotId, elementId }; performAction { appHandle, windowId: "main", snapshotId, elementId, action, argument? }; getActionSchema { action }.`

/** Object API forms for standalone programs. */
const programCalls = `Program forms: const app = await cua.getApp('map'); const win = await app.getWindow('main'); await win.getScreenshot(); await win.click([120, 340]) or await win.click([500, 500], { relative: true }); await win.scroll({ x: 120, y: 340, deltaLinesY: 3 }); await win.pressKey('ArrowLeft'); const tree = await win.getAccessibilityTree({ details: true }); await win.performAction(elementId, 'zoom-to') or await win.invoke(elementId), with elementId and snapshotId from the latest tree; await win.listActions(elementId); await win.getActionSchema('toggle-visibility'); await app.getWindows().`

/**
 * Instructions for one tool form.
 * @param kind - `raw` for cua calls, `standalone` for cua_run_code programs.
 * @returns The operation guidance the host prepends to its shared capability and limit notes.
 */
export function mapGuidance(kind: 'raw' | 'standalone'): string {
  return kind === 'raw' ? `${facts}\n\n${rawCalls}` : `${facts}\n\n${programCalls}`
}
