---
description: "进程内 Computer Use 后端，让上游 cua 工具通过注入的宿主端口观察并操作实时会话地图。"
kind: package-reference
---

# @map-harness/map-cua

[English](README.md) | 中文

## 概述

`createMapCuaBackend(ports, config)` 把会话地图变成一个 CUA 应用（`map`，"Session map"），它只有一个窗口（`main`），上游 `cua` 与 `cua_run_code` 工具观察和操作它的方式与观察和操作桌面应用完全一致：发现应用及其窗口、截图、读取无障碍树，然后点击、拖拽、滚动、移动、按键并执行元素动作。该后端是一个进程内的 `CuaBackend`：其 `createChannel` 返回一个由两个 PassThrough 流组成、讲上游换行分隔 JSON 协议的 `NativeChannel`，因此不启动任何进程，也不涉及桌面、辅助进程或系统输入。除通道与处理器外的每个模块都是纯模块，宿主行为只通过三个端口进入：`screenshot()`、`act(action)` 与 `snapshot()`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

由持有宿主端口的提供方插件调用，并把返回的后端传给 `installCua`。

### 何时选择

当 Agent 组合希望让标准 Computer Use 工具在上游的用户同意、日志记录与取消流程下驾驭会话地图，而不是新增地图专用工具时，选择 `@map-harness/map-cua`。当组合需要 `map_use` 与 `map_observe` 的预算与观察围栏时，继续使用它们。

### 宿主端口

| 端口 | 返回 | 何时拒绝 |
|---|---|---|
| `screenshot()` | `{ data, width, height, bounds }`：实时视口的规范 base64 PNG 及其像素尺寸 | 无法捕获实时视图 |
| `act(action)` | 任意值；成功返回即报告 `dispatched: true` | 地图拒绝或无法执行该动作 |
| `snapshot()` | 纯 JSON 的 `MapTreeSource`：修订、相机、底图、图层、标注、选中要素 id | 无法读取地图状态 |

### 最小接线

```ts
import { installCua, type CuaConfig } from '@deepseek-ai/dsh-cua'
import { createMapCuaBackend } from '@map-harness/map-cua'

const backend = createMapCuaBackend({ screenshot, act, snapshot }, { maxElements: config.maxElements, maxDepth: config.maxDepth })
installCua(ctx, config, backend)
```

### 地图动作

| `MapAction.kind` | 字段 | 来源 |
|---|---|---|
| `click` | `xPx`、`yPx`、`button`、`clickCount`、`holdMs?`、`modifiers` | 截图像素处的 `click` |
| `drag` | `fromXPx`、`fromYPx`、`toXPx`、`toYPx`、`button`、`modifiers`、`durationMs?`、`steps?` | `drag` |
| `scroll` | `xPx`、`yPx`、`deltaLinesX`、`deltaLinesY` | `scroll` |
| `move` | `xPx`、`yPx` | `mouseMove` |
| `toggleMouse` | `button`、`direction` | `toggleMouse` |
| `key` | `key`、`binding`、`modifiers` | `pressKey` |
| `screenshot` | 无 | `screenshot` |
| `tree` | `options` | `getState` |
| `element` | `elementId`、`ref`、`action`、`argument?` | `performAction`、`invoke` |

`sendKeyEvent` 协议上可接收，但以 `UNSUPPORTED_ACTION` 拒绝：会话地图把按键视为完整按下，因此请使用 `pressKey`。

### 按键绑定

| 按键 | 效果 |
|---|---|
| `ArrowLeft`、`ArrowRight`、`ArrowUp`、`ArrowDown` | 沿按键方向把视口平移一步（`MAP_KEY_PAN_STEP_PX` 像素），因此地图内容朝相反方向移动 |
| `+`、`=`、`ZoomIn` | 放大一级 |
| `-`、`_`、`ZoomOut` | 缩小一级 |
| `Escape` | 结束连续使用 |

其他按键（包括 `Enter`）均以 `UNSUPPORTED_KEY` 失败：会话地图没有可确认的选择。

### 错误码

| 错误码 | 含义 |
|---|---|
| `INVALID_ARGUMENT` | 上游协议会拒绝的参数、不属于本连接的 `appHandle`，或未知的 `windowId` |
| `UNSUPPORTED_METHOD` | 地图不提供的方法：`launchApp`、`activate`、`show`、`setValue`、`selectText`、`typeText`、`paste` |
| `UNSUPPORTED_KEY` | 没有地图绑定的按键 |
| `UNSUPPORTED_ACTION` | 没有任何元素提供、或所指元素不提供的动作 |
| `SCREENSHOT_REQUIRED` | 本连接首次截图之前的坐标输入 |
| `OUTSIDE_SCREENSHOT` | 超出最新截图的绝对坐标点 |
| `STALE_SNAPSHOT` | 元素操作引用的快照已被后续读取替换，或当前快照不含该元素 |
| `MAP_ACTION_REFUSED` | 地图操作拒绝执行：分发不在 `cua` 调用内、连接不是 Agent 拥有的 Lead 会话、地图容器或附件服务未挂载、用户接管，或观察/图像不可用 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 展开查看</summary>

| 源文件 | 职责 |
|---|---|
| `src/index.ts` | `createMapCuaBackend(ports, config)`：每个连接一条进程内通道的 `CuaBackend` |
| `src/surface.ts` | 应用、窗口与能力构建器；提供的方法列表；树限制常量 |
| `src/actions.ts` | `translateOperation`：参数校验与到 `MapAction` 的纯转换；`MapCuaError`；按键绑定 |
| `src/tree.ts` | `projectMapTree`：大纲与元素索引；动作 schema；元素动作绑定；`diffOutline` |
| `src/channel.ts` | `createMapChannel`：换行分隔 JSON 分帧、单请求在途、字节上限、取消、关闭 |
| `src/handler.ts` | `createMapHandler`：经端口路由每个方法，并跟踪本连接的截图与快照 |
| `src/guidance.ts` | `mapGuidance`：面向 raw 与 standalone 两种工具形式的模型指导 |

元素 id 为 `el-` 加上元素类型与地图对象 id 的 base36 FNV-1a 哈希，加盐直至在快照内唯一，因此在仍包含该对象的快照之间保持稳定，且永不暴露地图 id。快照 id 为 `map-snapshot:<revision>`；元素操作必须引用最新一次读取的快照。

绝对坐标是最新截图的像素，相对坐标是其千分比整数；两者都需要截图，因为地图窗口就是被捕获的视口。首次截图之前 `listWindows` 报告零尺寸边界。指针输入不能以元素 id 为目标，因为树不携带几何信息；请改用 `invoke` 或 `performAction`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [上游 Computer Use 包](../../packages/computer-use/cua/README.zh.md) — 本后端实现的 `CuaBackend` 约定、原生客户端与协议。
- [Map container 包](../map-container/README.zh.md) — 端口最终驱动的 `map_use` 动作循环与观察记录。
- [Map tools 包](../tools/README.zh.md) — `map_use` 如今如何提供点击、平移与缩放。

<a id="model-experience"></a>
## 模型体验

### 通过 CUA 操作地图

#### 请求上下文与条件

模型调用 `cua` 或编写 `cua_run_code` 程序；`getGuidance` 提供地图指导，宿主再追加其共享的能力与限制说明。

#### 模型看到的内容

`getApp` 返回一个应用，`listWindows` 返回一个窗口；`getState` 返回带不透明 `[el-…]` id 与 `snapshotId` 的纯文本大纲；`screenshot` 返回视口 PNG。指针与按键回复为 `{ dispatched: true }`，因此模型必须再次观察才能读到命中测试或相机变化。

#### Token 效果

每次读取一份简短大纲即可服务元素操作；截图仍是上游图像附件，本包不做改动。

#### KV Cache 效果

指导按工具形式固定不变，因此跨轮次保持系统前缀稳定。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 不提供 `permissionStatus`、`requestPermission`、`openPermissionSettings` 与 `applicationIcons`：任何调用方都会收到 `UNSUPPORTED_METHOD`，而地图不需要系统权限。
- 元素动作在分发时不检查实时地图修订；在意的端口应在 `act` 中于地图对象不复存在时拒绝。
- 上游宿主在通道看到之前就把相对输入转换成窗口像素，因此 `translateOperation` 的相对分支服务于直接调用通道的调用方。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 展开查看</summary>

`pnpm --filter @map-harness/map-cua run test` 以 `node --test` 运行 `tests/*.spec.mjs`，无需任何上游构建产物：仅类型的导入会被擦除，因此源码面即测试面。

</details>
