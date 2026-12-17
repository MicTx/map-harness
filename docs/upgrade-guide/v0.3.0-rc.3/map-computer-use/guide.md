---
kind: upgrade-guide
description: "Map sessions expose the session map as the only computer-use application: cua and cua_run_code observe and drive the live map, the native desktop providers stay off, and Map compositions mount the Session data provider before the projection registry."
---

# Map is the only computer-use application in Map Harness

English | [中文](guide.zh.md)

## Change

Map profiles disable the native desktop computer-use rows that the 0.3.0 Web composition enables by default (`ui-cua` and the `cua-runtime` group: `cua-provider-registry`, `cua-macos`/`cua-windows`, `frame-forwarding`, `app-cast`, `cua-animations`) in `map/profiles/map-web/cordis.patch.yml`, and mount `@map-harness/map-cua` as the only provider. In a Map session `cua` and `cua_run_code` address the session map as one application (`map`) with one window (`main`). `screenshot` returns the map observation through the same capture path as `map_observe`. `click`, `drag`, `scroll`, and `key` drive the live map through the `map_use` client fence and return `{ dispatched: true }`; the map then accepts the candidate revision or hit test as it does for `map_use`. `getState` returns the map tree (window → basemap → layers → annotations) with per-element actions (`zoom-in`, `zoom-out`, `select`, `toggle-visibility`, `zoom-to`, `delete`) through `invoke` and `performAction`; pointer input takes screenshot coordinates only. `map_use` stays available unchanged as the compatibility path. `@map-harness/map-cua` takes `maxElements` and `maxDepth` as the limits of a `getState` read that omits its own (defaults 2000 and 25; protocol maxima 10000 and 100). Operators of Map test rigs and custom compositions also meet two upstream 0.3.0-rc.3 breaks: `sessionData` must mount before `@deepseek-ai/dsh-session-projection`, and `@deepseek-ai/dsh-cua-bundle` is retired. Node engines are unchanged.

## Migration

1. Operators need no profile edit: the Map profile carries the disabled rows and the `map-cua` mount. A custom `cordis.patch.yml` that sets `ui-cua.enabled: true` or inserts a native provider row conflicts with the single-provider composition; remove those rows.
2. Replace `@deepseek-ai/dsh-cua-bundle` selections with the `ui-cua` built-in setting; the Map profile keeps that setting off.
3. In Map test rigs and custom compositions, mount the Session data provider (`MemorySessionDataService` from `@deepseek-ai/dsh-agent-loop-testkit`, or the Session store's provider) before `@deepseek-ai/dsh-session-projection`, and replace the removed `sessionProjections.checkpoint`, `restore`, `restoreFloor`, and `hydrate` calls with the testkit's `checkpointRowsOf` and `restoreCheckpoint`.
4. Confirm: `node --test --experimental-strip-types map/map-cua/tests/*.spec.mjs` passes, and a Map session's `cua` `listApps` returns only `map`, whose `screenshot` shows the current map viewport.
