# 工程骨架与发布集成

本文固化 map 层的工程承载：模块所有者、依赖方向、入口平面、配置/凭据/健康/关闭协议、测试归属与发布门禁。运行机制的上游权威是 [docs/architecture.md](../../docs/architecture.md) 与 [docs/testing.md](../../docs/testing.md)；模型可见能力的注册规范见 [capability-index.md](capability-index.md)。

## 当前运行时约束

- 浏览器每会话只有一个右栏地图 occurrence，对话标题栏入口定位同一页签；`mapContainer` projection、统一面板卡片的图层/影像交互及手势目标均绑定该 Session。重复布局收敛、保留画布和异步卸载规则见 [地图绑定模型](map-container-binding.md)。
- projection 中的 GeoJSON `properties` 保留有界原值供分析和样式读取；ArcGIS `Graphic.attributes` 是独立的渲染投影，只接收有限标量并跳过原型键，不能把嵌套用户对象直接传给 SDK。
- 正常工具、collaboration patch、legacy replay 和 checkpoint restore 必须共用 GeoJSON admission；projection 同时受 feature/coordinate、数量和 UTF-8 字节上限约束，单独校验工具候选不足以保护持久状态。
- spatial catalog 按 `sessions/<sessionId>/` 隔离；重启验收必须先证明恢复了原 session identity，再证明 versioned resource/artifact 可读。
- 新增或修改 map 层的 home 段、系统临时目录、存储目录、构建输出或工作区访问时，先更新 [目录与路径规范](directory-layout.md) 的登记表；`map/tests/directory-layout.spec.mjs` 会拒绝未登记路径和不合规权限。数据根解析、实例标记、安装与导入的权威文档是 [installation.md](installation.md)。
- map 记录的 requested WKID `4326` 在 World Imagery 场景可能由 ArcGIS Web-Mercator engine `3857` 渲染；导出和用户界面必须区分请求坐标系与实际 engine 坐标系。
- 新增网络 provider adapter 时，除 adapter 文件外必须同步 `map/spatial-accessibility/src/plugin.ts` 的 Config 面与 `map/spatial-accessibility/src/index.ts` 导出、`map/spatial-accessibility/tests/provider-config.spec.mjs`、fixture 与 key-activated contract lane（`map/spatial-accessibility/tests/vendor-contract.spec.mjs`）、`map/docs/verification-matrix.md` 的 owner 行登记，以及 `map/docs/spatial-accessibility.md` 与中英文 README 配对；只改 adapter 文件不算完成。
- 本机是长期忙宿主，load 常态约 4–9，绝对吞吐读数随宿主负载漂移；性能门禁因此以同运行校准比值门处理该环境差异，不用吞吐读数豁免完整聚合门禁。

## 模块所有者表

| 目录 | 包 | 职责与所有物 | 测试 | 文档 |
|---|---|---|---|---|
| `tool-runtime/` | `@map-harness/tool-runtime` | 可扩展工具运行时：`ToolPackRegistry`、`HybridToolIndex`（Exact + BM25 + 中英文 GIS 同义词）、`toolActivation` 会话投影、`spatial_pipeline` DAG 编排与 `MapShadowAdapter`、可插拔 `ExecutionStrategy`、`TOOL_NOT_ACTIVATED` 自愈中间件与外部 MCP 桥接 | `tool-runtime/tests/*.spec.mjs` | [tool-runtime.md](tool-runtime.md) |
| `tools/` | `@map-harness/map-tools` | 模型可见 `map_*`/`geo_*` 工具定义、单一参数 schema 真源（`schema-registry.ts`）、统一工具身份表（`spatial-catalog.ts`，含 `LEAD_ONLY_MAP_TOOL_NAMES` 与 `CONCURRENCY_SAFE_SPATIAL_TOOLS`）、紧凑按需发现面（`tool-discovery.ts`：`toolSurface: 'compact' | 'full'`，`compact` 默认暴露 21 核心工具 + `spatial_tool_search`/`spatial_tool_call`）、analysis-result meta（`geo-meta.ts`）、稳定错误码（`spatial-errors.ts`）、模型面 `type:'json'` 参数双形态解码（`json-param.ts`：字符串先 `JSON.parse`，畸形 `INVALID_ARGUMENT` 点名参数且不回显过长内容，解码后走既有形状校验）、teammate 只读隔离与写护栏（`team-scope.ts`，先解包 `spatial_tool_call`）、按需 `map_run_code` 执行器（`ptc-tool.ts`）、MCP adapter（`/mcp` 入口）与 `arcgisMcp` 服务契约（`mcp-service.ts`） | `tools/tests/*.spec.mjs` | 本表；MCP 约定见 [arcgis-mcp.md](arcgis-mcp.md) |
| `arcgis-mcp/` | `@map-harness/arcgis-mcp` | 进程内 MCP server/provider：自 `@map-harness/map-tools` 单源派生并注册 75 个空间工具 schema、execution token 绑定、transport 生命周期，以及可选只读 SEP-1865 `ui://` MCP Apps 资源与 CSP 硬化 `GET /api/map/mcp-apps` 路由 | `arcgis-mcp/tests/arcgis-mcp.spec.mjs`、`lifecycle.spec.mjs`、`mcp-apps.spec.mjs`、`composition.e2e.mjs` | [arcgis-mcp.md](arcgis-mcp.md)、[mcp-apps.md](mcp-apps.md) |
| `map-container/` | `@map-harness/map-container` | 权威 `mapContainer` session projection（拆分后的 `src/protocol/` 提交内核，v9/v23 支持目录图层 `>= 16 KiB` 外置 `dataRef` 与 `STATE_SNAPSHOT`/`STATE_DELTA`，解包 `spatial_tool_call` 并折叠直接与嵌套 PTC 事件）、投影派生 `ctx.map` 只读面、会话隔离 `GET /api/map/tiles` MVT 矢量瓦片路由（有界 LRU 缓存与 `ETag`/`304`/`204`）及脱敏 `GET /api/map/health`（node 半），以及 `MapEngineAdapter` 抽象（默认惰性 ArcGIS `arcgis-core` + `vector-tile-headless` 无头适配）、`src/client/panel/` + `src/client/occurrence/` 与会话唯一 tab（browser 半） | `map-container/tests/*.spec.mjs`（含 `plugin.spec.mjs`、`projection.spec.mjs`、`tile-route.spec.mjs`、`engine-adapter.spec.mjs`、`health-route.spec.mjs`、`externalized-layer.spec.mjs`） | [map-container-binding.md](map-container-binding.md) |
| `map-cua/` | `@map-harness/map-cua` | 会话地图的进程内 Computer Use 提供方：按上游 `installCua` 契约把 `cua`/`cua_run_code` 的观察-动作-验证循环落到地图——单一 `map` 应用与 `main` 窗口，截图复用 `map_observe` 捕获，树面暴露 basemap/layers/annotations，指针与键盘经 `map_use` 客户端围栏；`map_use` 保留为兼容路径 | `map-cua/tests/*.spec.mjs`；组合证据 `arcgis-mcp/tests/composition.e2e.mjs` | [computer-use.md](computer-use.md) |
| `layers/` | `@map-harness/map-layers` | 图层呈现契约纯库：版本化 SymbolStyle（single 几何块 + 独占 heatmap 呈现，块透明度与层级透明度相乘）、逐要素 FeatureOverride（`ovr-…@v1`）、零密钥 ImagerySpec 瓦片准入（规范化 `{level}/{row}/{col}`）、组名词表、确定性 12 色 `autoSymbolOf`、`preset:<name>` 预设库（显式 resolve）、`legendOfSymbol` 单符号图例派生（色板带块透明度）；与 spatial-viz 分类权威正交的呈现权威；纯库无 host 行 | `layers/tests/*.spec.mjs`；折叠/工具消费证据见 `map-container/tests/`、`tools/tests/` | [map-layers.md](map-layers.md) |
| `spatial-storage/` | `@map-harness/spatial-storage` | map 自有持久存储库：每会话独立 SQLite 库加可选懒加载离线 `spatial.duckdb` 分析库（`./duckdb`，基于 `@duckdb/node-api`，仅内建零外网扩展）、单调 `SPATIAL_STORE_SCHEMA_VERSION` 与 forward-only 迁移、备份 bundle 与分层不覆盖恢复、引用图/pin/lease、dry-run 先行的暂存/孤儿清理；Session 日志与 projection cache 归上游，本包只复制/丢弃 | `spatial-storage/tests/*.spec.mjs`（含 `duckdb.spec.mjs`） | [storage-lifecycle.md](storage-lifecycle.md) |
| `spatial-catalog/` | `@map-harness/spatial-catalog` | 事务化资源目录：不可变资源版本复制/摘要/featureRef 分配、精确 ref 解析与冻结 RetrievalBundle、分析产物发布（权限继承）、敏感数据治理（`spatial-governance@2`：宿主主体、租户键控 ACL grant 单调版本、撤权/tombstone 与副本不召回文案、审计 trail、授权域隔离缓存、副本登记与召回）、发布配对 projection、`spatialCatalog` host 服务（进程级路由 + `forSession` 会话视图，提供按需懒加载 `openDuckDb()`；store 根为受验证 Config，profile 以 `dshHomePath('spatial-store')` 提供，每会话独立库 `sessions/<sessionId>/`） | `spatial-catalog/tests/*.spec.mjs`（含 `catalog.spec.mjs`、`governance*.spec.mjs`）；链路/入口证据 `tools/tests/catalog-chain.spec.mjs`、`tools/tests/governance-entries.spec.mjs` | [spatial-catalog.md](spatial-catalog.md)、[spatial-governance.md](spatial-governance.md) |
| `spatial-context/` | `@map-harness/spatial-context` | 空间上下文循环：DecisionFrame 领域（GoalContract/PlanState/EvidenceLedger 来源分权）、权威 `decisionFrame` session projection（含预算账本）、有界 pre-step 快照注入（`./agent` 预设行，同时确定性卸载已被替代的历史 `map_observe` 内联图像为 `image/offload` 并豁免活跃 `map_compare_views` 与用户上传图像）、十一张受控方法卡（含定位/拓扑/证据检查三类跨域卡）、`decision-change` meta codec；`decision_update` 工具 handler 由 tools 包承载并委托本包领域逻辑 | `spatial-context/tests/*.spec.mjs`（loop 真实 loop keyless 快照、`observation-pruning.spec.mjs`） | [spatial-context.md](spatial-context.md) |
| `spatial-accessibility/` | `@map-harness/spatial-accessibility` | 可达性层：版本化 `AccessibilitySpec` 方法契约（三层外延/时间窗/方式/阻抗/时间片/障碍/入口/容量/边界规则/直线探索标记）、受控路网 provider（分页、故障码、检查点取消）、持久 `run_submit`/`run_get`/`run_cancel` 存储（服务终态裁决、worker 静止、孤儿裁决 `outcomeUnknown`）、天地图浏览器SDK通道（`tianditu-sdk-road-network`：浏览器端 Key 经真实 JS SDK 页面驾车，可选 peer `playwright`）、人口加权覆盖（守恒/容量/入口）、给定候选比较（可行性/敏感性/固定 revision 导出）、`spatialAccessibility` 投影与 host 服务（store 根为受验证 Config，profile 以 `dshHomePath('accessibility-store')` 提供） | `spatial-accessibility/tests/*.spec.mjs`；链路证据 `tools/tests/run-tools.spec.mjs` | [spatial-accessibility.md](spatial-accessibility.md) |
| `spatial-statistics/` | `@map-harness/spatial-statistics` | 空间统计与时空模式库：版本化 `StatisticSpec`/`PatternSpec` 方法契约（精确资源 ref、字段/分母、空间格网索引距离带权重、标准化、孤立单元排除、置换次数/种子、多重检验、观察窗口/粒度/覆盖率下限、缺测规则 `never-interpolate`、时间前推留出、空间分块网格）、zonal 汇总、全局/局部 Moran's I 与 Getis-Ord Gi*（种子置换 + Cliff–Ord 闭式离散度 + 独立稠密实现交叉核对）、change/cluster/flow 模式（时间前推、断链不插补、诚实 `not_applicable`/`partial`/`unknown`）、证据谱系分组/多尺度阶梯/图例域投影（同版本同分类）；纯库，无 host 行，`stats_*`/`pattern_*` 六工具由 tools 包承载 | `spatial-statistics/tests/*.spec.mjs`；链路证据 `tools/tests/stat-tools.spec.mjs` | [spatial-statistics.md](spatial-statistics.md) |
| `spatial-collab/` | `@map-harness/spatial-collab` | 协同提交契约与引擎：写者/patch/冲突词汇（`spatial-collab@1`）、串行提交引擎（CAS+接受单段、逐 op 期望、幂等 operation id）、补偿撤销目标判定、写者 lease 生命周期（in-flight 静止释放、权限撤销）；工具面 `map_apply_patch`/`map_undo`，宿主面 `ctx.spatialCollab` 写者服务 | `spatial-collab/tests/*.spec.mjs`；链路证据 `tools/tests/collab-tools.spec.mjs` | [spatial-collab.md](spatial-collab.md) |
| `spatial-viz/` | `@map-harness/spatial-viz` | 可视化工作台库与客户端面板：版本化 StyleSpec/LegendSpec 契约（`spatial-viz@1`、manual 断点需统计来源、`sty-…@v1` 版本再生校验）、诚实分类（秩中点 quantile、半开类、具名缺测/越界、比率分类比值）、确定性时区时间轴状态机（缺测帧、播放不逐帧触发模型）、共享筛选身份（`sel-…`）与固定 revision 导出清单；map-container 浏览器半的 Workbench 面板同库渲染 | `spatial-viz/tests/*.spec.mjs`；链路证据 `tools/tests/viz-tools.spec.mjs`；Web ARIA 见 composition lane | [spatial-viz.md](spatial-viz.md) |
| `spatial-decision/` | `@map-harness/spatial-decision` | 空间决策模型库：版本化归因/预测/方案方法契约（`p3-spatial-decision@2`）、association/explain（claim level 恒不升级）、受控效应估计（协变量调整、两期 DiD + SMD/重叠/干扰诊断 + t/Welch 区间 + 诚实降级标签）、线性/阈值/二次岭预测验证/拟合/预测（训练截止、简单基线、时间前推留出、空间分块、区间、漂移/域外）、方案比较与贪心/声明域全局选址分配（显式权重、不可行候选具名、标记默认情景、敏感性）；纯库，无 host 行，八个 `attribution_*`/`forecast_*`/`scenario_compare`/`location_allocate` 工具由 tools 包承载 | `spatial-decision/tests/*.spec.mjs`；链路证据 `tools/tests/decision-model-tools.spec.mjs` | [spatial-decision-models.md](spatial-decision-models.md) |
| `spatial-terrain/` | `@map-harness/spatial-terrain` | 地形与视线库：版本化 `spatial-terrain@1` TerrainSpec（垂直 datum/units/epoch、水平 CRS、精确资源 revision、精度预算、采样策略、可选控制点）、格网高程面（双线性、洞/重复点拒绝）与建筑/体素障碍、采样视线（曲率/折射修正、firstObstruction 诊断、切平面距离定义、不确定度内掠射线诚实 indeterminate）、有界地形预览显示身份（revision 进渲染 token，`TERRAIN_VERSION_CONFLICT` 钉显示-分析同版本）；纯库，无 host 行，`terrain_add_layer`/`geo_line_of_sight`/`terrain_viewshed`/`terrain_slope` 由 tools 包承载 | `spatial-terrain/tests/*.spec.mjs`；链路证据 `tools/tests/terrain-tools.spec.mjs`、`map-container/tests/terrain-display.spec.mjs` | [spatial-terrain.md](spatial-terrain.md) |
| `spatial-realtime/` | `@map-harness/spatial-realtime` | 实时流库：版本化 `spatial-realtime@1`（事件/到达/处理三钟分离、eventId 去重、watermark 滚动窗口、有界迟到修订、缺口 `empty` 物化）、确定性 pull 驱动运行时（有界 intake 背压、单步配额、断线/重连、开放窗口上界、有界保留驱逐）、checkpoint/物化平面（有界编码续跑、篡改摘要拒绝、摘要钉定导出经配对发布为不可变产物、重复物化幂等、已发布报告不被改写）；工作台状态搭载图层 `stream` 块，会话日志单独重放流；纯库，无 host 行，`stream_*` 五工具由 tools 包承载 | `spatial-realtime/tests/*.spec.mjs`；链路证据 `tools/tests/stream-tools.spec.mjs`、`map-container/tests/stream-display.spec.mjs` | [spatial-realtime.md](spatial-realtime.md) |
| `spatial-scale/` | `@map-harness/spatial-scale` | 大规模分布式数据通道库：版本化 `spatial-scale@1`（不可变内容寻址分块版本——ZSTD GeoParquet row-group 分块并只读兼容 `.ndjson`、逐块 sha256+bbox、schema/CRS/时间/授权元数据、manifest 唯一提交点）、有界 range/tile/query 读取（digest 验证、游标断点续读、整块剪枝、预算超限具名拒绝）、worker 子进程平面、发布与溯源、固定 workload 基准；纯库，无 host 行，`scale_*` 三工具由 tools 包承载 | `spatial-scale/tests/*.spec.mjs`（含 `geoparquet.spec.mjs`）；链路证据 `tools/tests/scale-tools.spec.mjs` | [spatial-scale.md](spatial-scale.md) |
| `spatial-perf/` | `@map-harness/spatial-perf` | 空间性能容量服务与基准库：版本化 `spatial-perf@2`（冻结 workload 与钉定 fixture 摘要、compute-mix 校准探针）、闭表分段测量、hard 累计预算准入（经 `map-web` host 行 `spatialPerf` 在 `/api/map/change` 与 `scale_*` 实时执行，最终操作提交前具名拒绝并保留旧状态；估计成本只记录不强制）、固定 workload 基准；CI 门禁为其基准套件 lane，诊断命令 `pnpm --filter @map-harness/spatial-perf run bench` | `spatial-perf/tests/*.spec.mjs`（含 `benchmark-gate.spec.mjs` 与 `runtime-budget.spec.mjs`） | [spatial-perf.md](spatial-perf.md) |
| `spatial-observability/` | `@map-harness/spatial-observability` | 空间观测运维服务与库：版本化 `spatial-observability@1`（规范关联身份 ambient 传播、六值结果词表、版本化错误码、低基数闭表指标、可见脱敏、审计日志永不采样丢弃、六平面分离健康与派生 readiness、确定性故障注入矩阵与重放恢复、字节有界诊断导出）；经 `map-web` host 行 `spatialObservability` 挂载，供 `map-container`（含 `GET /api/map/health`）、`spatial-catalog`、`map-tools` 与 `arcgis-mcp` 非阻塞采纳 | `spatial-observability/tests/*.spec.mjs`（含 `correlation.spec.mjs` 与 `runtime-wiring.spec.mjs`） | [spatial-observability.md](spatial-observability.md) |
| `spatial-connect/` | `@map-harness/spatial-connect` | 外部数据连接与有界本地导入服务：版本化 `spatial-connect@1`（PostGIS/对象存储/COG 三族协议验证、≤16 连接、环境凭据引用）、有界只读 DuckDB 本地导入（`importReadOnly`/`importReadOnlyWithDuckDb`，安全读取本地 GeoJSON/Parquet 不可变发布进会话目录）与可选 `spatialSearch` 天地图检索服务；keyless 脚本服务器契约 lane + key-activated 复验 lane（自跳过） | `spatial-connect/tests/*.spec.mjs`（含 `duckdb-import.spec.mjs` 与脚本服务器验证） | [spatial-connect.md](spatial-connect.md) |
| `spatial-python/` | `@map-harness/spatial-python` | opt-in Python 3 GIS 子进程工作器（`spatialPython` Cordis 服务，默认 `enabled: false`）：环境凭据白名单剥离（阻断 `DEEPSEEK_*`/`AMAP_*`/`TIANDITU_*`/`HTTPS_PROXY`）、stdin/stdout 字节上限、`SIGKILL` 超时回收与缺失二进制优雅降级 | `spatial-python/tests/spatial-python.spec.mjs`、`map/tests/gis-benchmark.spec.mjs` | [spatial-python.md](spatial-python.md) |
| `client-ui-brand/` | `@map-harness/client-ui-brand` | 侧栏品牌行（browser 半） | 覆盖于 composition e2e（品牌行渲染） | 上游 README 槽位表 |
| `lbs-keyring/` | `@map-harness/lbs-keyring` | LBS 密钥池与选择策略：六供应商有序槽位（首槽沿用原 ref，新增槽位用编号 ref，≤8/家）、`priority`/`round-robin`/`random` 三模式（跳过停用、未配置与冷却槽位）、值自由的逐 key 状态（结局码/冷却/次数/最近使用）、宿主 `lbsKeyring` 服务按操作经凭据 seam 解析选中值；设置命名空间 `map-lbs-keyring` 走 volatile Config 与 `settings/document-updated`；未挂服务时三个消费方回退单 ref | `lbs-keyring/tests/*.spec.mjs`（policy/service 纯单测）；`ui-settings-lbs/tests/pool-*.spec.mjs`；三个消费方 `tests/pool-selection.spec.mjs` | [lbs-keyring/README.md](../lbs-keyring/README.md) |
| `ui-settings-lbs/` | `@map-harness/ui-settings-lbs` | LBS 密钥设置页（browser 半，credentials 域读写） | `ui-settings-lbs/tests/controller.client.spec.mjs`；Loader/built 入口 smoke | [verification-matrix.md](verification-matrix.md) |
| `profiles/` | `@map-harness/map-web` | map-web bundle：`cordis.patch.yml` 组合面（品牌、右栏聚焦、root native 工具呈现、`agent-team` 默认启用与可选 `preset-ptc`、单条 `insert:` 块） | `map/tests/loader-smoke.spec.mjs`（真实 Loader） | 本文「Loader 组合」 |
| `presets/` | —（用户根组合） | `map-analyst` agent preset：persona、工具行、`tool-jobs` 与隔离的 `delegation` 组（`tool-subagent-control`/`tool-subagent`/`tool-subagent-fork`/`workflow-ptc`/`tool-workflow`） | `map/tests/loader-smoke.spec.mjs`、composition e2e 断言安装与工具集 | [arcgis-mcp.md](arcgis-mcp.md) |
| `bin/` | —（启动/构建包装器） | `map-harness.mjs`（调用上游 launcher）、`build.mjs`（map 聚合构建）、`build-web.mjs`、`test.mjs`（测试聚合）；独立实例层：`instance-home.mjs`（数据根/标记）、`instance-preload.mjs`（入口 preload）、`instance-lock.mjs`（主服务锁）、`install-manifest.mjs`/`install-layout.mjs`/`install-transaction.mjs`/`manage.mjs`（managed 安装与维护）、`instance-import.mjs`（旧数据导入） | `map/tests/loader-smoke.spec.mjs`、`built-smoke.spec.mjs`、`map/tests/instance-*.spec.mjs`、`map/tests/installation-docs.spec.mjs` | 本文；[installation.md](installation.md) |
| `application-runtime/` | `@map-harness/application-runtime` | 依赖型成品部署根，复用DSH运行闭包；本机固定引擎编译地图核心并封入可执行文件，浏览器仅保留呈现产物 | `map/tests/application-package.spec.mjs` | github-release.md |
| `release/` | —（发布配置与说明） | 产品版本、公开双语说明、更新说明及启动/安装脚本（`start-web.*`、`install-map.*`、`uninstall-map.*`、`install.json` 安装契约）；正式附件为 `build-application.mjs` 构建并由 `pack-web-service.mjs` 打包的脚本启动 Web 服务归档 | `map/tests/runtime-release.spec.mjs`、`map/tests/application-package.spec.mjs`、`map/tests/managed-install.spec.mjs` | github-release.md、[installation.md](installation.md) |
| `community/` | `dsh-plugin-map` | 独立社区插件与发布暂存：`plugin/` 的 host/client 入口、locale、图标与 bundle patch 走 allowlist 导出，`release.mjs` 在空目录生成 commit 钉定的市场索引并扫描私密内容；不进入 Map profile 链接 | `community/tests/distribution.spec.mjs`、`host.spec.mjs`、`view.spec.mjs`、`web.e2e.mjs` | [plugin README](../community/plugin/README.md) |
| `tests/` | —（map 级工程门禁） | 拓扑/依赖图/清单一致性（`topology.spec.mjs`）、exports/source 平面（`build-exports.spec.mjs`）、built 冒烟与 JSDoc（`built-smoke.spec.mjs`）、真实 Loader 冒烟（`loader-smoke.spec.mjs`） | 自身即检查 | 本文 |
| `docs/` | — | map 层设计与决策记录 | —（拓扑门禁校验目录覆盖） | 自身 |

## 依赖方向

静态依赖只允许自上而下；反向即拓扑门禁失败（`map/tests/topology.spec.mjs`）：

```text
profiles/map-web（bundle 行） ─┐
map-web host 行 ────────────────┼→ tools ─→ map-container ─→ 仅上游（@deepseek-ai/*、外部库）
presets/map-analyst（agent 行） ─┘
                               │        ├→ spatial-catalog ─→ spatial-storage（仅 Node 内建模块 + @deepseek-ai/*）
                               │        ├→ spatial-context ─→ map-container（类型面；仅 Node 内建 + @deepseek-ai/*）
                               │        ├→ spatial-accessibility（仅 Node 内建 + @deepseek-ai/*）
                               │        ├→ spatial-statistics（仅 Node 内建）
                               │        ├→ spatial-decision ─→ spatial-statistics（权重/置换内核复用）
                               │        └→ spatial-viz（无 map 依赖；tools 与 map-container 单向消费）
                               └→ arcgis-mcp ─→ tools
spatial-perf（独立，仅 Node 内建 + @turf/turf；`map-web` 挂载为 `spatialPerf`，消费方经结构切片按需准入）
spatial-observability（独立，仅 Node 内建；`map-web` 挂载为 `spatialObservability`，ambient scope 经 AsyncLocalStorage 传播关联身份）
spatial-connect（独立，Node 内建 + schemastery/zod；`map-web` 挂载提供连接验证、有界 DuckDB 只读导入和可选空间检索；凭据只经环境引用进入）
spatial-python（独立，仅 Node 内建 + schemastery；`map-web` 默认 `enabled: false` 挂载 `spatialPython`，凭据剥离后执行 Python 3 子进程）
client-ui-brand（独立，仅上游）
```

- 包内每条 bare import 必须在该包 `package.json` 声明（dependency hygiene，与上游 `verify-package-dependencies` 同规则）。
- 上游目录（`packages/`、`apps/`、`scripts/`、`vendor/`、`website/`、`native/`、`python/`、`benchmarks/`、`docs/`）禁止 import `@map-harness/*` 或以相对路径进入 `map/`；唯一允许的上游差异是 `pnpm-workspace.yaml` 的 `map/*` glob（见 [../UPSTREAM.md](../UPSTREAM.md) 零冲突检查）。
- wrapper 链接集 = 构建集聚合 ∪ `map-web`；patch insert 行 ⊆ wrapper 链接集；preset 行解析到 workspace 包及其 exports 子路径。三者由拓扑门禁交叉校验，防止漂移。

## 平面与入口

| 平面 | 消费者 | 入口 | 证据 |
|---|---|---|---|
| source | 测试（`node --test --experimental-strip-types`，相对 `.ts` 导入） | `*/src/*` exports 子路径 | `build-exports.spec.mjs`：map 测试禁止 bare `@map-harness/*` 与 map 包 `lib/` 导入，杜绝双 singleton |
| artifact（node） | Loader/profile 链接 | `lib/index.js`、`tools/lib/mcp.js` | `built-smoke.spec.mjs`：plain Node 导入，具名 plugin 契约（`name`/`inject`/`apply`），无 `default` 导出 |
| artifact（web） | 浏览器 module loader | minified `lib/client.js`（closure-factory，`window.__ModuleLoader__.load` banner）与动态拆包 `lib/client.*.js`（如 `@arcgis/core` 惰性块 `lib/client.occurrence.js`） | `built-smoke.spec.mjs`：banner/factory 与 chunk 结构 |
| preset | Map 数据根 `<map-home>/.agent-presets/map-analyst` | wrapper 首次启动复制 | `loader-smoke.spec.mjs`、composition e2e |

类型契约：`tsc -b` 产出 `lib/types`（各包 tsconfig references 指向上游项目）；map 层 JSDoc 由 `built-smoke.spec.mjs` 对生成 `.d.ts` 的导出逐一校验（上游 `verify-export-jsdoc` 只扫 `packages/*/*/src`）。

## Loader 组合与工具呈现

- profile 栈：`dsh-base → dsh-web-app → @map-harness/map-web`（bundle patch）→ 用户 `cordis.patch.yml` → `--patch` overlay。
- map-web patch 在 root 作用域禁用上游 native 和 PTC 注册表，由 `map-tool-runtime` 提供原生工具入口，保持地图工具与 MCP dispatch 的直接调用及其 `presentationMeta`，不把 root 工具列表替换为 `run_code`（`loader-smoke.spec.mjs` 检查 `DSH_TOOLS_MODE=ptc|both` 下 root 继续使用 Map 注册表；composition e2e 检查模型工具集没有 `run_code`）。上游 `preset-ptc` 保持启用并与 `map-analyst` 共存；`agent-team` 设 `defaultEnabled: true`（`maxTasks: 256`）为新根会话默认启用 Agent Team 编排。`map-analyst` preset 挂载 `tool-jobs` 与隔离的 `delegation` 组（`isolate: { workflowEngine: true }`，含 `tool-subagent-control`、`tool-subagent`、`tool-subagent-fork`、`workflow-ptc`、`tool-workflow`），`@map-harness/map-tools` 在 `ptcRuntime` 就绪且激活 preset 非 `ptc` 时按需注册 `map_run_code`。
- 空间工具的名称、family、owner 与 meta 版本统一由 [`SPATIAL_TOOL_CATALOG`](../tools/src/spatial-catalog.ts) 声明，注册名称与该表逐项对齐，不在概览文档另维护计数。75 个空间工具经内部 MCP provider（tools/list 冻结 + tools/call dispatch）提供，与按需 `map_run_code`（`ptc-tool.ts`，位于 `SPATIAL_TOOL_CATALOG` 之外）及 preset 的上游 shell/fs/todo/jobs/delegation 行共存；工具重名由上游注册表拒绝（`lifecycle.spec.mjs` 验证）。`mapContainer`、`spatialCatalog`、`spatialAccessibility` 与 `decisionFrame` 四个投影均同时折叠直接 `tool/call`/`tool/result` 与嵌套 `tool/ptc-dispatch-start`/`tool/ptc-dispatch` 事件；subagent teammate 经 `subagents.rootOf(agent).session` 只读访问 Lead 的地图状态与视窗（`spatial-context/src/agent.ts` 与 `team-scope.ts`），`decisionFrame` 与预算仍归属各自会话，Lead 独占可见地图写入。
- 组合健康检查（keyless）：`map/tests/loader-smoke.spec.mjs` 检查真实 wrapper 的 `--dump-config`、全部 host/preset 行、执行器启停状态与 wrapper 声明的完整链接集；具体清单随 `map/bin/map-harness.mjs` 与 profile 更新，不另维护数量。
- 地图、目录、可达性和决策帧投影在插件激活时等待 `register()` 返回，再发布读取服务；各服务保留自己的 typed handle，不从注册表按字符串取内部状态。注册的释放由投影服务记录在调用方插件 fiber 上，消费者通过 `ctx.map`、`ctx.spatialContext` 等所有者服务读取。
- 注意：Loader 对「行名无法 import」只降级为 warning 继续启动（上游行为）；map 层因此把行名可解析性放进拓扑门禁（CI 阶段拦截）。host `map-tools` 与 `arcgis-mcp` 的 effect 按 profile 顺序激活，provider 缺失时 MCP adapter activation 快速失败（见下）。

## Config、凭据、健康与关闭

- **Config**：部署差异由各 Cordis 行的受验证 Config 承载，缺失或非法配置在加载期响亮失败，不静默回退。LBS 缺省为受控格网；高德、天地图、天地图浏览器SDK（`TIANDITU_SDK_KEY`，浏览器端 Key 走真实 JS SDK 页面而非 REST）、Mapbox、百度、腾讯的选择、凭据引用与可选 `baseUrl` 见 [spatial-accessibility.md](spatial-accessibility.md)。天地图 JS API 加载器在 onload 后第二阶段才注入服务类（立即检查会误判为无服务类的残缺构建）；SDK 页面等待至多 10 秒再判定，真 stub 归可重试的 `TEMPORARILY_UNAVAILABLE`，不作代码缺陷归因。工具名、CRS 格式等协议常量与工作区逃逸拒绝等安全不变量不配置化。
- **环境引用**：`MAPHARNESS_HOME` 是唯一公开数据根覆盖；wrapper 准入实例后将其解析结果桥接为内部 `DSH_HOME`/`DSH_AGENTS_HOME`/`DSH_RESOURCE_CACHE`（解析与冲突规则见 [installation.md](installation.md)），继承的 DSH 根不参与选择；供应商环境变量名由对应 Config 的凭据引用指定，其余环境原样透传。
- **凭据**：LBS 与[外部数据连接](spatial-connect.md)的配置只保存环境变量引用。值只在运行时内存持有，不入配置默认值、日志或诊断。模型凭据仍由上游提供者管理；ArcGIS 底图当前使用 keyless 瓦片。
- **启动失败**：built 产物缺失 → wrapper 退出码 1 并给出构建命令（`loader-smoke.spec.mjs`）；MCP adapter 在 host 无 `arcgisMcp` provider 时 activation 报错（`lifecycle.spec.mjs`）；MCP catalog 出现未知/重复/缺失工具名时 provider 初始化即抛错（`arcgis-mcp.spec.mjs`）。
- **abort**：ToolRuntime AbortSignal 贯穿 MCP client 调用；map mutation 入口与文件 IO 后各检查一次，geo 工具在入口检查一次（后续计算同步），已中止的执行不返回可折叠候选、不返回 analysis meta。取消后的结果由 loop 记为无 meta 的错误结果，投影按失败准入不动权威地图（`lifecycle.spec.mjs` 确定性 barrier，含 geo 在途取消与 dispose）。
- **dispose/quiescence**：fiber dispose → unprovide service → abort 在途调用并等待本地 handler 结算（`Promise.allSettled`）→ 关闭双向 transport；dispose 幂等，之后调用报 `disposed`，且在途调用结算前 dispose 不返回（`lifecycle.spec.mjs` 确定性 barrier）。`ctx.map` 只读面随插件 fiber 卸载，重挂载得到全新折叠（HMR 语义，`map-container/tests/plugin.spec.mjs`）。
- **就绪**：keyless 组合健康 = `--dump-config`；完整启动就绪 = web URL 行 + HTTP 200（composition e2e 实测）。

## 测试矩阵与快照归属

能力→证据层（unit/integration/Loader/snapshot/numeric/perf/ops）全矩阵、回放 fixture 清单、资源可靠性约定与 out-of-scope 记录的权威清单见 [verification-matrix.md](verification-matrix.md)，由 `map verification matrix gate` 套件机器校验；本表只保留逐套件命令。

| 面 | 套件 | 命令 | 前置 |
|---|---|---|---|
| 容器/协议/projection/occurrence | `map-container/tests/*.spec.mjs`（`map-rig.mjs` 共享真实 Session 投影 rig） | `pnpm --filter @map-harness/map-container run test` | 上游 `pnpm run build` |
| 工具/GIS 数值/提交协议/run 链路 | `tools/tests/*.spec.mjs`（`numeric-answers.spec.mjs` 为解析答案数值门禁） | `pnpm --filter @map-harness/map-tools run test` | 同上 + `@map-harness/map-container` 构建（handler 运行时依赖其 lib） |
| 可达性契约/provider/run 存储/覆盖/比较 | `spatial-accessibility/tests/*.spec.mjs`（source 平面） | `pnpm --filter @map-harness/spatial-accessibility run test` | 上游 `pnpm run build`（deps） |
| 统计/模式契约/数值/证据谱系 | `spatial-statistics/tests/*.spec.mjs`（source 平面，含 9! 全枚举与稠密实现交叉核对） | `pnpm --filter @map-harness/spatial-statistics run test` | 上游 `pnpm run build`（deps）+ 本包 `tsdown`（tools 链路经 built 入口解析 bare import） |
| 统计/模式工具链路（配对/发布/meta/拒绝路径） | `tools/tests/stat-tools.spec.mjs`（并入 tools lane） | `pnpm --filter @map-harness/map-tools run test` | 同上 + `@map-harness/spatial-statistics` 构建 |
| 决策模型契约/数值/归因/预测/优化 | `spatial-decision/tests/*.spec.mjs`（source 平面，t/正态分位数对照公开值） | `pnpm --filter @map-harness/spatial-decision run test` | 上游 `pnpm run build`（deps）+ 本包 `tsdown`（tools 链路经 built 入口解析 bare import） |
| 决策模型工具链路（配对/发布/meta/claim level/拒绝路径） | `tools/tests/decision-model-tools.spec.mjs`（并入 tools lane） | `pnpm --filter @map-harness/map-tools run test` | 同上 + `@map-harness/spatial-decision` 构建 |
| 可视化契约/分类/时间轴/联动导出 | `spatial-viz/tests/*.spec.mjs`（source 平面；环境无关纯库，浏览器同源复用） | `pnpm --filter @map-harness/spatial-viz run test` | 上游 `pnpm run build`（deps）+ 本包 `tsdown` |
| 可视化工具链路（发布配对/set-style 折叠/统一分类域/拒绝路径） | `tools/tests/viz-tools.spec.mjs`（并入 tools lane） | `pnpm --filter @map-harness/map-tools run test` | 同上 + `@map-harness/spatial-viz` 构建 |
| MCP 协议/会话绑定/取消/dispose | `arcgis-mcp/tests/arcgis-mcp.spec.mjs` + `lifecycle.spec.mjs` | `pnpm --filter @map-harness/arcgis-mcp run test` | 同上 |
| 存储迁移/备份/引用保护/清理 | `spatial-storage/tests/*.spec.mjs`（source 平面，仅 Node 内建模块，无构建前置） | `pnpm --filter @map-harness/spatial-storage run test` | 无 |
| 性能容量（契约/采样/预算/workload/基准 gate） | `spatial-perf/tests/*.spec.mjs`（source 平面，rig 注入真实投影/目录/worker 面） | `pnpm --filter @map-harness/spatial-perf run test` | 上游 `pnpm run build` + map 包构建（rig 经 src 解析 sibling 包） |
| 观测运维（契约/脱敏/指标/健康/故障注入/correlation） | `spatial-observability/tests/*.spec.mjs`（source 平面，correlation rig 挂真实投影/持久后端/目录） | `pnpm --filter @map-harness/spatial-observability run test` | 上游 `pnpm run build` + map 包构建（rig 经 src 解析 sibling 包） |
| 外部连接（配置面/凭据引用/协议验证/keyless 契约 lane + live 复验） | `spatial-connect/tests/*.spec.mjs`（source 平面，脚本服务器承载真实 socket/fetch 语义） | `pnpm --filter @map-harness/spatial-connect run test` | 无（仅 Node 内建；live lane 未设 `SPATIAL_CONNECT_*` 自跳过） |
| Python GIS 工作器（凭据剥离/超限拒绝/优雅降级） | `spatial-python/tests/*.spec.mjs` | `pnpm --filter @map-harness/spatial-python run test` | 无（缺失 Python 包自降级） |
| 离线 GIS 吞吐与校验基准（MVT/DuckDB/统计/Python 对账） | `map/tests/gis-benchmark.spec.mjs` | `node --test --experimental-strip-types map/tests/gis-benchmark.spec.mjs` | `map/bin/build.mjs`（可选 `python3`） |
| 工程门禁（拓扑/清单/平面/built/JSDoc/Loader/可靠性/built 重放/矩阵一致性/发布与品牌隐私） | `map/tests/*.spec.mjs` | `node map/bin/test.mjs --build` | 同上 |
| 真实 Loader + 浏览器 + 模型供应商替身 | `arcgis-mcp/tests/composition.e2e.mjs` | `pnpm --filter @map-harness/arcgis-mcp run test:composition` | `node map/bin/build-web.mjs` + Playwright |

聚合入口：`node map/bin/test.mjs [--build]` 按依赖序跑表内各聚合 lane；composition e2e 单独成 lane（需要 web 构建与浏览器）。

**快照归属**：`snapshots/session/map-analyst-turn` 保存真实模型经 map-analyst 组合执行的资源注册、解析、缓冲与上图链路，以及 spatial-context 注入文本；keyless 回放检查已录制行为。各分析模块的 schema 与 content 覆盖、真实供应商证据和未录制行为以 [verification-matrix.md](verification-matrix.md)「门禁归属、刷新规则与审查流程」为准。`map/tests/glm-deepseek-parity.spec.mjs` 只检查已提交语料的共同结构，不代表新的真实供应商请求通过。

## 已知陷阱

- ArcGIS 4.x 2D `TextSymbol` 从 `static.arcgis.com/fonts/` 加载字形 PBF，只有托管字体存在（如 `noto-sans-regular`）；`microsoft-yahei` 这类缺失字体返回 404，整层停止绘制。需要系统字体（微软雅黑）的地图标注走 `map/map-container/src/client/label-overlay.ts` 的 HTML 覆盖层。
- 标签覆盖层在相机移动期间隐藏（`view.stationary` 为假），静止后重排再显示；ArcGIS 属性监听合批，逐帧重投影仍会滞后一到两帧，不要再往 `watch(readCamera)` 上加跟随逻辑。描边用不透明 `-webkit-text-stroke` 加 `paint-order`，不用 `text-shadow` 模糊外发光。
- 要素没有符号时 ArcGIS 渲染为黑色默认符号，`symbolFor` 必须始终返回符号。无声明符号的图层由 `@map-harness/map-layers` 的 `inferredSymbolOf`（图层名与 id 关键词）推断语义，地图、图层芯片与面板图例共用它；`map-container` 读 `map/layers/lib`，改 `layers/src` 后必须重建（`tsc -b` 加 `tsdown`），否则 `map-container` 测试报缺少导出。
- 地图 composition e2e 收尾时先 `stopProcessTree(app)`，再 `provider.closeAllConnections()` 与 `provider.close()`；先关假 provider 会被应用的 keep-alive 连接挂住，直到 240 秒测试超时。
- 修改 spatial-context `预算:` 行格式时，同一改动必须更新 `packages/test-support/session-snapshot/src/identity.ts` 的 `SPATIAL_BUDGET`；否则 `elapsed` 时钟值漏进刷新后的 map 快照，下一次回放失败。
- packaged app 可能同时加载两份 `dsh-app-boot`；root Include 引用由 Loader 实例持有，供两个副本共用，随 Loader 生命周期释放。
- ArcGIS cached view 的 `zoom` setter 可能被忽略并停留默认值；同步相机必须同时写规范化的 `scale`，否则 `map_fit_view` 的 center 正确但相机 zoom 不会更新。
- Wayback 官方目录与 capabilities 对 release `15084` 的图层标识分别写 `WB_2015_R14` 和 `WB_2015_R04`。固定 release 模板必须唯一匹配；不要要求该条标识相等，也不要对其他错配泛化放行。
- `map_use` 的像素位移必须保留截图的实际 scale/rotation；ArcGIS native LOD zoom 不等于 `zoomFromScale` 定义的应用 zoom。候选携带精确 scale，并在应用时关闭 snapToZoom；平移与锚点缩放以独立 SDK 屏幕控制点验收，不能放宽像素容差掩盖比例尺漂移。
- 显式来源代理（`Config.sources.proxy.outboundProxy`）在本部署只接受带 userinfo 的完整代理 URL；CONNECT 目标必须是 hostname，对已核验 literal IP 发起 CONNECT 会被代理拒绝，因此 `targetResolution`（`local`/`proxy`）必须可配置。产品不消费环境 `HTTPS_PROXY`，只有 `urlEnv` 命名的变量参与；代理凭据从 URL 提取为内存 header 后即从 URL 剥离。CONNECT 隧道 socket 按 operation 跟踪，caller abort/timeout/dispose 与 `finish` 都必须 destroy；`https-proxy-agent` v9 的 `signal` 无法中断在途 CONNECT，不能拿它当取消语义。
- Wayback 官方 host（`wayback*.maptiles.arcgis.com`）的 AAAA 轮转可能返回 Teredo 过渡地址（RFC 4380，ipaddr.js range=`teredo`）。它不是可拨号 unicast，也不指向私网：`sourceResolvedAddressIgnorable` 只丢弃该候选，其他任何私网/metadata/link-local/multicast 候选仍整组 `SOURCE_RESOURCE_DENIED`。同一环境实测 resolver 会间歇返回 `ESERVFAIL`（每约 32 次请求一次），所以 `resolveReplies` 对可重试 DNS 码换新 resolver 重试 2 次（150/300ms），耗尽后仍报 `SOURCE_UNAVAILABLE`；直连与代理共享该策略，不改变实际可拨号 literal 集合。
- pkg 的 SEA prelude 只把 `V:`、`C:` 认作 Windows 快照根，而 GitHub Windows runner 把包解压到 `D:`：`insideSnapshot` 对 `D:\snapshot\node_modules\...` 返回假，`process.dlopen` 不再改写到 `node_modules` 副本，原生模块（如 koffi）加载失败、模型请求数为 0。封包时由 `map/bin/application-sea.mjs` 的 `driveAgnosticSnapshotPrelude` 改写两份 prelude（bootstrap 代码与其 worker 字符串副本），跨盘符回归见 `map/tests/application-sea.spec.mjs`。
- `map-container` 浏览器半不能运行时导入 `@deepseek-ai/dsh-attachment`；其包入口导入 `node:buffer`，Vite 会把该内置模块 externalize 成浏览器错误并使页面白屏。需要附件引用类型时只使用 `import type`，并让已验证附件 id 在客户端以本地 branded 断言表达；`map/map-container/src/client/panel-view.ts` 与真实浏览器 composition 用例固定了这一约束。
- 把不存在的 `.spec.mjs` 传给 `node --test` 时，Node 静默跳过形成假绿；先补真实测试再勾选任务。当前 live 授权只含一张隔离合成截图与 `map_observe → map_markup`；双图 live 需单独授权。
- 双图 live 的 `TRANSPORT` 若发生在首个 `/messages` 成功、工具结果含 image block、却没有任何 `/files` 上传之前，是模型请求构造阶段的本地失败，不是上游错误：`prepareImages`/`prepareFileIds`/`serialize`/`prepareRequestExtensions` 任一异常都会被 `DeepSeekAdapter.generate` 包成 `TRANSPORT`。失败报告必须保留 relay.failure、upstream、pageErrors、denied 与 session events；缺字段不能当通过证据，页面出现终态「处理失败」后立即失败，不要等 300 秒结束标记。`map_compare_views` 的 renderer 必须输出完整 `ImageAttachmentRef`（`attachmentId`、`mediaType`、`bytes`、`width`、`height`）；只剩 `attachmentId/mediaType` 时真实 `LocalAttachmentStore` 会因 metadata 不匹配报 `ATTACHMENT_CORRUPT`，且在 `/files` 上传前失败。回归用生产 renderer + `DeepSeekAdapter` + `LocalAttachmentStore` 同时覆盖两种历史：完整 ref 产生两次 `/files` 与一次 `/messages`，旧两字段 ref 在发请求前失败且不产生第二次 `/messages`。
- 双图 live 复跑前必须先跑 `node map/bin/build.mjs`：`pnpm run build:artifacts` 不重建 map workspace 的 `lib/types/*.js`，应用入口消费的是 `map/tools/lib` 产物。源码已修完整 `ImageAttachmentRef` 但 `lib/types/visual-change-tools.js` 仍是两字段 renderer 时，session log 会继续写两字段 image block 并触发上述 `TRANSPORT`。`runVisualChangeLiveQualification` 还必须在读取 relay 记录前等「停止生成」按钮隐藏和所有请求 completed；否则页面仍显示「深度求索中」，上游明明 200 也会被断言成 `status:null` 假失败。live 授权 env 的 authority 必须与授权 decision 记录的 `authority: user:<reference>` 完全一致。

## 品牌与版本标识

- 产品标题固定为「Map Harness」，侧栏第二行为版本标识。版本标识只由私有构建环境变量 `DSH_CLIENT_MAP_ORG_NAME` 提供单位名称；未设置时显示「社区版」。真源是 `map/client-ui-brand/src/client/edition.ts`，`map/bin/build-web.mjs` 同步生成浏览器标题（`Map Harness · 社区版` 或 `Map Harness · 单位名`）。空会话主视觉与侧栏共用地图钉徽标（`conversation.hero.brand.mark` 插槽占用），主视觉标题来自上游 `ui-conversation` 的 `hero.headline` locale（重放补丁，全 locale 为 Map Harness）；主视觉徽章读取同一 `DSH_CLIENT_MAP_ORG_NAME` 构建定义（`heroEditionBadge`），私有构建显示单位名，社区/上游构建回退 locale 的「预览版」。
- 产品版本唯一源是 `map/release/version.json`：`map/bin/build-web.mjs` 把它作为 `DSH_CLIENT_VERSION` 注入整条构建链（社区与私有构建一致），设置页版本行因此始终与发布 tag 同号；`map/bin/publish-release.mjs` 拒绝与版本源不一致的 `--version`。根 `package.json` 的 version 字段语义是上游基线号（受 `check-workspace-constraints` 约束随全部 dsh 包同步），不得当作产品版本展示或发布依据。
- 真实单位信息不得进入 GitHub 的源码、注释、测试、构建产物、提交信息、说明或截图；Unicode 转义等可逆编码不算脱敏。公开默认显示「社区版」，测试只用虚构名称。私有化构建变量必须覆盖整条构建链，例如 `DSH_CLIENT_MAP_ORG_NAME='示例部署单位' node map/bin/build-web.mjs`；该入口把同一变量传递给上游与 map 的整条构建链。
- 公开构建先校验公共环境，执行项目清理器并清除其余发布输出，再完整重建上游与 map 包，对源码和运行包输入生成摘要记录；原生应用编译地图主机核心并校验完整部署目录，发布器只接受绑定该源码摘要的成品。私有构建、缺记录、源码或产物变化均拒绝公开发布；清空环境变量不能洗白旧私有构建。发布步骤见 github-release.md。
- `map-analyst` 预设的显示名称为「地图分析模式」，与上游「标准模式」等命名一致；`map/presets/map-analyst/preset.yml` 与 `map/profiles/map-web/presets/map-analyst.patch.yml` 的 `name`/`description` 保持一致。

## 发布、升级与平台

干净 checkout 全链：

```sh
pnpm install
node map/bin/build-web.mjs # 清理并构建上游、map 与 Web 前端
pnpm run build:check       # 聚合测试与脚本类型检查
node map/bin/test.mjs      # 全部 map 测试（或 --build 连带 map 构建）
node map/bin/map-harness.mjs --no-open
```

### Windows 发布构建

`win-x64` Web 服务包必须在原生 Windows x64 上构建、打包和验收，优先使用固定版本的 GitHub-hosted Windows x64 runner。`build-application.mjs` 只构建当前宿主，`smoke-web-service.mjs` 要求验收 target 与宿主一致并拒绝 Wine；Linux 容器不能执行 Windows PE，Windows-on-ARM 上的 x64 转译也不满足原生验收。Actions 必须通过只读部署凭据从 Gitea 检出发布 commit 的完整源码；GitHub 只承载 release，构建仓不保存源码快照，裁剪快照的源码摘要与发布机不符（见 GitHub 发布规范）。构建 job 上传 ZIP、manifest 和哈希；独立干净 runner 下载同一 ZIP 后在 checkout 外解压，执行真实浏览器、token URL、重启数据保留、正常退出和无残留进程验收。只发布验收通过的同一 ZIP，不重新构建。

独立验收 runner 先用同一源码执行 `node map/bin/build-web.mjs` 生成社区版源码校验记录；`build:artifacts` 不生成该记录。浏览器验收使用合成地图工作台场景，不依赖可能被构建快照排除的 `snapshots/` 会话记录。

门禁归属：map 层自有门禁 = 上表命令 + 各包 `tsc -b`（随 build）；上游聚合门禁（lint 严格 override、doc-sync、hygiene/publint、coverage）扫描范围为 `packages/`/`apps/`/`docs/`，不含 `map/`——map 层以 `map/tests` 工程门禁 + per-package tsc 等价覆盖，不在上游聚合中重复报名。上游更新、零冲突检查、断裂面修复见 [../UPSTREAM.md](../UPSTREAM.md)；回滚 = 回退 map 层提交（上游区无 diff，见其检查命令），Map 数据根内的 `.agent-presets/map-analyst` 由 wrapper 「不覆盖已存在文件」语义保持稳定。

平台限制：Node `^24.22.3 || >=26.13.1`（测试用 `--experimental-strip-types`）；`lib/client.js` 仅浏览器消费；composition e2e 在 macOS/Linux 跑（Windows 分支已写 taskkill 路径但未纳入常规验证）；wrapper 在 win32 经 `shell: true` 调 pnpm。外部 Python/数据库 provider 属后续部署阶段，不新增绕过 profile 的应用入口。

composition lane 的两个运行前置（本地与 CI 同）：

- **构建产物必须与源码一致**：map 层 `lib/` 是本地构建产物，跳过 `node map/bin/build.mjs` 就跑 lane 时，应用会以旧代码启动。典型征兆是 spatial-context 快照仍写退役的 `kind:'plugin'` source，v4 会话在首个事件报 `format v4 message requires a producer-owned source kind`——这不是源码回归，重建即消。
- **headless Chromium 需要软件 WebGL 三参数**：ArcGIS 视图以 `failIfMajorPerformanceCaveat` 请求 WebGL2，默认软件渲染不满足该严格请求，视图直接拒绝挂载（界面显示「Unable to display map. WebGL2 support is required」且无像素）；用例内以 `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader` 显式选择满足严格请求的渲染器（`rendered pixels` 用例）。
- **项目根 `.env` 不得声明 `DEEPSEEK_BASE_URL`**：app-boot 只允许启动环境提供路由类变量，lane 在本机从仓库根启动应用；本地复跑前将该文件暂移开、跑完恢复（仓库不为此改任何文件）。

### 双 registry 依赖对账（npmmirror/npmjs）

本机默认 registry 指向 npmmirror 而 lockfile 的 tarball 钉定在 npmjs host 时，`pnpm install` 会被供应链策略拒绝；该问题在多个 map 包上反复出现，恢复时只重建 node_modules，不改 lockfile 字节。

- 触发条件：`pnpm install` 或合并门禁报 `ERR_PNPM_TARBALL_URL_MISMATCH` / tarball host 失配类拒绝；或任何功能提交在本机跑过 `pnpm install` 之后（`@deepseek-ai/libreoffice-kit-win32-arm64@0.0.1` 的显式 npmjs tarball URL 会被镜像解析重新写回 lockfile）。
- 标准恢复（定向对账，不改任何配置文件）：`pnpm install --frozen-lockfile --config.registry=https://registry.npmjs.org/`——`--frozen-lockfile` 禁止重解析，对账只重建 node_modules，lockfile 必须零变更（`git status` 复核）；完成后复跑受影响 lane。
- 禁止：不得以删除或重建 `pnpm-lock.yaml`、绕过 `--frozen-lockfile` 强制重解析等任何「清理 lockfile」手段消除对账失败——integrity 摘要与上游 pin 会被破坏；显式 tarball URL 复发时重复同一行修复（删除该显式 tarball 字段，integrity 保持不变）。

