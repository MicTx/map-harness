# 会话地图的 Computer Use（`@map-harness/map-cua`）

想先试操作，可以从[隐藏图层并核对结果](agent-loop/README.zh.md#observe)开始。

本文说明 Map 会话里上游 `cua`/`cua_run_code` 工具如何观察与操作实时会话地图：模型看到什么、每个 cua 方法落到哪条地图服务路径、按键与元素动作的精确绑定、限制与配置、失败码，以及与 `map_use` 的关系和会话绑定规则。协议与模块清单见 [map-cua 包 README](../map-cua/README.zh.md)；上游工具、同意与取消流程见 [上游 Computer Use 包](../../packages/computer-use/cua/README.zh.md)；档案层面的变更见 [升级说明](../../docs/upgrade-guide/v0.3.0-rc.3/map-computer-use/guide.zh.md)。

## 模型看到什么

Map 档案禁用原生桌面 computer-use 行（`ui-cua` 与 `cua-macos`、`cua-windows`、转发与动画子行，保留 `cua-provider-registry`），把 `@map-harness/map-cua` 挂载为组合中唯一的提供方。上游 `cua`、`cua_run_code` 工具本身不变：用户同意、日志记录、取消与 `cua_run_code` 程序形态都沿用上游。变化只在目标：会话地图成为一个应用。

- **工具形态按预设分配。** `map-analyst` 预设收到原始 `cua`；其他预设（`standard`、`ptc`、`minimal`、`cordis`）收到 `cua_run_code` 程序形态，与原生提供商的分配规则一致。

```
listApps / findApps / getApp ──► 应用 map（"Session map"），始终运行，无选择器身份
listWindows ───────────────────► 唯一窗口 main（"Session map"）
screenshot ────────────────────► 实时视口 PNG（与 map_observe 同一捕获路径）
getState ──────────────────────► 地图树大纲 + 不透明元素 id（el-…）+ snapshotId
click / drag / scroll / key ───► 经 map_use 客户端围栏驱动实时地图 → { dispatched: true }
listActions / performAction / invoke ──► 元素动作（zoom-in / zoom-out / select / toggle-visibility / zoom-to / delete）
```

- **一个会话、一张地图、一个应用。** 应用 id 为 `map`，显示名与窗口标题为 `Session map`，窗口 id 为 `main`。`getApp` 为本连接签发 `appHandle`（`map:<nonce>`）与固定的 consent 身份（sha256 摘要），地图插件会把该应用加入 `allowedApps`。这项许可只适用于会话地图，不提供桌面控制权限。
- **观察 → 动作 → 验证。** 模型指导（`mapGuidance`，raw 与 standalone 两种形式）要求：每会话 `getApp` 一次并复用句柄；任何坐标输入前先 `getState` 与 `screenshot`；元素 id 只来自最新一次 `getState`；动作回复只是分发证据，继续操作前必须再次观察。
- **回复不携带结果。** 指针与按键回复为 `{ dispatched: true }`（`mouseMove` 另带 `hoverRoute: 'window-message'`、`systemPointerMoved: false`）。点击分发的是只读命中测试，相机动作（按键、滚轮、拖拽、`zoom-to`）提出候选修订；命中与相机变化只能经 `screenshot`/`getState` 读回。
- **不涉及桌面。** 通道在进程内由两条 PassThrough 流构成，讲上游换行分隔 JSON 协议：不启动进程、不请求辅助功能或录屏权限、不发系统鼠标键盘事件，`getCapabilities` 报告 `platform: 'map'`、`permissions: { accessibility: true, screenRecording: true }`、`systemInput: false`、`keyboard: ['window']`、`coordinateSpace: 'screenshot-pixels'`、`browser: false`、`sessionLocked: false`。

## 操作到地图服务的映射

| cua 方法 | 地图侧路径 | 返回 |
|---|---|---|
| `getCapabilities` | 固定能力报告（`capabilitiesResult`） | 上表能力字段与 `methods` 列表（发现、状态、元素动作、指针、键盘、截图共 18 个方法） |
| `listApps` / `findApps` / `getApp` | 表面构建器；`findApps` 对 id 与显示名做大小写不敏感部分匹配，`getApp` 只接受 `map` 或 `Session map` | 一条 `isRunning: true` 记录；`getApp` 返回本连接 `appHandle` 与 `authorization` |
| `listWindows` | 表面构建器 | 窗口 `main` 一条；本连接首次截图前 `bounds` 为零尺寸 |
| `screenshot` | 宿主端口 `screenshot()`——与 `map_observe` 相同的观察捕获路径与仿射平面（[绑定模型](map-container-binding.md)） | `mimeType: 'image/png'`、`data`、`pixelWidth`/`pixelHeight`、`bounds`、`coordinateSpace: 'window-pixels'`；并成为本连接的最新截图 |
| `getState` | 宿主端口 `snapshot()` → `projectMapTree`；`showDiff` 时与上一次读取做 `diffOutline` | `appHandle`、`windowId`、`snapshotId: map-snapshot:<revision>`、缩进大纲 `tree`、`windows`、`truncated` |
| `click` / `drag` / `scroll` / `mouseMove` / `toggleMouse` | `translateOperation` 校验并换算坐标 → 宿主端口 `act(action)`，经 `map_use` 客户端围栏进入实时地图 | `{ dispatched: true }` |
| `pressKey` | `MAP_KEY_BINDINGS` 解析 → `act({ kind: 'key', key, binding, modifiers })` | `{ dispatched: true }` |
| `listActions` / `getActionSchema` | 当前快照的元素索引（`listActionsOf` / `actionSchemaOf`） | 动作名数组 / `{ argument }` 的 JSON Schema |
| `performAction` / `invoke` | `describeElementAction` 绑定元素与动作 → `act({ kind: 'element', elementId, ref, action, argument?, revision })`；执行前检查地图修订号，`invoke` 执行该元素的首个动作 | `{ dispatched: true }` |
| `launchApp` / `activate` / `show` / `setValue` / `selectText` / `typeText` / `paste` | 不服务 | `UNSUPPORTED_METHOD` |
| `sendKeyEvent` | 地图只绑定整次按键，不服务按下/抬起事件 | `UNSUPPORTED_ACTION` |

`act` 分发的动作种类即 `MapAction`：`click`（`xPx`、`yPx`、`button`、`clickCount`、`holdMs?`、`modifiers`）、`drag`（起止像素、`button`、`modifiers`、`durationMs?`、`steps?`）、`scroll`（像素点与 `deltaLinesX/Y`）、`move`、`toggleMouse`、`key`、`screenshot`、`tree`、`element`。地图点击是只读命中测试；像素语义与 `map_use` 一致（[连续地图操作](map-container-binding.md#连续地图操作map_use)）。

## 坐标与作用域

- **绝对坐标**是最新截图的像素；**相对坐标**是 0–999 的整数千分比，向下取整到像素且不超出最后一像素。两种模式都以最新截图定义像素空间，首次截图前任何坐标输入都以 `SCREENSHOT_REQUIRED` 拒绝；绝对坐标超出截图以 `OUTSIDE_SCREENSHOT` 拒绝。
- **指针输入不能以元素为目标**：树不携带几何信息，带 `elementId` 的指针或按键请求以 `INVALID_ARGUMENT` 拒绝，改用 `invoke`/`performAction`。
- **`useSystemInput: true`** 以 `INVALID_ARGUMENT` 拒绝——会话地图不分发系统输入。
- **范围校验**：`appHandle` 必须是本连接签发的句柄；给出 `windowId` 时必须为 `main`。截图与指针输入（`click`、`drag`、`scroll`、`mouseMove`、`toggleMouse`）必须给出 `windowId`；`listWindows`、`getState`、按键与元素操作可省略。元素操作还必须引用最新一次读取的 `snapshotId`。
- **数值范围**：`clickCount` 1–2（双击仅左键）、`holdMs` ≥ 0、拖拽 `durationMs` 1–5000 与 `steps` 1–240、滚轮 `deltaLinesX/Y` 各 −10–10 且不全为零、鼠标按钮 `left`/`right`/`middle`、方向 `down`/`up`。

## 按键绑定（`MAP_KEY_BINDINGS`）

| 按键 | 效果 | 步长 |
|---|---|---|
| `ArrowLeft` | 视口向左平移一步（地图内容右移） | `MAP_KEY_PAN_STEP_PX` = 80 px |
| `ArrowRight` | 视口向右平移一步（地图内容左移） | 80 px |
| `ArrowUp` | 视口向上平移一步（地图内容下移） | 80 px |
| `ArrowDown` | 视口向下平移一步（地图内容上移） | 80 px |
| `+`、`=`、`ZoomIn` | 放大一级 | `MAP_KEY_ZOOM_STEP` = 1 |
| `-`、`_`、`ZoomOut` | 缩小一级 | 1 |
| `Escape` | 结束连续使用 | — |

平移量按 `map_use` 像素语义下发（正值使地图内容右移或下移）。`pressKey` 只需 `appHandle`。地图没有可确认的选择，因此 `Enter` 不绑定；`sendKeyEvent` 的按下/抬起方向以 `UNSUPPORTED_ACTION` 拒绝。其他按键以 `UNSUPPORTED_KEY` 失败，错误信息列出全部绑定键。连续操作以 `Escape` 收尾。

## 元素动作（按树节点类型）

`getState` 的大纲按窗口 → 底图 → 图层 → 标注投影，元素 id 为 `el-` 加元素类型与地图对象 id 的 base36 FNV-1a 哈希（冲突时加盐直至快照内唯一）：在同一对象仍被包含的快照之间稳定，且不含地图 id。`details: true` 在每行追加 `(id <地图 id>[, <kind>]; actions …)`。

| 元素类型 | 大纲行 | 动作（`invoke` 取首个） |
|---|---|---|
| `window` | `window "Session map" [el-…]` | `zoom-in`、`zoom-out` |
| `basemap` | `basemap "<标题>" [el-…]` | `select` |
| `layer` | `layer "<标题>" [el-…] visible, N features` 或 `hidden` | `toggle-visibility`、`zoom-to` |
| `annotation` | `annotation "<标题>" [el-…]` | `zoom-to`、`delete` |

- `toggle-visibility` 是唯一带参数的动作：`argument` 为布尔值设定新可见性，省略或 `null` 翻转当前值（`getActionSchema('toggle-visibility')` 给出 schema）；其他动作省略参数或传 `null`，传其他值以 `INVALID_ARGUMENT` 拒绝。
- 元素操作引用的 `snapshotId` 不等于最新读取、或 `elementId` 不在当前快照中，以 `STALE_SNAPSHOT` 拒绝；元素不提供该动作以 `UNSUPPORTED_ACTION` 拒绝。重新 `getState` 后再操作，不要猜测 id。
- 相机行（`camera center <x>, <y> zoom <z>`）与选择行（`selection none` / `selection N features: …`，超过 20 个摘要为 `… more`）只读。`includeMenus` 被忽略——地图没有菜单。

## 限制与配置

- **树限制**：`@map-harness/map-cua` 的 `MapCuaConfig` 为 `{ maxElements, maxDepth }`，作为省略自身限制的 `getState` 读取的上限；默认 2000 与 25（上游提供方默认），请求级 `maxElements` 1–10000、`maxDepth` 1–100（原生协议上限）。被截断时 `truncated: true`，大纲末尾追加 `… N elements not shown (maxElements X)` 或 `… N nodes not shown (maxDepth Y)`。
- **字节上限**：请求帧与响应帧上限取自上游原生客户端配置（`maxRequestBytes`、`maxResponseBytes`）。超限请求以 `NATIVE_REQUEST_LIMIT` 拒绝并丢弃到下一换行；超限响应以 `NATIVE_RESPONSE_LIMIT` 替换。
- **单请求在途**：一条连接同一时刻只服务一个请求，第二个请求以 `NATIVE_BUSY` 拒绝。上游宿主的 `cancel` 控制帧中止在途 handler（`AbortSignal`），结算后回 `NATIVE_CANCELLED`。
- **快照与截图按连接保留**：每条连接各自持有最新截图与最新快照；失败的截图保留上一张。

## 失败模式

`MapCuaError` 的 `code` 成为原生回复的 error code，`message` 为可操作的诊断：

| 错误码 | 含义 |
|---|---|
| `INVALID_ARGUMENT` | 上游协议会拒绝的参数、不属于本连接的 `appHandle`、未知的 `windowId`、指针/按键请求的元素目标、`useSystemInput: true`、动作参数形状错误 |
| `UNSUPPORTED_METHOD` | 地图不提供的方法：`launchApp`、`activate`、`show`、`setValue`、`selectText`、`typeText`、`paste` |
| `UNSUPPORTED_KEY` | 没有地图绑定的按键 |
| `UNSUPPORTED_ACTION` | 没有任何元素提供、或所指元素不提供的动作 |
| `SCREENSHOT_REQUIRED` | 本连接首次截图之前的坐标输入 |
| `OUTSIDE_SCREENSHOT` | 超出最新截图的绝对坐标点 |
| `STALE_SNAPSHOT` | 元素操作引用的快照已被后续读取替换、当前快照不含该元素，或 `map_use` 的观察已过期 |
| `MAP_ACTION_REFUSED` | `map_observe`/`map_use`/变更操作拒绝执行：操作预算、用户接管、观察不可用、地图服务未挂载、非 Lead 会话或非 Agent 连接 |

通道层另有固定码：`NATIVE_REQUEST`（畸形帧、非对象帧、缺失或非字符串 id）、`NATIVE_REQUEST_LIMIT`、`NATIVE_RESPONSE_LIMIT`、`NATIVE_BUSY`、`NATIVE_CANCELLED`（「观察地图后再重试输入」）；宿主端口抛出的 `MapCuaError` 按其码报告（含 `MAP_ACTION_REFUSED`、`STALE_SNAPSHOT` 等），其他异常以 `NATIVE_FAILURE` 报告并带原始消息。端口在 `act` 前检查 `signal`，已取消的请求不触达地图。

## 与 `map_use` 的关系

- `map_use` 保留为兼容面，行为不变：单动作（`pan`/`zoom`/`click`/`finish`）绑定当前 `map_observe` 的 `observation_id`，受 `mapContainer.interaction` 的 turn 起点、动作/观察/耗时预算与接管规则约束（[连续地图操作](map-container-binding.md#连续地图操作map_use)）。
- 两条路径驱动同一张实时地图。接线契约：cua 的指针与键盘动作经 `map_use` 的客户端围栏进入地图，因此候选修订接受、命中测试与用户接管（指针、滚轮、键盘、绘制、停止）对 cua 动作同样生效；cua 不新增会话事件类型，`cua` 调用经上游 `cua` 工具进入会话日志，模型可见 ⟺ 已记录成立。
- cua 相对 `map_use` 多出无障碍树与元素动作（显隐切换、缩放到图层/标注、选择底图、删除标注、窗口缩放），并从模型参数中省去逐 turn 预算与 `observation_id`——端口仍引用本连接的最新截图，过期时以 `STALE_SNAPSHOT` 拒绝。模型指导固定优先级：元素动作（`invoke`/`performAction`）先于指针输入，按键先于拖拽。

## 会话绑定规则

- 上游 CUA 运行时按 Agent 建立连接：每个 Agent 一条连接，`appHandle` 按连接签发，其他 Agent 的句柄以 `INVALID_ARGUMENT` 拒绝。
- 上游 `NativeChannelFactory` 增加可选第三参数 `agent`，`NativeClient` 把拥有连接的 Agent 交给通道工厂（登记补丁，见 [UPSTREAM.md](../UPSTREAM.md)）。接线契约：宿主端口在通道创建时经拥有者 Agent 绑定到该会话的地图，不从事件推断 Session；一条通道从不作用于另一个会话。
- 组合只允许一个 computer-use 提供方：Map 档案禁用原生桌面 CUA 行并挂载 `@map-harness/map-cua`；重新启用 `ui-cua` 或插入原生提供方行会与单提供方组合冲突（[升级说明](../../docs/upgrade-guide/v0.3.0-rc.3/map-computer-use/guide.zh.md)）。

## 证据面

- 源码面单测（无需上游构建产物）：`node --test --experimental-strip-types map/map-cua/tests/*.spec.mjs`（`pnpm --filter @map-harness/map-cua run test`），覆盖翻译、树投影、处理器、通道、表面与指导；Owner 矩阵见 [验证矩阵](verification-matrix.md#map-cua会话地图的进程内-cua-后端表面动作翻译树投影通道处理器指导)。
- 登记补丁回归：`pnpm exec vitest run packages/computer-use/cua/tests/agent-scopes.spec.ts packages/computer-use/cua/tests/native-client.spec.ts`。
- 组合链路（接线契约）：截图 → 点击 → 验证的无模型轮次浏览器验证归 composition lane（[验证矩阵](verification-matrix.md#门禁归属刷新规则与审查流程)），与 `map use` 用例同一真实 Web/ArcGIS SDK 环境；受控模型不证明真实视觉模型的决策效果。
