---
description: "In-process Computer Use backend that lets the upstream cua tools observe and operate the live session map through injected host ports."
kind: package-reference
---

# @map-harness/map-cua

English | [中文](README.zh.md)

## Summary

The `map-analyst` preset uses `cua` to inspect and operate the current session map. Other presets use `cua_run_code`. Both see one application (`map`) and one window (`main`). `createMapCuaBackend` creates an in-process channel per connection without launching a desktop helper. Start with the [layer visibility example](../docs/agent-loop/README.md#observe).

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Call it from a provider plugin that owns the host ports and passes the returned backend to `installCua`.

### When to choose it

Use `@map-harness/map-cua` to inspect elements, toggle layers or control the viewport. Pointer and key actions still go through the budget and takeover checks in `map_use`. Existing callers can continue using `map_observe` and `map_use` directly.

### Host ports

| Port | Returns | Rejects when |
|---|---|---|
| `screenshot()` | `{ data, width, height, bounds }`: a canonical base64 PNG of the live viewport and its pixel size | no live view can be captured |
| `act(action)` | anything; a resolved value reports `dispatched: true` | the map refuses or cannot perform the action |
| `snapshot()` | the plain-JSON `MapTreeSource`: revision, camera, basemap, layers, annotations, selected feature ids | the map state cannot be read |

### Minimal wiring

```ts
import { installCua, type CuaConfig } from '@deepseek-ai/dsh-cua'
import { createMapCuaBackend } from '@map-harness/map-cua'

const backend = createMapCuaBackend({ screenshot, act, snapshot }, { maxElements: config.maxElements, maxDepth: config.maxDepth })
installCua(ctx, config, backend)
```

### Map actions

| `MapAction.kind` | Fields | Origin |
|---|---|---|
| `click` | `xPx`, `yPx`, `button`, `clickCount`, `holdMs?`, `modifiers` | `click` at screenshot pixels |
| `drag` | `fromXPx`, `fromYPx`, `toXPx`, `toYPx`, `button`, `modifiers`, `durationMs?`, `steps?` | `drag` |
| `scroll` | `xPx`, `yPx`, `deltaLinesX`, `deltaLinesY` | `scroll` |
| `move` | `xPx`, `yPx` | `mouseMove` |
| `toggleMouse` | `button`, `direction` | `toggleMouse` |
| `key` | `key`, `binding`, `modifiers` | `pressKey` |
| `screenshot` | none | `screenshot` |
| `tree` | `options` | `getState` |
| `element` | `elementId`, `ref`, `action`, `argument?`, `revision` | `performAction`, `invoke` |

`sendKeyEvent` is accepted by the protocol but refused with `UNSUPPORTED_ACTION`: the session map binds keys as whole presses, so use `pressKey`.

### Key bindings

| Keys | Effect |
|---|---|
| `ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown` | pan the viewport one step (`MAP_KEY_PAN_STEP_PX` pixels) in the key direction, so map content shifts the opposite way |
| `+`, `=`, `ZoomIn` | zoom in one level |
| `-`, `_`, `ZoomOut` | zoom out one level |
| `Escape` | finish continuous use |

Every other key, including `Enter`, fails with `UNSUPPORTED_KEY`: the session map has no selection to confirm.

### Error codes

| Code | Meaning |
|---|---|
| `INVALID_ARGUMENT` | a parameter the upstream protocol would refuse, a foreign `appHandle`, or an unknown `windowId` |
| `UNSUPPORTED_METHOD` | an operation the map does not serve: `launchApp`, `activate`, `show`, `setValue`, `selectText`, `typeText`, `paste` |
| `UNSUPPORTED_KEY` | a key without a map binding |
| `UNSUPPORTED_ACTION` | an action no element, or not the named element, advertises |
| `SCREENSHOT_REQUIRED` | coordinate input before the connection's first screenshot |
| `OUTSIDE_SCREENSHOT` | an absolute point beyond the latest screenshot |
| `STALE_SNAPSHOT` | an element operation citing a snapshot that a later read replaced, or an element the current snapshot lacks |
| `MAP_ACTION_REFUSED` | a map operation refused execution: dispatch outside a `cua` call, a connection that is not an agent-owned Lead session, a missing map container or attachment service, user takeover, or an unavailable observation or image |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

| Source | Responsibility |
|---|---|
| `src/plugin.ts`, `src/backend.ts` | Install tools, bind the session and create a channel per connection |
| `src/ports.ts`, `src/call-scope.ts` | Check revisions, dispatch nested calls through the tool registry and record outcomes |
| `src/surface.ts` | application, window, and capability builders; the served method list; tree limit constants |
| `src/actions.ts` | `translateOperation`: parameter validation and the pure translation to `MapAction`; `MapCuaError`; key bindings |
| `src/tree.ts` | `projectMapTree`: the outline and element index; action schemas; element action binding; `diffOutline` |
| `src/channel.ts` | `createMapChannel`: newline-JSON framing, one request in flight, byte limits, cancel, close |
| `src/handler.ts` | `createMapHandler`: routes each method over the ports and tracks the connection's screenshot and snapshot |
| `src/guidance.ts` | `mapGuidance`: model-facing instructions for the raw and standalone tool forms |

Element ids are `el-` plus the base36 FNV-1a hash of the element kind and the map object id, salted until unique within a snapshot, so they stay stable across snapshots that still contain the object and never expose the map id. The snapshot id is `map-snapshot:<revision>`; element operations must cite the snapshot of the latest read.

Absolute coordinates are pixels of the latest screenshot and relative ones are integer thousandths of it; both need a screenshot because the map window is the captured viewport. Before the first screenshot `listWindows` reports zero bounds. Pointer input cannot target an element id because the tree carries no geometry; use `invoke` or `performAction` instead.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Upstream Computer Use package](../../packages/computer-use/cua/README.md) — the `CuaBackend` contract, native client, and protocol this backend implements.
- [Map container package](../map-container/README.md) — the `map_use` action loop and observation records the ports ultimately drive.
- [Map tools package](../tools/README.md) — how `map_use` serves click, pan, and zoom today.

<a id="model-experience"></a>
## Model Experience

### Operating the map through CUA

#### Request context and condition

The model calls `cua` or writes a `cua_run_code` program; `getGuidance` supplies the map instructions and the host appends its shared capability and limit notes.

#### What the model sees

`getApp` returns one application and `listWindows` one window; `getState` returns a plain-text outline with opaque `[el-…]` ids and a `snapshotId`; `screenshot` returns the viewport PNG. Pointer and key replies are `{ dispatched: true }`, so the model must observe again to read a hit test or a camera change.

#### Token effect

One short outline per read serves element work; the screenshot stays the upstream image attachment, unchanged by this package.

#### KV Cache effect

The guidance is static per tool form, so it keeps the system prefix stable across turns.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- `permissionStatus`, `requestPermission`, `openPermissionSettings`, and `applicationIcons` are not served: any caller receives `UNSUPPORTED_METHOD`, and the map needs no system permission.
- The session map checks the map revision before an element action. If it changed, the call returns `STALE_SNAPSHOT`. Call `getState` again and use the new snapshot’s element IDs.
- The upstream host converts relative input into window pixels before the channel sees it, so the relative branch of `translateOperation` serves direct channel callers.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Follow the [build instructions](../README.md) for the runtime and map packages before running `pnpm --filter @map-harness/map-cua run test`. Handler tests load built map tools through the plugin entry.

</details>
