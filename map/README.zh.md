# Map Harness — 地图层插槽

[English](README.md) | 中文

第一次用 Map Harness？先做[选址实验](docs/first-analysis/README.zh.md)，再看[助手如何操作地图](docs/agent-loop/README.zh.md)。本页面向希望修改工具、界面或运行配置的开发者。

## 从任务找到代码

| 要回答的问题 | 先读哪里 |
| --- | --- |
| 这份数据能用于分析吗？ | [数据导入和工具参数](tools/README.zh.md) · [资源版本](docs/spatial-catalog.md) |
| 怎样核对步行覆盖和选址？ | [选址验收](docs/facility-decision-acceptance.md) · [步行网络](docs/spatial-accessibility.md) |
| AI 看到了哪些地图信息？ | [会话地图](map-container/README.zh.md) · [地图操作](map-cua/README.zh.md) |
| 怎样扩展工具？ | [工具发现](tool-runtime/README.zh.md) · [能力登记](docs/capability-index.md) |

## 插槽契约

Map Harness 通过 Cordis 插件接入 [DeepSeek Harness](../README.upstream.md)。配置按组合包、运行档案、用户配置和 `--patch` 的顺序叠加。下表列出各目录提供的能力和挂载位置。上游文件的兼容性修改见[集成记录](UPSTREAM.md)。

| 目录 | 职责 | 接入机制 |
|---|---|---|
| `tool-runtime/` | `@map-harness/tool-runtime` — 可扩展、可插拔工具运行时（`ctx.toolRuntime`）：单源 `ToolPackRegistry`（可逆注册与 fail-closed 并发策略）、`HybridToolIndex`（精确 + BM25 + 中英文 GIS 同义词）、会话持久化 `toolActivation` 投影（`stateVersion: 1`）、`spatial_pipeline` DAG 波次调度（`$ref` 输出引用与 `MapShadowAdapter` 原子回滚）、可插拔 `ExecutionStrategy`（`EnhancedNativeStrategy`）、`TOOL_NOT_ACTIVATED` 自愈中间件与外部 MCP 桥接 | map-web host patch 禁用默认 `tool-registry-native`，在 `map-tools` 前挂载 `map-tool-runtime` 并通过 `system-prompt.toolOrder` 固定核心工具前缀（[工具运行时](docs/tool-runtime.md)） |
| `tools/` | `@map-harness/map-tools` — 模型可见地图容器工具、`geo_*` 空间分析（Turf/proj4，WGS84 域）、数据链目录/保存工具、run 作业、统计与时空模式、决策模型、可视化工作台、图层呈现、协同补丁、地形与视线、实时流与大规模分布式数据通道；统一工具身份表（`spatial-catalog.ts`）拥有全部模型可见名字、family、owner 与持久 meta，按[能力索引](docs/capability-index.md)规则注册；标记层变更拒绝、不可变标记 GeoJSON 导出与各持久结果 meta；`/mcp` 入口经内部 MCP provider 提供该目录，并登记嵌套 mutation guard | map-web host patch 注册 provider 与工具注册表；map-analyst preset 贡献 persona/context 行 |
| `arcgis-mcp/` | `@map-harness/arcgis-mcp` — 由 `spatial-catalog.ts` 声明固定空间工具目录的进程内 MCP server/provider；`tools/list` 冻结该目录名字，`tools/call` 把调用绑定到可信 `ToolExecution` session 后委托给现有 handler，并可选暴露只读 SEP-1865 MCP Apps（`ui://map-harness/map-state-viewer`、严格 CSP 的 `GET /api/map/mcp-apps`；[只读 MCP Apps](docs/mcp-apps.md)） | map-web host patch 提供服务与 `map-tools`；preset 消费宿主注册表 |
| `client-ui-brand/` | map harness 品牌插件（侧栏品牌行） | patch 按 id 覆盖 `ui-brand-official` 行，占 `sidebar.brand.*` 插槽 |
| `lbs-keyring/` | `@map-harness/lbs-keyring` — LBS 密钥池：每家供应商一组有序凭据引用、值自由的逐 key 状态，以及由宿主服务经凭据 seam 解析的 `priority` / `round-robin` / `random` 使用模式；浏览器设置页经 `configForms` 编辑池，可达性 run、在线检索与底图激活每次操作选取一个 key | patch `insert:` 行 `map-lbs-keyring` 拥有 `map-lbs-keyring` 设置命名空间；`ctx.get('lbsKeyring')` 可选，未挂该行的部署保持单引用解析 |
| `ui-settings-lbs/` | `@map-harness/ui-settings-lbs` — LBS 密钥设置页：六供应商（天地图、天地图 SDK、高德、百度、腾讯、Mapbox）的只写密钥行，经 `credentials` Remote 域读写，复用系统 `SettingsForm`/`SettingsSecretField` 组件 | patch `insert:` 行 `map-ui-settings-lbs`；浏览器半经 `dsh.client` manifest |
| `spatial-catalog/` | `@map-harness/spatial-catalog` — 事务化资源目录：复制进受控存储的不可变资源版本与稳定 featureRef、有界元数据发现与精确 ref 解析出冻结 RetrievalBundle、带权限继承的分析产物发布、敏感数据治理面（`spatial-governance@2`：宿主主体、租户键控且带单调版本的对象 ACL grant、带副本不召回说明的撤权/tombstone、审计 trail、按授权域隔离的解析缓存、受治理副本登记与具名召回拒绝）、发布配对 projection 以及每会话懒加载 DuckDB 句柄（`openDuckDb`）；其 plugin 行拥有进程级 `spatialCatalog` host 服务，以 `forSession(sessionId)` 会话视图路由，`dshHomePath('spatial-store')` 根下每对话一个独立 SQLite 库（会话间不共享行/字节/锁；跨会话 ref 按未找到应答） | map-web host patch insert 行；工具经 `ctx.get('spatialCatalog')` 消费（[空间目录](docs/spatial-catalog.md)、[敏感数据治理](docs/spatial-governance.md)） |
| `map-container/` | `@map-harness/map-container` — 权威 `mapContainer` 会话投影（拆分后的 `protocol/` 提交内核支持最高 v9 `map-change` 外置 `>= 16 KiB` `dataRef` 图层、`STATE_SNAPSHOT`/`STATE_DELTA` 增量同步与 state v23 缓存）、投影派生 `ctx.map` 只读面与脱敏健康路由 `GET /api/map/health`（Node）、拆分后的 `client/panel/` + `client/occurrence/` 面板与渲染器（按需经 `/api/map/artifact` 有界水合 `dataRef` 图层）、每会话唯一且保留挂载的 ArcGIS MapView/SceneView 右栏 tab、重复地图自动收敛（浏览器半；[绑定与生命周期](docs/map-container-binding.md)）、手势写通道与已确认用户标记通道 | patch `insert:` 行 `map-container`；浏览器半经 `dsh.client` manifest |
| `map-cua/` | `@map-harness/map-cua` — 进程内 CUA 后端，让会话地图成为 Map 会话中唯一的 computer-use 应用：上游 `cua` 与 `cua_run_code` 工具发现一个应用（`map`）与一个窗口（`main`），经 `map_observe` 的捕获路径截取实时视口，读取带逐元素动作的地图树（窗口 → 底图 → 图层 → 标注），并经 `map_use` 客户端围栏驱动指针与键盘输入；`map_use` 保留为兼容路径（[计算机使用](docs/computer-use.md)） | Map 档案禁用原生桌面 CUA 行，经上游 `installCua` 契约把本后端挂载为唯一提供方；宿主端口经拥有者 Agent 绑定，通道从不作用于其他会话 |
| `community/` | `dsh-plugin-map` — 独立社区插件：host 几何/搜索工具、浏览器地图视图、双语 locale、图标，以及 `release.mjs` 生成的 allowlist + commit 钉定市场清单（私密内容扫描与精确 inventory；不链接进 Map profile） | 作为 GitHub 社区插件单独发布；发布暂存与测试位于 `community/` |
| `spatial-context/` | `@map-harness/spatial-context` — 空间上下文循环：DecisionFrame 领域（GoalContract/PlanState/EvidenceLedger 来源分权）、权威 `decisionFrame` 会话投影（含预算账本）、有界 pre-step 快照注入（可见 surface 去重、压缩/恢复/fork 后重建基线）、受控方法卡集合与 `decision-change` meta codec；host 行注册投影，agent 行注册 pre-step 监听 | map-web host 行 `spatial-context` 与 `spatial-context-agent-fallback`；可选 preset 行 `@map-harness/spatial-context/agent` 使用自己的作用域预算，不重复注入（[空间上下文](docs/spatial-context.md)） |
| `spatial-accessibility/` | `@map-harness/spatial-accessibility` — 可达性层：版本化 `AccessibilitySpec` 方法契约（study/retrieval/support 外延、observation/training 窗口、出行方式、阻抗、时间片、障碍、入口、容量、边界规则、直线探索标记）、受控路网/LBS provider 与经 Config 选择的高德、天地图（驾车路由+有界格网服务区）、天地图浏览器SDK、Mapbox、百度、腾讯 adapter、服务终态裁决取消/完成且 dispose 等待 worker 静止的持久 `run_submit`/`run_get`/`run_cancel` 存储、含守恒/容量/入口规则的人口加权网络覆盖、含可行性与敏感性的给定候选比较及固定 revision 导出；host 行注册 `spatialAccessibility` 投影与 run 服务 | map-web host patch insert 行 `spatial-accessibility`；工具经 `ctx.get('spatialAccessibility')` 消费（[空间可达性](docs/spatial-accessibility.md)） |
| `spatial-decision/` | `@map-harness/spatial-decision` — 空间决策模型库：版本化归因/预测/方案方法契约（`p3-spatial-decision@2`），claim level 永不升级的 association/explain 计算，带平衡/重叠/干扰诊断与诚实 `causal`/`association`/`unknown` 标签的受控效应估计（协变量调整、两期 DiD），带训练截止、简单基线、时间前推留出、空间分块、区间、漂移与域外状态的线性/阈值/二次岭预测验证/拟合/预测，以及显式覆盖/公平/成本权重、不可行候选与标记默认情景的受约束方案比较与贪心或有界全局选址分配；工具直接消费的纯库——无 host 行 | 工具直接 import 消费；产物经 catalog 发布配对发布（[空间决策模型](docs/spatial-decision-models.md)） |
| `layers/` | `@map-harness/map-layers` — 版本化图层呈现库：SymbolStyle（single 的 `point`/`line`/`fill` 块与独占的 `heatmap` 呈现，块透明度与层级透明度相乘）、逐要素 FeatureOverride 补丁（`ovr-…@v1` 版本）、零密钥 ImagerySpec 瓦片准入（HTTPS、无 userinfo/query、规范化为 `{level}/{row}/{col}`）、分组显示名、确定性 12 色 `autoSymbolOf` 色板（同 id 同色、重放稳定）、作为显式 resolve 步骤的 `preset:<name>` 符号库，以及 `legendOfSymbol` 图例派生（行携带块透明度，图例与渲染同源）；它是 spatial-viz 分类权威旁的呈现权威——纯库，无宿主行 | map-container 协议折叠、图层工具与浏览器工作台直接 import 消费 |
| `spatial-viz/` | `@map-harness/spatial-viz` — 独立于渲染器的可视化 schema、有来源的方法目录与数据驱动路由（[方法](docs/visualization-methods.md)），以及可视化工作台领域库与客户端面板：版本化 StyleSpec/LegendSpec 契约（`spatial-viz@1`，manual 断点必须给精确统计来源，`sty-…@v1` 版本不可篡改再生）、诚实分类（quantile 不同值秩中点、equal-interval、半开类、具名 missing/underflow/overflow、比率分类比值）、确定性时区感知时间轴状态机（缺测帧保留未占用标记；播放/暂停是纯 UI 状态、无模型通道），以及把图层、图例、属性表、图表和导出钉在同一 style/data/time revision 的共享筛选/分布图/属性行/导出清单词汇；map-container 浏览器半用同一库渲染工作台面板（图例、时间轴、可刷选分布图、分页属性表、固定 revision 导出） | 工具、map-container 协议（`set-style` 地图变更）与浏览器工作台直接 import 消费（[空间可视化工作台](docs/spatial-viz.md)） |
| `spatial-statistics/` | `@map-harness/spatial-statistics` — 空间统计与时空模式库：版本化 `StatisticSpec`/`PatternSpec` 契约（精确资源 ref、字段/分母、空间格网索引距离带权重、标准化、孤立单元规则、置换次数/种子、多重检验策略、观察窗口、粒度、缺测规则、前推留出、空间分块网格），分区汇总、全局/局部 Moran's I 与 Getis-Ord Gi*（种子置换 + Cliff–Ord 闭式交叉核对）、带 `never-interpolate` 缺测约定与诚实 `not_applicable`/`partial`/`unknown` 状态的 change/cluster/flow 模式，以及证据谱系/多尺度/图例投影（统计、图例与证据同版本）；工具直接消费的纯库——无 host 行 | 工具直接 import 消费；产物经 catalog 发布配对发布（[空间统计](docs/spatial-statistics.md)） |
| `spatial-storage/` | `@map-harness/spatial-storage` — map 自有持久存储：`<root>/sessions/<sessionId>/` 每会话独立 SQLite 库及可选懒加载离线 `spatial.duckdb` 引擎（`@map-harness/spatial-storage/duckdb`、`@duckdb/node-api`；session id 在文件边界校验、清单由目录派生、整库删除仅显式 drop）、逐库版本化 schema 迁移（dry-run、写前备份、checksum、崩溃安全 journal）、分层且绝不覆盖的备份恢复、引用图 pin/lease、dry-run 先行的暂存/孤儿清理；Session 日志归上游，只按字节复制 | source 平面库，位于 spatial-catalog 服务之下（[存储生命周期](docs/storage-lifecycle.md)）；随 catalog 链入 profile |
| `presets/` | `map-analyst` agent preset（地图 persona + map/geo 工具）；组合 roster 保留上游 `standard`/`ptc`/`minimal`/`cordis` 可选（根 patch 仅禁用 `tool-registry-ptc`） | `map/bin` 安装到 `<map-home>/.agent-presets`（user root） |
| `profiles/` | map-harness profile 组装（base + web-app + map patches） | `dsh --profile map-web` |
| `bin/` | `map-harness` CLI wrapper（默认 `--profile map-web`；把 map 包链进 profile 并安装 preset）、`build.mjs`/`build-web.mjs`/`test.mjs` 聚合，以及独立实例模块：数据根准入与标记发布（`instance-home.mjs`）、主服务实例锁（`instance-lock.mjs`）、入口 preload 与诊断（`instance-preload.mjs`）、managed 安装与维护事务（`install-layout.mjs`/`install-transaction.mjs`/`manage.mjs`）、显式旧数据导入（`instance-import.mjs`）——契约见[安装权威文档](docs/installation.md) | 调上游 launcher，不改上游 bin |
| `application-runtime/` | 原生地图应用的依赖型部署闭包 | 复用 DSH 运行闭包；`bin/build-application.mjs` 编译地图 Node 模块并封装本机可执行文件 |
| `release/` | 产品版本、公开发布说明、更新说明与启动脚本（`start-web.*`、managed 的 `install-map.*`/`uninstall-map.*`、安装契约） | 正式附件为 `bin/build-application.mjs` 构建、`bin/pack-web-service.mjs` 打包的脚本启动 Web 服务归档；`bin/pack-runtime.mjs` 为私有诊断工具 |
| `tests/` | map 自有工程门禁：拓扑/依赖方向、组合清单一致性、source/artifact 平面隔离、built 产物冒烟、真实 Loader 组合冒烟 | `node map/bin/test.mjs` 跑全部 map 套件 |
| `spatial-collab/` | `@map-harness/spatial-collab` — 协同提交面：版本化写者/patch/冲突词汇（`spatial-collab@1`）、纯串行提交引擎（expectedRevision 校验与接受同一段完成、逐 op 期望冲突返回可解释差异、删除不自动重放、operation id 幂等）、补偿撤销目标判定（matched / already-undone / changed）、写者 lease 生命周期（join、断线、重连、等待 in-flight 静止的 release、权限撤销）；纯库——协同工具与宿主写者服务直接消费；单服务器串行提交，不伪称分布式 CAS/CRDT，不承诺回滚外部资源 | 工具与宿主 plugin 直接 import 消费；map-container 的 fold 仍是唯一串行提交段（[空间协同](docs/spatial-collab.md)） |
| `spatial-terrain/` | `@map-harness/spatial-terrain` — 地形与视线库：版本化 `spatial-terrain@1` TerrainSpec（垂直 datum/units/epoch、水平 CRS、精确资源 revision、精度预算、采样策略、可选控制点）、格网高程面（双线性插值，洞与重复点具名拒绝）与建筑/体素障碍、采样视线计算（曲率/折射修正、firstObstruction 遮挡诊断、记录在案的切平面距离定义、声明误差预算内的掠射线诚实 `indeterminate`）、有界地形预览显示身份（revision 计入渲染 token；`TERRAIN_VERSION_CONFLICT` 钉住显示与分析同版本）；纯库——无 host 行 | terrain 工具直接 import 消费；fold 侧 terrain 图层身份在 map-container 的协议中（[地形与视线](docs/spatial-terrain.md)） |
| `spatial-realtime/` | `@map-harness/spatial-realtime` — 实时空间流库：版本化 `spatial-realtime@1` 契约（事件时间/到达时间/处理时间三钟分离、至少一次投递的 eventId 去重、watermark 与滚动窗口、有界迟到修订、数据缺口物化为可见 `empty` 窗口）、受控场景资源上的确定性 pull 驱动运行时（有界 intake 背压、单步配额、断线/重连、有界保留）、checkpoint 平面（有界编码/续跑、摘要钉定的物化导出经目录发布为不可变产物——引用场景版本、不改写已发布报告）；工作台状态搭载折叠图层记录的 `stream` 块，仅凭会话日志即可重放流——纯库，无 host 行 | stream 工具直接 import 消费；fold 侧流身份在 map-container 的协议中（[实时流](docs/spatial-realtime.md)） |
| `spatial-scale/` | `@map-harness/spatial-scale` — 大规模分布式数据通道库：版本化 `spatial-scale@1` 契约（不可变内容寻址分块版本——支持 ZSTD GeoParquet row-group 分块与旧 `.ndjson` 只读兼容、逐块 sha256 摘要与 bbox 索引、schema/CRS/时间/授权元数据、manifest 为唯一提交点）、有界 range/tile/query 读取（digest 验证、游标断点续读、整块 bbox 剪枝、预算超限具名拒绝）、worker 子进程平面、发布与来源记录（scan record）平面及固定 workload 五门基准；纯库，无 host 行 | 规模工具经直接导入消费；scale store 位于目录服务的 store 根之下（[大规模分布式数据通道](docs/spatial-scale.md)） |
| `spatial-perf/` | `@map-harness/spatial-perf` — 空间性能容量服务与基准库：版本化 `spatial-perf@2` 契约冻结五类基准 workload、闭表分段测量词表（溢出显式 degraded，失败/取消照样采样）、hard 累计预算在最终操作提交前准入（通过 `map-web` 挂载的 `spatialPerf` host 服务在 `/api/map/change` 与 `scale_*` 准入点实时执行，具名拒绝并保留旧状态；估计费用只记不强制）以及同运行校准比值/绝对基准门 | `map-web` host 行 `spatialPerf` 执行运行时预算准入；CI 门禁跑 `node map/bin/test.mjs`，诊断跑 `pnpm --filter @map-harness/spatial-perf run bench`（[空间性能容量](docs/spatial-perf.md)） |
| `spatial-observability/` | `@map-harness/spatial-observability` — 空间观测运维服务与库：版本化 `spatial-observability@1` 契约（规范关联身份 `operationRef`/`runId`/`goalRevision`/`traceId` ambient 传播、闭表六值结果与错误码、低基数指标、共享脱敏、warn/error/audit 永不采样、六平面分离健康、确定性故障注入矩阵与有界诊断导出）；经 `spatialObservability` host 行挂载，并由 `map-container`（含脱敏健康路由 `GET /api/map/health`）、`spatial-catalog`、`map-tools` 与 `arcgis-mcp` 非阻塞接入 | `map-web` host 行 `spatialObservability` 提供非阻塞遥测与就绪态；runbook 与诊断流程见 [空间观测运维](docs/spatial-observability.md) |
| `spatial-connect/` | `@map-harness/spatial-connect` — 外部数据连接与有界本地导入服务：版本化 `spatial-connect@1` 契约——三族连接（PostGIS、S3 兼容对象存储、COG）协议级验证、环境变量凭据引用、有界只读 DuckDB 本地导入（`importReadOnly` / `importReadOnlyWithDuckDb`，读取本地 GeoJSON/Parquet 不可变发布进会话目录，拦截 symlink/目录穿越/DDL-DML 并脱敏错误）、可选天地图 `spatialSearch` 服务与 keyless/live 验证通道 | `map-web` host 行提供 `spatialConnect`（按需声明命名连接 + 只读 DuckDB 导入）并在配置凭据时启用 `spatialSearch`（[外部数据连接](docs/spatial-connect.md)） |
| `spatial-python/` | `@map-harness/spatial-python` — opt-in Python 3 GIS 子进程工作器（`spatialPython` Cordis 服务，默认 `enabled: false`）：严格环境变量白名单剥离宿主凭据与代理、stdin/stdout 字节上限、硬超时 `SIGKILL` 回收，以及禁用或缺包时优雅降级 | `map-web` host 行以 `enabled: false` 挂载 `spatialPython`；一致性与吞吐由 `map/tests/gis-benchmark.spec.mjs` 离线复验（[Python GIS 服务](docs/spatial-python.md)、[验证矩阵](docs/verification-matrix.md)） |
| `docs/` | 地图层设计与决策记录；工程骨架见 [docs/engineering.md](docs/engineering.md) | — |

## 构建与运行

从 Git 工作副本的根目录运行以下命令。`build-web.mjs` 会先清理社区版构建产物，再构建运行时、Web 前端和地图包。

```sh
pnpm install
node map/bin/build-web.mjs
node map/bin/map-harness.mjs web --no-open
```

上游产物与 Web 前端已是最新时，`node map/bin/build.mjs` 只重建 map runtime 包。

源码启动使用按 checkout 区分的独立数据根（`~/.map-harness-dev/<checkout-key>`），两个 worktree 不会互相覆盖 profile 链接；正式版默认 `~/.map-harness`，预览版默认 `~/.map-harness-preview`，`MAPHARNESS_HOME` 仍是唯一公开覆盖。数据根准入、managed 安装/更新与旧数据导入见[安装权威文档](docs/installation.md)。

## 测试与工程门禁

[设施选址验收案例](docs/facility-decision-acceptance.md)用合成数据串联实测覆盖、候选排名、地图分级、持久恢复、真实模型录制与浏览器检查。直接工具注册与 MCP 发现提供同一空间工具目录，注册测试同时检查卸载与重挂。

`node map/bin/test.mjs [--build]` 按依赖序跑全部 map 自有套件：各包 source 平面测试、工程拓扑/清单门禁、built 产物冒烟、真实 Loader `--dump-config` 组合冒烟。浏览器级 composition e2e 单独成 lane（`pnpm --filter @map-harness/arcgis-mcp run test:composition`）。所有者、依赖方向、平面、Config/凭据/健康/关闭协议与发布检查清单见 [docs/engineering.md](docs/engineering.md)。

## 不变量（收口门禁）

1. **上游文件零内容修改**：`packages/`、`apps/`、`vendor/`、`scripts/`、`docs/`、`snapshots/`、根级上游配置全部保持原样，例外见 [UPSTREAM.md](./UPSTREAM.md) 的文档化清单（workspace 集成、自有门面与脚本，以及逐项登记的兼容性和资源生命周期补丁）。
2. **上游不感知 map 层**：上游代码不 import `map/` 内任何内容；`map/` 只经 patch/插槽单向接入。
3. **上游标识豁免**：上游文件内的 `@deepseek-ai/`、`dsh`、`DSH_*`、`FishLogo` 等字样是上游文件内容，随上游更新而来，不算本仓库品牌泄漏；本仓库品牌只呈现在 `map/` 层产物（浏览器品牌行、profile 名、CLI 名）。

LBS验证区分厂商授权与传输成功。比较高德/百度 `@1` 与 `@2` 结果前请阅读[坐标与授权升级说明](../docs/upgrade-guide/v0.2.0-rc.2/map-lbs-protocol/guide.zh.md)；支持的API字段与限制见[可达性参考](docs/spatial-accessibility.md)。

## 上游更新

见 [UPSTREAM.md](./UPSTREAM.md)：新版本导入 → 零冲突检查 → 重装依赖 → 重建上游与 map 层 → 冒烟。

