# Map Harness

[English](README.md) | 中文

Map Harness 是自托管的地理任务 AI（人工智能）agent（智能体）：在实时地图上绘制、查看并分析。

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

当任务本身是地理问题（选址、覆盖、叠置、分布）时，agent 把数据放上地图，在模型支持视觉时查看渲染结果，并运行带版本的空间分析，而不是对着纯文本推理。每段对话拥有自己的地图：重启、上下文压缩（context compaction）或 fork 之后，重放会话日志即可重建同一张地图。本页是面向内部开发者的全功能参考，覆盖 `map/` 空间层与底层 DeepSeek Harness 运行时。

> [!WARNING]
>
> 开发者预览：版本之间可能出现不兼容变更。agent 可以执行模型生成的命令，并访问文件、进程与网络；运行前请阅读[安全说明](SAFETY.zh.md)。

## 目录

- [架构概览](#architecture-overview)
- [快速开始](#run)
- [双系统能力矩阵](#dual-system-capability-matrix)
- [端到端演示](#end-to-end-demonstrations)
- [Map Harness 能力目录](#map-harness-capability-catalog)
- [DeepSeek Harness 能力目录](#deepseek-harness-capability-catalog)
- [开发者命令与质量检查](#developer-commands)
- [文档](#documentation)
- [参与贡献](#contributing)
- [许可证](#license)

<a id="architecture-overview"></a>

## 架构概览

Map Harness 作为单向 Cordis 层（`map/`）挂载在 [DeepSeek Harness](README.upstream.md) 之上，使用官方组合包与档案补丁层叠（`base` → `web-app` → `map-web`）及 `map-analyst` 预设（`map/presets/map-analyst/agent.cordis.yml`），不修改任何核心运行时文件（[上游集成边界](map/UPSTREAM.md)）。每次空间操作都会向对话会话日志写入持久元数据，使 `mapContainer` `v23` 与 `decisionFrame` 投影在重启、上下文压缩与 fork 后重建出完全一致的地图状态。

```mermaid
flowchart TB
  subgraph Surfaces["User Surfaces and APIs"]
    WebUI["Web UI (map-web :6425 / ArcGIS 5.1.24 2D+3D / Wayback 1.2.0)"]
    CLI["dsh CLI / Electron Desktop / ACP"]
    SDKs["TS and Python SDKs / Typert RPC / 9 api/* Controllers"]
  end

  subgraph MapLayer["Map Harness Layer (map/ — 23 MAP_PACKAGES)"]
    MapPreset["map-analyst Preset + DecisionFrame (spatial-context)"]
    MapMcp["arcgis-mcp and map-tools (75 Spatial Tools / 21+2 Compact + map_run_code)"]
    MapContainer["map-container v23 (map-change@v9, map-observation@v3/4, CAS Collab/Undo)"]
    MapEngines["Engines: DuckDB + SQLite, PostGIS/S3/COG, 6 LBS Vendors, Python GIS Worker"]
  end

  subgraph DshCore["DeepSeek Harness Runtime (packages/ — 53 Groups, 382 Packages)"]
    Cordis["Cordis 4.1.0 DI + Cosmokit + Schemastery (5+1 Profiles, 6+18+2 Bundles)"]
    Loop["Agent Loop + LLM Providers (DeepSeek / llm-pi-ai) + TypeScript PTC (run_code)"]
    Session["v4 JSONL+Zstd Sessions, Projections, Compaction, Spill, Replay"]
    Exec["OS Sandboxes (bwrap+Landlock / Seatbelt / WinACL) + 5 ssh/* + Subagents/Teams/Workflows"]
  end

  WebUI --> SDKs
  CLI --> Cordis
  SDKs --> Cordis
  WebUI <-->|"STATE_SNAPSHOT / STATE_DELTA + /api/map/*"| MapContainer
  MapPreset --> MapMcp
  MapMcp -->|"Internal MCP tools/list and tools/call"| MapContainer
  MapMcp --> MapEngines
  MapLayer -->|"Cordis Patch Layering and SessionProjection"| Cordis
  Cordis --> Loop
  Loop --> Session
  Loop --> Exec
```

<!-- 保留这些锚点：docs/user/guide/index.zh.md 与 docs/user/guide/providers.zh.md 链接到 #run；docs/user/develop/basic/{index,publish}.zh.md 链接到 #run-from-source。 -->
<a id="run"></a>

<a id="run-from-source"></a>

## 快速开始

Map Harness 从源码工作副本运行。需要 Node.js `^24.22.3 || >=26.13.1`、`package.json` 中 `packageManager` 锁定的 pnpm 版本，以及在 Linux 与 macOS 上用于编译 `@deepseek-ai/node-addon-system` 原生插件的 C 编译器。

```sh
pnpm install                       # install workspace dependencies
node map/bin/build-web.mjs         # build the agent runtime, map packages, and the Web frontend
node map/bin/map-harness.mjs web   # start the Web UI with the map-web profile
```

Web UI 默认在 `http://127.0.0.1:6425` 启动并打开默认浏览器（`--no-open` 跳过打开浏览器，`--port <n>` 覆盖端口，`--patch <path>` 应用 loader 覆盖层）。首次启动后，打开**设置 → 模型**并填入你自己的 DeepSeek API Key，或在启动前导出 `DEEPSEEK_API_KEY`。`pnpm run start:web`、`pnpm run dev:web` 与 `make web` 运行同一档案，而 `pnpm dsh --profile headless "task"` 运行无头 CLI（命令行界面）任务。

源码工作副本将隔离数据存放在 `~/.map-harness-dev/<checkout-key>`（可设置 `MAPHARNESS_HOME` 覆盖）。天地图、高德、百度、腾讯与 Mapbox 的服务商密钥均为可选，在**设置 → LBS 密钥**中配置；Esri 底图无需密钥。DeepSeek 是默认模型提供商，可在模型页[添加其他提供方](docs/user/guide/providers.zh.md)。托管安装目录布局与数据导入规则见[安装参考](map/docs/installation.md)。

<a id="dual-system-capability-matrix"></a>

## 双系统能力矩阵

| 系统 | 能力分组 | 主要入口／包 | 已验证规模与不变量 |
|---|---|---|---|
| Map Harness | 2D / 3D 地图控制与视觉循环 | `@map-harness/map-container`、`@arcgis/core` `5.1.24`、`map_locate`、`map_draw`、`map_set_view`、`map_set_mode`、`map_observe`、`map_use` | `MapView`（2D）+ `SceneView`（3D）、`mapContainer` `v23`、`map-change@v9`、`map-observation@3` / `v4`、交互手势优先 |
| Map Harness | 图层、符号化与可视化工作台 | `@map-harness/map-layers`、`@map-harness/spatial-viz`、`layer_set_state`、`layer_set_style`、`viz_recommend`、`viz_classify`、`viz_create_style`、`viz_density` | 版本化 `SymbolStyle`（`ovr-*@v1`、`sty-*@v1`）、`spatial-viz@1`、分位数／等距／比率分级、同步图例／图表／属性表 |
| Map Harness | 底图与历史影像 | `sources.ts`、`@esri/wayback-core` `1.2.0`、`map_set_basemap`、`map_set_imagery`、`map_list_basemaps`、`map_compare_views`、`map_mark_changes` | `9` 个内置底图（`esri-wayback`、Esri、OSM、天地图、高德）+ `custom` 瓦片、双时相叠加混合与视觉比对 |
| Map Harness | 数据目录、存储与外部连接 | `@map-harness/spatial-catalog`、`@map-harness/spatial-storage`、`@map-harness/spatial-connect`、`data_import`、`data_export`、`catalog_register` | 按会话隔离的 SQLite + 懒加载 DuckDB（`2.0.1-r.1`）、GeoJSON/CSV/ZIP Shapefile/KML、PostGIS/S3/COG/天地图/Overpass、`spatial-governance@2` |
| Map Harness | 空间几何与地形分析 | `@map-harness/map-tools`、`@map-harness/spatial-terrain`、`geo_buffer`、`geo_intersect`、`terrain_add_layer`、`geo_line_of_sight`、`terrain_viewshed`、`terrain_slope` | `10` 个 Turf/proj4 WGS84 几何工具 + `4` 个 `spatial-terrain@1` 曲率／折射地形与视线分析工具 |
| Map Harness | 可达性与空间统计 | `@map-harness/spatial-accessibility`、`@map-harness/spatial-statistics`、`run_submit`、`run_get`、`stats_zonal`、`stats_hotspot`、`stats_autocorrelation`、`pattern_change` | `6` 家 LBS 服务商（`round-robin`/`priority`/`random`，每家最多 8 个密钥）、异步 run 作业、Moran's I、Getis-Ord Gi*、变化／聚类／流模式 |
| Map Harness | 空间决策与选址模型 | `@map-harness/spatial-decision`、`@map-harness/spatial-context`、`location_allocate`、`scenario_compare`、`attribution_*`、`forecast_*`、`decision_update` | `p3-spatial-decision@2`（含 `causal`/`association`/`unknown` 标签）、时间前推留出、贪心／全局选址、`DecisionFrame` 注入 |
| Map Harness | 标注、协同、实时流、大规模与运维 | `@map-harness/spatial-collab`、`spatial-realtime`、`spatial-scale`、`spatial-perf`、`spatial-observability`、`spatial-python`、`map_markup`、`map_edit_annotation`、`map_apply_patch`、`map_undo`、`stream_*`、`scale_*` | `expected_revision` CAS + 补偿撤销、`spatial-realtime@1` 滚动窗口、`spatial-scale@1` Zstd GeoParquet 分块、`spatial-perf@2` 准入预算、可选 Python 工作器 |
| DeepSeek Harness | 内核、档案、组合包与预设 | `vendor/*`（`Cordis` `4.1.0`、`Cosmokit` `1.9.0`、`Schemastery` `3.19.0`）、`packages/{bundle,preset,util}`、`5+1` 个档案、`6+18+2` 个组合包、`4` 个 Web 预设 | `382` 个 DSH 工作区包（`53` 个包分组）、`9` 个 vendored 包（`21` 项活跃改动 `V1`–`V28`）、`map-web` + `map-analyst` 挂载 |
| DeepSeek Harness | 模型提供商、计量与重试 | `packages/llm/*`（`deepseek-official`、`deepseek-account`、`llm-pi-ai`、`token-meter`、`llm-retry`） | `DeepSeek-V4.1-Flash` / `DeepSeek-V4-Pro`（1M 上下文）、`reasoningEffort`、Files API（128 MiB / 600 张图）、`4` 种自定义 `llm-pi-ai` 协议 |
| DeepSeek Harness | v4 会话、投影、压缩与重放 | `packages/{session,session-query,compaction,spill,attachment,test-support}` | `v4` Zstd+JSONL（`v0`–`v4` 迁移）、`SessionProjectionRegistry`、`ToolResultPruner`、`LocalSpillStore`、SQLite FTS、`/export`、无密钥重放 |
| DeepSeek Harness | 用户界面、API 与 SDK | `apps/{web,cli,desktop}`、`packages/{host,client,api,typert,sdk,acp}`、`python/*` | Web UI（`client/` 下 `74` 个包）、`dsh` CLI、Electron 桌面端、ACP（Agent Client Protocol）、TS 与 Python SDK、Typert RPC + `9` 个 `api/*` 控制器 |
| DeepSeek Harness | 系统沙箱、SSH、PTC、工具与命令 | `packages/{sandbox,ssh,ptc-runtime,shell,fs,guard}`、`native/system`（`landlock-run`、`flock`） | Linux `bwrap`+Landlock / macOS `sandbox-exec` / Windows ACL、`5` 个 `ssh/*` 包、`run_code` PTC、`bash`/`pwsh`、`52` 个核心工具、`7` 个斜杠命令 |
| DeepSeek Harness | subagent、团队、工作流、MCP 与 skill（技能） | `packages/{subagent,team,workflow,goal,plan,todo,schedule,jobs,mcp,skill,extensions}` | `6+1` 个 subagent 提供方、`TeamService`（`team_task_*`）、`WorkflowEngine`、`GoalService`、`plan-mode`、`mcp-client`、skill 加载器 |
| DeepSeek Harness | 实验性能力 | `packages/experimental/*`（`11` 个类别下共 `65` 个实验性包） | 浏览器操作（4）、计算机操作 CUA（7）、语音（5）、翻译（3）、操作卡片（7）、Forge/Worktree/Webhook（9）、钩子与模组（5）、终端（3）、Timeline/Ralph/OAR（5）、搜索/检查/统计（9）、LiveShare/自动审查/WebWorker（8） |

<a id="end-to-end-demonstrations"></a>

## 端到端演示

以下 6 个场景均在隔离工作区与合成城市数据集上针对已构建的工作树运行时实测执行。场景 1 至场景 5 通过 Playwright 从实时 `map-web` 浏览器会话录制（`1440x900`、`reducedMotion: reduce`、小于 `5 MiB` 的 GIF 录屏），场景 6 来自实时 `dsh --profile headless --json` 运行。

### 场景 1：地点定位、AOI 建筑轮廓细化、交互式 map_use 缩放循环与 3D Scene 模式

![场景 1：地点定位、AOI 细化、2D map_use 与 3D SceneView](docs/assets/demos/scenario-1-locate-aoi-3d.gif)

该两轮 `map-web` 工作流（`session-79789685-e686-4556-ba02-515ed5bbf611`，`map-analyst` 预设）对北京国贸（`"国贸"`）进行地理编码定位、绘制并细化研究区 AOI 为真实 OSM 建筑轮廓、执行视觉引导的 2D `map_observe` + `map_use` 缩放循环、切换为支持 3D 的 Esri 影像与地名标注图层，并进入斜视 3D `SceneView`。

1. **第 1 轮提示词（定位、绘制、细化与 2D 视觉缩放）**：在 `bbox: [116.40, 39.88, 116.52, 39.95]` 内通过 `map_locate` 检索 `"国贸"`，用 `map_draw` 绘制矩形研究区 `cbd-aoi-rect`（`[116.458, 39.907]` 到 `[116.463, 39.911]`）并通过 `layer_set_style`（`fill-outline-only`）设置样式，发现并调用 `map_refine_aoi`（`limit: 40`、`confidence: "likely"`），重设样式为 `fill-solid-teal` 并通过 `map_fit_view` 居中，随后调用 `map_observe`、用 `map_use`（`delta_zoom: 1`）缩放、再次观测并以 `map_use`（`action: "finish"`）结束。
2. **第 2 轮提示词（底图切换与 3D 转换）**：通过 `map_set_basemap`（`source_id: "esri-world-imagery"`、`label_source_id: "esri-world-boundaries-places"`）切换底图图层，调用 `map_set_mode`（`mode: "scene"`）进入 3D 模式，尝试 3D `map_observe`，并通过 `map_get_state` 核验最终状态。
3. **实际执行工具链**：`map_locate` → `spatial_tool_search` → `map_draw` → `layer_set_style` → `spatial_tool_call`（`map_refine_aoi`）→ `layer_set_style` → `map_fit_view` → `map_observe` → `map_use`（`zoom`）→ `map_observe` → `map_use`（`finish`）→ `map_set_basemap` → `map_set_mode`（`scene`）→ `map_observe`（`CAPTURE_TIMEOUT`）→ `map_get_state` → 2D 诊断 `map_set_mode`（`map`）+ `map_observe` → 恢复 `map_set_mode`（`scene`）+ `map_get_state`。
4. **已验证结果与实测限制说明**：`map_locate` 返回 `5` 个天地图候选点（`EPSG:4490`）；`map_refine_aoi` 在 `cbd-aoi-rect-refined` 中物化 `9` 个 OSM Overpass 建筑轮廓（`sym-be19e790716b@v1`、`opacity: 0.85`）；观测 `obs-c650eddd-c0be-4f1e-a032-b6186827a796`（`rev 5`）、`obs-bd7de80b-02eb-42de-8ab1-322dac5221a4`（`rev 6`，缩放级别 `18.0`）与 2D 诊断观测 `obs-e62ca33d-8fbb-49d3-907d-1470f42d39df`（`rev 10`）均成功落盘，最终稳定在 3D `SceneView`（`mode: "scene"`、`revision: 11`、`Usage 353K tok`）。无头 WebGL 3D `map_observe` 返回 `CAPTURE_TIMEOUT` 超时错误，已在对话中连同 2D 诊断截图如实呈现，同时浏览器 `SceneView` 本身直接渲染出斜视 3D 透视画面。

### 场景 2：Esri Wayback 多时相影像混合、版本切换与视觉变化比对

![场景 2：Esri Wayback 多时相影像混合与视觉变化比对](docs/assets/demos/scenario-2-wayback-compare.gif)

该两轮历史影像工作流（`session-fcb97aa0-53ca-44a0-9bc3-385f3ae1dfb7`）定位到 `[116.462, 39.910]`（`wkid: 3857`、缩放级别 `16`），将早期 Esri Wayback 历史影像版本混合在近期影像之下，在两个历史版本之间干净切换，比对两次观测，并标绘未确认的变化候选多边形。

1. **第 1 轮提示词（Wayback 发现与双时相混合）**：通过 `map_set_view`（`wkid: 3857`）设置 2D 视图，发现并调用 `map_list_basemaps` 查询 `esri-wayback`，通过 `map_set_imagery`（`early_release_id: 1052`、`early_visible: true`、`recent_visible: true`，随后 `recent_opacity: 0.5`）在近期影像下混合 `1052`（`2017-04-19`）版本，调用 `map_observe` 截屏并通过 `map_save` 持久化。
2. **第 2 轮提示词（版本切换与视觉差异比对）**：关闭早期叠加混合（`early_visible: false`），通过 `map_set_basemap`（`label_source_id: null`）依次切换至 `1052` 与 `44710`（`2022-06-08`）并分别调用 `map_observe`，通过 `map_compare_views` 比对两次观测，调用 `map_mark_changes` 标记变化并用 `map_save` 保存。
3. **实际执行工具链**：`map_set_view` → `spatial_tool_search` → `spatial_tool_call`（`map_list_basemaps`）→ `map_set_imagery` → `map_observe`（`obs-23799e02...`）→ `map_set_imagery`（`recent_opacity: 0.5`）→ `map_observe`（`obs-a0444351...`）→ `map_save`（`rev 3`）→ `map_set_imagery`（`early_visible: false`）→ `map_set_basemap`（`esri-wayback@1052`）→ `map_observe`（`obs-dd487953...`）→ `map_set_basemap`（`esri-wayback@44710`）→ `map_observe`（`obs-e59c949e...`）→ `map_compare_views` → `map_mark_changes`（`UNKNOWN_COMPARISON`）→ `map_draw` + `layer_set_style` → `map_observe` → `map_save`（`rev 10`）。
4. **已验证结果与实测限制说明**：`map_compare_views` 在 `revision: 10` 返回 `vcompare-50a10adf96a9a8178d4d7614`（`failedLayers: []`、`pageErrors: []`、`consoleErrors: []`）。由于 schema 校验拒绝 10 字符 `publishedAt` 日期格式导致 `map_mark_changes` 返回 `UNKNOWN_COMPARISON`，agent 通过 `map_draw` 绘制了明确标注为未确认候选区的 `visual-change-unconfirmed-A`（`sym-5d47e557080c@v1`）与 `visual-change-unconfirmed-B`（`sym-bca637a963cc@v1`）。

### 场景 3：空间目录登记、缓冲区与叠置分析、分位数专题分级及 GeoJSON 导出

![场景 3：空间目录登记、缓冲区与叠置分析、分位数专题分级及 GeoJSON 导出](docs/assets/demos/scenario-3-data-viz-export.gif)

该端到端矢量分析工作流（`session-fc18818f-8f50-422d-ae53-fd13ed0fe77a`）将 CSV 站点与 GeoJSON 地块写入按会话隔离的空间目录，执行 Turf/proj4 几何分析（`geo_buffer` 与 `geo_intersect`），对地块容积率执行分级设色（`viz_recommend` + `viz_classify`），并导出 GeoJSON（`data_export`）。

1. **第 1 轮提示词（目录摄入与地图定位）**：发现并调用 `data_import` 导入 `data/poi_stations.csv`（`lon_column: "lon"`、`lat_column: "lat"`、`id_column: "id"`、`name: "cbd-stations"`），用 `catalog_register` 登记 `data/land_parcels.geojson`（`name: "cbd-parcels"`），通过 `map_add_layer` 加载 `parcels` 与 `stations` 图层，并调用 `map_fit_view` 缩放居中。
2. **第 2 轮提示词（缓冲区、相交、专题分级与导出）**：发现并调用 `geo_buffer`（`distance_m: 350`）分析首个站点引用，通过 `map_add_layer` 加载 `station-buffer-350m`，计算与首个地块引用的 `geo_intersect` 叠置面积，调用 `viz_recommend`（`scenario: "magnitude"`、`field: "floor_area_ratio"`、`unit: "FAR"`）与 `viz_classify`（`classification: "quantile"`、`class_count: 4`），保持 `map_fit_view` 居中，最后通过 `data_export`（`geojson`）导出并执行 `map_save`。
3. **实际执行工具链**：`spatial_tool_search` → `spatial_tool_call`（`data_import`）→ `catalog_register` → `map_add_layer`（`parcels`、`stations`）→ `map_fit_view` → `map_get_state` → `map_save`（`rev 3`）→ `spatial_tool_search` → `spatial_tool_call`（`geo_buffer`、`viz_recommend`）→ `map_add_layer`（`station-buffer-350m`）→ `spatial_tool_call`（`geo_intersect`、`viz_classify`）→ `map_fit_view` → `data_export` → `map_get_state` → `map_save`（`rev 6`）。
4. **已验证结果**：目录登记了 `res-fe8a4bce38f2dd3ec379bd5d@v1`（`8` 个站点）与 `res-4ede93bd84089bbf80fd62e0@v1`（`6` 个地块）；`geo_buffer` 产出 `art-a38bed6d-64d5-4f61-9be9-2581e5453379@v1`（`384,227.19 m²`）；`geo_intersect` 确认 `intersects: true` 且叠置面积为 `312,315.301695 m²`（`f-5aed05fa9807382f`）；`viz_classify` 应用 `sty-6e8c02b30692@v1`（`spatial-viz@1`，断点 `[2.1, 3.65, 4.5]`，各组要素数 `[1, 2, 1, 2]`）；`data_export` 产出 `art-777e6791-b81c-4a2d-a81e-c6fc297603e4@v1`（`6` 个要素、`1,543` 字节），并在 `revision: 6` 于聊天栏呈现可交互的 `Download` 卡片。

### 场景 4：分区统计、Gi* 热点检测、步行可达性作业、选址分配与方案比选

![场景 4：分区统计、Gi* 热点检测、可达性作业、选址分配与方案比选](docs/assets/demos/scenario-4-stats-access-siting.gif)

该分析与选址工作流（`session-de4627af-7bd4-4b26-96dc-a63ce532b485`）登记城市需求点与服务设施点，计算分区统计与 Getis-Ord Gi* 热点，提交异步 15 分钟 `walk` 可达性作业，优化设施选址（`location_allocate`），对比候选方案（`scenario_compare`），并保存会话。

1. **第 1 轮提示词（分区统计与热点检测）**：用 `catalog_register` 登记 `data/urban_demand.geojson` 与 `data/service_facilities.geojson`，通过 `map_add_layer` 加载 `demand` 与 `facilities` 图层并由 `layer_set_style` 设色，发现并运行 `stats_zonal`（`field: "demand_score"`、`zone_field: "zone"`、`denominator_field: "area_km2"`）与 `stats_hotspot`（先 `band_meters: 1500` 后 `400` m 敏感性复核），调用 `map_observe` 检验并保存（`map_save`）。
2. **第 2 轮提示词（步行可达性作业与选址优化）**：通过 `run_submit` 与 `run_get` 提交并轮询 15 分钟 `walk` 作业（`time_slices: ["morning-peak"]`、`fac-west` + `fac-east`），运行 `location_allocate`（`coverage_radius_meters: 1200`、`budget: 150`、`mode: "global"`、权重 `{ coverage: 0.5, equity: 0.3, cost: 0.2 }`），运行 `scenario_compare` 对比 `scheme-a` 与 `scheme-b`（`budget: 160`），加载 `allocation` 图层，调用 `map_observe` 并保存（`map_save`）。
3. **实际执行工具链**：`catalog_register` → `spatial_tool_search` → `spatial_tool_call`（`stats_zonal`、`stats_hotspot`）→ `map_add_layer` → `layer_set_style` → `map_fit_view` → `map_observe` → `spatial_tool_call`（`stats_hotspot` 400 m）→ `map_save`（`rev 5`）→ `spatial_tool_search` → `spatial_tool_call`（`run_submit`、`run_get`、`location_allocate`、`scenario_compare`）→ `map_add_layer`（`allocation`）→ `map_observe` → `map_save`（`rev 7`）。
4. **已验证结果与实测限制说明**：`stats_zonal` 计算得到 `cbd-core` 均值 `85.275`（`rate: 232.04`）、`cbd-east` `55.25`（`122.10`）、`cbd-south` `24.225`（`43.07`）；`stats_hotspot` 在 `400 m` 处检出热点 `u1`、`u2`、`u4`（`correctedP: 0.02`）；`location_allocate` 启用 `site-north` + `site-south` 覆盖 `30,000 / 42,600` 人口（`objective: 0.3817`）；`scenario_compare` 在 `revision: 7` 将 `scheme-a` 排在第 1 位（`70.42%`、`objective: 0.3915`），高于 `scheme-b`（`62.44%`、`objective: 0.3049`）。`run_submit`（`run-1ed307b8-89d6-4800-b793-93cce476e961`）以终态 `partial` 结算（`fac-west`/`fac-east` 返回 `provider-read-partial: TEMPORARILY_UNAVAILABLE`），系统在运行回执中如实报告该状态，不以直线缓冲区替代路网计算。

### 场景 5：视觉标注提案、基于 revision 校验的标注编辑、原子条件补丁、撤销与面板导出

![场景 5：视觉标注提案、基于 revision 校验的标注编辑、条件补丁、撤销与面板导出](docs/assets/demos/scenario-5-annotations-collab.gif)

该协同编辑工作流（`session-79e288f8-c090-4b6f-bb83-7aaa7ac06163`）通过视觉标注提案生成目标点位，使用乐观 `expected_revision` 校验将提案应用至受保护的 `user-annotations` 图层，执行并补偿撤销原子条件补丁（`map_apply_patch` → `map_undo`），并直接从浏览器 `Annotations` 面板触发 GeoJSON 导出。

1. **第 1 轮提示词（视觉提案与 revision 校验标注）**：通过 `map_set_view` 定位至 `[116.462, 39.910]`，登记并加载 `data/collab_sites.geojson`（`catalog_register`、`map_add_layer`、`layer_set_style`），调用 `map_observe` 与 `map_markup`（`purpose: "target"`），经 `map_get_state` 读取 `revision`，再用 `map_edit_annotation`（`op: "visual-proposal-apply"`、`expected_revision: 4`）应用首条提案。
2. **第 2 轮提示词（条件补丁与补偿撤销）**：调用 `map_get_state` 读取 `rev 5`，使用 `map_apply_patch`（`operation_id: "demo-patch-1"`）原子将 `collab-sites` 不透明度设为 `0.6` 并重命名为 `"Candidate Sites (Reviewed)"`，确认 `rev 6` 后用 `map_undo`（`demo-undo-1`）撤销变更，并核实 `user-annotations` 在 `rev 7` 保持完好。
3. **第 3 步 UI 操作（面板导出）**：在地图工作台面板点击 **Annotations → Annotation actions → Export annotations**，派发 `data_export`（`layer: "user-annotations"`、`format: "geojson"`）。
4. **实际执行工具链与已验证结果**：`map_set_view` → `catalog_register` → `map_add_layer` → `layer_set_style` → `map_observe` → `map_markup`（`2` 条提案：`vprop-39b443e4d89a12642d2435e2`、`vprop-af35ec351b7fac22699ddf14`）→ `map_get_state`（`rev 4`）→ `map_edit_annotation`（`ann-029efdcd32821f0c2804d954`、`rev 5`）→ `map_apply_patch`（`rev 6`）→ `map_undo`（`rev 7`）→ `data_export`（`art-62ec5cb1-7878-4444-823c-d57341233e69@v1`、`591` 字节，聊天栏展示 `User annotations / GeoJSON / Download` 卡片）。

### 场景 6：DeepSeek Harness（`dsh`）无头 PTC 执行、subagent 委派与 v4 Zstd 会话持久化

该实时 `dsh` CLI 工作流在 Web UI 之外验证核心 DeepSeek Harness 运行时：编程式 TypeScript 工具执行（经 `NodePtcRuntime` 运行 `run_code`）、基于 `Promise.all` 的并发 `subagent` 委派、`todo_write` 清单跟踪，以及 `v4` Zstandard 压缩的根会话与子会话日志持久化。

1. **执行命令**：在合成 `city-analysis` 工作区中以隔离的 `DSH_HOME` 与 `DSH_AGENTS_HOME` 目录运行 `apps/cli/lib/bin.js`，指定 `--profile headless`、`--patch apps/cli/config/examples/ptc.yml` 与 `--json`。
2. **实际执行的 PTC 工具链**：`run_code` 第 1 步通过 `tools.todo_write` 创建 `2` 项任务并通过 `tools.glob` 发现 `5` 个数据集文件；第 2 至 4 步通过 `Promise.all` 并发调用 `tools.subagent`（`schema-summarizer`）、`tools.bash` 与 `tools.read` 统计出 `23` 个 GeoJSON 要素与 `8` 行 CSV 记录（合计 `31` 条记录）；第 5 步将 `2/2` 任务标记为已完成。

```sh
node apps/cli/lib/bin.js \
  --profile headless \
  --patch apps/cli/config/examples/ptc.yml \
  --json \
  "Use todo_write to create a 2-step checklist, then use run_code to inspect all .geojson and .csv files under ./data/ and compute total feature/row counts concurrently with Promise.all, delegate a quick schema summary of data/urban_demand.geojson via subagent, mark todos completed, and output a concise JSON summary."
```

```json
{
  "status": "passed",
  "exitCode": 0,
  "ndjsonEventCount": 34,
  "datasets": {
    "filesScanned": 5,
    "totalGeoJsonFeatures": 23,
    "totalCsvRows": 8,
    "allRecords": 31
  },
  "rootSession": {
    "sessionId": "session-538e8a3b-bf5a-4b20-893c-91020fa662a5",
    "format": "session.v4.jsonl.zstd",
    "version": 4,
    "delegationDepth": 0,
    "compressedBytes": 35215,
    "eventRecords": 86
  },
  "childSubagentSession": {
    "sessionId": "e9e40050-24fd-4b60-a6b7-cc4cf435f532",
    "origin": "subagent",
    "version": 4,
    "delegationDepth": 1,
    "compressedBytes": 22136,
    "eventRecords": 39
  }
}
```

<a id="map-harness-capability-catalog"></a>

## Map Harness 能力目录

### 空间工具目录治理与暴露面

Map Harness 登记了 **75 个冻结的空间工具**（`map/tools/src/spatial-catalog.ts` 中的 `SPATIAL_MCP_TOOL_NAMES`），划分到 **14 个名册数组**（`map/tools/src/mcp-service.ts`）、**26 个空间能力族**（`SpatialToolFamily`）与 **18 个非空 `metaKind` schema** 外加 `null`，由 `@map-harness/arcgis-mcp` 经进程内 MCP（`tools/list` / `tools/call`）与可选只读 SEP-1865 MCP Apps（`/api/map/mcp-apps`）提供服务。

- **精简暴露面与完整暴露面（`21+2` 精简模式 + `map_run_code`）**：默认配置下（`map/profiles/map-web/cordis.patch.yml` 中 `toolSurface: "compact"`），模型直接看到 `21` 个核心空间工具（`CORE_SPATIAL_TOOL_NAMES`：`map_get_state`、`map_set_view`、`map_fit_view`、`map_locate`、`map_add_layer`、`map_remove_layer`、`map_draw`、`map_set_basemap`、`map_set_imagery`、`map_set_mode`、`map_observe`、`map_use`、`map_markup`、`map_compare_views`、`map_mark_changes`、`map_save`、`layer_set_state`、`layer_set_style`、`catalog_register`、`catalog_resolve`、`data_export`）以及 `spatial_tool_search` 和 `spatial_tool_call`。将 `toolSurface` 设为 `"full"` 可直接暴露全部 `75` 个工具；注入 `ptcRuntime` 时还会挂载 `map_run_code` 以批量执行 TypeScript PTC 脚本。
- **Lead 专属与并发安全划分**：**30 个仅限 Lead 使用的空间工具**（`LEAD_ONLY_MAP_TOOL_NAMES`：包括 `25` 个 `MAP_MUTATION_TOOL_NAMES`、`2` 个 `MAP_PENDING_TOOL_NAMES`、`map_observe`、`map_save`、`decision_update`）会拒绝 subagent 队友调用（`TEAMMATE_MAP_WRITE_DENIAL`），通过 `spatial_tool_call` 转发同样受限。**15 个并发安全的空间工具**（`CONCURRENCY_SAFE_SPATIAL_TOOLS`：`map_get_state`、`map_list_basemaps`、`map_locate`、`geo_area`、`geo_intersect`、`geo_distance`、`geo_perimeter`、`geo_point_line_distance`、`geo_nearest`、`geo_contour`、`catalog_resolve`、`run_get`、`viz_recommend`、`terrain_slope`、`scale_read`）支持并行执行。

### 完整 14 个名册与 75 个空间工具参考

| # | 名册（`map/tools/src/mcp-service.ts`） | 数量 | 已注册工具名 | `SpatialToolFamily` 与 `metaKind` 取值 |
|---|---|---|---|---|
| 1 | `ARCGIS_MAP_TOOL_NAMES` | 18 | `map_add_layer`、`map_draw`、`map_remove_layer`、`map_set_view`、`map_fit_view`、`map_set_mode`、`map_set_basemap`、`map_set_imagery`、`map_list_basemaps`、`map_get_state`、`map_locate`、`map_observe`、`map_compare_views`、`map_use`、`map_markup`、`map_edit_annotation`、`map_mark_changes`、`map_refine_aoi` | `map-mutation`、`map-read`、`visual-change-read`、`visual-change-write`；`map-change@v9`、`map-observation@3`（委派视觉为 `v4`）、`map-visual-comparison@2`、`map-use@1`、`map-visual-proposal@1`、`map-agent-annotation@1`、`map-visual-change@2`、`null`（`map_list_basemaps`） |
| 2 | `GEO_TOOL_NAMES` | 10 | `geo_buffer`、`geo_area`、`geo_intersect`、`geo_distance`、`geo_union`、`geo_difference`、`geo_perimeter`、`geo_point_line_distance`、`geo_nearest`、`geo_contour` | `geo-analysis`；`analysis-result@2` |
| 3 | `DATA_CHAIN_TOOL_NAMES` | 4 | `catalog_register`、`catalog_merge`、`catalog_resolve`、`map_save` | `catalog-write`、`catalog-read`、`map-save`；`catalog-result@1`、`map-save-receipt@1` |
| 4 | `DATA_TOOL_NAMES` | 2 | `data_import`、`data_export` | `catalog-data`；`catalog-result@1`、`data-export@1` |
| 5 | `DECISION_TOOL_NAMES` | 1 | `decision_update` | `decision-write`；`decision-change@1` |
| 6 | `RUN_TOOL_NAMES` | 3 | `run_submit`、`run_get`、`run_cancel` | `run-submit`、`run-read`、`run-cancel`；`accessibility-run@1` |
| 7 | `STAT_TOOL_NAMES` | 6 | `stats_zonal`、`stats_autocorrelation`、`stats_hotspot`、`pattern_change`、`pattern_cluster`、`pattern_flow` | `stat-analysis`；`spatial-stat@1` |
| 8 | `DECISION_MODEL_TOOL_NAMES` | 8 | `attribution_association`、`attribution_explain`、`attribution_effect`、`forecast_validate`、`forecast_fit`、`forecast_predict`、`scenario_compare`、`location_allocate` | `decision-model`；`spatial-decision@1` |
| 9 | `VIZ_TOOL_NAMES` | 7 | `viz_recommend`、`viz_create_style`、`viz_density`、`viz_export_kml`、`viz_classify`、`viz_compare`、`viz_aggregate` | `viz-read`、`viz-style`；`viz-style@1`、`map-change@v9`、`null`（`viz_recommend`） |
| 10 | `COLLAB_TOOL_NAMES` | 2 | `map_apply_patch`、`map_undo` | `collab-write`；`map-change@v9` |
| 11 | `LAYER_TOOL_NAMES` | 2 | `layer_set_state`、`layer_set_style` | `layer-write`；`map-change@v9` |
| 12 | `TERRAIN_TOOL_NAMES` | 4 | `terrain_add_layer`、`geo_line_of_sight`、`terrain_viewshed`、`terrain_slope` | `terrain-display`、`terrain-analysis`；`map-change@v9`、`spatial-terrain@1` |
| 13 | `STREAM_TOOL_NAMES` | 5 | `stream_open`、`stream_advance`、`stream_pause`、`stream_resume`、`stream_materialize` | `stream-workbench`、`stream-materialize`；`map-change@v9` |
| 14 | `SCALE_TOOL_NAMES` | 3 | `scale_ingest`、`scale_read`、`scale_scan` | `scale-ingest`、`scale-read`、`scale-scan`；`spatial-scale@1` |

### 协议、渲染、连接器与 23 个 MAP_PACKAGES

- **投影、渲染与 HTTP 接口**：`mapContainer` `v23`（`map/map-container/src/protocol/constants.ts`）折叠 `map-change@v9` 增量（支持 `>= 16 KiB` 外置 `dataRef` 图层），通过 `@arcgis/core` `5.1.24` 渲染 2D `MapView` 与 3D `SceneView`，挂载 `LayerPanel`（`imagery` / `ai` / `annotation` 标签页），暴露 `13` 个 `/api/map/*` 路由（`/api/map/health`、`change`、`artifact`、`tiles`、`sources/{catalog,render,resource}`、`wayback`、`wayback/admit`、`observation`、`use`、`viewport`、`mcp-apps`），并支持 `9` 个内置底图预设（`BASEMAP_PRESET_IDS`：`esri-world-imagery`、`esri-world-boundaries-places`、`osm-standard`、`tianditu-img-w`、`tianditu-vec-w`、`tianditu-cia-w`、`tianditu-cva-w`、`amap-imagery-labels`、`esri-wayback`）以及 `CustomBasemapSourceConfig` 与 `@esri/wayback-core` `1.2.0`。
- **存储、连接器、LBS 密钥池与 Python 工作器**：每段对话拥有独立的 SQLite 存储（`store.db`）、懒加载离线 DuckDB 句柄（`spatial.duckdb`、`@duckdb/node-api` `2.0.1-r.1`）与 MVT 瓦片编码器（`spatial-storage`）；通过 `spatial-connect` 连接 PostGIS（PG v3 线协议）、S3（SigV4）、COG（HTTP-range TIFF/BigTIFF）、天地图检索与 OSM Overpass；通过 `lbs-keyring` + `ui-settings-lbs` 管理 `6` 家 LBS 服务商密钥池（`tianditu`、`tiandituSdk`、`amap`、`baidu`、`tencent`、`mapbox`，支持 `round-robin` / `priority` / `random` 模式，每家最多 `8` 个密钥）；并提供默认关闭的隔离 Python 3 GIS 子进程工作器（`spatial-python`，`enabled: false`）。

| # | 包（`MAP_PACKAGES`） | 目录 | 在 `map-web` / 运行时中的职责 |
|---|---|---|---|
| 1 | `@map-harness/map-web` | `map/profiles/map-web/` | Web 档案组合包（`127.0.0.1:6425`、默认 `map-analyst` 预设、启用 `agent-team`、禁用 `tool-executor-ptc`） |
| 2 | `@map-harness/client-ui-brand` | `map/client-ui-brand/` | 侧栏品牌替换插件，按 id 覆盖 `ui-brand-official` |
| 3 | `@map-harness/lbs-keyring` | `map/lbs-keyring/` | 按厂商维护有序 LBS 密钥池与轮换服务（`ctx.lbsKeyring`） |
| 4 | `@map-harness/ui-settings-lbs` | `map/ui-settings-lbs/` | 由 `credentials` 域支撑的只写**设置 → LBS 密钥**界面页 |
| 5 | `@map-harness/map-layers` | `map/layers/` | 版本化 `SymbolStyle`、`FeatureOverride`（`ovr-*@v1`）、`preset:<name>`、`legendOfSymbol`、`autoSymbolOf` |
| 6 | `@map-harness/map-container` | `map/map-container/` | 权威 `mapContainer` `v23` 投影、`map-change@v9` 编解码、ArcGIS 2D/3D 工作台与 `/api/map/*` 路由 |
| 7 | `@map-harness/arcgis-mcp` | `map/arcgis-mcp/` | 进程内 `McpServer` 冻结 `75` 个工具与可选 SEP-1865 MCP App（`/api/map/mcp-apps`） |
| 8 | `@map-harness/map-tools` | `map/tools/` | 全部 `75` 个空间工具实现、`21+2` 精简发现、`map_run_code` 与 `LEAD_ONLY` 校验 |
| 9 | `@map-harness/spatial-storage` | `map/spatial-storage/` | 按会话隔离的 SQLite 存储、懒加载 DuckDB 句柄（`2.0.1-r.1`）、schema 迁移、备份恢复与 MVT 编码 |
| 10 | `@map-harness/spatial-realtime` | `map/spatial-realtime/` | `spatial-realtime@1` 滚动窗口、水位线与去重、确定性 pull 运行时与摘要钉定导出 |
| 11 | `@map-harness/spatial-scale` | `map/spatial-scale/` | `spatial-scale@1` Zstd GeoParquet 分块存储、bbox 剪枝、worker 背压与扫描记录 |
| 12 | `@map-harness/spatial-catalog` | `map/spatial-catalog/` | `spatialCatalog` 服务、不可变资源版本、`RetrievalBundle` 与 `spatial-governance@2` ACL 治理 |
| 13 | `@map-harness/spatial-context` | `map/spatial-context/` | `decisionFrame` 投影、`DecisionFrame` 步前快照注入与 `decision-change` 编解码 |
| 14 | `@map-harness/spatial-accessibility` | `map/spatial-accessibility/` | `AccessibilitySpec`、`6` 家 LBS 路网适配器与持久 `run_submit`/`run_get`/`run_cancel` 作业服务 |
| 15 | `@map-harness/spatial-statistics` | `map/spatial-statistics/` | `StatisticSpec`/`PatternSpec`、分区统计、Moran's I、Getis-Ord Gi*、变化／聚类／流模式 |
| 16 | `@map-harness/spatial-decision` | `map/spatial-decision/` | `p3-spatial-decision@2` 归因与效应估计（`causal`/`association`/`unknown`）、预测、方案比选与选址 |
| 17 | `@map-harness/spatial-viz` | `map/spatial-viz/` | `spatial-viz@1` `StyleSpec`/`LegendSpec`、分级分类、时区感知时间轴状态机与工作台面板 |
| 18 | `@map-harness/spatial-collab` | `map/spatial-collab/` | `spatial-collab@1` 串行 `expected_revision` CAS 引擎、补偿撤销校验与写者租约 |
| 19 | `@map-harness/spatial-terrain` | `map/spatial-terrain/` | `spatial-terrain@1` 格网高程、曲率／折射视线分析、视域与坡度 |
| 20 | `@map-harness/spatial-perf` | `map/spatial-perf/` | `spatial-perf@2` 对 `/api/map/change` 与 `scale_*` 的准入预算及 5 类工作负载基准测试套件 |
| 21 | `@map-harness/spatial-observability` | `map/spatial-observability/` | `spatial-observability@1` 追踪传播、6 个健康平面、凭据与路径脱敏及故障注入 |
| 22 | `@map-harness/spatial-connect` | `map/spatial-connect/` | `spatial-connect@1` PostGIS/S3/COG 连接器、有界只读 DuckDB 导入与天地图／Overpass 客户端 |
| 23 | `@map-harness/spatial-python` | `map/spatial-python/` | 可选隔离 Python 3 GIS 子进程工作器（默认 `enabled: false`，硬超时 `SIGKILL`） |

<a id="deepseek-harness-capability-catalog"></a>

## DeepSeek Harness 能力目录

### 工作区拓扑、内核、档案与组合包

DeepSeek Harness 包含 **382 个 DSH 工作区包**（分布于 **53 个包分组**，`packages/README.zh.md`）、**6 个应用**（`@deepseek-ai/dsh`、`dsh-desktop`、`dsh-desktop-host`、`dsh-desktop-publisher`、`dsh-plugin-market-generator`、`dsh-web-frontend`）、**2 个 Python 分发包**（`deepseek-harness-sdk`、`deepseek-harness-runtime-bin`）、**1 个原生插件**（`@deepseek-ai/node-addon-system`，提供 `landlock-run` 与 `flock`）以及 **9 个 vendored 包**（`@deepseek-ai/cosmokit` `1.9.0`、`@deepseek-ai/schemastery` `3.19.0`、`@deepseek-ai/cordis` `4.1.0` 及 `cordis-plugin-{loader,include,group,timer,hmr,logger-console}`），共记录 **21** 项活跃本地改动（`vendor/README.md` 中 `V1`–`V28`，其中 7 项已退役）。

- **档案（`5+1` 个档案）**：`5` 个上游档案（`acp`、`web`、`headless`、`sdk`、`sdk-minimal`）加 `1` 个 Map 档案（`map-web`），另有 Electron 保留目录 `$DSH_HOME/profiles/desktop`。
- **组合包（`6+18+2` 个组合包）与 `4` 个 Web 预设**：`6` 个核心组合包（`base`、`web-app`、`headless`、`sdk-app`、`sdk-minimal`、`acp-app`）、`18` 个可选组合包（`OPTIONAL_BUNDLES`）、`2` 个按需组合包（`dsh-subagent-claude-code`、`dsh-subagent-codex`）以及 `2` 个已退役组合包；Web 端除 `map-analyst` 外还提供 `4` 个 Web 预设（`standard`、`ptc`、`minimal`、`cordis`）。

### 完整 53 个 DeepSeek Harness 包分组映射（`382` 个包）

| 分组 | 包数量 | 职责 | 分组 | 包数量 | 职责 |
|---|---|---|---|---|---|
| `acp` | 1 | 仅面向自动化的 ACP 服务器 | `plan` | 1 | 带记录的 Plan 协作状态与经评审退出 |
| `api` | 9 | Remote BFF 装配与 `9` 个 Typert RPC 控制器 | `preset` | 3 | 由 `cordis.yml` 按会话组装 agent |
| `attachment` | 2 | 内容寻址的二进制附件标识与本地存储 | `ptc-runtime` | 2 | 面向 TypeScript `run_code` 的沙箱 `NodePtcRuntime` |
| `boot` | 6 | 共享应用启动粘合层、`plugin-manager`、`plugin-market` | `sandbox` | 4 | `bwrap`+Landlock、`sandbox-exec`、Windows ACL 进程限制 |
| `browser-use` | 1 | 具名浏览器提供方注册表能力 seam | `schedule` | 2 | Host 拥有的定时后续任务 |
| `bundle` | 6 | 可安装的 `dsh --profile` 补丁组合包 | `sdk` | 3 | 进程外 JSON-RPC 协议、TS 客户端与服务器 |
| `client` | 74 | Web-GUI 浏览器外壳、协议层、slot 与 `ui-*` 插件 | `session` | 22 | `v4` 会话数据平面、投影、标题与上报 |
| `compaction` | 5 | `compaction-basic`、`ToolResultPruner` 与图片卸载 | `session-query` | 3 | 会话语料检索、血缘、SQLite 全文搜索与 `/export` |
| `computer-use` | 1 | 按名称独占注册桌面提供方 | `settings` | 1 | 基于文件的用户设置 seam 与提供方 |
| `context` | 7 | 工作区指令、时间与模型可见请求上下文 | `shell` | 10 | `bash` / `pwsh` 持久与非持久执行工具 |
| `core` | 10 | 产品 API 主干、agent loop（智能体循环）、工具与 `run_code` PTC | `skill` | 5 | skill 注册表、本地加载器与工作区依赖 skill |
| `credentials` | 4 | 凭据引用、环境变量优先于 `.env` 与交互式授权 | `spill` | 3 | 输出 spill 存储 seam（`LocalSpillStore`）与策略 |
| `deliverables` | 3 | 显式文件交付（`present`）与记录的工作区改动 | `ssh` | 5 | POSIX 远端 SSH 文件系统、子进程与沙箱 |
| `document` | 2 | Office 文档渲染、转换与重算工具 | `storage` | 4 | 非会话存储中枢与后端 |
| `experimental` | 65 | 跨 `11` 个类别的评估期原型能力 | `subagent` | 9 | subagent 提供方注册表（`6` 个核心提供方）与工具 |
| `extensions` | 4 | 运行时自检（`cordis_inspect_*`）与动态挂载 | `subprocess` | 3 | 子进程 Service Definition 与本地进程树实现 |
| `feedback` | 2 | 人类反馈采集服务与 `/feedback` 命令 | `team` | 2 | `TeamService` 共享任务板与 `team_task_*` 工具 |
| `fs` | 8 | 文件系统 seam、本地实现、文件与检索工具 | `telemetry` | 1 | 共享 Cordis OTel 上报通道 |
| `goal` | 4 | 同会话 `GoalService` 持久化与 `/goal` | `terminal` | 2 | 持久 PTY 服务与本地 shell 后端 |
| `guard` | 2 | `repeat-tool-reminder`（`[3, 5, 8]`）与 `timeout-policy` | `test-support` | 8 | 测试基础设施、无密钥 `llm-replay`、`session-snapshot`、`llm-mock-server` |
| `host` | 11 | Web GUI `WebServer`（`127.0.0.1:3080`）、启动器与目录选择器 | `todo` | 1 | 面向模型的 `todo_write` 清单工具 |
| `identity` | 1 | 共享匿名安装身份 | `typert` | 4 | 类型图生成、loader 与运行时注册表 |
| `interaction` | 5 | 审批流程、`/permission` 预设与 `ask_user_question` | `util` | 24 | `Branded<B>`、路径辅助、留存策略与 `official-bundles` |
| `jobs` | 3 | 后台任务运行时（`jobs-local`）与 `job_*` 工具 | `web` | 5 | Web 搜索与抓取 seam、提供方及模型工具 |
| `llm` | 9 | DeepSeek 与 `llm-pi-ai` 适配器、`TokenMeter` 与 `llm-retry` | `workflow` | 3 | `WorkflowEngine`、`workflow-ptc` 与 `workflow` 工具 |
| `lsp` | 3 | Language Server Protocol stdio 提供方与 `lsp` 工具 | `workspace` | 1 | Workspace 实体与路径管理 |
| `mcp` | 3 | 外部 MCP 客户端工具与 MCP 资源工具 | — | — | 合计：`53` 个包分组、`382` 个工作区包 |

### 模型提供商、PTC、会话、交互界面、沙箱与编排

- **模型提供商与计量**：支持 `deepseek-official`（`llm-deepseek-api-key`）、`deepseek-account`（`llm-deepseek-account`，`DeepSeek-V4.1-Flash` 支持文本与图像，与 `DeepSeek-V4-Pro` 均具 `1,048,576` 上下文窗口，支持 `reasoningEffort` `off`/`low`/`high`/`max`，Files API 默认上限 `128 MiB` / `600` 张图像 / `20 MiB` 内联回退）、`llm-pi-ai`（内置目录提供方加 `4` 种自定义协议：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`）、`TokenMeter` 与 `llm-retry`。
- **v4 会话、投影、压缩与重放**：持久化 `v4` Zstandard 压缩 JSONL 日志（`session.v4.jsonl.zstd`，静态 `v0`→`v1`→`v2`→`v3`→`v4` 迁移链），通过 `SessionProjectionRegistry` 折叠投影状态，通过 `compaction-basic`、`ToolResultPruner`（`8192`/`4096`/`1024`）与 `compaction-image-offload` 压缩长历史，通过 `LocalSpillStore`（`maxInlineTokens: 12500`）落盘超限工具结果，通过 `LocalAttachmentStore` 存储二进制附件，支持 SQLite 全文搜索（`session-query-sqlite`）与 `/export`，并通过 `llm-replay` 与 `session-snapshot` 运行无密钥回归验证（另含 `@deepseek-ai/dsh-llm-mock-server` 测试替身服务端）。
- **交互界面、API、沙箱与编排**：提供 Web（`WebServer` + `74` 个 `packages/client/*` 包）、`dsh` CLI、Electron 桌面端、ACP（`@deepseek-ai/dsh-acp`）、TS SDK（`@deepseek-ai/dsh-sdk-client` / `server`）、Python SDK（`deepseek-harness-sdk`）与带 `9` 个 `packages/api/*` 控制器的 Typert RPC；通过 Linux `bwrap`+Landlock、macOS Seatbelt `sandbox-exec`、Windows `sandbox-windows-acl` 与 `5` 个 `packages/ssh/*` 远端提供方隔离执行；编排 `6` 个核心 subagent 提供方（`spawn`、`fork`、`dsh-sdk`、`acp`、`codex`、`claude-code`）及 `subagent-oar`、`TeamService`、`WorkflowEngine`（`workflow-ptc`）、`GoalService`、`plan-mode`、`schedule`、`jobs-local`、`repeat-tool-reminder` 与 `timeout-policy`。

### 非实验性模型工具（`52` 个去重工具）与 `7` 个斜杠命令

| 功能分类 | 工具数量 | 已注册工具名（`docs/tool-catalog.zh.md`） |
|---|---|---|
| 文件系统与检索 | 8 | `read`、`read_image`、`write`、`edit`、`apply_patch`、`glob`、`grep`、`str_replace_editor` |
| Shell 与后台任务 | 5 | `bash`、`pwsh`、`job_output`、`job_list`、`job_kill`（`bash` 与 `pwsh` 各含持久变体） |
| 核心 TypeScript PTC | 1 | `run_code`（`NodePtcRuntime`） |
| subagent、团队与工作流 | 11 | `subagent`（`subagent_fork` 别名）、`list_subagent_models`、`send_message`、`interrupt_agent`、`wait_agent`、`list_agents`、`team_task_create`、`team_task_list`、`team_task_get`、`team_task_update`、`workflow`（另含内部 `structured_output`） |
| 规划、目标、待办、定时、交互与会话 | 11 | `todo_write`、`exit_plan_mode`、`get_goal`、`create_goal`、`update_goal`、`schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit`、`ask_user_question`（标准与定时版本）、`working_directory` |
| Web、LSP、Office、MCP 资源、skill、交付、启动与扩展 | 16 | `web_search`、`web_fetch`、`lsp`、`office_render`、`office_convert`、`office_recalculate`、`list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`、`skill`、`load_workspace_dependencies`、`present`、`plugin_manager`、`plugin_market`、`cordis_inspect_list`、`cordis_inspect_query` |

宿主插件通过 `commands.register` 共注册 **7 个斜杠命令**：`6` 个核心命令（`/plan`、`/goal`、`/compact`、`/permission`、`/feedback`、`/export`）与 `1` 个实验性命令（`/timeline`）。Web 对话输入框另提供客户端侧的 `file` 附件选择操作。

### 实验性能力（`11` 个类别下共 `65` 个实验性包）

| # | 类别（`packages/experimental/README.zh.md`） | 包数量 | 包名与面向模型的工具 |
|---|---|---|---|
| 1 | 浏览器操作（Browser Use） | 4 | `browser-use-chrome-devtools-mcp`、`browser-use-playwright-mcp`、`browser-use-runtime`、`browser-use-stagehand-native`（`stagehand_{act,extract,navigate,observe,screenshot,tabs}`） |
| 2 | 计算机操作（CUA） | 7 | `computer-use-cua-driver-mcp`、`computer-use-cua-driver-native`（`cua_driver_native__*`）、`cua`（`cua_run_code`）、`cua-bundle`、`cua-macos`、`cua-mcp`（`cua_get_api_reference`、`cua_reset`）、`cua-windows` |
| 3 | 语音／语音转文字 | 5 | `api-speech-to-text`、`client-ui-voice-input`、`speech-to-text`、`speech-to-text-sensevoice`、`voice-input-bundle` |
| 4 | 翻译 | 3 | `client-ui-cot-translation`、`cot-translation-bundle`、`translator` |
| 5 | 操作卡片与推荐 | 7 | `action-cards`（`propose_action`）、`client-ui-action-cards`、`client-ui-creation-recommendations`、`client-ui-plugin-recommendations`、`creation-recommendations`、`personalized-recommendations`、`plugin-recommendations` |
| 6 | Forge、工作树与 Webhook | 9 | `client-ui-forge`、`forge`、`forge-bundle`、`forge-github`、`forge-session`、`tool-worktree`（`create_worktree`）、`webhook`、`webhook-github`、`worktree` |
| 7 | 钩子与 Claude Code 模组 | 5 | `claude-code-mods`、`client-ui-claude-code-mods`、`hook-protocol`、`hooks-claude-code`、`hooks-codex` |
| 8 | 终端 | 3 | `terminal-bundle`、`terminal-panel`（`user_terminal_{list,read}`）、`tool-terminal`（`terminal_{open,send,read,signal,close,list}`） |
| 9 | Timeline、Ralph 与 OAR | 5 | `ralph-bundle`、`subagent-oar`、`timeline`（`/timeline`、`timeline_{tree,tasks,pull,read,reply}`）、`tool-ralph`（`ralph`）、`tool-subagent-oar`（`subagent_oar`） |
| 10 | 会话搜索、检查器、标题、统计与导入 | 9 | `client-ui-stats`、`deepseek-chat-import`、`inspector`、`inspector-profile`、`session-inspector`、`session-search`、`session-title-all-prompts-llm`、`session-titles-bundle`、`tool-session-query`（`session_{search,event_search,trace,event_trace,event_read}`） |
| 11 | LiveShare、自动审查、徽章、插件市场与 WebWorker | 8 | `auto-review`、`badge-skill-bundle`、`liveshare`、`liveshare-protocol`、`plugin-market-bundle`、`skill-badge`、`webworker-packer`、`webworker-runtime` |

<a id="developer-commands"></a>

## 开发者命令与质量检查

| 命令 | 用途 |
|---|---|
| `node map/bin/build-web.mjs` | 清理并构建 DSH 产物、Web 前端以及 `22` 个可构建的 Map 包 |
| `node map/bin/test.mjs` | 运行全部 Map Harness 包测试、拓扑检查与隐私检查 |
| `pnpm run test` / `pnpm run test:coverage` | 运行 DSH 单元测试或 CI 逐文件 100% 覆盖率门禁 |
| `pnpm run test:snapshot` | 运行无密钥录制会话重放快照（`llm-replay` + `session-snapshot`） |
| `pnpm run typecheck` / `pnpm run lint` / `pnpm run duplication` | 运行工作区类型检查、lint 与跨文件重复代码检测 |
| `pnpm run build` / `pnpm run hygiene` | 构建全部产物、核验测试与脚本消费方，并运行 publint / NodeNext 检查 |
| `pnpm run test:docs` / `pnpm run doc-sync` | 运行快速文档检查或完整 doc-sync（文档同步门禁，含 `doc-typecheck`、`verify-mermaid` 与 VitePress 构建） |

<a id="documentation"></a>

## 文档

- [安装参考](map/docs/installation.md)：数据目录、按用户安装（managed）、升级与数据导入。
- [能力索引](map/docs/capability-index.md)：全部模型可见地图工具及其登记方式。
- [Map 包说明](map/README.zh.md)与[工程指南](map/docs/engineering.md)：各 map 包、Cordis 挂载插槽与发布门禁。
- [DeepSeek Harness 架构](docs/architecture.zh.md)、[子系统参考](docs/subsystems/README.zh.md)与[工具目录](docs/tool-catalog.zh.md)：内核组合、能力 seam 与生成式工具 schema。
- [DeepSeek Harness 包目录](packages/README.zh.md)与[实验包策略](packages/experimental/README.zh.md)：全部 `53` 个工作区分组与 `65` 个实验性包。
- [运行时用户指南](docs/user/guide/index.zh.md)：Web UI、模型提供商等运行时功能。
- [安全说明](SAFETY.zh.md)：运行可访问文件、进程与网络的 agent 所涉及的风险。

公开源码树排除维护者的私有笔记和会话录制。使用这些录制的回放测试需要开发仓库。

<a id="contributing"></a>

## 参与贡献

欢迎在 [issue 区](https://github.com/MicTx/map-harness/issues)报告问题与观察；暂不接受外部 PR（Pull Request）。另见 [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)、[行为准则](CODE_OF_CONDUCT.zh.md)，私下报告安全漏洞见 [SECURITY.zh.md](SECURITY.zh.md)。

<a id="license"></a>

## 许可证

Map Harness 以 [PolyForm Noncommercial License 1.0.0](LICENSE) 发布；商业使用需另行书面授权。旧版本保留其随附的许可。本仓库中的 DeepSeek Harness 代码版权所有 (c) 2026 DeepSeek，仍可依 MIT License 使用，许可全文与第三方依赖的许可一同收录于 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
