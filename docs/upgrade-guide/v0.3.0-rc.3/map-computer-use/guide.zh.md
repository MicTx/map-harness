---
kind: upgrade-guide
description: "Map 会话把会话地图暴露为唯一的 computer-use 应用：cua 与 cua_run_code 观察并驱动实时地图，原生桌面提供方保持关闭，Map 组合须先挂载 Session 数据提供者再挂载投影注册表。"
---

# Map Harness 中会话地图是唯一的 computer-use 应用

[English](guide.md) | 中文

## 变更

Map 档案在 `map/profiles/map-web/cordis.patch.yml` 中禁用 0.3.0 Web 组合默认启用的原生桌面 computer-use 行（`ui-cua` 与 `cua-runtime` 组：`cua-provider-registry`、`cua-macos`/`cua-windows`、`frame-forwarding`、`app-cast`、`cua-animations`），并挂载 `@map-harness/map-cua` 作为唯一提供方。在 Map 会话中，`cua` 与 `cua_run_code` 把会话地图寻址为一个应用（`map`）和一个窗口（`main`）。`screenshot` 经与 `map_observe` 相同的捕获路径返回地图观察。`click`、`drag`、`scroll` 与 `key` 经 `map_use` 的客户端围栏驱动实时地图并返回 `{ dispatched: true }`；地图随后像处理 `map_use` 一样接受候选修订或命中测试。`getState` 返回地图树（窗口 → 底图 → 图层 → 标注）及逐元素动作（`zoom-in`、`zoom-out`、`select`、`toggle-visibility`、`zoom-to`、`delete`），经 `invoke` 与 `performAction` 执行；指针输入只接受截图像素坐标。`map_use` 保持不变，作为兼容路径继续可用。`@map-harness/map-cua` 以 `maxElements` 与 `maxDepth` 作为省略自身限制的 `getState` 读取的上限（默认 2000 与 25；协议上限 10000 与 100）。Map 测试 rig 与自定义组合的维护者还会遇到上游 0.3.0-rc.3 的两处断裂：`sessionData` 必须先于 `@deepseek-ai/dsh-session-projection` 挂载，`@deepseek-ai/dsh-cua-bundle` 已退休。Node engines 不变。

## 迁移

1. 运维人员无需修改档案：Map 档案已带有被禁用的行与 `map-cua` 挂载。自定义 `cordis.patch.yml` 若设置 `ui-cua.enabled: true` 或插入原生提供方行，会与单提供方组合冲突；删除这些行。
2. 把 `@deepseek-ai/dsh-cua-bundle` 选择替换为 `ui-cua` 内建设置；Map 档案保持该设置关闭。
3. 在 Map 测试 rig 与自定义组合中，先挂载 Session 数据提供者（`@deepseek-ai/dsh-agent-loop-testkit` 的 `MemorySessionDataService`，或 Session store 的提供者），再挂载 `@deepseek-ai/dsh-session-projection`；把已移除的 `sessionProjections.checkpoint`、`restore`、`restoreFloor` 与 `hydrate` 调用替换为 testkit 的 `checkpointRowsOf` 与 `restoreCheckpoint`。
4. 确认：`node --test --experimental-strip-types map/map-cua/tests/*.spec.mjs` 通过；Map 会话中 `cua` 的 `listApps` 只返回 `map`，其 `screenshot` 显示当前地图视口。
