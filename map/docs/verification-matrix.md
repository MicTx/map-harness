# 能力→验证矩阵与门禁归属

本文是 map 层跨包验证的权威矩阵：每个领域/工程包的测试层映射、owner、focused 命令与 out-of-scope 记录，以及 snapshot/GUI/expected/benchmark/CI 门禁的归属和刷新规则。逐套件命令与发布流程见 [engineering.md](engineering.md)；本文回答的问题是「哪类行为变更必须由哪层证据击穿回归，当前哪层还没有证据、为什么」。

范围：`map/` 自有层；分层词汇沿用仓库 [docs/testing.md](../../docs/testing.md)。

## 机器门禁

`node --test map/tests/verification-matrix.spec.mjs`（已并入 `node map/bin/test.mjs`）执行以下校验，防止矩阵与树漂移：

1. 下文每个 owner 段落（`### \`<dir>/\`` 开头）必须存在，且段落内 `unit`/`integration`/`Loader`/`snapshot`/`numeric`/`perf`/`ops` 七条分层 bullet 齐全；写 `none` 的层必须给出 `none — <原因>`。
2. 文中每个反引号引用的 `map/...` 路径必须真实存在。
3. `map/**/tests/` 下每个 `*.spec.mjs`/`*.e2e.mjs` 套件文件必须至少被一个段落或回放清单引用（无未登记套件）。
4. `map/bin/test.mjs` 聚合的每个 suite 标签必须出现在本文聚合小节（runner 与文档互相钉住）。
5. 文中每条 `pnpm --filter <pkg> run <script>` / `pnpm run <script>` / `node <path>` 命令必须能解析到真实的 package.json script 或文件。

## 设施选址跨模块验收

[设施选址案例](facility-decision-acceptance.md)由 `map/tools/tests/facility-decision.spec.mjs` 验证受控网络覆盖 150/350 与 200/350、实测指标驱动的候选比较、图层图例色块/属性表/导出版本一致、真实 JSONL/SQLite 关闭后恢复及拒绝路径。`snapshots/session/map-facility-decision` 保存真实 DeepSeek Flash 的调用与报告，keyless 回放仍执行真实工具；`map/arcgis-mcp/tests/composition.e2e.mjs` 的 `spatial workflow: facility coverage comparison reaches the map, linked table and export` 用例验证 GUI 数值、联动、导出、重载和 rendered 回执，默认模型回放，`MAP_FACILITY_LIVE=1` 另验真实模型。该场景保留 DeepSeek 录制作为 `behavior-baseline`，并以独立 writer oracle 固定当前输出及请求 header；`replay.override.json` 绑定运行时身份。

同一用例还通过真实的 `run_submit` 与 `run_get` 验证增设东站后的净覆盖变化，使用 [比选摘要](../tools/tests/expected/facility-comparison.json) 核对模型文本以及重开作业库后的结果。这个增设方案与录制中两个站点分别建站的比较口径不同。

## 图层工作台跨模块验收

[图层工作台案例](layer-workbench-acceptance.md)由 `map/tools/tests/layer-workbench.spec.mjs` 验证导入确认两段、跨工具串联、导出字节 digest、目录关闭重开恢复与三类负样本（畸形零残留、过期修订拒绝、revoked 源导出拒绝）。`snapshots/session/map-layer-workbench` 保存真实 DeepSeek 的完整会话（A→E 用户任务链，检索 leg 由进程内 fixture transport 承载），keyless 回放仍执行真实工具；`map/arcgis-mcp/tests/composition.e2e.mjs` 的四条 `layer workbench:` 用例验证真实应用中的导入确认、样式/图例 chip=像素 oracle、面板回流零反馈、导出下载 digest 一致、进程重启恢复与 POI 诚实失败，`layer management` 显隐已迁移 `set-layer-state`。全链 GIF（真实服务+真实模型）产出于 gitignored `.playwright-mcp/`，披露见验收文档。

## Owner 矩阵

### `map-container/`（node 半：projection/protocol/`ctx.map` 服务）

- unit: `map/map-container/tests/artifact-route.spec.mjs` 制品下载路由（精确 `res-…@vN`/`art-…@vN` 白名单、`forSession` 授权面、格式 MIME/文件名、digest 一致字节、未知会话/未知或松散 ref/未授权/摘要不符五路 fail closed、无 Connection 不挂载）；`map/map-container/tests/tile-route.spec.mjs` 矢量瓦片路由（`GET /api/map/tiles` query/path 解析、会话隔离、外置 `dataRef` 水合、Bounded LRU 缓存、`ETag`/`304`/`204`/`400`/`404`）；`map/map-container/tests/turn-exports.spec.mjs` 对话导出元数据的调用-结果配对、批量部分成功、失败隔离、重试去重与回放稳定；`map/map-container/tests/projection.spec.mjs` 提交协议 decode/validate/settle、plain-JSON 状态、负向准入；`map/map-container/tests/observation.spec.mjs` 观察认领/提交生命周期（claim 令牌配对、早认领泊车、超时/取消/废弃、错误令牌/会话/修订拒绝、real PNG 解码准入界）与 latestObservation 折叠；来源集合严格校验默认可见 AMap 注记、显式 labels:null、零透明度隐藏源、配置漂移和 typed 失败不透传 stale；`map/map-container/tests/layer-state.spec.mjs` 三个呈现变更词（set-layer-state/set-symbol-style/set-feature-overrides）的 decode→validate→settle 正负路径、v5 版本门（v4 记录携新词/新字段只读拒绝）、撤销往返（先前可见性/符号/覆盖）、patch 组合、operationId 幂等、`feature-unknown` 零残留、imagery 层 add/remove/重放与 v8 缓存行弃置
- unit: `map/map-container/tests/basemap-state.spec.mjs` 覆盖 `set-basemap` CAS/并发/撤销、meta v8 门与 v6 兼容读取、v1–v5 对新词的只读拒绝、显式 `basemap` 默认值与旧缓存行拒绝及来源身份漂移拒绝；`map/map-container/tests/imagery-display-state.spec.mjs` 覆盖 `set-imagery-display` 默认值、CAS/幂等/撤销、meta v8 门与 v1–v7 旧变更词读取；`map/map-container/tests/source-overlay-render.spec.mjs` 覆盖早期影像在下、近期影像在上的叠放顺序与 source digest 身份；`map/map-container/tests/annotation-state.spec.mjs` 覆盖用户标记 create/update/delete/undo 折叠、宿主派生 id、v3 通知、幂等重试、补偿逆快照、feature 级 stale CAS、撤销候选超出 12 条摘要窗、checkpoint tail/full 重放、CAS 后置摘要、旧版本只读边界与模型词表保护；`map/map-container/tests/visual-proposal-protocol.spec.mjs` 覆盖候选记录有界解析、非概率自评、版本化 meta 拒绝未知版本；`map/map-container/tests/visual-proposal-math.spec.mjs` 用独立控制点证明点/线/面/bbox 四角同一 affine 变换并拒绝署名区/自交/跨经线；`map/map-container/tests/visual-change-protocol.spec.mjs` 覆盖两观察 identity、有界 history/comparison、共同视角与固定 release 日期、旧 checkpoint refold 和未知 meta 版本拒绝
- unit: `map/map-container/tests/interaction-protocol.spec.mjs` 覆盖 interaction schema、动作/观察计费、`finish` 不计动作与预算快照；`map/map-container/tests/interaction-projection.spec.mjs` 覆盖显式 turn 起点、重复/倒退 start 拒绝、20/21 尝试边界、119999/120000ms 边界、时钟回拨与请求/地图同快照；`map/map-container/tests/interaction.spec.mjs` 覆盖 claim token、early claim、服务端截止裁决、超时/取消、错误 token、有界流读取与卸载后零迟到停止通知；`map/map-container/tests/map-use-math.spec.mjs` 覆盖平移方向、锚点缩放、点击像素/署名区、WGS84 反投影、参数排他性与命中字段白名单
- unit: `map/map-container/tests/wayback-service.spec.mjs` 覆盖官方目录排序、发布日期与拍摄日期分离、局部证据、缓存及取消，并证明同日期但 provider/resolution/accuracy 不一致判 `partial`、刷新失败保留上次已验证 release、metadata 读取携带已验证目录身份且拒绝身份漂移（身份绑定各自不可变目录快照，并发新旧代交错时 in-flight 旧快照不串用新代身份，coverage 串行样本同代）；`map/map-container/tests/wayback-worker.spec.mjs` 覆盖受控 worker、瓦片失败、A-B-A 重复影像折叠、相同像素不同编码及透明像素去重、A-B-C-B 最新候选、畸形 tilemap 拒绝、目录快照漂移映射 `SOURCE_CHANGED`、256 个发布版本的请求预算、上游错误不写入宿主日志、取消与卸载，以及 transport 拒绝官方库会静默过滤的目录条目、畸形 metadata 体（含数组 `attributes`）、身份不匹配的 metadata 读取和非图片对照瓦片；`map/map-container/tests/wayback-state.spec.mjs` 覆盖固定版本恢复、比较候选持久化、权限和视窗竞态；`map/map-container/tests/wayback-source.spec.mjs` 覆盖固定 release capabilities、同源资源、五点日期与覆盖采样、缺失/unknown、取消、直调 `waybackLocal` 按 Wayback 声明预算共享总 deadline 及跨会话身份隔离。
- unit: `map/map-container/tests/source-network-proxy.spec.mjs` 覆盖显式出站代理配置（`urlEnv`/`targetResolution`、非 `DSH_` 环境名拒绝、非法值与缺环境变量拒绝）、CONNECT 仅 200 放行且拒绝无直连回退、超大响应头拒绝、stalled/abort/dispose 关闭隧道、TLS 仍按原 hostname 校验、凭据不进配置序列化/错误文本/资源 URL、未显式配置时环境 `HTTPS_PROXY` 不生效；`map/map-container/tests/ptc-projection.spec.mjs` 覆盖 `tool/ptc-dispatch-start`/`tool/ptc-dispatch` 在 `mapContainer` 与交互投影上的折叠与回放（地图变更/观察/交互/标注/markup/双时相比较/变化标记与配对/过期修订/错误拒绝）。
- integration: `map/map-container/tests/map-rig.mjs` + `plugin.spec.mjs` 真实 Session/ProjectionRegistry/plugin 挂载；`state.spec.mjs`、`default-open.spec.mjs` 视图语义；`view-policy.spec.mjs` 无密钥视图策略——底图准入与引擎键、`scaleFromZoom`/`zoomFromScale` round-trip（误差 < 1e-9）、`boundsToZoom` 全球/极小/退化/越界、`viewportSnapshotOf` 完整快照与字段缺失负例、投影视图按 scale 反推 zoom；`sources.spec.mjs` 与 `source-*.spec.mjs` 覆盖目录配置、DNS/重定向/凭据隔离、MapServer/WMTS/XYZ 适配、受限资源词汇、缓存策略与 session 绑定 route
- Loader: `map/tests/built-replay.spec.mjs` 子进程挂载 built 插件重放同一日志；`map/tests/loader-smoke.spec.mjs` 组合行
- snapshot: `snapshots/session/map-analyst-turn`（keyed 已建立，2026-09-26）：map_add_layer 的真实调用/结果与容器折叠进入录制会话；工具 schema 面经 pin 头进入 `tool-schemas.expected.json`；keyless 双模式回放绿（见「门禁归属」）
- numeric: `map/tools/tests/numeric-answers.spec.mjs` 中投影 CRS 往返与解析面积答案覆盖容器承载的 WGS84 交换格式
- perf: none — 无性能敏感路径的既定预算；归属见 out-of-scope 表
- layout: `map/map-container/tests/feature-card-anchor.spec.mjs`、`map/map-container/tests/feature-card-integration.spec.mjs`、`map/map-container/tests/feature-card-placement.spec.mjs`（卡片锚点与要素集成）、`map/map-container/tests/annotation-layout.spec.mjs`（绘制工具栏单条标注工具列与 more 菜单）、`map/map-container/tests/feature-card-layout.spec.mjs`（要素卡片头与面板头骨架一致）、`map/map-container/tests/imagery-layout.spec.mjs`（影像资源单页签区族）、`map/map-container/tests/layer-panel-layout.spec.mjs`（空态归属图层列表区）、`map/map-container/tests/unified-panel-sections.spec.mjs`（统一常驻卡片承载三个可折叠分节、无 tablist/launcher）、`map/map-container/tests/panel-drag.spec.mjs`（常驻卡片头部指针拖拽、位移阈值与边界）
- ops: `map/map-container/tests/plugin.spec.mjs` dispose/重挂载折叠语义（HMR）

- owner: map-container 包（状态与协议基础）
- command: `pnpm --filter @map-harness/map-container run test`
- suites: `map/map-container/tests/projection.spec.mjs`, `map/map-container/tests/ptc-projection.spec.mjs`, `map/map-container/tests/map-cua.spec.mjs`, `map/map-container/tests/observation.spec.mjs`, `map/map-container/tests/interaction-protocol.spec.mjs`, `map/map-container/tests/interaction-projection.spec.mjs`, `map/map-container/tests/interaction.spec.mjs`, `map/map-container/tests/map-use-math.spec.mjs`, `map/map-container/tests/layer-state.spec.mjs`, `map/map-container/tests/basemap-state.spec.mjs`, `map/map-container/tests/imagery-display-state.spec.mjs`, `map/map-container/tests/source-overlay-render.spec.mjs`, `map/map-container/tests/annotation-state.spec.mjs`, `map/map-container/tests/annotation-pending.spec.mjs`, `map/map-container/tests/sources.spec.mjs`, `map/map-container/tests/source-cache-policy.spec.mjs`, `map/map-container/tests/source-cache.spec.mjs`, `map/map-container/tests/source-image.spec.mjs`, `map/map-container/tests/source-mapserver.spec.mjs`, `map/map-container/tests/source-network.spec.mjs`, `map/map-container/tests/source-network-proxy.spec.mjs`, `map/map-container/tests/source-render-protocol.spec.mjs`, `map/map-container/tests/source-resource.spec.mjs`, `map/map-container/tests/source-route.spec.mjs`, `map/map-container/tests/source-scope.spec.mjs`, `map/map-container/tests/source-service.spec.mjs`, `map/map-container/tests/source-wmts.spec.mjs`, `map/map-container/tests/plugin.spec.mjs`, `map/map-container/tests/artifact-route.spec.mjs`, `map/map-container/tests/tile-route.spec.mjs`, `map/map-container/tests/health-route.spec.mjs`, `map/map-container/tests/turn-exports.spec.mjs`, `map/map-container/tests/occurrence.spec.mjs`, `map/map-container/tests/final-state-restore.spec.mjs`, `map/map-container/tests/view-policy.spec.mjs`, `map/map-container/tests/state.spec.mjs`, `map/map-container/tests/default-open.spec.mjs`, `map/map-container/tests/wayback-service.spec.mjs`, `map/map-container/tests/wayback-worker.spec.mjs`, `map/map-container/tests/wayback-state.spec.mjs`, `map/map-container/tests/wayback-source.spec.mjs`, `map/map-container/tests/visual-proposal-protocol.spec.mjs`, `map/map-container/tests/visual-proposal-math.spec.mjs`, `map/map-container/tests/visual-change-protocol.spec.mjs`, `map/map-container/tests/visual-change-ui.spec.mjs`, `map/map-container/tests/feature-card-anchor.spec.mjs`, `map/map-container/tests/feature-card-integration.spec.mjs`, `map/map-container/tests/feature-card-placement.spec.mjs`, `map/map-container/tests/externalized-layer.spec.mjs`
- out-of-scope: 持久化 renderedRevision 回执已于 2026-10-07 交付（occurrence 级 applied/rendered/failed，见 `map-container/` browser 半 owner 行与 [map-container-binding.md](map-container-binding.md)「渲染回执」）；浏览器真实渲染画面由 composition lane 的像素用例覆盖

### `map-container/`（browser 半：occurrence/渲染身份/view tabs/手势写通道）

- unit: `map/map-container/tests/occurrence.spec.mjs` SDK 实际相机与投影目标分离、`focusLayer` 不再强显隐藏层且 `focusFeature` 到要素 bbox（两面前置程序化静音）、数据/样式/符号/覆盖版本渲染身份、符号解析优先级顺序（override>分类>symbol>默认）、块透明度进 rgba、heatmap FeatureLayer 交换、imagery WebTileLayer 通道、删除清缓存、Multi* 拒绝、渲染回执（applied→rendered 与视图身份、迟到完成拒绝）、Esri 公共瓦片载体 `tileServers` 单域固定、瓦片失败拦截器（阈值批计、Abort 不计、成功清零、retrySource 重建载体、dispose 移除拦截器）、密集点簇角标（已放置+角标=全量、放大名称增多、角标点击 goTo 簇 bbox）（真实 occurrence + ArcGIS 构造替身 `arcgis-doubles.mjs`）；`map/map-container/tests/labeling.spec.mjs` 自动标注字段推断与截断、贪心避让（标注互不压盖、不压点符号、不出视口、变体锚点回退、上层优先）、`clusterUnplaced` 屏幕网格簇角标（已放置+角标计数覆盖全部候选、放大后名称增多、坐标缺失时无 bbox）；`map/map-container/tests/popup.spec.mjs` 属性卡片字段派生与标量文本化、内部 id 隐藏、字段数上限与省略计数、标题取标注字段、长值截断；`occurrence.spec.mjs` 另覆盖点击命中最上层数据要素（跳过标注层）、高亮联动、空白点击关闭
- unit: `map/map-container/tests/label-overlay.spec.mjs` 放置标注以指针透明的 HTML 文本绘制（微软雅黑字体栈、图层色），簇角标为覆盖层唯一可命中内容、点击回调带簇 bbox、随覆盖层隐藏，dispose 移除元素；`map/map-container/tests/viewport.spec.mjs` 实况视窗登记与路由——settled 相机报告按会话替换旧值、非法载荷拒绝且零残留；`map/map-container/tests/gcj02-tile-layer.spec.mjs` GCJ-02 影像注记瓦片纠偏的格网映射与越界拒绝
- unit: `map/map-container/tests/annotation-drawing.spec.mjs` 四类 Sketch 工具映射、点击模式、异步投影转 WGS84、临时 GraphicsLayer 挂载/移除、submitting/cancel/dispose 迟到回调隔离、提交失败可见与几何/限额负例；`map/map-container/tests/annotation-ui.spec.mjs` 标记面板状态机、行+对话框的稳定 feature-id 编辑、名称/说明/样式编辑、两步删除、撤销、导出请求、busy/cancel 防重、失败 alert 与缺用户写入面 fail closed；`map/map-container/tests/visual-proposal-ui.spec.mjs` 覆盖候选列表/来源/状态派生、原子确认与拒绝、编辑后确认保留人工修改标记、stale CAS 并发保护、重试幂等、恢复不重新请求模型或截图、键盘可达；`map/map-container/tests/visual-change-ui.spec.mjs` 覆盖双 persisted images、原子 accept/reject、stale CAS/未知 comparison/并发拒绝、恢复不写正式标记、稳定 identity、sibling actions、Enter/Space 不误触与跨分组选择保持；`map/map-container/tests/annotation-pending.spec.mjs` 歧义幂等键只在同 revision 同载荷复用
- unit: `map/map-container/tests/basemap-client.spec.mjs` 受控来源 carrier 选择、绝对同源请求重写、来源失败重试与面板 catalog 解码，禁止静默回退固定底图；`map/map-container/tests/imagery-period-ui.spec.mjs` 覆盖三行平铺列表的默认显隐、对话框内透明度与固定 release 直选（仅 catalog 请求）；`map/map-container/tests/wayback-browser.spec.mjs` 在真实 Chromium 390px 下验证三行影像列表、官方 release 直选与对话框可见控件几何
- unit: `map/arcgis-mcp/tests/wayback-evidence.spec.mjs` 检查浏览器验收证据中启动令牌、代理凭据（含用户名/Basic 编码/键名）及结构化敏感字段的脱敏、分区画面覆盖判据和临时证据目录不得位于仓库内；`map/map-container/tests/wayback-panel.spec.mjs` 覆盖目录分页、局部证据与五点采样校验、视窗变更丢弃迟到结果，以及 early/recent 一次准备而不切底图。
- integration: `map/map-container/tests/wayback-browser.spec.mjs` 在真实 Chromium 中以本地夹具验证 390px 交互、键盘和触屏、短视口滚动、日期/覆盖、错误重试与单版本；不代表官方在线服务验收。
- integration: `map/arcgis-mcp/tests/composition.e2e.mjs` 的 `wayback: the browser owns the official catalog, the host admits the first release click, and both survive a reboot offline` 使用真实 Web 宿主、Chromium 和回环 HTTPS 上游，验收宿主取不到目录时浏览器仍可后台直取、按版本核验后选择、实取固定瓦片、撤销透明度联动，以及重启后目录与已选身份恢复。
- unit: `map/map-container/tests/wayback-catalog-codec.spec.mjs` 覆盖官方目录整体校验，`map/map-container/tests/wayback-catalog.client.spec.mjs` 覆盖无凭据 Fetch、在途合并、保留最近有效目录和取消；`map/map-container/tests/wayback-release-verification.spec.mjs` 覆盖独立固定版本证据及伪造身份拒绝；`map/map-container/tests/wayback-catalog-store.spec.mjs` 覆盖 SQLite 单调升级、两个读取面独立、写入有界及重开。
- integration (live): `map/arcgis-mcp/tests/composition.e2e.mjs` 的 `wayback: real official releases drive fixed tiles, a prepared comparison, and replay restore`（`DSH_WAYBACK_LIVE=1`，经 `wayback-proxy.overlay.yml` 显式出站代理）以真实官方服务验收：北京 z15 选定固定 release、同源资源路由取回真实 `image/jpeg`（校验 JPEG/PNG magic bytes）、early/recent 双日期准备与会话持久化（notice 绑定 operationId）、进程重启恢复同一版本与「已准备发布日期」行（含关注点/zoom）；开阔海洋点（160,-30）官方 detector 返回空列表，面板显示「未找到不同的当地历史影像」且不提供对照。host 不可用时保持未完成并记录 HTTP/宿主证据，不以固定 fixture 替代；重启时浏览器向已关闭实例发起的 `remote.mux`/连接拒绝告警按 teardown 阶段过滤，network failures 必须为零，其余 console/page 错误仍须为零。
- unit: `map/map-container/tests/capture.spec.mjs` `captureView` 公开截图面——成功返回 PNG dataUrl 与 viewport 快照、相机不可读时仍出图且 viewport 为 null、无视图/已销毁视图 `no-view`、SDK 不返回 `capture-timeout`（测试缩短截止时间跑真实挂起路径）、SDK 抛错 `capture-failed` 带 detail；`map/map-container/tests/observation-capture.spec.mjs` 观察捕获事务——affine 系数由真实 toMap 控制点推导、四点独立校验、DPR/旋转/非对称 padding 修正、world-wrap/场景/无效相机无地理参考、不可读相机 kind:none、标签+署名合成、逐异步边界身份校验拒绝陈旧捕获、可见/零透明影像源政策。实际 ArcGIS SDK 校准由 `map/map-container/tests/observation-control-cases.mjs`、`map/map-container/tests/observation-controls.browser.ts`、`map/map-container/tests/observation-controls.browser-qualification.mjs` 与 `map/map-container/tests/observation-control-pixels.mjs` 驱动并保留原始截图/控制点/marker 像素
- unit: `map/map-container/tests/interaction-client.spec.mjs` 覆盖 observation fence（view/generation/revision/gesture/camera/layout）、用户接管与程序化移动的区分、claim/result/cancel 路由体；`map/map-container/tests/interaction-ui.spec.mjs` 覆盖首次动作后状态条、当前动作、停止按钮回调与窄屏可达
- unit: `map/map-container/tests/user-change.spec.mjs` 验证用户变更接纳、`set-view` v8 编解码、即时折叠及按 operationId 幂等；`map/map-container/tests/camera-persistence.spec.mjs` 验证静止相机的持久化提交；`map/map-container/tests/panel.spec.mjs` 验证面板操作、pending 结算和派生；`map/map-container/tests/gesture.spec.mjs` 验证手势归因、限频和程序化静音；`map/map-container/tests/occurrence.spec.mjs` 验证每个具体视图的相机结算、替换隔离和渲染回执顺序。
- integration: `map/arcgis-mcp/tests/composition.e2e.mjs` 用固定瓦片和模型替身跑真实 Loader、Session 与 ArcGIS，覆盖视图复用、离线提示下本机重连、最终相机和图层状态恢复、拖拽与滚轮后的视窗上报、面板用户直写、标记绘制及导出、连续观察与地图操作、自主导入、分类色块与画布像素、下载、POI 失败、`GET /api/map/health` 六平面脱敏健康检查、`> 16 KiB` 目录 GeoJSON 图层外置 `dataRef` 经 `/api/map/artifact` 浏览器水合渲染，以及 `wave3:` 用例验证会话隔离 `GET /api/map/tiles` MVT 编码/缓存（`200`/`304`/`204`/`404`）与严格 CSP 只读 `GET /api/map/mcp-apps`。共享 consumer 的代际与卸载由 `packages/api/session-controller/tests/client-apply.client.spec.ts` 验证。
- Loader: `map/tests/built-smoke.spec.mjs` `lib/client.js` closure-factory banner（Web module loader 真实消费形态）
- snapshot: `map/arcgis-mcp/tests/expected/session-map.json` 由 `spatial workflow: facility coverage comparison reaches the map, linked table and export` 真实 Web 用例消费：重放 `snapshots/session/map-facility-decision` 的已录制模型决策，执行真实工具并比对对话入口、唯一地图页签/画布/引擎与 sessionId 绑定；fixture 显式使用 controlled-lattice 和固定瓦片，不继承部署的路网供应商。像素分类仍归 `rendered pixels` 用例
- numeric: none — 浏览器半不承载解析数值；投影换算由 ArcGIS 引擎承担，归属数值语义 owner；手势观察仅携带相机摘要（display WKID 自描述），不做坐标换算声明
- perf: none — 帧预算未建立；见 out-of-scope 表
- ops: `map/map-container/tests/occurrence-lifecycle.spec.mjs` 取消加载、部分挂载失败清理和重试；`default-open.spec.mjs` 默认打开、提交后协调、重复页签收敛、会话隔离及 dispose；手势拒绝语义见 gesture.spec
- unit: `map/map-container/tests/mapbox-control-css.spec.mjs` 以官方 `mapbox-gl@3` CSS 离线副本逐字节钉住 `mapboxgl-ctrl-group` 几何（32px 按钮、4px 圆角、2px rgba 外圈、#ddd 分隔、#eee hover、#0096ff focus）与五个 `mapbox-ctrl` SVG data URI；`map/map-container/tests/mapbox-control-api.spec.mjs` 覆盖 `MapOccurrence.zoomBy`/`resetBearing`/`mapControlState` 的 no-view 拒绝、步长 clamp 与 scale 回退；`map/map-container/tests/mapbox-controls.spec.mjs` 覆盖四组控件 DOM、图标槽、相机接线、罗盘旋转与紧凑归属展开；`map/map-container/tests/mapbox-controls-mount.spec.mjs` 锁定挂载点与指针穿透；`map/map-container/tests/mapbox-controls-browser.spec.mjs` 在真实 Chromium 1280/390 下读取计算样式并真实点击缩放、罗盘与归属，另产出 `mapbox-ctrl` 截图; `map/map-container/tests/layer-panel-layout.spec.mjs` 钉住 `data-mapbox-panel-row` 的 Studio 行解剖与共享几何；`map/map-container/tests/engine-adapter.spec.mjs` 覆盖 `MapEngineRegistry`、`createArcgisEngineAdapter`、`createVectorTileHeadlessAdapter` 与 `mountMapOccurrence` 的延迟加载及无 ArcGIS 头端降级

- owner: map-container 包（browser 半）
- command: `pnpm --filter @map-harness/arcgis-mcp run test:composition`
- suites: `map/map-container/tests/panel-interactions.spec.mjs`, `map/map-container/tests/panel.spec.mjs`, `map/map-container/tests/occurrence.spec.mjs`, `map/map-container/tests/engine-adapter.spec.mjs`, `map/map-container/tests/basemap-client.spec.mjs`, `map/map-container/tests/labeling.spec.mjs`, `map/map-container/tests/popup.spec.mjs`, `map/map-container/tests/occurrence-lifecycle.spec.mjs`, `map/map-container/tests/gesture.spec.mjs`, `map/map-container/tests/state.spec.mjs`, `map/map-container/tests/default-open.spec.mjs`, `map/map-container/tests/arcgis-doubles.mjs`, `map/map-container/tests/map-theme.spec.mjs`, `map/map-container/tests/tool-cards.spec.mjs`, `map/map-container/tests/user-change.spec.mjs`, `map/map-container/tests/annotation-drawing.spec.mjs`, `map/map-container/tests/annotation-ui.spec.mjs`, `map/map-container/tests/annotation-pending.spec.mjs`, `map/map-container/tests/visual-proposal-ui.spec.mjs`, `map/map-container/tests/visual-change-ui.spec.mjs`, `map/map-container/tests/label-overlay.spec.mjs`, `map/map-container/tests/viewport.spec.mjs`, `map/map-container/tests/capture.spec.mjs`, `map/map-container/tests/observation-capture.spec.mjs`, `map/map-container/tests/interaction-client.spec.mjs`, `map/map-container/tests/interaction-ui.spec.mjs`, `map/map-container/tests/wayback-panel.spec.mjs`, `map/map-container/tests/wayback-browser.spec.mjs`, `map/map-container/tests/imagery-period-ui.spec.mjs`, `map/map-container/tests/card-audit.spec.mjs`, `map/map-container/tests/annotation-layout.spec.mjs`, `map/map-container/tests/imagery-layout.spec.mjs`
- suites (camera and restore): `map/map-container/tests/camera-persistence.spec.mjs`, `map/map-container/tests/final-state-restore.spec.mjs`
- suites (feature card): `map/map-container/tests/feature-card-anchor.spec.mjs`, `map/map-container/tests/feature-card-integration.spec.mjs`, `map/map-container/tests/feature-card-layout.spec.mjs`, `map/map-container/tests/feature-card-placement.spec.mjs`
- suites (layer panel): `map/map-container/tests/layer-panel-layout.spec.mjs`, `map/map-container/tests/panel-drag.spec.mjs`, `map/map-container/tests/unified-panel-sections.spec.mjs`
- out-of-scope: 本矩阵不覆盖 `failIfMajorPerformanceCaveat` 的严格 WebGL2 与运行前置（见 [engineering.md](engineering.md)「平台限制」）。

### `layers/`（图层呈现契约纯库：SymbolStyle/FeatureOverride/ImagerySpec/自动配色/预设）

- unit: `map/layers/tests/contract.spec.mjs` 呈现词表正负例（single 至少一几何块、heatmap 独占、非法 hex/尺寸/半径/块透明度越界、版本拒绝重 derive、override 条目/字段越界与 unknown-field、imagery 模板缺 token/非 https/带 query/userinfo/过长/非规范化存储、组名长度与控制字符、预设展开等价与透明度档位）；`map/layers/tests/palette.spec.mjs` 12 色板去重、同 id 同色、跨调用稳定、色板索引在界、shade 确定、auto 符号合法（白色光晕点、半透明面）；`map/layers/tests/semantic.spec.mjs` 语义词表逐词合法且色相互异、显式块按几何族覆盖语义块、图例读解析后的块并按数据几何收窄；`contract.spec.mjs` 另覆盖 semantic/label 可选字段正负例与旧记录版本令牌不变
- unit: `map/layers/tests/basemap.spec.mjs` 纯来源/选择记录、角色兼容性与发布/可用性边界
- integration: `map/map-container/tests/projection.spec.mjs` 折叠侧校验消费本包校验器（set-symbol-style/set-feature-overrides 路径）；`map/tools/tests/layer-tools.spec.mjs` 工具边界消费预设 resolve 与 imagery 准入
- Loader: `map/tests/topology.spec.mjs` 三条新边（map-layers→spatial-viz、map-container→map-layers、tools→map-layers）与无环验证；`map/tests/built-smoke.spec.mjs` built 入口契约（经 map-container/tools 传递）
- snapshot: none — 纯库无独立录制面；工具链路快照归 tools 行（`map-layer-styles`）
- numeric: none — 无解析数值；digest 分配是结构断言不是数值答案
- perf: none — 有界载荷（≤16 KiB）同步校验无既定预算
- ops: none — 纯库无生命周期；拒绝路径由 unit 覆盖

- owner: `@map-harness/map-layers` 包
- command: `pnpm --filter @map-harness/map-layers run test`
- suites: `map/layers/tests/contract.spec.mjs`, `map/layers/tests/basemap.spec.mjs`, `map/layers/tests/palette.spec.mjs`, `map/layers/tests/semantic.spec.mjs`

### `tools/`（map_* 容器工具 + 内部 MCP adapter）

- unit: `map/tools/tests/map-tools.spec.mjs` 工具定义/工作区绑定/错误面；`map/tools/tests/layer-tools.spec.mjs` `layer_set_state`/`layer_set_style` 真实 Session+投影链路（批量单修订、expected_revision 过期、取消零变更、预设/auto 展开与透明度档位、覆盖未知 id 拒绝、heatmap 非点/已分类拒绝、collab upsert/update 保留呈现字段、tile_url 准入与凭据/query/userinfo 拒绝、imagery 层入投影与 wire）；`map/tools/tests/catalog-chain.spec.mjs` catalog 链路（真实 catalog 服务）
- unit: `map/tools/tests/basemap-admission.spec.mjs` + `basemap-tools.spec.mjs` 覆盖模型自动化许可、目录/兼容性/并发修订检查与两个底图工具双入口语义；`basemap-tools.spec.mjs` 另覆盖 `map_set_imagery` 的省略保持、三层显隐/透明度折叠、固定 release 选择与清除、许可/参数拒绝；`map/tools/tests/mcp-tools.spec.mjs` 与 `presentation.spec.mjs` 覆盖 `map_set_imagery` 的 MCP 目录身份与展示字典；`map/tools/tests/annotation-protection.spec.mjs` 覆盖 map_draw/patch/remove/undo 与协同入口命名 `user-annotations` 的准入拒绝、annotation-only GeoJSON 导出冻结 revision/source 元数据/白名单属性与跨会话制品解析拒绝
- unit: `map/tools/tests/map-use.spec.mjs` 覆盖 `map_use` 单动作解析、observation 消费、候选接受/接管先后顺序、SDK 返回值的宿主派生、stale/非 affine/来源拒绝、中途撤权、默认截图拒绝、动作/观察预算、伪造通知、旧/未来缓存重折叠、checkpoint/full replay 与 `finish` 边界；`map/tools/tests/visual-observation.spec.mjs` 覆盖 `map_observe` 每 turn 观察预算，并锁定默认可见 AMap 注记的完整来源列表、截图授权与部署 capturePolicy 分离、隐藏/零透明来源不参与、显式 labels-off 不继承默认授权、来源配置 typed 失败和附件保存后配置 drift；`map/tools/tests/map-markup.spec.mjs` 覆盖 `map_markup` 的会话/观察配对、持久附件摘要复核、独立 WGS84 投影、跨会话/过期/非 affine/恶意输入拒绝、一次折叠与重复结果零残留；`map/tools/tests/visual-change-tools.spec.mjs` 用 sharp 真 PNG 覆盖双图顺序、固定 release/来源/sha256 复核、共同 affine、comparison/candidate meta、单一候选上限、取消/伪造字节/未知 comparison/重复批次不落盘
- unit: `map/tools/tests/refine-tools.spec.mjs` 覆盖 `map_refine_aoi`：真实足迹替换矩形候选并按排序选取与署名，空结果与来源失败保留原候选，目录身份行与 map change 许可一致；`map/tools/tests/tool-discovery.spec.mjs` 覆盖单源参数 schema 导出、`compact`/`full` 工具面切换、`compact` 顶级 schema 字节上限（<=35,000 B）、`spatial_tool_search`/`spatial_tool_call` 检索与代理分派、teammate 写护栏解包以及四组空间投影对代理调用的等价折叠
- integration: `map/arcgis-mcp/tests/arcgis-mcp.spec.mjs` catalog↔handler、execution token 绑定；`map/tools/tests/run-tools.spec.mjs` run_submit/get/cancel 链路（真实 catalog+accessibility 服务；`properties.id` 绑定、跨资源位置回退、显式 id 冲突拒绝、`run_get` 具名计算诊断）；`map/tools/tests/layer-workbench.spec.mjs` 跨工具联动链（导入确认两段→resolve→成层→样式/状态→导出 digest→保存→关闭重开恢复；畸形导入零残留、过期修订拒绝、revoked 源导出拒绝）；`map/tools/tests/ptc-team-concurrency.spec.mjs` 真实 `NodePtcRuntime`/`AgentLoop`/`TeamService`/`SubagentRuntime`/投影上的并发 `map_run_code` 与 Agent Team teammate 只读 Lead 地图访问/Lead 独占写入隔离
- Loader: `map/tests/loader-smoke.spec.mjs` native 工具面组合；`map/tests/built-smoke.spec.mjs` `tools/lib/mcp.js` 入口
- snapshot: `snapshots/session/map-analyst-turn`（keyed 已建立）：map_* 工具 schema 全量进入录制 pin 头，map_add_layer 真实调用链录制并 keyless 回放（见「门禁归属」）
- snapshot: `map/tools/tests/expected/map-use.json` 由 `map-use.spec.mjs` 的真实 Session 调用固定相机候选输出，明确 `status: candidate` 和 `rendered: false`；不是模型视觉决策录制
- numeric: none — map_* 为状态变更语义，无数值答案；几何数值归 geo_* 行
- perf: none — 无性能敏感路径；见 out-of-scope 表
- ops: `map/arcgis-mcp/tests/lifecycle.spec.mjs` 取消 barrier/dispose quiescence/teammate 写入护栏与嵌套允许路径

- owner: map-tools 包
- command: `pnpm --filter @map-harness/map-tools run test`
- suites: `map/tools/tests/map-tools.spec.mjs`, `map/tools/tests/basemap-admission.spec.mjs`, `map/tools/tests/basemap-tools.spec.mjs`, `map/tools/tests/annotation-protection.spec.mjs`, `map/tools/tests/presentation.spec.mjs`, `map/tools/tests/layer-tools.spec.mjs`, `map/tools/tests/layer-workbench.spec.mjs`, `map/tools/tests/mcp-tools.spec.mjs`, `map/tools/tests/catalog-chain.spec.mjs`, `map/tools/tests/import-csv.spec.mjs`, `map/tools/tests/import-kml.spec.mjs`, `map/tools/tests/import-shapefile.spec.mjs`, `map/tools/tests/import-admission.spec.mjs`, `map/tools/tests/data-import.spec.mjs`, `map/tools/tests/data-serialization.spec.mjs`, `map/tools/tests/data-export.spec.mjs`, `map/tools/tests/data-discovery.spec.mjs`, `map/tools/tests/online-discovery.spec.mjs`, `map/tools/tests/online-discovery-live.spec.mjs`, `map/tools/tests/catalog-merge.spec.mjs`, `map/tools/tests/map-workflow.spec.mjs`, `map/tools/tests/source-method-parity.spec.mjs`, `map/tools/tests/visual-observation.spec.mjs`, `map/tools/tests/map-use.spec.mjs`, `map/tools/tests/map-markup.spec.mjs`, `map/tools/tests/visual-change-tools.spec.mjs`, `map/tools/tests/spatial-workflow.spec.mjs`, `map/tools/tests/geo.spec.mjs`, `map/tools/tests/numeric-answers.spec.mjs`, `map/tools/tests/run-tools.spec.mjs`, `map/tools/tests/stat-tools.spec.mjs`, `map/tools/tests/viz-tools.spec.mjs`, `map/tools/tests/capability-index.spec.mjs`, `map/tools/tests/ptc-team-concurrency.spec.mjs`, `map/tools/tests/tool-discovery.spec.mjs`, `map/tools/tests/externalized-layer-tools.spec.mjs`
- out-of-scope: 向量检索、外部知识图谱和独立语义服务（当前只覆盖关系表、关键词/别名检索与现有 `catalog_resolve` 接线）

### `tools/`（geo_* 空间分析与数值）

- unit: `map/tools/tests/geo.spec.mjs` 工具行为/资源限流/错误码；`map/tools/tests/numeric-answers.spec.mjs` 解析答案与独立实现对照
- integration: `map/arcgis-mcp/tests/arcgis-mcp.spec.mjs` 经 MCP dispatch 的 geo 调用
- Loader: `map/tests/built-replay.spec.mjs` + composition e2e（真实 app 全链）
- snapshot: `snapshots/session/map-analyst-turn`（keyed 已建立）：geo_buffer 版本化 ref 分支的真实成功 content（area/bbox/limitations/artifact 元数据）录制在案并 keyless 回放；其余 geo 工具 schema 在 pin 头
- numeric: `map/tools/tests/numeric-answers.spec.mjs` 解析面积/洞/共边/经线弧长/Steiner 缓冲/CRS 往返，容差预写
- perf: none — Turf 计算在资源限流内同步完成；无独立预算
- ops: `map/arcgis-mcp/tests/lifecycle.spec.mjs` geo 在途取消/dispose

- owner: map-tools 包（数值语义的现行实现面）
- command: `pnpm --filter @map-harness/map-tools run test`
- suites: `map/tools/tests/geo.spec.mjs`, `map/tools/tests/numeric-answers.spec.mjs`
- out-of-scope: Point/LineString 求面积改为拒绝、边界接触拓扑判定（数值语义审计项）——模型可见语义变更，归 map-tools 数值语义 owner 并需快照级证据；本包以「published limitations 披露守卫」钉住现状

### `arcgis-mcp/`（进程内 MCP server/provider）

- unit: `map/arcgis-mcp/tests/arcgis-mcp.spec.mjs` catalog 注册/未知重复缺失拒绝/transport；`map/arcgis-mcp/tests/visual-change-mcp-fixture.mjs` 以两份真实 PNG 与两条已接受 Wayback observation 支撑 `map_compare_views` 的 runtime.service 真调用，断言 MCP content 恰有两个按 before/after 排列的 `resource_link`；`map/arcgis-mcp/tests/visual-change-live.spec.mjs` 锁住显式开关、spec decision、model/budget/authority 双闸门及未授权时 relay/browser/模型图片零副作用，不把默认 skip 冒充真模型理解
- unit: `map/arcgis-mcp/tests/map-use-live.spec.mjs` 对真实模型验收的记录代理验证SSE终止前/后断流的相反判定，并验证点击oracle使用fixture多边形而非固定半径圆
- unit: `map/arcgis-mcp/tests/map-use-replay.spec.mjs` 校验完整会话派生、观察身份配对、过期与伪造结果拒绝；`map/arcgis-mcp/tests/mcp-apps.spec.mjs` 覆盖 SEP-1865 `ui://map-harness/map-state-viewer` MCP 资源注册/读取、`GET /api/map/mcp-apps` 清单/HTML 与严格 CSP 头，以及只读工具桥拒绝所有地图写/变更工具
- integration: `composition.e2e.mjs` 的 `map use: render-wait` 用瓦片加载barrier保持已接受修订未rendered，证明省略expected_revision的观察不会提前提交截图，释放后才发布新修订图像；工具单测补齐来源/候选/接管后版本区别、旧结果文本重放及turn截止对较长捕获窗口的约束
- integration: `map/arcgis-mcp/tests/composition.e2e.mjs` 的 `map use replay:` 从隔离的受控模型原生 Session 派生脚本，在第二个真实客户端核对图像摘要、修订、控制点、点击与重启恢复；该测试不证明真实模型视觉决策，也不是仓库持久 recorded-session snapshot
- integration: 同上 execution token 绑定真实 `ToolExecution` 会话；`lifecycle.spec.mjs` 真实插件挂载；`map/arcgis-mcp/tests/composition.e2e.mjs` 的 `map observation` 用例通过测试 Loader、真实 ArcGIS SDK、生成瓦片与 fixture-owned 本地模型验证 revision 0/2 截图及原生 inline image tool_result，`map basemap` 用例验证受控来源、面板注记、模型状态读取与第二 Loader replay
- integration (keyless): `map/arcgis-mcp/tests/composition.e2e.mjs` 的 `map compare`/`map change` 目录用例在真实 Web Loader 的主模型请求里核对两工具挂载及其 schema；`map/arcgis-mcp/tests/arcgis-mcp.spec.mjs` 用 runtime.service 真调用验证 `map_compare_views` 的两个 `resource_link`。不向模型发送第二张图，不声称双图视觉语义或真模型理解；双图 live 需单独授权
- integration (opt-in): `map/arcgis-mcp/tests/composition.e2e.mjs` 的 `visual change live` 用例仅当 `MAP_VISUAL_CHANGE_LIVE=1` 且 spec decision 与 model/budget/authority env 镜像一致时启动；`map/arcgis-mcp/tests/visual-change-live-fixture.mjs` 在隔离 home/workspace seed 两条真实持久化 observation 与两张 PNG，模型可见四步采集工具与两个比较工具，但 guard 只允许执行 `map_compare_views` → `map_mark_changes`，seed-only 报告不声称同一次 live 完成采集链；记录 relay/upstream/events、两张图 hash 和 usage。未授权时保持零副作用；该 lane 不能由 keyless fixture 或 MCP resource_link 替代
- Loader: `map/tests/loader-smoke.spec.mjs` `arcgis-mcp` 行组合；`map/tests/built-smoke.spec.mjs` built 入口
- snapshot: `snapshots/session/map-analyst-turn`（keyed 已建立）：内部 ArcGIS MCP dispatch 承载的 map_*/geo_* 调用随录制会话走真实 tools/call→tools/list 链路并 keyless 回放；`snapshots/web/map-use-session`（web lane 已建立，2026-11-08）：真实浏览器 + map-web bundle 录制的完整 Session 含真实 `map_observe`/`map_use` 调用，keyless 回放经 `replay.override.json` 的 `{{fromRequest}}` 把动态 observation_id 绑定到当次请求与已录修订，图像字节与修订逐项断言
- numeric: none — 纯协议/transport 层
- perf: none — 进程内 transport 无既定预算
- ops: `map/arcgis-mcp/tests/lifecycle.spec.mjs` dispose quiescence/重挂载/幂等
- integration: `map/arcgis-mcp/tests/map-use-live-fixture.mjs` 与 `map/arcgis-mcp/tests/map-use-live-guard.mjs` 支撑显式授权的 `map use live:` 场景；五布局真实视觉决策、空白消融、停止/预算反应、上游图像哈希和请求身份、工具白名单、独立SDK顶点点击oracle。命令与隔离规则见[ArcGIS MCP](arcgis-mcp.md#真实视觉验收)

- owner: arcgis-mcp 包
- command: `pnpm --filter @map-harness/arcgis-mcp run test`
- suites: `map/arcgis-mcp/tests/arcgis-mcp.spec.mjs`, `map/arcgis-mcp/tests/lifecycle.spec.mjs`, `map/arcgis-mcp/tests/mcp-apps.spec.mjs`, `map/arcgis-mcp/tests/map-use-live.spec.mjs`, `map/arcgis-mcp/tests/map-use-replay.spec.mjs`
- out-of-scope: 已部署远程端点运维

### `map-cua/`（会话地图的进程内 CUA 后端：表面/动作翻译/树投影/通道/处理器/指导）

- unit: `map/map-cua/tests/surface.spec.mjs` 覆盖应用、窗口与能力构建器（`listApps` 唯一运行中记录、`findApps` 空查询与大小写不敏感部分匹配、`getApp` 本连接句柄与固定 64 位十六进制 consent 身份、`listWindows` 给定边界与未知 Space 成员、能力报告 `platform: 'map'`/窗口键盘范围/服务方法且不含桌面专属操作）；`map/map-cua/tests/actions.spec.mjs` 覆盖 `translateOperation`：绝对像素直通、相对千分比向下取整且不超最后一像素、首次截图前两种模式均 `SCREENSHOT_REQUIRED`、越界 `OUTSIDE_SCREENSHOT`、拖拽两点同模式并携带时长/步数、滚轮行数 ±10 且全零拒绝、双击仅左键、`toggleMouse` 必填按钮与方向、按键经绑定解析且事件形式带方向、每个绑定键效果与未绑定键 `UNSUPPORTED_KEY`、`translateTreeOptions` 类型与原生上限范围、作用域/坐标字段缺失或错型 `INVALID_ARGUMENT`、指针与按键输入拒绝元素目标与 `useSystemInput`、未服务方法 `UNSUPPORTED_METHOD`；`map/map-cua/tests/tree.spec.mjs` 覆盖 `projectMapTree` 大纲（窗口、相机、底图、图层可见性与要素数、标注、选择）、稀疏快照回退 id、元素 id 不透明/跨快照稳定/快照内唯一且不含地图 id（含重复 id 加盐）、每类元素的动作与 `invoke` 默认动作、`details` 行、`maxElements`/`maxDepth` 分别截断并报告、长选择摘要、`listActionsOf`/`describeElementAction` 的 `STALE_SNAPSHOT`/`UNSUPPORTED_ACTION` 绑定与拒绝、`actionSchemaOf` 的布尔参数 schema、`diffOutline`、`isMapJsonValue`、`resolveMapTreeOptions` 默认值；`map/map-cua/tests/handler.spec.mjs` 覆盖 `createMapHandler` 的观察→动作→验证流程、发现方法与 `getApp` 拒绝其他选择器、翻译码透传、元素动作绑定最新读取（替换后的快照为 stale）、`showDiff` 与应用级读取无窗口、外来/缺失句柄与未知窗口拒绝、端口拒绝码透传与失败截图保留上一张、每连接独立句柄与相同能力、端口结算后报告 signal 中止；`map/map-cua/tests/channel.spec.mjs` 覆盖换行 JSON 分帧与请求 id 回显、无 params 与 `prepare` 忽略、跨写入分帧、`MapCuaError` 码透传与其他拒绝 `NATIVE_FAILURE`、单请求在途 `NATIVE_BUSY`、`cancel` 控制帧经 `AbortSignal` 中止并回 `NATIVE_CANCELLED`（含忽略中止的 handler 与完成后取消）、请求帧超限 `NATIVE_REQUEST_LIMIT` 与跨写入超限帧丢弃到换行、响应超限替换为 `NATIVE_RESPONSE_LIMIT`、畸形帧 `NATIVE_REQUEST` 不停通道、`close()` 幂等与 `waitForClose` 等待在途结算、stdin 结束后写入忽略、接入上游流角色；`map/map-cua/tests/guidance.spec.mjs` 覆盖 raw/standalone 指导文本的调用形式、每个绑定键、未支持操作与仅服务方法；`map/map-cua/tests/call-scope.spec.mjs` 覆盖嵌套子调用作用域（缺失/存在作用域、命名空间子调用 id、拒绝越界、成功/失败的 `tool/ptc-dispatch` 数据与 `dispatchMapTool` 结果）；`map/map-cua/tests/ports.spec.mjs` 覆盖宿主端口（截图分发与附件读取、不完备图像拒绝、点击/平移/拖拽/滚轮/按键映射、元素修订检查、停止交互、teammate/无 owner、树投影）
- integration: none — 宿主端口（截图/动作/快照）由接线侧的真实地图服务提供，本包只以注入端口验证；组合链路证据归 `map-container/` 行与 composition lane
- Loader: none — 本包是 `CuaBackend` 库，没有自己的 Loader 行；持有端口的提供方插件经上游 `installCua` 挂载它
- snapshot: none — 本包不产生会话事件；`cua` 调用经上游 `cua` 工具进入会话日志，map 自有场景不因本包改写
- numeric: none — 无数值计算路径；相对千分比到像素的确定性缩放由 `actions.spec.mjs` 断言
- perf: none — 无性能敏感路径的既定预算；进程内 PassThrough 通道无 I/O 等待
- ops: none — 无持久状态与运维面；`disposeNative` 为空操作

- owner: map-cua 包
- command: `pnpm --filter @map-harness/map-cua run test`
- suites: `map/map-cua/tests/actions.spec.mjs`, `map/map-cua/tests/call-scope.spec.mjs`, `map/map-cua/tests/channel.spec.mjs`, `map/map-cua/tests/guidance.spec.mjs`, `map/map-cua/tests/handler.spec.mjs`, `map/map-cua/tests/ports.spec.mjs`, `map/map-cua/tests/surface.spec.mjs`, `map/map-cua/tests/tree.spec.mjs`
- out-of-scope: 上游 `NativeChannelFactory` 的 `agent` 参数补丁由上游包自己的套件验证（`packages/computer-use/cua/tests/agent-scopes.spec.ts`，登记于 [UPSTREAM.md](../UPSTREAM.md)）

### `community/`（社区版地图插件发布物：host/client bundle 与离线 HTML）

- unit: `map/community/tests/host.spec.mjs` 无网络无凭据运行 host bundle（视图/搜索工具注册、坐标与 CRS 提示、失败提示脱敏）；`map/community/tests/view.spec.mjs` 在隔离 VM 中执行 client bundle（注册/渲染入口签名）
- integration: `map/community/tests/distribution.spec.mjs` 打包清单/字节/市场索引/版本引擎与 Git 源固定；`map/community/tests/web.e2e.mjs` built CLI + Playwright 启动隔离 Web profile 的端到端回放
- Loader: `map/community/tests/distribution.spec.mjs` 插件包 `cordis.patch.yml` 仅插入 `dsh-plugin-map` 行
- snapshot: none — 发布物无模型-会话快照；端到端行为由 `map/community/tests/web.e2e.mjs` 断言
- numeric: none — 渲染与搜索仅透传几何数值，无本地数值预算
- perf: none — 发布包大小由打包清单字节断言承担，无运行时预算
- ops: `map/community/tests/distribution.spec.mjs` 隔离 staging/打包/索引生成；`map/community/tests/web.e2e.mjs` 隔离 profile 启动与清理

- owner: community 插件发布物
- command: `node --test map/community/tests/distribution.spec.mjs`
- suites: `map/community/tests/distribution.spec.mjs`, `map/community/tests/host.spec.mjs`, `map/community/tests/view.spec.mjs`, `map/community/tests/web.e2e.mjs`
- out-of-scope: `web.e2e.mjs` 是浏览器发布回放，保持在聚合外的独立 lane

### `client-ui-brand/`（侧栏品牌行）

- unit: `map/client-ui-brand/tests/brand.spec.mjs` 品牌槽位注册、`MapHarnessMark`/`MapHarnessName` 渲染、社区版双语标签与 React externalize 检查
- integration: `map/arcgis-mcp/tests/composition.e2e.mjs` 品牌行渲染
- Loader: `map/tests/built-smoke.spec.mjs` built 入口契约（host stub 的空 apply 保持 row 存活）
- snapshot: none — UI 文案变化归 locale 字典与 composition 证据
- numeric: none — 品牌行不承载几何或统计数值
- perf: none — 静态文案行，无运行时预算
- ops: none — 无生命周期路径；卸载随 fiber

- owner: client-ui-brand 包
- command: `pnpm --filter @map-harness/client-ui-brand run test`
- suites: `map/client-ui-brand/tests/brand.spec.mjs`（聚合标签 `client-ui-brand package tests (brand slots/edition)`）, `map/tests/built-smoke.spec.mjs`, `map/arcgis-mcp/tests/composition.e2e.mjs`
- out-of-scope: 品牌视觉像素级验证

### `lbs-keyring/`（LBS 密钥池与选择策略）

- unit: `map/lbs-keyring/tests/policy.spec.mjs` 引用语法与上限、文档校验、三模式选取、冷却跳过与状态投影；`map/lbs-keyring/tests/service.spec.mjs` 宿主服务按模式解析、游标持久化、零密钥泄漏
- integration: `map/ui-settings-lbs/tests/pool-model.spec.mjs`、`map/ui-settings-lbs/tests/pool-controller.spec.mjs` 设置页池投影与编辑；`map/spatial-accessibility/tests/pool-selection.spec.mjs`、`map/spatial-connect/tests/pool-selection.spec.mjs`、`map/map-container/tests/pool-selection.spec.mjs` 三个消费方按模式选取与单 key 回退
- Loader: `map/tests/loader-smoke.spec.mjs` `--dump-config` 断言 `map-lbs-keyring` 行；`map/tests/built-smoke.spec.mjs` 命名插件导出与声明 JSDoc
- snapshot: none — 密钥值不进入 session 或模型可见输出，池状态由设置命名空间与本地 store 驱动
- numeric: none — 本包不承载几何或统计数值，仅受每家槽位上限与 describe 批上限约束
- perf: none — 每次操作一次 credentials.describe 与一次 settings.mutate，无独立运行时预算
- ops: `map/tests/topology.spec.mjs` 包集合与引用边；`map/tests/build-exports.spec.mjs` 导出与源平面导入；`map/tests/directory-layout.spec.mjs` 目录登记

- owner: lbs-keyring 包
- command: `pnpm --filter @map-harness/lbs-keyring run test`
- suites: `map/lbs-keyring/tests/policy.spec.mjs`, `map/lbs-keyring/tests/service.spec.mjs`（聚合标签 `lbs-keyring package tests (policy/service)`）, `map/tests/topology.spec.mjs`, `map/tests/loader-smoke.spec.mjs`
- out-of-scope: 厂商在线密钥有效性校验（由供应商端点凭据测试承担）

### `ui-settings-lbs/`（LBS 密钥设置页）

- unit: `map/ui-settings-lbs/tests/controller.client.spec.mjs` 六供应商引用、批量 describe、staged key 写入、清除、拒绝写与刷新；`map/ui-settings-lbs/tests/pool-model.spec.mjs` 池投影、逐槽位状态与结构编辑；`map/ui-settings-lbs/tests/pool-controller.spec.mjs` 命名空间订阅、暂存写入、清除与拒绝路径；`map/ui-settings-lbs/tests/locales.spec.mjs` zh/en 字典奇偶与模式/供应商文案
- integration: `map/tests/topology.spec.mjs` patch 行、wrapper 链接集与 build 聚合包集合交叉校验
- Loader: `map/tests/loader-smoke.spec.mjs` `--dump-config` 断言 `map-ui-settings-lbs` 行与 profile 链接集；`map/tests/built-smoke.spec.mjs` host stub 与 closure-factory 浏览器入口
- snapshot: none — 凭据值不进入 session 或模型可见输出，页面状态由本地 store 驱动
- numeric: none — 设置页不承载几何或统计数值
- perf: none — 静态设置表单，无运行时预算
- ops: `map/tests/built-smoke.spec.mjs` built 入口契约；卸载随 fiber 释放 form model 订阅

- owner: ui-settings-lbs 包
- command: `pnpm --filter @map-harness/ui-settings-lbs run test`
- suites: `map/ui-settings-lbs/tests/controller.client.spec.mjs`, `map/ui-settings-lbs/tests/pool-model.spec.mjs`, `map/ui-settings-lbs/tests/pool-controller.spec.mjs`, `map/ui-settings-lbs/tests/locales.spec.mjs`（聚合标签 `ui-settings-lbs package tests (controller/form credentials)`）, `map/tests/loader-smoke.spec.mjs`, `map/tests/topology.spec.mjs`
- out-of-scope: 各 LBS 供应商在线密钥校验（由供应商端点凭据测试承担）

### `profiles/`（map-web bundle 组合面）

- unit: none — 声明式 patch，无运行时逻辑
- integration: `map/tests/topology.spec.mjs` patch 行 ⊆ wrapper 链接集交叉校验
- Loader: `map/tests/loader-smoke.spec.mjs` 真实 Launcher `--dump-config`：map host insert 行集与 map-analyst 声明、禁用行（官方品牌、终端/浏览器侧栏、root PTC executor）、root native executor 启用、`agent-team` 默认启用（`defaultEnabled: true`）、`preset-ptc` 启用共存、profile 链接与 preset 安装
- snapshot: none — 组合面变化由 Loader smoke 的确定性断言承担
- numeric: none — patch 组合不承载数值
- perf: none — 声明式组合无运行时预算
- ops: `map/tests/loader-smoke.spec.mjs` 缺 built 产物 fast-fail、`DSH_TOOLS_MODE` 逃逸拒绝

- owner: map-web bundle（profiles/map-web）
- command: `node map/bin/test.mjs`
- suites: `map/tests/loader-smoke.spec.mjs`, `map/tests/topology.spec.mjs`
- out-of-scope: 用户根 `cordis.patch.yml` 叠加组合（用户环境差异，Loader 语义归上游）

### `presets/`（map-analyst agent preset）

- unit: none — 声明式组合
- integration: `map/tests/topology.spec.mjs` preset 行解析到 workspace 包 exports 子路径
- Loader: `map/tests/loader-smoke.spec.mjs` 安装断言（`~/.agent-presets/map-analyst`，含 `tool-jobs` 与隔离 `delegation` 组）与非 map-analyst roster 组合断言（standard/ptc/minimal/cordis 均启用在位、`agent-team` 默认启用、registry 默认钉定 map-analyst）；`map/arcgis-mcp/tests/lifecycle.spec.mjs` provider 缺失 activation 报错
- snapshot: none — 同上（组合断言由 Loader smoke 承担）
- numeric: none — preset 组合不承载数值
- perf: none — 声明式组合无运行时预算
- ops: `map/arcgis-mcp/tests/lifecycle.spec.mjs` 挂载/卸载/重挂载

- owner: presets/map-analyst（用户根组合）
- command: `node map/bin/test.mjs`
- suites: `map/tests/loader-smoke.spec.mjs`, `map/arcgis-mcp/tests/lifecycle.spec.mjs`
- out-of-scope: 非 map-analyst preset 的会话级行为面（上游所有；roster 组合面已由 Loader lane 验证）

### `bin/`（wrapper 与构建/测试聚合）

- unit: `map/bin/public-links.spec.mjs` 公开链接门禁；`map/bin/public-release.spec.mjs` 公开快照发布流程与隐私校验；`map/bin/public-snapshot.spec.mjs` 公开快照端到端构建门禁（需联网查远程 ref 与大树 staging）
- integration: `map/tests/topology.spec.mjs` wrapper 链接集 = 构建集聚合 ∪ map-web
- Loader: `map/tests/loader-smoke.spec.mjs` 真实 wrapper 启动/ relocated fast-fail
- snapshot: none — 无模型可见面
- numeric: none — 包装器不承载数值
- perf: none — 构建时长无预算门禁
- ops: `map/tests/built-smoke.spec.mjs` built 产物/JSDoc 门禁；`map/tests/built-replay.spec.mjs` 子进程重放

- owner: bin 包装器与聚合脚本
- command: `node map/bin/test.mjs --build`
- suites: `map/bin/public-links.spec.mjs`, `map/bin/public-release.spec.mjs`, `map/bin/public-snapshot.spec.mjs`, `map/tests/built-smoke.spec.mjs`, `map/tests/built-replay.spec.mjs`, `map/tests/loader-smoke.spec.mjs`, `map/tests/topology.spec.mjs`
- out-of-scope: win32 `shell: true` 路径的行为矩阵（上游 CI platform matrix 拥有）；`map/bin/public-snapshot.spec.mjs` 需联网查远程 ref 与全仓库大树 staging，不在默认 `node map/bin/test.mjs` 聚合内

### `tests/`（map 级工程门禁）

- unit: 自身即检查——`map/tests/topology.spec.mjs`、`map/tests/build-exports.spec.mjs` 纯源平面扫描；`map/tests/installation-docs.spec.mjs` 安装文档权威性（唯一 installation.md、独立默认根/唯一覆盖/错误码/portable/managed/import 覆盖、旧默认仅限迁移章节、命令与脚本一致、发布公开文档一致，并含校验器负向对照）
- integration: `map/tests/directory-layout.spec.mjs` home 段/临时目录/存储权限/插件环境根登记门禁；`map/tests/reliability.spec.mjs` 资源可靠性约定门禁；`map/tests/web-service-launcher.spec.mjs` 原生包校验与 POSIX/Windows 入口；`map/tests/web-service-onboarding.spec.mjs` 真实 PTY 隐藏输入、凭据持久化、HTTP 页面与 SIGTERM 进程清理；`map/tests/verification-matrix.spec.mjs` 本矩阵一致性；`map/tests/glm-deepseek-parity.spec.mjs` GLM 网关与官方 DeepSeek 双语料只读结构对比（等价性论证的结构级证据，见「GLM 网关与官方 DeepSeek 的等价性论证」节）；独立实例门禁见下方 `map standalone instance gates` 聚合 lane：`instance-home`/`instance-launch`/`instance-lock`/`installation-support`/`install-manifest`/`runtime-payload`/`native-bundle-imports`/`browser-storage-scope`/`browser-scope-consumers`/`managed-install`/`legacy-import`/`portable-isolation` 与真实隔离 e2e `install-isolation.e2e.mjs`
- Loader: `map/tests/loader-smoke.spec.mjs`、`map/tests/built-replay.spec.mjs`
- snapshot: none — 门禁不录制；结构级 keyless 证据由 map parity lane 维护（`node --test map/tests/glm-deepseek-parity.spec.mjs`）
- numeric: none — 数值归 tools 行；结构对比的合规率/一致性计数是结构断言不是几何数值
- perf: none — 无性能预算；归属见 out-of-scope 表
- ops: 全部门禁以退出码结算，不自报通过

- owner: map/tests（本包与后续包共用的门禁层）
- command: `node map/bin/test.mjs`
- suites: `map/tests/topology.spec.mjs`, `map/tests/build-exports.spec.mjs`, `map/tests/reliability.spec.mjs`, `map/tests/verification-matrix.spec.mjs`, `map/tests/glm-deepseek-parity.spec.mjs`, `map/tests/built-replay.spec.mjs`, `map/tests/built-smoke.spec.mjs`, `map/tests/loader-smoke.spec.mjs`, `map/tests/web-service-onboarding.spec.mjs`, `map/tests/installation-docs.spec.mjs`, `map/tests/instance-home.spec.mjs`, `map/tests/instance-launch.spec.mjs`, `map/tests/instance-lock.spec.mjs`, `map/tests/installation-support.spec.mjs`, `map/tests/install-manifest.spec.mjs`, `map/tests/runtime-payload.spec.mjs`, `map/tests/native-bundle-imports.spec.mjs`, `map/tests/browser-storage-scope.spec.mjs`, `map/tests/browser-scope-consumers.spec.mjs`, `map/tests/managed-install.spec.mjs`, `map/tests/legacy-import.spec.mjs`, `map/tests/portable-isolation.spec.mjs`, `map/tests/install-isolation.e2e.mjs`
- out-of-scope: 上游聚合门禁（lint strict override、doc-sync、hygiene、coverage）扫描 `packages/`/`apps/`/`docs/`，不含 `map/`；map 层以本目录门禁 + per-package `tsc -b` 等价覆盖

### `spatial-storage/`（存储迁移/备份/引用保护/清理）

- unit: `map/spatial-storage/tests/gc.spec.mjs` 已发布版本 GC——reader pin（幂等/拒绝/保护边呈现）、release 终结（幂等/未知目标/非字节 kind 拒绝）、回收（并发读写时保留文件、提交前拒绝与回滚、提交失败归位、回收区异常）、过期计划与读者保护复核、回收后拒绝登记、未释放零引用不回收、会话引用边保护、并发 lease-held、备份恢复搬迁后标记与相对路径可解析；`map/spatial-storage/tests/migrate.spec.mjs` 迁移阶梯（forward/幂等/失败回滚/dry-run 只读/未来版本拒绝/checksum）；`map/spatial-storage/tests/recovery.spec.mjs` 缺文件/digest 不符/权限变化/未来版本/无父 fork 的分层报告；`map/spatial-storage/tests/sessions.spec.mjs` 会话库布局（路径方案/`invalid-session-id` 拒绝/逐库迁移与 backup-before-write/清单从 sessions/ 派生并跳过外来项/显式 drop 单库删除且不跟随符号链接/根级旧共享库不读不删）；`map/spatial-storage/tests/duckdb.spec.mjs` 每会话隔离 `spatial.duckdb`（0700/0600 权限、离线零网络 SQL+Parquet、符号链接拒绝与 close 静止排水）
- integration: `map/spatial-storage/tests/cleanup-recovery.spec.mjs` 核对提交前后进程中断、重复恢复、不同库隔离、并发清理和旧版回收文件。只读检查区分待回滚事务和仍在写入的事务，覆盖查询间中断、摘要读取前文件被移走、邻库巡检和迁移预演。备份恢复用例核对目标库版本读取中断后新复制的文件仍可用，重试保留已有内容。
- integration: `map/spatial-storage/tests/backup.spec.mjs` bundle staging→verify→publish 与分层恢复（不覆盖、冲突保留、恢复到新位置后引用可解析、旧 Session 字节不变）；`map/spatial-storage/tests/lifecycle.spec.mjs` 引用图保护/清理 TOCTOU/活动写入保护；`map/spatial-storage/tests/session-lifecycle.spec.mjs` 每会话生命周期（首用建库/逐库 SIGKILL 崩溃回滚且邻居不动/恢复扫描按库/staging 与孤儿清理仅在本库/默认全保留 + 显式 drop）
- Loader: `map/tests/topology.spec.mjs` 依赖方向；`map/tests/build-exports.spec.mjs` 运行时包出口清单；纯库无独立 plugin 行，由 `spatial-catalog` 挂载其 per-session SQLite/DuckDB 能力并在 `map/tests/loader-smoke.spec.mjs` 验证 profile 链接集
- snapshot: none — 无模型可见/协议可见输出；报告均为程序化 API 返回值
- numeric: none — sha256/字节计数为确定性 fixture，不承载几何数值语义
- perf: none — 本地单写者无既定预算；见 out-of-scope 表
- ops: `map/spatial-storage/tests/migrate.spec.mjs` SIGKILL 崩溃 fixture（子进程步骤中途死亡→该步整体回滚→重跑续升）；`map/spatial-storage/tests/lifecycle.spec.mjs` 并发清理 lease 互斥

- owner: @map-harness/spatial-storage 包
- command: `pnpm --filter @map-harness/spatial-storage run test`
- suites: `map/spatial-storage/tests/cleanup-recovery.spec.mjs`, `map/spatial-storage/tests/gc.spec.mjs`, `map/spatial-storage/tests/migrate.spec.mjs`, `map/spatial-storage/tests/backup.spec.mjs`, `map/spatial-storage/tests/lifecycle.spec.mjs`, `map/spatial-storage/tests/recovery.spec.mjs`, `map/spatial-storage/tests/sessions.spec.mjs`, `map/spatial-storage/tests/session-lifecycle.spec.mjs`, `map/spatial-storage/tests/duckdb.spec.mjs`, `map/spatial-storage/tests/mvt.spec.mjs`
- out-of-scope: 跨网络/对象存储备份与密钥轮换（部署包扩展）。

### `spatial-catalog/`（版本化目录/不可变导入/产物发布/store 服务）

- unit: `map/spatial-catalog/tests/catalog.spec.mjs` 事务发布阶梯（staging→校验→摘要→原子 version+featureRefs+intent）、(logical,version) 唯一约束、失败回滚、预算拒绝、digest 篡改拒绝、授权过滤（未授权不泄露存在性、撤权显式不可用）、featureRef 确定性；`map/spatial-catalog/tests/semantic.spec.mjs` 定义版本递增、别名/适用域检索、授权过滤、检索上限与未知绑定拒绝；`map/spatial-catalog/tests/governance.spec.mjs` 治理契约（主体/敏感度格/最小权限派生）、ACL 判定矩阵、grant 版本单调、撤权/tombstone/恢复、审计 trail、缓存域隔离与撤权竞态、语义绑定治理、session 对象 fork 继承；`map/spatial-catalog/tests/governance-tenant-recall.spec.mjs` 租户与召回面：租户隔离判定不泄露存在性、租户键控 grant 版本互不影响、单租户默认与既有行为一致、开库拒绝他租户行、配置 fail loud、副本登记幂等有界、`recallCopies` 按对象/租户范围记录并逐副本审计、被召回副本具名拒绝且文案含边界句、未登记副本不可达、fork 副本登记与召回拒 fork、跨租户与召回两类负样本独立可辨；`map/spatial-catalog/tests/session-isolation.spec.mjs` 会话库隔离（跨会话 ref `CATALOG_NOT_FOUND` 不泄露存在性、多会话并发开库互不干扰、视图拒绝他 session 身份与非法 session id、审计/发布配对逐库、fork 不放宽资源可见性）
- integration: `map/tools/tests/data-discovery.spec.mjs` 元数据发现→精确解析与真实 MCP 派发，原生 CRS/有效期/分页、授权/撤权/召回/会话隔离、head 不回退及模型可见 Session 结果快照；`map/tools/tests/catalog-chain.spec.mjs` 真实 catalog 服务 + projection 配对：register→resolve→ref 选择第二点→artifact 发布→版本化图层→retryOf 只取回已发布对象；path/ref 互斥、selector 错误、源覆写不改变旧版本；`map/tools/tests/governance-entries.spec.mjs` 撤权后 resolve/显示/执行/导出/retry 全入口拒绝与发布域 clamp、审计归属；召回后同矩阵全入口 `GOVERNANCE_RECALLED` 具名拒绝、map_save 回执召回边界句与 copy-limit 独立可辨、display/export 副本登记可查
- Loader: `map/tests/loader-smoke.spec.mjs` `spatial-catalog` insert 行与链接集；`map/tests/topology.spec.mjs` 依赖方向（tools→spatial-catalog→spatial-storage）
- snapshot: `snapshots/session/map-analyst-turn`（keyed 已建立）：catalog_register（资源名→确定性 res ref）与 catalog_resolve（feature refs）的真实 content 录制在案并 keyless 回放（readPoint/readAt 与 art-* ref 由快照 identity 归一化为 token）；geo_buffer 发布的 artifact 元数据同场景覆盖
- numeric: `map/spatial-catalog/tests/catalog.spec.mjs` sha256 摘要/字节计数/extent 确定性 fixture；`map/tools/tests/numeric-answers.spec.mjs` 承载几何数值语义
- perf: none — 本地单写者无既定预算；`maxStoreBytes` 为部署 Config，磁盘满以 `CATALOG_STORE_FULL` 拒绝（见 out-of-scope 表）
- ops: `map/tools/tests/catalog-chain.spec.mjs` map_save 文件/目录/Session flush 各自故障独立报告（accepted 状态保留）；`map/spatial-storage/tests/migrate.spec.mjs` SIGKILL 崩溃回滚对现行 schema 阶梯成立

- owner: `@map-harness/spatial-catalog` 包
- command: `pnpm --filter @map-harness/spatial-catalog run test`
- suites: `map/spatial-catalog/tests/catalog.spec.mjs`, `map/spatial-catalog/tests/semantic.spec.mjs`, `map/spatial-catalog/tests/governance.spec.mjs`, `map/spatial-catalog/tests/governance-tenant-recall.spec.mjs`, `map/spatial-catalog/tests/session-isolation.spec.mjs`, `map/tools/tests/catalog-chain.spec.mjs`, `map/tools/tests/governance-entries.spec.mjs`
- out-of-scope: 跨存储 DB namespace（PostGIS）；不受本项目治理的外部副本物理删除（副本召回仅阻止登记副本经受控入口继续使用，见 [spatial-governance.md](spatial-governance.md)）。多租户 ACL 与受治理副本召回由上述 unit/integration 覆盖；已发布版本 GC 由 `spatial-storage/` 拥有。

### `spatial-context/`（owner：DecisionFrame/上下文注入/方法卡/预算）

- unit: `map/spatial-context/tests/frame.spec.mjs` 来源权限（仅真实 user/message 可改目标）、plan 冲突检查、有界记录；`map/spatial-context/tests/budget.spec.mjs` 预算 preflight/不可重置/补救上限；`map/spatial-context/tests/method-discovery.spec.mjs` 十一张方法卡的按需发现（含单图 visual-candidates 与双图 visual-change-candidates）、数据前提、单位、限制与停止条件，负例拒绝缓冲冒充路网、未知 CRS、无分母率与相关冒充因果；双图卡用排他顺序证据锁住单图请求不会误选两期链路，且不把发布日当拍摄日
- unit: `map/spatial-context/tests/basemap-context.spec.mjs` 验证基础/注记标题进入快照、两个底图工具与两个双图比较工具计入框架工具表、未确认变化候选行不冒充已确认变化；`map/spatial-context/tests/observation-pruning.spec.mjs` 验证 `agent/pre-step` 对 superseded `map_observe` 内联图像的确定性 `image/offload` 剪枝、增量游标零全表重扫、活跃 `map_compare_views` 图对与 `user/message` 图像豁免以及幂等重放
- integration: `map/spatial-context/tests/projection.spec.mjs` 真实 Session 折叠（goal/plan/证据/资源/注入/预算）+ 与 map-tools producer codec 的 parity；`map/spatial-context/tests/snapshot.spec.mjs` 基线/增量组成、digest 去重、方法卡选择、停止建议
- Loader: `map/tests/loader-smoke.spec.mjs` `spatial-context` insert 行 + `spatial-context/agent` preset 行；`map/tests/built-smoke.spec.mjs` built `index.js`/`agent.js` 入口契约；`map/tests/topology.spec.mjs` 依赖方向（tools→spatial-context→map-container）
- snapshot: `map/spatial-context/tests/loop.spec.mjs` keyless 真实 loop 模型请求快照（mock adapter 断言实际请求内嵌的基线/增量文本）；`snapshots/session/map-analyst-turn`（keyed 已建立）：预注入器（`spatial-context/agent`）在录制组合内，基线+增量注入文本随录制会话 keyless 逐字节回放——墙钟 elapsed 预算行、随体 digest 与被其字宽牵动的 context 计数由快照 identity 层归一化为 `{{elapsed}}`/`{{digest:n}}`/`{{contextBytes}}` 占位，其余预算计数保持回归可见（见「门禁归属」）
- numeric: none — 上下文注入不承载几何数值
- perf: none — 成本记录而非硬门禁；预算为硬计数/字节/时间限制
- ops: `map/spatial-context/tests/loop.spec.mjs` 取消/空首步/reject 不自启不预提交、compaction 后同 goal 重建基线、fork 重放预算、Host 重载与磁盘恢复、目录撤权审计
- performance: `map/spatial-context/tests/visible-snapshots.spec.mjs` 检查已构建入口的追加扫描、解析次数与旧快照解析兼容性

- owner: `@map-harness/spatial-context` 包
- command: `pnpm --filter @map-harness/spatial-context run test`
- suites: `map/spatial-context/tests/frame.spec.mjs`, `map/spatial-context/tests/budget.spec.mjs`, `map/spatial-context/tests/method-discovery.spec.mjs`, `map/spatial-context/tests/basemap-context.spec.mjs`, `map/spatial-context/tests/projection.spec.mjs`, `map/spatial-context/tests/snapshot.spec.mjs`, `map/spatial-context/tests/loop.spec.mjs`, `map/spatial-context/tests/visible-snapshots.spec.mjs`, `map/spatial-context/tests/observation-pruning.spec.mjs`
- out-of-scope: 自然语言授权判定器（明确不建）；真实供应商费用计费（预算只作估算记录）


### `spatial-accessibility/`（owner：可达性契约/provider/run 存储/覆盖/候选比较/高德、天地图、天地图浏览器SDK、Mapbox、百度、腾讯 adapter）

- unit: `map/spatial-accessibility/tests/contract.spec.mjs` 外延嵌套/时间窗/阻抗/容量/入口/候选边界校验与直线探索标记；`map/spatial-accessibility/tests/runs.spec.mjs` run 生命周期（durable 先于 worker、去重/冲突、取消/完成竞争、孤儿裁决、quiescence）；`map/spatial-accessibility/tests/provider-config.spec.mjs` 网络源 Config/凭据面（七项已配置源、六家 credential-ref env 名默认、可选 `baseUrl` 透传与非法根拒绝、未知 id 与缺凭据响亮失败、凭据不进配置序列化/错误文本/networkRef）
- integration: `map/spatial-accessibility/tests/network.spec.mjs` 受控 provider（route/serviceArea 定价、barrier、分页、故障码、expansion 内 abort）；`map/spatial-accessibility/tests/amap.spec.mjs`、`tianditu.spec.mjs`、`mapbox.spec.mjs`、`baidu.spec.mjs`、`tencent.spec.mjs` 五家 adapter fixture 契约（各自 wire 解析、错误映射、收缩面、取消与凭据卫生；天地图另有界格网服务区采样——成功区/空结果剔除/权限中止/取消检查点/超限拒绝）；`map/spatial-accessibility/tests/metrics.spec.mjs` + `compare.spec.mjs` 覆盖与比较（解析格网、守恒、容量、partial/empty、权重敏感性、固定 revision 导出）；`map/spatial-accessibility/tests/vendor-contract.spec.mjs` 五家厂商契约门禁 key-activated lane（跨界/分页缺失/取消/无效 key 四类 + 真实定价面；无对应 env 各自跳过 exit 0，同断言集受控双跑恒绿）；`map/spatial-accessibility/tests/tianditu-sdk.spec.mjs` 天地图浏览器SDK provider（授权/stub降级/权限拒绝/超时/取消/缺字段解析、凭据只进页面体不进URL与错误文本、loopback页面服务器释放）；`map/tools/tests/run-tools.spec.mjs` 真实 catalog+run 服务+projection 的 submit/get/cancel/retryOf 链路，外加 `properties.id` 绑定、跨资源位置回退、显式 id 冲突拒绝与 `run_get` 具名计算诊断
- Loader: `map/tests/loader-smoke.spec.mjs` `spatial-accessibility` insert 行、链接集与 store 根 `dshHomePath('accessibility-store')`；`map/tests/built-smoke.spec.mjs` built `index.js` 入口契约
- snapshot: `snapshots/session/map-facility-decision` 录制两次 run_submit/run_get 的真实覆盖结果；`snapshots/session/map-lbs-denied` 录制真实百度授权拒绝，回放只替换外部HTTP，断言failed/PERMISSION_DENIED、空metrics及终态不继续轮询。`snapshots/session/map-analyst-turn` pin头收录run工具schema。取消和其他供应商失败仍由focused tests覆盖。
- numeric: `map/spatial-accessibility/tests/metrics.spec.mjs` 解析格网手算答案（180/380 覆盖、容量 100/150 溢出、守恒恒等式）；`map/spatial-accessibility/tests/gcj02.spec.mjs` 独立坐标向量、近似反算容差与域外不偏移；百度fixture钉住WGS84输入、GCJ输出转换、150行截断不可判完整；高德/百度networkRef为@2。
- perf: `map/spatial-accessibility/tests/compare.spec.mjs` 验证每入口、每时段只读取一次及作业隔离。`map/tools/tests/facility-decision.perf.mjs` 对照服务区读取和人口定位次数、比选与导出摘要。单次高德服务区读取仍受 `AMAP_MAX_LATTICE_NODES` 限制。
- ops: `map/spatial-accessibility/tests/runs.spec.mjs` worker 静止 dispose、死 epoch 孤儿裁决、restore 场景 sweepOrphans；`map/spatial-accessibility/tests/network.spec.mjs` provider abort checkpoint；五家 adapter suite 覆盖传输内 abort 与调用间取消检查点

- owner: `@map-harness/spatial-accessibility` 包
- command: `pnpm --filter @map-harness/spatial-accessibility run test`
- suites: `map/spatial-accessibility/tests/gcj02.spec.mjs`, `map/spatial-accessibility/tests/contract.spec.mjs`, `map/spatial-accessibility/tests/network.spec.mjs`, `map/spatial-accessibility/tests/provider-config.spec.mjs`, `map/spatial-accessibility/tests/amap.spec.mjs`, `map/spatial-accessibility/tests/tianditu.spec.mjs`, `map/spatial-accessibility/tests/tianditu-sdk.spec.mjs`, `map/spatial-accessibility/tests/tianditu-sdk-live.spec.mjs`, `map/spatial-accessibility/tests/mapbox.spec.mjs`, `map/spatial-accessibility/tests/baidu.spec.mjs`, `map/spatial-accessibility/tests/tencent.spec.mjs`, `map/spatial-accessibility/tests/vendor-contract.spec.mjs`, `map/spatial-accessibility/tests/runs.spec.mjs`, `map/spatial-accessibility/tests/metrics.spec.mjs`, `map/spatial-accessibility/tests/compare.spec.mjs`, `map/spatial-accessibility/tests/credential-refresh.spec.mjs`
- out-of-scope: 五家真实 API 复验为 key-activated lane（用户填凭据后运行 `map/spatial-accessibility/tests/vendor-contract.spec.mjs`，对应 env 为 `AMAP_API_KEY`、`TIANDITU_API_KEY`、`MAPBOX_ACCESS_TOKEN`、`BAIDU_API_KEY`、`TENCENT_MAP_KEY`）；天地图浏览器SDK真实授权为 key-activated lane（`map/spatial-accessibility/tests/tianditu-sdk-live.spec.mjs`，env `TIANDITU_SDK_KEY`；2026-10-12 实测浏览器端 Key 经 JS API 驾车授权成立（时长/距离/折线经 `getDuration`/`getDistance`/`getPath` 实录）；加载器服务类为 onload 后两阶段注入，页面等待至多 10 秒再判 stub；百度 JS API verify 通过但服务层在此环境不派发请求——维护者裁决百度非 LBS 验收门禁，天地图双通道为基线，百度保留可选源）；组合选址全局优化由 `@map-harness/spatial-decision` 拥有；取消/百度240以外供应商失败的模型行为录制尚未覆盖，覆盖成功链见设施选址案例。

### `spatial-statistics/`（owner：统计契约/置换检验/时空模式/证据谱系）

- unit: `map/spatial-statistics/tests/contract.spec.mjs` spec 校验（一次返回全部 issue、时间前推/嵌套/词表拒绝）与摘要确定性；`map/spatial-statistics/tests/stats.spec.mjs` Moran/LISA/Gi\* 对照独立稠密实现、9! 全枚举核对置换机制、Cliff–Ord 大样本收敛、种子逐位复现、not_applicable 拒绝（常数场/单元不足/零邻居/孤岛）；`map/spatial-statistics/tests/weights-scale.spec.mjs` 球面空间网格邻居索引对照朴素 $O(N^2)$ 逐位相等（聚簇/跨日界线/高纬/极区）及万点亚秒与 DuckDB 表加载
- integration: `map/spatial-statistics/tests/patterns.spec.mjs` change/cluster/flow 解析答案（缺窗 unknown、迟到排除、稀疏拒绝、DBSCAN 精确分配、断链不插补、留出漂移/Jaccard 手算）；`map/spatial-statistics/tests/evidence.spec.mjs` 谱系分组不重复计证据、多尺度阶梯逐档重算与符号分歧公开、图例域从冻结结果一次性导出
- Loader: `map/tests/loader-smoke.spec.mjs` wrapper 链接集含 `spatial-statistics`；`map/tests/built-smoke.spec.mjs` built `index.js` 入口契约与生成声明 JSDoc
- snapshot: `snapshots/session/map-analyst-turn` pin 头收录 stats_*/pattern_* schema（模型可见面）；统计 content 行为未录制，由 focused spec 继续（见「门禁归属」通道边界）
- numeric: `map/spatial-statistics/tests/stats.spec.mjs`（解析小样例 + 独立稠密实现 1e-12/1e-9 + 9! 全枚举 + 闭式离散度四路对照）；`map/tools/tests/stat-tools.spec.mjs` 端到端数值（分区均值、梯度 I、格网 delta、流计数）
- perf: none — 有界表（≤5000 单元）同步计算无既定预算；大矩阵走 artifact 引用不进 meta
- ops: `map/tools/tests/stat-tools.spec.mjs` 配对缺失/非适用输入/无效 spec 的拒绝路径（同时支持嵌套 dispatch）、not_applicable 不发布 artifact、meta 经 codec 解码

- owner: `@map-harness/spatial-statistics` 包
- command: `pnpm --filter @map-harness/spatial-statistics run test`
- suites: `map/spatial-statistics/tests/contract.spec.mjs`, `map/spatial-statistics/tests/stats.spec.mjs`, `map/spatial-statistics/tests/patterns.spec.mjs`, `map/spatial-statistics/tests/evidence.spec.mjs`, `map/spatial-statistics/tests/weights-scale.spec.mjs`, `map/tools/tests/stat-tools.spec.mjs`
- out-of-scope: 外部成熟统计 provider 接入（后续阶段；工作区内无该依赖，根 lockfile 变更超出 map 层边界）；栅格 zonal 与服务器大数据分块（负载证据具备后引入）；本包 content 行为流录制（keyed 通道已建立，schema 面在 `snapshots/session/map-analyst-turn`，见「门禁归属」）

### `spatial-decision/`（owner：归因/预测/方案优化契约与计算）

- unit: `map/spatial-decision/tests/contract.spec.mjs` 三 spec 族校验（一次返回全部 issue、方法版本快照、设计/特征前置互斥、键序无关摘要）；`map/spatial-decision/tests/linalg.spec.mjs` Student-t/正态分位数对照 R `qt()`/`qnorm()` 公开值（1e-9）、不完全 Beta 闭式与对称恒等、OLS 手算系统与奇异拒绝
- integration: `map/spatial-decision/tests/attribution.spec.mjs` association/explain 解析答案与诚实拒绝；`map/spatial-decision/tests/causal.spec.mjs` 平衡设计恢复真值达 causal、失衡/重叠/干扰/缺设计/无变异分别具名降级、DiD 手算 delta + Welch 区间；`map/spatial-decision/tests/forecast.spec.mjs` 时间前推留出胜过 naive 基线、threshold/quadratic-ridge 解析样例与序列化往返、concurrent 特征在 validate/predict 拒绝（泄漏失败响亮）、域外/漂移具名、独立第二实现逐指标复算；`map/spatial-decision/tests/optimize.spec.mjs` 手算目标、不可行候选具名、默认情景标记、权重扰动翻转、容量/预算/平局确定性、global 枚举域与上界拒绝
- Loader: `map/tests/loader-smoke.spec.mjs` wrapper 链接集含 `spatial-decision`；`map/tests/built-smoke.spec.mjs` built 入口契约
- snapshot: `snapshots/session/map-facility-decision` 录制 scenario_compare 的实测覆盖输入、排名与超预算候选拒绝；`snapshots/session/map-analyst-turn` pin 头收录 attribution_*/forecast_*/scenario_*/location_* schema。归因/预测/选址分配的 content 行为仍由 focused spec 覆盖。
- numeric: `map/spatial-decision/tests/*.spec.mjs`（公开分位数表 + 解析小样例 + 独立第二实现复算）；`map/tools/tests/decision-model-tools.spec.mjs` 端到端数值（平衡设计效应 5、DiD delta 8、趋势延续 74、quadratic-ridge 元数据、覆盖 30/40 与 global 枚举摘要）
- perf: `map/spatial-decision/tests/optimize.spec.mjs` 检查坐标读取量和扰动结果。`node map/tools/tests/facility-decision.perf.mjs` 使用构建产物对照贪心与有界全局求解，详见[计时范围与复算方法](facility-decision-acceptance.md#performance)。
- ops: `map/tools/tests/decision-model-tools.spec.mjs` 配对缺失/无效 spec/concurrent 特征的拒绝路径、not_applicable/unknown/partial 诚实状态、meta 经 codec 解码、`scenario_compare` 无资源输入不发布不配对

- owner: `@map-harness/spatial-decision` 包
- command: `pnpm --filter @map-harness/spatial-decision run test`
- suites: `map/spatial-decision/tests/contract.spec.mjs`, `map/spatial-decision/tests/linalg.spec.mjs`, `map/spatial-decision/tests/attribution.spec.mjs`, `map/spatial-decision/tests/causal.spec.mjs`, `map/spatial-decision/tests/forecast.spec.mjs`, `map/spatial-decision/tests/optimize.spec.mjs`, `map/tools/tests/decision-model-tools.spec.mjs`
- out-of-scope: 未观测混杂的机器排除（机器校验只报告条件）；连续/混合整数求解器、树集成/SVM/神经网络、核方法、大规模分布式训练与实时反馈评价（独立发布条件）；设施选址案例以外的工具 content 行为流录制（schema 面在 `snapshots/session/map-analyst-turn`）

### `spatial-viz/`（可视化工作台 owner：样式契约/分类/时间轴/联动导出）

- unit: `map/spatial-viz/tests/schema.spec.mjs` 独立类型目录和 JSON Schema/语义拒绝；`map/spatial-viz/tests/profile.spec.mjs` 真实值、同行比值、原型键与窗口；`map/spatial-viz/tests/routing.spec.mjs` 场景排他、几何、资源身份和未支持方法；`map/spatial-viz/tests/stream-aggregate.spec.mjs` 流式扫描（跨块逐特征相等/unicode 与嵌套数组/字节上限/截断/形状拒绝）与格网聚合（手算格号与求和/确定性/增量等于批量/上限与参数拒绝）；`map/spatial-viz/tests/contract.spec.mjs` 样式词表/量纲括号规则/断点单调/版本再生/时区与窗口校验、图例派生；`map/spatial-viz/tests/classify.spec.mjs` 秩中点 quantile/等距/诚实收缩/半开类/具名缺测越界/比值测量/尺寸分级/统一分类域
- integration: `map/tools/tests/viz-recommend.spec.mjs` 真实 projection/catalog/MCP 选型、隔离和撤回拒绝；`map/spatial-viz/tests/timeline.spec.mjs` UTC 与 Asia/Shanghai 日历帧、缺测帧不插补、播放暂停步进状态机确定性；`map/spatial-viz/tests/linked.spec.mjs` 图例分箱复用、共享筛选摘要、选择语义、分页属性行、固定 revision 导出冻结；`map/spatial-viz/tests/browser.spec.mjs` browser 入口不依赖 host 计算
- Loader: `map/tests/loader-smoke.spec.mjs` wrapper 链接集含 `spatial-viz`；`map/tests/built-smoke.spec.mjs` built 入口契约
- snapshot: `snapshots/session/map-visualization-routing` 经真实 dsh 录制方法推荐与 unsupported 拒绝；`map/tools/tests/expected/viz-recommend.json` 固定模型结果；`snapshots/session/map-facility-decision` 录制 viz_classify 的人口分级、样式身份及保存报告并 keyless 回放；`snapshots/session/map-analyst-turn` pin 头收录 viz_* schema。其余可视化工具 content 仍由 focused spec 覆盖。
- numeric: `map/spatial-viz/tests/classify.spec.mjs` 解析断点（0..99 quantile-4 → 24.5/49.5/74.5；并集域等距断点 17.5/35/52.5）与比值 fixture；`map/tools/tests/viz-tools.spec.mjs` 端到端断点/类计数/比值域
- perf: none — 有界表（≤5000 行、≤2000 帧）同步计算无既定预算
- ops: `map/tools/tests/viz-tools.spec.mjs` 发布配对、未知图层/常量字段/无时间来源/manual 断点缺来源的拒绝路径；`map/map-container/tests/projection.spec.mjs` set-style 折叠与只读拒绝

- owner: `@map-harness/spatial-viz` 包（可视化工作台）
- command: `pnpm --filter @map-harness/spatial-viz run test`
- suites: `map/spatial-viz/tests/schema.spec.mjs`, `map/spatial-viz/tests/profile.spec.mjs`, `map/spatial-viz/tests/routing.spec.mjs`, `map/tools/tests/viz-recommend.spec.mjs`, `map/spatial-viz/tests/contract.spec.mjs`, `map/spatial-viz/tests/classify.spec.mjs`, `map/spatial-viz/tests/stream-aggregate.spec.mjs`, `map/spatial-viz/tests/timeline.spec.mjs`, `map/spatial-viz/tests/linked.spec.mjs`, `map/spatial-viz/tests/browser.spec.mjs`, `map/tools/tests/viz-tools.spec.mjs`
- out-of-scope: 3D 复杂样式与远程瓦片服务（本包提供流式精确分级及格网聚合显示层，不承诺瓦片服务部署，见 [spatial-viz.md](spatial-viz.md)）；设施选址案例以外的工具 content 行为流录制（schema 面在 `snapshots/session/map-analyst-turn`）

### `spatial-collab/`（协同提交 owner：写者身份/串行提交/冲突差异/补偿撤销/写者生命周期）

- unit: `map/spatial-collab/tests/contract.spec.mjs` patch 词表 fixture（同层更新/删除/排序/重复 patch、边界与坐标拒绝、幂等 id 稳定）；`map/spatial-collab/tests/lifecycle.spec.mjs` 写者 join/断线/重连/授权/释放与 in-flight 静止、dispose 等待 open gate
- integration: `map/spatial-collab/tests/engine.spec.mjs` 串行提交引擎（expectedRevision CAS 一段完成、per-op 期望冲突、删除不自动重放、全有全无、重复 operation id 幂等重放、`protectedLayerIds` 命中 `user-annotations` 的 `layer_protected` 拒绝、并发 barrier：后写者读旧基冲突后显式重读、undo verdict matched/already-undone/changed 与多步撤销链）；`map/tools/tests/collab-tools.spec.mjs` 真实 commit 协议端到端（handler 提案不落图、fold 一次折叠+审计账本+fold 侧 duplicate-op 守卫、写者显式身份/权限撤销/断线重连、多步撤销各自新 revision、冲突撤销不改图、恢复后审计与 undo 目标一致）
- Loader: `map/tests/loader-smoke.spec.mjs` `spatial-collab` insert 行与 profile 链接集；`map/tests/topology.spec.mjs` 依赖方向（map-tools→spatial-collab、spatial-collab 零 map 依赖）
- snapshot: `snapshots/session/map-analyst-turn` pin 头收录 map_apply_patch/map_undo schema（模型可见面）；冲突/幂等响应由 collab-tools.spec 结构断言承担；collab content 行为未录制（见「门禁归属」通道边界）
- numeric: `map/spatial-collab/tests/engine.spec.mjs` ledger 界界（200 条入界后 72..199 保留）；`map/tools/tests/collab-tools.spec.mjs` revision 计数逐次 +1（patch 原子一段）与 undo 链 revision 4/5/6
- perf: none — 有界 patch（≤8 ops）与有界账本（≤32 条）同步计算无既定预算
- ops: `map/spatial-collab/tests/lifecycle.spec.mjs` release 在 in-flight handler 持 gate 时不结算、dispose 等待全部 gate；`map/tools/tests/collab-tools.spec.mjs` 权限撤销/断线/重连后的提交拒绝路径

- owner: `@map-harness/spatial-collab` 包（协同提交与撤销）
- command: `pnpm --filter @map-harness/spatial-collab run test`
- suites: `map/spatial-collab/tests/contract.spec.mjs`, `map/spatial-collab/tests/engine.spec.mjs`, `map/spatial-collab/tests/lifecycle.spec.mjs`, `map/tools/tests/collab-tools.spec.mjs`
- out-of-scope: 分布式锁/CRDT/离线合并（单独评估）；回滚外部产物（明确不承诺）。浏览器手势写通道由 `map-container/` 拥有，通过会话队列提交，不是协同库的输入监听职责。

### `spatial-terrain/`（地形与视线 owner：垂直元数据/版本绑定/采样视线/有界地形预览）

- unit: `map/spatial-terrain/tests/contract.spec.mjs` 版本化 TerrainSpec 词表 fixture（垂直 datum/units/epoch/CRS 缺失逐项具名拒绝、障碍 ref 冲突、控制点词表、grid 洞/重复点拒绝、双线性插值、显示降采样）；`map/spatial-terrain/tests/los.spec.mjs` 解析视线 fixture（分段线性山脊穿越点、匀坡掠射线、曲率解析穿越与折射翻转、建筑/体素遮挡、误差预算内 indeterminate、越界/超采样拒绝）；`map/spatial-terrain/tests/viewshed.spec.mjs` 面域可视域（中央山体手算可见/受阻与阴影带、格网确定性、radius/targets 上限拒绝、off-surface outside 计数、观测点离面拒绝）
- integration: `map/tools/tests/terrain-tools.spec.mjs` 真实 catalog+投影端到端（terrain_add_layer 有界预览折叠与版本重绑、geo_line_of_sight 解析答案与 artifact 发布、terrain_viewshed 面域 artifact 与 tallies 及 radius/targets 拒绝、垂直元数据缺失拒绝先于读取、TERRAIN_VERSION_CONFLICT 显示-分析版本一致门、控制点门、取消与拒绝零发布）；`map/map-container/tests/terrain-display.spec.mjs` terrain 层折叠（当前 meta 版本门、surfaceRef 一致性、旧版本只读拒绝）与 occurrence 渲染身份（revision 进 token、z 高程、2D/3D 同记录、卸载清 token）
- Loader: `map/tests/loader-smoke.spec.mjs` profile 链接集（`spatial-terrain`）；`map/tests/topology.spec.mjs` 依赖方向（map-tools→spatial-terrain、spatial-terrain 零 map 依赖）
- snapshot: `snapshots/session/map-analyst-turn` pin 头收录 terrain_add_layer/geo_line_of_sight schema（模型可见面）；verdict/revision/vertical 元数据由 terrain-tools.spec 结构断言承担；terrain content 行为未录制（见「门禁归属」通道边界）
- numeric: `map/spatial-terrain/tests/los.spec.mjs` 全部解析对照（山脊穿越 333.3 m→首采样 350 m、曲率穿越解析点±60、掠射线 indeterminate 带=声明不确定度）；`map/tools/tests/terrain-tools.spec.mjs` 斜距/水平距解析值（hypot(1000,10)）与首障距离/样本序号
- perf: none — 有界网格（≤65536 点）与有界采样（≤maxSamples）同步计算无既定预算
- ops: `map/tools/tests/terrain-tools.spec.mjs` 取消在途调用不发布、拒绝调用不发布；`map/map-container/tests/terrain-display.spec.mjs` 卸载清图形与 revision token

- owner: `@map-harness/spatial-terrain` 包（地形/视线分析与显示身份）
- command: `pnpm --filter @map-harness/spatial-terrain run test`
- suites: `map/spatial-terrain/tests/contract.spec.mjs`, `map/spatial-terrain/tests/los.spec.mjs`, `map/spatial-terrain/tests/viewshed.spec.mjs`, `map/tools/tests/terrain-tools.spec.mjs`, `map/map-container/tests/terrain-display.spec.mjs`
- out-of-scope: 大栅格 viewshed/实时地形/多传感器融合（由规模包与外部数据通道承接）；真实 3D 地形 draping 渲染画面（composition lane 断言 DOM/工具链，不断言渲染像素）。

### `spatial-realtime/`（实时流 owner：三钟分离/去重/watermark 窗口/背压/checkpoint/物化）

- unit: `map/spatial-realtime/tests/contract.spec.mjs` spec 与场景词表 fixture（重复/乱序/迟到/断线线序 fixture、逐项越界具名拒绝、修订摘要钉定）；`map/spatial-realtime/tests/runtime.spec.mjs` 去重计数、watermark 关窗、迟到追加修订不动旧版、修订账本超界具名丢弃、限速配额、缓冲背压、开放窗口上界、保留驱逐、缺口 `empty` 物化、暂停/继续、确定性重放、三钟与 lag 可见；`map/spatial-realtime/tests/checkpoint.spec.mjs` 续跑与不间断逐字段相等、重投递去重、篡改摘要/游标/计数器逐码拒绝、超界 checkpoint 拒绝编码、导出摘要钉定与固定报告不改写
- integration: `map/tools/tests/stream-tools.spec.mjs` 真实 catalog+投影端到端（stream_open 绑定精确场景版本折叠实时层、stream_advance 加总汇总与折叠、pause/resume 具名冲突、stream_materialize 经配对发布产物并翻转最终态、崩溃恢复幂等不重复发布、取消/未知/未配对嵌套零折叠零发布）
- Loader: `map/tests/loader-smoke.spec.mjs` profile 链接集含 `spatial-realtime`；`map/tests/topology.spec.mjs` 依赖方向（map-container→spatial-realtime、map-tools→spatial-realtime、spatial-realtime 零 map 依赖）；`map/tests/built-replay.spec.mjs` stateVersion 8
- snapshot: `snapshots/session/map-analyst-turn` pin 头收录 stream_* schema（模型可见面）；watermark/lag/缺口/修订可见性由 stream-tools.spec 与 stream-display.spec 对折叠图层记录的结构断言承担；stream content 行为未录制（见「门禁归属」通道边界）
- numeric: `map/spatial-realtime/tests/runtime.spec.mjs` 窗口聚合解析答案（count/sum/min/max/mean 手算）与缺口 count=0；`map/tools/tests/stream-tools.spec.mjs` 迟到修订窗口 count=2/sum=12
- perf: none — 有界批次（≤256）与有界配额同步计算无既定预算；checkpoint 有 1 MiB 硬上界（超界拒绝编码）
- ops: `map/tools/tests/stream-tools.spec.mjs` 取消/未配对嵌套/未知流零折叠零发布；`map/map-container/tests/stream-display.spec.mjs` 不可解码 checkpoint 只读拒绝、卸载清图形与 stream token

- owner: `@map-harness/spatial-realtime` 包（实时流与时序更新）
- command: `pnpm --filter @map-harness/spatial-realtime run test`
- suites: `map/spatial-realtime/tests/contract.spec.mjs`, `map/spatial-realtime/tests/runtime.spec.mjs`, `map/spatial-realtime/tests/checkpoint.spec.mjs`, `map/tools/tests/stream-tools.spec.mjs`, `map/map-container/tests/stream-display.spec.mjs`
- out-of-scope: push 通道/后台线程（pull 驱动，不逐事件唤醒模型）；无限保留（checkpoint 与保留窗口全部有界）；本包 content 行为流录制（keyed 通道已建立，schema 面在 `snapshots/session/map-analyst-turn`，见「门禁归属」）。

### `spatial-scale/`（大规模分布式数据通道 owner：不可变分块版本/range-tile-query 有界读取/worker 进程/背压/取消静止/发布与溯源/固定 workload 基准）

- unit: `map/spatial-scale/tests/contract.spec.mjs` 预算/读取/workload 词表 fixture（逐字段越界具名拒绝、固定 workload fixture 通过校验、scl- ref 解析、manifest 摘要钉定与逐块/元数据变更识别）；`map/spatial-scale/tests/store.spec.mjs` 不可变分块版本（幂等再摄取、新 head 不使旧版本失效、schema/CRS/时间范围/授权元数据、chunk digest 校验、range 游标断点续读、tile bbox 整块剪枝、query 折叠与截断、超限具名拒绝、摄取失败零版本零暂存残留）；`map/spatial-scale/tests/geoparquet.spec.mjs` DuckDB ZSTD GeoParquet 分块摄取/range/tile/query 下推、篡改摘要拒绝、遗留 `.ndjson` 只读兼容与 50k 要素亚秒切片查询；`map/spatial-scale/tests/worker.spec.mjs` 子进程扫描（逐块 digest 验证、崩溃即 failed 不认领结果、游标+续跑等于不间断折叠、取消静止后结算、取消/完成竞争由子进程裁决、挂起超时 kill 即 failed、槽位背压与满队拒绝、dispose 静止与暂存清理）；`map/spatial-scale/tests/scan-record.spec.mjs` 溯源重建（同部件重建摘要一致、任一部件漂移具名拒绝、模型摘要无行载荷且有界、固定 workload 基准双次可重复且逐门通过）
- integration: `map/tools/tests/scale-tools.spec.mjs` 真实 catalog+投影端到端（scale_ingest 复制注册资源为不可变分块版本且幂等、scale_read query/range 游标续读与样本封顶、scale_scan 经 worker 进程扫描并按 accepted-call 配对发布摘要钉定产物、retry_of 返回已发布产物不重算、未知 retry 具名 OPERATION_NOT_PUBLISHED、预中止零折叠零发布）
- Loader: `map/tests/loader-smoke.spec.mjs` profile 链接集含 `spatial-scale`；`map/tests/topology.spec.mjs` 依赖方向（map-tools→spatial-scale、spatial-scale 零 map 依赖）；`map/tests/build-exports.spec.mjs` 运行时包出口清单
- snapshot: `snapshots/session/map-analyst-turn` pin 头收录 scale_* schema（模型可见面）；有界摘要/拒绝路径由 scale-tools.spec 结构断言承担；scale content 行为未录制（见「门禁归属」通道边界）
- numeric: `map/spatial-scale/tests/store.spec.mjs` query 折叠解析答案（values 8..15 的 count/min/max/sum 手算）与混合类型行非匹配计数；`map/spatial-scale/tests/scan-record.spec.mjs` 基准双次运行 matchedCount/matchedSum 逐位相等；`map/tools/tests/scale-tools.spec.mjs` values 32..63 匹配数手算
- perf: `map/spatial-scale/tests/scan-record.spec.mjs` 固定 workload（24,576 行/2,048 行块）基准五门（摄取吞吐、扫描吞吐、堆增长、并发墙钟比、恢复续算墙钟）对照实测记录阈值逐门断言且双次可重复；阈值记录于 `map/spatial-scale/src/contract.ts` `SCALE_RECORDED_THRESHOLDS`（2026-09-25 darwin arm64/node v25.2.1 实测，注释携带原始区间）
- ops: `map/spatial-scale/tests/worker.spec.mjs` 崩溃/超时/取消/dispose 四路暂存目录零残留；`map/tools/tests/scale-tools.spec.mjs` 拒绝路径零发布；`map/spatial-scale/tests/scan-record.spec.mjs` 重建拒绝漂移部件

- owner: `@map-harness/spatial-scale` 包（大规模分布式数据通道）
- command: `pnpm --filter @map-harness/spatial-scale run test`
- suites: `map/spatial-scale/tests/contract.spec.mjs`, `map/spatial-scale/tests/store.spec.mjs`, `map/spatial-scale/tests/geoparquet.spec.mjs`, `map/spatial-scale/tests/worker.spec.mjs`, `map/spatial-scale/tests/scan-record.spec.mjs`, `map/tools/tests/scale-tools.spec.mjs`
- out-of-scope: 外部大数据分块驻留同步（连接器已按 2026-10-07 决策收缩为连接能力，由 `spatial-connect` 承接；本包本地分块对象 provider 维持唯一 provider）；多区域与分布式调度；恰好一次网络执行（至少一次+游标重放）；本包 content 行为流录制（keyed 通道已建立，schema 面在 `snapshots/session/map-analyst-turn`，见「门禁归属」）

### `spatial-perf/`（性能容量 owner：spatial-perf@2 冻结 workload/种子、compute-mix 校准探针、分段测量词表、hard/estimated 预算、比值/绝对基准与 advisory 趋势）

- unit: `map/spatial-perf/tests/contract.spec.mjs` 冻结 workload/预算词表 fixture（逐字段越界具名拒绝、固定 workload 通过校验、生成 fixture 与钉定摘要逐位一致、换种子响亮拒绝、hard budget 无 estimated 字段、分段/标签闭表）；`map/spatial-perf/tests/instrument.spec.mjs` 分段采样（分段/标签/结果三元组、失败与取消样本不被吞、确定性 barrier 等待、容量溢出 visible degraded 逐样本计数、payload 入标签即拒绝）；`map/spatial-perf/tests/budgets.spec.mjs` 预算平面（单项合法累计超限具名拒绝且账本零变更、scan/time 按单次终局操作判定、并发槽位、估计成本不进入任何 admission 路径、非法预算构造即抛）
- integration: `map/spatial-perf/tests/workloads.spec.mjs` 真实 Session 投影 + 真实目录 store + 真实 worker 的五 workload 重放（add/hide/show 全部真实折叠、解析-发布-回读经 SQLite 事务、recovery 冷重放与活投影逐字段相等、双点链路选第二点并配对发布折叠、预算中途拒绝先 settle 错误结果且已接受地图逐字节不变）
- Loader: `map/tests/topology.spec.mjs` 依赖方向（spatial-perf 零 map 依赖）；`map/tests/build-exports.spec.mjs` 运行时包出口清单；profile 链接集含 `spatial-perf`（`map/tests/loader-smoke.spec.mjs`）
- snapshot: none — 本包无模型可见 content/schema 变化（宿主预算准入插件与测量平面），keyed 录制与既有约定一致为发布前置且需真实 `DEEPSEEK_API_KEY`
- numeric: `map/spatial-perf/tests/workloads.spec.mjs` 空间运算面积和逐位可重复、admission 坐标计数守恒、折叠 revision 增量恰等于折叠数；`map/spatial-perf/tests/benchmark-gate.spec.mjs` 两次完整运行五个 workload 聚合摘要逐位相等
- perf: `map/spatial-perf/tests/benchmark-gate.spec.mjs` 固定 workload 双次完整运行、三条同运行校准比值吞吐门 + 七条绝对门逐门断言；`map/spatial-perf/tests/calibration.spec.mjs` 校准探针工作摘要/规格/读数守卫；阈值记录于 `map/spatial-perf/src/contract.ts` `PERF_RECORDED_THRESHOLDS`（2026-10-08 忙宿主三次实测，历史绝对带在 `PERF_ADVISORY_THROUGHPUT` 仅作参考）；诊断运行 `pnpm --filter @map-harness/spatial-perf run bench`
- ops: `map/spatial-perf/tests/benchmark-gate.spec.mjs` 报告 JSON 往返与趋势/基线比较（异种子报告不可比、两次通过运行零回归）；`map/spatial-perf/tests/diagnostic.spec.mjs` 诊断 JSON/基线缺失、损坏、缺字段和异版本路径；`map/spatial-perf/tests/workloads.spec.mjs` 取消/拒绝路径零残留零折叠

- owner: `@map-harness/spatial-perf` 包（性能容量与基准门禁）
- command: `pnpm --filter @map-harness/spatial-perf run test`
- suites: `map/spatial-perf/tests/contract.spec.mjs`, `map/spatial-perf/tests/instrument.spec.mjs`, `map/spatial-perf/tests/budgets.spec.mjs`, `map/spatial-perf/tests/workloads.spec.mjs`, `map/spatial-perf/tests/benchmark-gate.spec.mjs`, `map/spatial-perf/tests/calibration.spec.mjs`, `map/spatial-perf/tests/diagnostic.spec.mjs`, `map/spatial-perf/tests/runtime-budget.spec.mjs`
- out-of-scope: 百万要素/大栅格/网络 workload（对应 provider 落地后另设 gate）；浏览器帧渲染与真实 GUI 时延（composition lane）；供应商费用计费（估计项不强制）；Loader 启动时延（Loader smoke lane）
### `spatial-observability/`（观测运维 owner：correlation/结果词表/错误码/低基数指标/脱敏/健康平面/故障注入矩阵/诊断导出）

- unit: `map/spatial-observability/tests/contract.spec.mjs` 契约 fixture（六结果逐项结算与分类、operationRef 规范文法与越界拒绝、嵌套 scope 继承 trace、闭表标签拒绝载荷/trace id、采样永不丢失败与审计、容量溢出逐类计数、throwing sink 不阻塞不静默）；`map/spatial-observability/tests/sanitize.spec.mjs` 脱敏（凭据键任意深度、几何载荷折叠、POSIX/Windows 路径占位、深度/数组显式截断、循环结构、安全载荷逐位通过、抑制全可见）；`map/spatial-observability/tests/instrument.spec.mjs` 分段指标（八段延迟、字节/扫描/队列等待/深度 gauge、flush/artifact/render 失败独立计数、provider 调用与限流计数、单操作跨平面 correlation、有界 LRU 关联索引、基数恒定）；`map/spatial-observability/tests/health.spec.mjs` 健康面（六平面初始 ready、provider unavailable/catalog lag/render+flush 失败分离、遥测丢弃折叠 process 平面、恢复迁移弧、有界导出截断保审计、导出整体脱敏）；`map/spatial-observability/tests/runtime-wiring.spec.mjs` 插件 `spatialObservability` 注册、操作遥测、平面切换与脱敏健康报告
- integration: `map/spatial-observability/tests/correlation.spec.mjs` 一次操作贯穿真实生产面（真实 Session 投影 accepted 调用对、真实 JSONL 持久后端 flush barrier、真实 SQLite 目录注册+产物发布、投影 wire view 派生；全平面记录共享 operationRef/runId/goalRevision/traceId、分段各测一次、导出按 operationRef 可查询、宿主路径零泄漏）；`map/spatial-observability/tests/faults.spec.mjs` 故障矩阵（五点默认码注入、N 次耗尽自动解除后同点重放恢复、注入审计带 correlation、flush 注入→data degraded→重放→ready 全弧可查询、worker 崩溃如实 outcome_unknown、provider 限流独立计数）
- Loader: `map/tests/topology.spec.mjs` 依赖方向（spatial-observability 零 map 依赖）；`map/tests/build-exports.spec.mjs` 运行时包出口清单；profile 链接集含 `spatial-observability`（`map/tests/loader-smoke.spec.mjs`）
- snapshot: none — 本包无模型可见 content/schema 变化（宿主遥测与健康平面），keyed 录制与既有约定一致为发布前置且需真实 `DEEPSEEK_API_KEY`
- numeric: `map/spatial-observability/tests/instrument.spec.mjs` 六个 operations 系列恰对应 outcomes 闭表、计数守恒（6 项各 1）；`map/spatial-observability/tests/contract.spec.mjs` keep-1-in-N 精确保留数（3/9 与丢弃 12）、容量溢出逐类精确计数
- perf: none — 延迟/字节测量的性能门禁归 `spatial-perf`（本包只提供分段记录面，不设阈值门）；队列/等待分布由 `obs_queue_wait_ms` 系列承载
- ops: `map/spatial-observability/tests/faults.spec.mjs` flush/artifact/provider/worker/render 五故障注入、恢复与回放；`map/spatial-observability/tests/health.spec.mjs` telemetry dropped 与恢复状态；诊断导出与 runbook 流程见 [spatial-observability.md](spatial-observability.md)

- owner: `@map-harness/spatial-observability` 包（观测运维与故障处置）
- command: `pnpm --filter @map-harness/spatial-observability run test`
- suites: `map/spatial-observability/tests/contract.spec.mjs`, `map/spatial-observability/tests/sanitize.spec.mjs`, `map/spatial-observability/tests/instrument.spec.mjs`, `map/spatial-observability/tests/health.spec.mjs`, `map/spatial-observability/tests/faults.spec.mjs`, `map/spatial-observability/tests/correlation.spec.mjs`, `map/spatial-observability/tests/runtime-wiring.spec.mjs`
- out-of-scope: OTLP/分布式 trace/跨区域告警/SLO 仪表盘（部署环境 adapter 接入）；上游 telemetry core 改动（边界禁止）；浏览器帧渲染时延（composition lane 拥有）；模型/供应商费用计费（`spatial-perf` 估计项拥有）

### `spatial-connect/`（外部数据连接 owner：PostGIS/对象存储/COG 连接能力——受验证配置面、凭据环境引用、协议级连通/认证验证）

- unit: `map/spatial-connect/tests/contract.spec.mjs` 契约 fixture（版本与闭表结局词表、id/host/bucket/endpoint/timeout 逐字段越界具名拒绝、detail 脱敏与 200 字符有界）；`map/spatial-connect/tests/service.spec.mjs` 配置与服务面（schema 缺省凭据引用名、加载时凭据解析与 `CONNECT_CREDENTIAL_MISSING` 点名变量、id 单命名空间冲突拒绝、第 17 个连接拒绝、非法声明点名连接响亮失败、listing/摘要只携带引用名与端点身份绝不携带值、未知 id 与预中止信号、空配置空注册表）；`map/spatial-connect/tests/duckdb-import.spec.mjs` 受界只读 DuckDB 导入（本地 Parquet/GeoJSON 读取并不可变发布到目录、行数/字节超限预拒绝、symlink/父目录穿越/DDL-DML 拒絶与错误凭据脱敏）
- integration: `map/spatial-connect/tests/postgres.spec.mjs` 真实 wire 协议（脚本服务器全交换：SCRAM-SHA-256 独立重算 proof 交叉核对且错 ServerSignature 判协议违规、MD5 独立计算、cleartext、SSL disable/prefer 升级/require 'N'、SQLSTATE 28P01/28000/3D000/53300 映射、帧违规、ECONNREFUSED、静默服务器 deadline、中止、认证后查询期 ErrorResponse、Terminate 收尾、乱序即违规、未知认证族 auth-rejected）；`map/spatial-connect/tests/objectstore.spec.mjs`（ListObjectsV2 max-keys=0：AWS 公开 SigV4 文档向量独立核对签名器、path/virtual-hosted 寻址、会话令牌入 header 与签名词表、非零 KeyCount/异常字段协议违规、401/403/404/301 region 提示/503、不可达、超时、中止）；`map/spatial-connect/tests/cog.spec.mjs`（≤3 次 Range 读头与首 IFD：classic/BigTIFF × II/MM、tiled/striped 判读、每请求携带 bearer、200 整对象 unsupported-channel、非 TIFF magic、目录超限、404/401、越界即违规、不可达、超时、中止）
- Loader: `map/tests/loader-smoke.spec.mjs` profile 链接集与 patch insert 行含 `spatial-connect`（无默认 config）；`map/tests/topology.spec.mjs` 依赖方向（spatial-connect 零 map 依赖）；`map/tests/build-exports.spec.mjs` 运行时包出口清单
- snapshot: none — 本包无模型可见 content/schema 变化（连接能力库；无工具面、无 map change），keyed 录制与既有约定一致为发布前置且需真实 `DEEPSEEK_API_KEY`
- numeric: none — 协议交换断言为精确字节/状态闭表判定，无数值容差路径
- perf: none — 一次性验证交换无吞吐面；deadline 界限（1000ms–60000ms）由契约 lane 断言
- unit: `map/spatial-connect/tests/footprints.spec.mjs` 建筑足迹检索：有界 Overpass 查询、严格解码、有界重试与诚实空页；`map/spatial-connect/tests/search-stitch.spec.mjs` 厂商无关自动翻页与自适应 2×2 四叉树分幅、跨幅去重、多 Key 逐请求轮换与健康上报、默认 fail-closed 与 `allow_partial`、`region` 触顶及取消中止
- credential: `map/spatial-connect/tests/credential-refresh.spec.mjs` 激活后写入的 key 到达同一 live 检索服务（凭据刷新链路）
- ops: `map/spatial-connect/tests/live.spec.mjs` key-activated 复验 lane（部署填 `SPATIAL_CONNECT_POSTGRES_*`/`SPATIAL_CONNECT_S3_*`/`SPATIAL_CONNECT_COG_*` 后同一命令对真实端点复验；未设自跳过）；凭据只经环境变量进入、detail/摘要整条脱敏由 contract lane 断言

- owner: `@map-harness/spatial-connect` 包（外部数据连接能力）
- command: `pnpm --filter @map-harness/spatial-connect run test`
- suites: `map/spatial-connect/tests/contract.spec.mjs`, `map/spatial-connect/tests/service.spec.mjs`, `map/spatial-connect/tests/postgres.spec.mjs`, `map/spatial-connect/tests/objectstore.spec.mjs`, `map/spatial-connect/tests/cog.spec.mjs`, `map/spatial-connect/tests/live.spec.mjs`, `map/spatial-connect/tests/credential-refresh.spec.mjs`, `map/spatial-connect/tests/search-stitch.spec.mjs`, `map/spatial-connect/tests/duckdb-import.spec.mjs`
- out-of-scope: 外部数据驻留同步/批量摄取（2026-10-07 决策收缩为连接能力；业务数据只留存本项目）；连接池/长驻会话（一次性验证交换）；数据内容与 schema 校验（连接能力不读业务数据）；TDE/云 KMS 集成（部署环境 adapter）

### `spatial-python/`（opt-in Python 3 GIS 子进程服务：环境变量脱敏、负载/超时硬界、优雅降级）

- unit: `map/spatial-python/tests/spatial-python.spec.mjs` 覆盖默认 `enabled: false` 拒绝、`sanitizePythonEnv` 与子进程实测凭据环境变量剥离（`DEEPSEEK_*`/`AMAP_*`/`TIANDITU_*`/`HTTPS_PROXY` 不可见）、缺二进制优雅降级、超限负载拒绝与超时 `SIGKILL` 清理
- integration: `map/spatial-python/tests/spatial-python.spec.mjs` 在存在 `python3` 时验证 `probe()`、`area_sq_m`、`moran_i` 及 `shapely` `buffer_union`，并验证 Cordis 插件挂载与卸载清理
- Loader: `map/tests/loader-smoke.spec.mjs` profile 链接集与 patch insert 行含 `spatial-python`（默认 `enabled: false`）；`map/tests/topology.spec.mjs` 依赖方向（零内部与外部 npm 依赖）
- snapshot: none — 本包为 opt-in 宿主执行器，无模型可见工具面或 session 录制变更
- numeric: `map/tests/gis-benchmark.spec.mjs` 对比 JS `computeAutocorrelation` 与 Python `moran_i`（差值 `< 1e-9`）并复核 geodesic 面积与 MVT/DuckDB 瓦片编码往返一致
- perf: `map/tests/gis-benchmark.spec.mjs` 离线复现 10k 要素 MVT 编码、DuckDB 空间查询与空间自相关吞吐基准（无在线密钥/网络依赖）
- ops: `map/spatial-python/tests/spatial-python.spec.mjs` 验证 `close()` 与插件卸载中止在途子进程并保持禁用态零启动成本

- owner: `@map-harness/spatial-python` 包（opt-in Python GIS 子进程服务）
- command: `pnpm --filter @map-harness/spatial-python run test`
- suites: `map/spatial-python/tests/spatial-python.spec.mjs`, `map/tests/gis-benchmark.spec.mjs`
- out-of-scope: 默认生产配置下不启用 Python 执行、不安装/捆绑外部 PyPI wheel、不替代默认 JS 统计工具契约

## 未实现能力的门禁归属（out-of-scope 表）

每个 release gate 只在负责能力落地时启用；当前未纳入本矩阵的跨层能力在此登记 owner 与应启用的门禁，不预建空检查；各 owner 段已记录的 out-of-scope 不在此重复。

| 能力 | 归属 | Owner | 应启用的门禁 | 当前边界 |
|---|---|---|---|---|
| 跨存储 DB namespace（PostGIS） | catalog 跨存储 | spatial-catalog | DB namespace 隔离与故障注入 fixture | 本地矢量先行；未接入 PostGIS |
| 帧预算 / 百万要素 provider | 性能 | `@map-harness/spatial-perf` | 帧预算与百万要素 provider 的 benchmark gate | 当前测量门禁覆盖定位/显隐、解析发布、单次空间运算、恢复与双点链路 |
| Windows 平台矩阵 | 全局 | 上游 CI platform matrix | wrapper/composition Windows lane | 本仓库常规验证仅 POSIX；win32 分支未纳入常规验证 |
| Point/Line 面积拒绝、边界接触拓扑判定 | 数值语义 | map-tools 数值语义 owner | 语义变更 + 快照级证据 + 旧行为快照更新 | 以 published limitations 披露守卫钉住（`numeric-answers.spec.mjs`） |
| 大栅格 / 实时地形 | 后续规模包 | 待定 | 大栅格 provider contract test + 面域计算的解析对照 fixture | 本包为有界采样视线（`radius_m` ≤ 20 km、≤ 512 目标） |

录制会话快照的当前证据见「回放 fixture 清单」与各 owner 段。

## 回放 fixture 清单

| 回放行为 | 证据位置 |
|---|---|
| 正常 fold（call→result 配对、revision/身份推进） | `map/map-container/tests/projection.spec.mjs` |
| 失败结果准入（isError+meta 不动图、bounded diagnostic） | 同上 |
| 未配对结果 / surface-replaced 重复（apply-once） | 同上 |
| 未知 schemaVersion / 未知 kind 只读拒绝 | 同上 |
| stale revision / capacity / pending overflow | 同上 |
| 旧日志（flat meta 专用解码路径） | 同上 |
| projection cache 阶梯（checkpoint 播种 / ver 失配丢弃 / 损坏行丢弃整段重放 / 冷重放相等 / 尾重放续跑） | 同上 |
| 新进程从原始日志恢复 + fork 隔离 | 同上 |
| 跨进程 built artifact 重放（子进程挂载 built 插件 + 真实 SessionStore，结果与手写期望字面量逐字段相等） | `map/tests/built-replay.spec.mjs` |
| 图层工作台全链（导入确认→检索→样式→状态→导出→保存；keyless 回放重算全部工具，检索时间戳经 `retrieved_at` token 归一） | `snapshots/session/map-layer-workbench/` |
| patch 原子折叠（3-op patch 单 revision、操作账本含逆补偿）、fold 侧重复 operation id 只记 duplicate-op 不二折叠 | `map/tools/tests/collab-tools.spec.mjs` |
| 旧 patch 删除不自动重放（layer_missing 具名冲突）、同层 digest 期望过期具名冲突 | `map/spatial-collab/tests/engine.spec.mjs` + `map/tools/tests/collab-tools.spec.mjs` |
| 恢复后审计账本 refold 相等、undo 目标跨进程一致 | `map/tools/tests/collab-tools.spec.mjs` |
| 取消在途 / provider dispose barrier（确定性 barrier，非 fixed sleep） | `map/arcgis-mcp/tests/lifecycle.spec.mjs` |
| MCP 未知/重复/缺失工具名拒绝、execution token 绑定 | `map/arcgis-mcp/tests/arcgis-mcp.spec.mjs` |
| 执行器选择与组合（root native 启用、root PTC 禁用且 `DSH_TOOLS_MODE=ptc\|both` 不可翻转、`preset-ptc` 启用共存、`agent-team` 默认启用） | `map/tests/loader-smoke.spec.mjs` |
| PTC 子调用折叠与回放（`tool/ptc-dispatch-start`/`tool/ptc-dispatch` 折叠地图变更/观察/交互/标注/markup/对比与拒绝未配对/错误） | `map/map-container/tests/ptc-projection.spec.mjs` |
| 按需 `map_run_code` 并发 `Promise.all` 与 Agent Team teammate 只读 Lead 地图/Lead 独占写入隔离 | `map/tools/tests/ptc-team-concurrency.spec.mjs` |
| profile/Loader 组合与缺产物 fast-fail | `map/tests/loader-smoke.spec.mjs` |
| geo `analysis-result` meta 未知版本/kind 只读拒绝 | `map/tools/tests/geo.spec.mjs` |
| 存储迁移 SIGKILL 崩溃（步骤中途死亡→整体回滚→重跑续升，行数据保全） | `map/spatial-storage/tests/migrate.spec.mjs` |
| 备份 bundle 校验与分层恢复（冲突不覆盖、授权/摘要验证、恢复位置变化） | `map/spatial-storage/tests/backup.spec.mjs` |
| 清理 TOCTOU/lease 互斥/活动写入与 pin 保护 | `map/spatial-storage/tests/lifecycle.spec.mjs` |
| 存储条目缺文件/digest/权限/未来版本分层报告 | `map/spatial-storage/tests/recovery.spec.mjs` |
| pre-step 基线注入实际进入 user/message（确认仅由投影折叠产生） | `map/spatial-context/tests/loop.spec.mjs` |
| 重复 digest/无新事实的请求不再注入（可见 surface 去重） | `map/spatial-context/tests/loop.spec.mjs` |
| compaction 隐藏基线后同 goal 重建完整有界基线 | `map/spatial-context/tests/loop.spec.mjs` |
| reject/空首步/prepareCall 前取消不自启请求、不预提交目标或注入 | `map/spatial-context/tests/loop.spec.mjs` |
| mid-turn 增量注入新证据/计划，不改写历史 | `map/spatial-context/tests/loop.spec.mjs` |
| decision_update 目标/计划冲突与预算在花费前拒绝 | `map/spatial-context/tests/loop.spec.mjs` |
| 未知 decision-change 版本只读诊断、失败结果折叠为 failed 证据 | `map/spatial-context/tests/projection.spec.mjs` |
| 外延嵌套/时间窗/阻抗缺失/直线探索标记拒绝 | `map/spatial-accessibility/tests/contract.spec.mjs` |
| POI 分页 complete/partial/empty、RATE_LIMITED/PERMISSION/UNAVAILABLE、expansion 内 abort checkpoint | `map/spatial-accessibility/tests/network.spec.mjs` |
| submit durable 先于 worker、同 operationRef 去重/异 digest 冲突、run_get 不重执行 | `map/spatial-accessibility/tests/runs.spec.mjs` |
| 取消先到→cancelled、完成先到→succeeded+cancelRequested、死 epoch 孤儿→outcomeUnknown、dispose 等待真实静止 | 同上 |
| 解析格网覆盖答案（180/380）、守恒恒等、入口缺失排除、容量硬上限、跨界保留、partial/empty/METHOD_NOT_APPLICABLE | `map/spatial-accessibility/tests/metrics.spec.mjs` |
| 候选同 inputRefs 重算、infeasible 命名不计算、权重扰动翻转公开、旧 goal 拒绝投影、固定 revision 导出全等 | `map/spatial-accessibility/tests/compare.spec.mjs` |
| 高德 adapter 契约（fixture 传输：infocode→既有错误词表、WGS84↔GCJ-02 datum 往返、收缩面 bike/barriers/时间片/分页窗口响亮、取消检查点、构造拒绝；共享断言集受控双跑等价） | `map/spatial-accessibility/tests/amap.spec.mjs` |
| 天地图 adapter 契约（fixture 传输：XML 窄解析、公里单位、CGCS2000 免转、响应形态归类、serviceArea/readPois 声明式收缩、取消检查点；共享断言集受控双跑等价） | `map/spatial-accessibility/tests/tianditu.spec.mjs` |
| Mapbox adapter 契约（fixture 传输：Directions/Isochrone 映射、401/403/404/422/429 与 200-带-message 形态、contours 上限、WGS84 免转、URL 上限、条款注意入限制声明；共享断言集受控双跑等价） | `map/spatial-accessibility/tests/mapbox.spec.mjs` |
| 网络源 Config/凭据面（七项已配置源、六家 credential-ref env 名默认、可选 `baseUrl` 透传与非法根拒绝、未知 id/缺凭据加载期响亮失败、凭据不进配置序列化/错误文本/networkRef） | `map/spatial-accessibility/tests/provider-config.spec.mjs` |
| 五家厂商四类断言（跨界/分页缺失/取消/无效 key）+ 真实定价面：无 `AMAP_API_KEY`/`TIANDITU_API_KEY`/`MAPBOX_ACCESS_TOKEN`/`BAIDU_API_KEY`/`TENCENT_MAP_KEY`（含天地图浏览器 SDK）各自跳过 exit 0；同断言集受控双跑恒绿 | `map/spatial-accessibility/tests/vendor-contract.spec.mjs` |
| run_submit→run_get→run_cancel 经真实 catalog/run 服务/projection；retryOf 只取回已提交 run | `map/tools/tests/run-tools.spec.mjs` |
| 常数场/单元不足/零邻居/孤岛 → not_applicable 或具名排除，不发明 p 值 | `map/spatial-statistics/tests/stats.spec.mjs` |
| Moran/Gi\* 对照独立稠密实现；置换 sd 对照 9! 全枚举与 Cliff–Ord 闭式 | `map/spatial-statistics/tests/stats.spec.mjs` |
| 缺窗 unknown、迟到排除、稀疏拒绝、断链不插补、留出漂移/Jaccard 手算 | `map/spatial-statistics/tests/patterns.spec.mjs` |
| 同源产物谱系归组不重复计证据；多尺度符号分歧公开；图例域同版本 | `map/spatial-statistics/tests/evidence.spec.mjs` |
| stats_*/pattern_* 经真实 catalog+配对：artifact 发布、spatial-stat meta 解码、无效 spec 与 not_applicable 拒绝路径 | `map/tools/tests/stat-tools.spec.mjs` |
| 无识别设计/失衡/重叠不足/干扰疑似/无处理变异 → association/unknown 具名降级，平衡设计达 causal 且区间含真值 | `map/spatial-decision/tests/causal.spec.mjs`、`map/tools/tests/decision-model-tools.spec.mjs` |
| concurrent 特征在 forecast_validate/forecast_predict 拒绝（泄漏失败响亮）、迟到行/缺字段具名排除 | `map/spatial-decision/tests/forecast.spec.mjs`、`map/tools/tests/decision-model-tools.spec.mjs` |
| fit→predict 经序列化模型 artifact 往返、方法版本漂移拒绝、域外/漂移具名不静默外推 | `map/spatial-decision/tests/forecast.spec.mjs` |
| 不可行候选具名保留无排名、权重缺省选标记默认情景、权重扰动翻转公开 rankStable:false | `map/spatial-decision/tests/optimize.spec.mjs`、`map/tools/tests/decision-model-tools.spec.mjs` |
| 容量缺口/预算外站点关门具名、未覆盖行诚实 partial、贪心平局按 id 确定性 | `map/spatial-decision/tests/optimize.spec.mjs` |
| attribution_*/forecast_*/scenario_*/location_* 经真实 catalog+配对：artifact 发布、spatial-decision meta 解码、claim level/降级原因进 content 与 meta | `map/tools/tests/decision-model-tools.spec.mjs` |
| viz_create_style/viz_classify/viz_compare 经真实 catalog+配对：样式 artifact 发布、set-style v3 meta 折叠、统一分类域同断点、manual 断点缺来源/未知图层/常量字段/无时间来源拒绝 | `map/tools/tests/viz-tools.spec.mjs` |
| set-style 折叠到已存在图层（revision/调用身份推进）、未知图层与 styleVersion 篡改只读拒绝、v2 记录不得携带 set-style | `map/map-container/tests/projection.spec.mjs` |
| 类符号渲染（类色/缺测 x 形/尺寸分级）、时间帧过滤与恢复、共享选择高亮、测试句柄 styledLayers/frameIndex/highlightCount | `map/map-container/tests/occurrence.spec.mjs` |
| 时区日历帧（UTC/Asia/Shanghai）、缺测帧保留、播放到末帧停止不回绕、状态机无模型字段 | `map/spatial-viz/tests/timeline.spec.mjs` |
| 图例分箱复用（图表不再分级）、共享筛选 sel 摘要稳定、缺测不匹配刷选/帧、导出清单输入后不可变 | `map/spatial-viz/tests/linked.spec.mjs` |
| 重复/乱序/迟到/断线批次推进（去重计数、watermark 关窗、迟到追加修订、缺口 `empty` 物化、离线计数） | `map/spatial-realtime/tests/runtime.spec.mjs`、`map/tools/tests/stream-tools.spec.mjs` |
| checkpoint 崩溃续跑与不间断逐字段相等；重投递去重；篡改摘要/游标拒绝；已发布摘要幂等返回不二次发布 | `map/spatial-realtime/tests/checkpoint.spec.mjs`、`map/tools/tests/stream-tools.spec.mjs` |
| 不可变分块版本摄取（幂等再摄取、新 head 不失效旧版本、超限/越权具名拒绝、失败零残留） | `map/spatial-scale/tests/store.spec.mjs`、`map/tools/tests/scale-tools.spec.mjs` |
| range 游标断点续读、tile 整块剪枝、query 折叠与有界样本 | `map/spatial-scale/tests/store.spec.mjs`、`map/tools/tests/scale-tools.spec.mjs` |
| worker 崩溃即 failed 不认领、游标+续跑等于不间断折叠、取消静止、超时 kill、槽位背压、满队拒绝 | `map/spatial-scale/tests/worker.spec.mjs` |
| 固定 workload 基准五门（摄取/扫描/内存/并发/恢复）实测对照且双次可重复；溯源重建漂移拒绝 | `map/spatial-scale/tests/scan-record.spec.mjs` |
| scale_scan 配对发布摘要钉定产物、retry_of 不重算、未知 retry 具名拒绝 | `map/tools/tests/scale-tools.spec.mjs` |
| stream_open 绑定精确场景版本、批次序号断裂拒绝先于折叠；stream_materialize 经配对发布、materialized 模式拒绝 advance | `map/tools/tests/stream-tools.spec.mjs` |
| stream 层 fold 门（id=streamId、resourceRef=场景 ref、checkpoint 解码、旧 meta 只读拒绝）、渲染 token 随 revision/暂停翻转、realtime/materialized 显示区分 | `map/map-container/tests/stream-display.spec.mjs` |
| keyed 录制会话：glm-5.3 真实调用 catalog_register→catalog_resolve→geo_buffer→map_add_layer，容器折叠与工具 content 全程入 log；readPoint（readId/readAt）与 art-\* ref 经快照 identity 归一化为 token 后 keyless 双模式逐字节回放 | `snapshots/session/map-analyst-turn/session.v3.jsonl` + `snapshots/session/map-analyst-turn/tool-schemas.expected.json` |

| 固定 workload 十门基准（定位折叠/解析发布/空间运算/恢复/链路/取消静止/flush/显示派生/堆/离散度）双次可重复且聚合摘要逐位一致 | `map/spatial-perf/tests/benchmark-gate.spec.mjs` |
| 单项合法但累计超限在提交前具名拒绝、已接受地图逐字节不变；估计成本不进入 admission | `map/spatial-perf/tests/budgets.spec.mjs`、`map/spatial-perf/tests/workloads.spec.mjs` |
| 每轮独立目录库，拒绝把去重计为发布。逐次写入后用正式读取器核对 JSONL 结果。取消请求等待子进程退出、暂存零残留 | `map/spatial-perf/tests/benchmark-gate.spec.mjs`、`map/spatial-perf/tests/workloads.spec.mjs` |

## GLM 网关与官方 DeepSeek 的等价性论证

主张：第三方 OpenAI 兼容网关（GLM 系模型）经 `llm-deepseek` 的 chat-completions 消费面（`packages/llm/llm-deepseek/src/protocols/chat-completions/`）与官方 DeepSeek 在 **dsh 实际消费的契约维度**上行为等价。维度与源码依据：请求形状接受性（`serialize.ts` 的 WireRequest——model/messages、`stream:true`、`stream_options.include_usage`、顶层 `thinking{type}`/`reasoning_effort`、function 工具 schema、temperature/max_tokens/stop）、历史回放编码（assistant 工具回合 `content:""` 绝不 null、`reasoning_content` CoT 回传、`role:'tool'` 按 `tool_call_id` 配对）、SSE 分帧与字面 `[DONE]` 哨兵（`sse.ts`）、流式增量语义（首个空串 reasoning 增量不开块、工具调用 id/function.name 首增量携带且后续 `''`/`null` 表示不变、按 `index` 组装并行调用）、finish_reason 词汇（stop/tool_calls/length 逐一映射，未知值落 error finish）、usage 记账（`prompt_tokens` 含缓存命中、按不相交计数扣除、`completion_tokens_details.reasoning_tokens`）、错误分类（401/403→AUTH、413/400→INVALID_REQUEST 家族、429→RATE_LIMIT 含 retry-after、≥500→SERVER）与流生命周期（usage 先于恰一个 finish 且其后无 chunk、每读空闲看门狗、调用方中止）。

证据两层。**契约级**（keyed，留存收据；该上游 lane 不在本树，当前树没有可执行路径）：lane 经共享双模式 launcher 从 `dsh --profile headless` 组合启动，网关经 `DEEPSEEK_API_KEY`/`DEEPSEEK_BASE_URL` 环境选择、模型经 `DSH_CONTRACT_MODEL`，固定 9 场景（纯文本回合、思考回合与 CoT 回放、单工具往返、多轮工具链、并行/索引工具调用、结构化 JSON 输出、低 max_tokens 输出上限、目录外模型与无效凭据两条负向、流中途 SIGKILL 后恢复）对上述维度做确定性结构断言；2026-09-26 经网关 glm-5.3 实测全绿，同日官方阻塞入档后带 fixture 修正复验仍绿（vitest 15/15 通过——5 keyless 自检 + 10 keyed 场景，tests 墙钟 199.41s，整链 exit 0）。**结构级**（keyless）：`map/tests/glm-deepseek-parity.spec.mjs` 只读对比既有双语料（上游 DeepSeek 录制 `snapshots/session/` vs GLM 录制 `snapshots/session/map-analyst-turn`），双方在同一组结构不变量上 100% 一致（2026-09-26 实测：嵌入式流协议序 GLM 4/4、上游 live 93/93；工具调用身份合规 GLM 4/4、上游 live 55/55；工具参数 JSON 有效性 live 双方 100%（上游唯一一条非法参数出自 authored 负向 fixture `deepseek-messages-invalid-tool-history`，其设计目的即非法历史）；call↔result 配对 GLM 4/4、上游 live 55/55 与 authored 97/97；finish 词汇双双全在文档化集合内，GLM {tool-calls:3, stop:1}、上游 live {tool-calls:49, stop:44}+authored {stop:72, tool-calls:92, max-tokens:1}；usage 正值与 totalTokens 不相交和一致 GLM 4/4、上游 live 99/99 与 22/22；reasoning 块先于 text 块 GLM 1/1、上游 39/39；GLM 网关 4/4 上报 cacheReadTokens 与 reasoningTokens）。

上游 `0.2.0-rc.2` 已移除旧的 `test:provider-parity` 根脚本；本包保留可离线重放的结构级 parity lane：`node --test map/tests/glm-deepseek-parity.spec.mjs`。需要官方供应商实跑时，应在上游拥有者恢复对应 profile lane 后另行验证，不把缺失脚本伪装成可执行证据。

诚实边界（不主张）：模型质量、能力、输出分布或语义等价（不做生成文本的评分/语义/分布对比）；官方 DeepSeek 侧行为已被验证（官方 lane fixture 就绪但实跑阻塞于官方账户零余额——2026-09-26 所有 completions 402 external_blocked，等价性结论在官方 lane 跑绿之前只对网关侧成立）；messages 协议（`/anthropic /v1/messages`）等价（网关侧 circuit_open 不可用，默认 messages 协议路径未被 GLM 通道验证）；图片输入、Files API、vision、缓存命中率数值等未测维度；跨供应商或跨模型一般化（结论只覆盖该网关的 glm-5.3 chat-completions 通道与固定场景集，网关其余 glm-* 模型 id 未测）；网关 SLA（时延、可用性、配额、行为时不变性——等价性只对运行时点证据负责，套件可复跑是唯一持续验证方式）；双 corpus 同任务同分布（两侧场景与工具面不同源，结构对比只断言各自满足同一组不变量）。

## 资源可靠性约定

map 层测试的共用约定由 `map/tests/support/reliability.mjs` 提供，`map/tests/reliability.spec.mjs` 作为门禁证明其契约：

- **临时目录**：用 `trackedTmpDir(label)` 登记 mkdtemp 根；`withTrackedTmpDir` 保证 body 抛错仍清理。禁止裸 `mkdtemp` 后依赖测试作者自觉 finally。
- **等待**：`waitFor(predicate, { timeoutMs, label })` 轮询外部状态直到成立或超时（超时错误带 label）；禁止 fixed sleep。确定性暂停用显式 barrier promise + 外部 release。
- **跨进程**：子进程脚本由父进程写入 tracked 临时目录后以绝对路径 import 各自 lib（子进程 cwd 隔离 bare specifier 解析）；父进程断言子进程退出码、stdout 与真实文件系统状态，不自报。
- **泄漏检查**：`countTmpRoots(prefix)` 观察真实 tmpdir 残留；门禁测试在子进程退出后统计前缀计数。
- **平台**：symlink/权限负向例为 POSIX 语义（`geo.spec.mjs` 工作区逃逸/符号链接竞态）；Windows 语义归上游 CI platform matrix（见 out-of-scope 表）。

## 门禁归属、刷新规则与审查流程

| 门禁 | 命令 | 归属 | 刷新规则 |
|---|---|---|---|
| focused 单包套件 | 各 owner 行 command | 对应包 | 行为变更同 PR 更新；描述行为不描述实现 |
| map 工程门禁聚合 | `node map/bin/test.mjs [--build]` | `map/tests/` | 新 suite 必须入聚合并登记本矩阵 |
| 真实 GUI/模型链路 | `pnpm --filter @map-harness/arcgis-mcp run test:composition` | arcgis-mcp lane | 需 `node map/bin/build-web.mjs` + Playwright；真实 GUI 改动另按仓库规则录制 GIF |
| expected 过程期望 | `pnpm run test:expected`（owner-local） | 上游树 owner | `pnpm run test:expected:refresh`；map 层当前无 owner-local expected |
| 录制会话快照 | `pnpm run test:snapshot` / `:record` | 上游 `snapshots/` 树 | 仅模型/用户/协议可见变化录制；record 需真实 key；replay keyless。keyed 通道已建立（2026-09-26）：通道为全局多供应商机制（`DEEPSEEK_API_KEY`/`DEEPSEEK_BASE_URL` env 指向 DeepSeek 官方或第三方，场景级 provider/model 由组合 patch 声明）。map 层场景 `snapshots/session/map-analyst-turn`（组合 map-analyst：headless 基座 + map 容器/ArcGIS MCP/spatial-catalog/spatial-context/spatial-context/agent 预注入器/spatial-accessibility/spatial-collab 插件 + map-tools 全量工具（`SPATIAL_MCP_TOOL_NAMES`，见 `map/tools/src/spatial-catalog.ts`），`mode: native`）以 `DSH_SNAPSHOT=record pnpm run test:snapshot:record -t map-analyst-turn` 经网关 glm-5.3（chat-completions）录制；无 key 双模式实测（CI lib 模式 `DSH_EXAMPLE_MODE=lib` 与 dev 默认 src/tsx 模式）回放通过。通道边界：spatial-context 预注入器（`spatial-context/agent`）在录制组合内——墙钟 elapsed 预算行、随体 digest 与被其字宽牵动的 context 计数由快照 identity 层归一化（`{{elapsed}}`/`{{digest:n}}`/`{{contextBytes}}`），基线+增量注入文本 keyless 逐字节回放（keyless loop 行为由 `map/spatial-context/tests/loop.spec.mjs` 继续）；上游既有 live 场景维持 DeepSeek 录制、不随本通道重写（属上游所有者）。spatial-accessibility 插件入口导出 apply/inject 激活面，Loader 行激活、组合纳入，run_* 工具面随插件激活进入会话，行为由 focused specs 守卫。keyless 等价证据层 = map 聚合门禁（34 lane）+ composition lane + 翻译配对 + loader-smoke 全量链接断言 |
| 供应商契约等价（GLM 网关 lane） | `node --test map/tests/glm-deepseek-parity.spec.mjs` | `map/tests/glm-deepseek-parity.spec.mjs`（结构级 keyless） | 上游 `0.2.0-rc.2` 不再提供旧的 `test:provider-parity` 根脚本；该 lane 只证明已提交 transcript 的共同结构不漂移，不宣称真实供应商请求已完成；真实 provider lane 另按上游拥有者的当前 profile 约定执行 |
| benchmark | `pnpm run test:bench` | 上游 `benchmarks/` | map 层无条目；出现敏感路径时按 out-of-scope 表启用 |
| lint/doc/类型 | 各包 `tsc -b`（随 build）+ 上游聚合 lint/doc-sync | 上游（不扫 `map/`） | map 层由 `map/tests` 门禁 + built JSDoc 门禁等价覆盖，不重复报名 |

**CI 选择**：`map/**` diff 运行 `node map/bin/test.mjs --build`（含本矩阵门禁）；改动 composition 面（web 前端、浏览器半）追加 composition lane；上游聚合门禁由其自身路径过滤拥有，不因 map diff 触发。失败分类：focused 套件红 = 对应包回归；工程门禁红 = 结构/平面/登记漂移；Loader smoke 红 = 组合面或产物缺失（先 `node map/bin/build.mjs`）；composition 红 = 真实链路回归或环境缺 Playwright。

**审查流程**：本地最小验证 = diff surface 对应 owner 行 command；提交前按 dsh-pre-push-checks 报告实际运行命令。快照/GUI/expected 的刷新必须在 PR 说明中点名证据层级；`none —` 分层的取消（例如建立录制通道）需同时更新本矩阵与 out-of-scope 表。

## 工具运行时与批处理验证（tool-runtime）

`@map-harness/tool-runtime`（见 [tool-runtime.md](tool-runtime.md)）聚焦验证命令为 `pnpm --filter @map-harness/tool-runtime run test`（聚合标签 `tool-runtime package tests (packs/search/activation/pipeline/mcp-bridge)`），覆盖以下单元与基准套件：

- ToolPack 注册与并发策略：`map/tool-runtime/tests/pack-registry.spec.mjs`
- 混合检索（精确/BM25/中英文 GIS 同义词）：`map/tool-runtime/tests/search-index.spec.mjs`
- `toolActivation` 投影与会话重放：`map/tool-runtime/tests/activation-replay.spec.mjs`
- `spatial_pipeline` DAG 调度、`$ref` 解析与原子回滚：`map/tool-runtime/tests/pipeline-engine.spec.mjs`
- 可插拔 `ExecutionStrategy`、`TOOL_NOT_ACTIVATED` 自愈与遥测：`map/tool-runtime/tests/executor-strategy.spec.mjs`
- 外部 MCP 桥接与 `jsonSchemaToStandardSchema`：`map/tool-runtime/tests/mcp-bridge.spec.mjs`
- 上下文压缩与批处理效率基准：`map/tool-runtime/tests/efficiency.bench.mjs`
- 工具运行时集成与 `MapShadowAdapter`：`map/tools/tests/tool-runtime-integration.spec.mjs`
- `mapContainer` 批次投影折叠：`map/map-container/tests/pipeline-batch.spec.mjs`
- `decisionFrame` 批次投影折叠：`map/spatial-context/tests/pipeline-batch.spec.mjs`

## 聚合 suite 登记

`node map/bin/test.mjs` 按依赖序运行以下 suite；标签由 runner 与本清单互相钉住（verification-matrix 门禁交叉校验，新增 suite 必须同时改 `map/bin/test.mjs` 与本节）：

1. `map-container package tests (incl. plugin lifecycle)`
2. `spatial-storage package tests (migrations/backup/lifecycle)`
3. `spatial-catalog package tests (register/resolve/artifacts)`
4. `spatial-context package tests (frame/injection/budget)`
5. `spatial-accessibility package tests (contract/provider/runs/metrics/compare)`
6. `spatial-statistics package tests (contract/weights/stats/patterns/evidence)`
7. `spatial-decision package tests (contract/linalg/attribution/causal/forecast/optimize)`
8. `spatial-viz package tests (contract/classify/timeline/linked)`
9. `map-layers package tests (contract/palette)`
10. `spatial-collab package tests (contract/engine/lifecycle)`
11. `spatial-terrain package tests (contract/surface/los)`
12. `spatial-realtime package tests (contract/runtime/checkpoint)`
13. `spatial-scale package tests (contract/store/worker/record)`
14. `spatial-perf package tests (workload/instrument/budgets/benchmark)`
15. `spatial-observability package tests (contract/sanitize/instrument/health/faults/correlation)`
16. `spatial-connect package tests (contract/postgres/objectstore/cog/service/live)`
17. `spatial-python package tests (worker/isolation/degradation)`
18. `tool-runtime package tests (packs/search/activation/pipeline/mcp-bridge)`
19. `map-tools package tests`
20. `map-cua package tests (backend/channel/handler/projection wiring)`
21. `arcgis-mcp package tests (incl. provider lifecycle)`
22. `map-community plugin tests (distribution/host/view)`
23. `ui-settings-lbs package tests (controller/form credentials)`
24. `lbs-keyring package tests (policy/service)`
25. `client-ui-brand package tests (brand slots/edition)`
26. `map engineering topology gates`
27. `map standalone instance gates`
28. `map resource reliability gates`
29. `map built-artifact replay parity`
30. `map built-artifact smoke`
31. `map Loader composition smoke`
32. `map GLM/DeepSeek corpus parity gates`
33. `map runtime release and brand privacy gates`
34. `map public release and link gates`
35. `map native application sealing gate`
36. `map GIS benchmark gate`
37. `map verification matrix gate`

聚合测试和包内测试都串行执行 `spatial-perf` 的测试文件，避免基准门槛和诊断命令同时测量同一台机器。三个地图浏览器用例各自使用临时 Vite 缓存，仅扫描对应页面入口，HTTP 与热更新共享同一个随机分配的本地端口。

composition e2e 保持独立 lane（`pnpm --filter @map-harness/arcgis-mcp run test:composition`），不在聚合内。
