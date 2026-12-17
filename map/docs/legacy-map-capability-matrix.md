# Map Harness 功能承接清单

对照源码基线：AI-Map `33d357c`；AIxMap `c9b9456`；mapx `f5c5b24`。只审阅已提交的代码，未把三套应用当作可互换的发行版。Map Harness 不依赖旧 checkout，可独立构建和运行。[迁移命令示例](legacy-map-migration.md)。

| 功能 | 旧版代码位置 | Map Harness 承接与边界 |
| --- | --- | --- |
| 自然语言、制图和回放 | AI-Map `src/components/MapChat.vue`；AIxMap `src/agents/runtime/chatLoopRuntime.ts`；mapx `services/engine/src/__tests__/piChatHarness.test.ts`、`apps/web/src/components/session-trace.tsx` | **原生替代**。DSH 会话、工具调用和地图投影（`map/map-container/src/projection.ts`）；接管新会话，不导入旧会话、历史对话、Pi 运行状态或旧模型配置。 |
| 定位、在线 POI、行政区、驾车 | AI-Map `src/views/poi/POIView.vue`、`src/utils/cities.js`；AIxMap `src/agents/tools/{geoCode,getDistrictBoundary,searchNearby,routePlan}.ts`；mapx `services/engine/src/__tests__/mcpLbsWorkspace.test.ts` | **原生/已迁**：`map_locate` 离线行政地名提示；在线能力见 [Spatial Connect](spatial-connect.md)、`map/spatial-accessibility/src/`。不承诺旧版途经点次序、转向指示和在线行政边界配额或可用性；不是离线导航。 |
| 导入、表格与数据版本 | AIxMap `src/components/AttributeTable/index.tsx`、`src/services-shared/GeoDataExportService.ts`；mapx `packages/workspace-core/src/index.ts` 的数据集、要素和选择集 | **原生/已迁**。标准 GeoJSON、CSV 点、KML 和 Shapefile ZIP 走原生格式，AI-Map 点数组和 MapX v2 数据集/已有选择按迁移指南进原生目录；属性表仍使用原生图层。依赖外部地址或历史事件才能重建的数据不会自动展开。 |
| 选择到可下载结果 | mapx `apps/web/src/components/workspace-shell.tsx`、`apps/web/src/export/result-export.ts`；AIxMap `src/components/LayerExportDialog/index.tsx` | **本轮新增**：`data_export(feature_ids)` 限定精确版本中的要素，原生属性表可勾选并直接下载本地 GeoJSON；仅使用已获准加载的图层数据，不请求模型、不登记新制品；需要目录授权及版本化制品用原生工具。不复制旧工作区筛选器、表单或选择状态；全图、整层和现有四种导出格式保留。 |
| 缓冲、覆盖、热力与聚类 | AI-Map `src/views/analysis/AnalysisView.vue`；AIxMap `src/agents/tools/{densityAnalysis,clusterAnalysis,distributionAnalysis}.ts`；mapx `mcp/geo-analysis/src/tools.rs` | **原生替代**：`geo_buffer`、`geo_intersect`、`viz_density`、`pattern_cluster`、空间统计等。算法参数、边界、输出不保证与旧版本逐值一致；旧工程应重建并核对数值。 |
| 绘图、图层、底图、截图 | AI-Map `src/components/map/CesiumMap.vue`；AIxMap `src/agents/tools/captureMap.ts`、`src/services-shared/map/MapLibreCapturePort.ts`；mapx `apps/web/src/projection/cesium-reconciler.ts` | **原生替代**：`map_draw`、`layer_set_state`、`layer_set_style`、图例、`map_observe` 和底图/历史影像。观察回执不是旧版截图像素兼容或旧图件重现。 |
| 3D 场景、时间轴、轨迹动画和 Cesium 命令 | mapx `mcp/cesium-mcp/packages/cesium-mcp-bridge/src/commands/{scene,camera,animation,trajectory}.ts`；AI-Map `src/components/map/CesiumMap.vue` | **未承接旧能力**。原生 ArcGIS SceneView 提供 2D/3D 视图切换，地形分析与 Wayback 影像对照也有独立入口；这不等于 Cesium 专属相机操作、动画或 3D Tiles 场景编辑。保留旧工程作为参考，不把其浏览器引擎装入当前运行时。 |
| 报告清单、证据与合规工具 | mapx `mcp/report/src/tools.rs` 的 `report.compose`、`evidence.record` 和 `compliance.check` | **专用后端未承接**。Map Harness 的证据记录、导出和会话输出不构成旧报告/清单/合规工具的等价实现。 |
| 聊天内思维导图 | AI-Map `src/components/MapChat.vue`、`src/components/MermaidRenderer.vue` | **未核验对等**。保留原项目参考；不把通用会话视为旧思维导图 UI 的证据。 |
| 管理、账号统计与部署 | AIxMap `server/statsGatewayPlugin.js`、`src/pages/dashboard/analysis/index.tsx`；mapx engine/web 配置及 AI-Map 的旧 Vue 应用 | **旧产品专属、未迁**。AIxMap 的账号范围会话/消息、7 日趋势和模型统计依赖旧网关；Map Harness 有自己的会话、配置、健康及可观测性。这些并非旧账号统计的等价替代。 |

验收按层报告：目录/工具测试断言内容、权限和失败行为；浏览器回放使用固定模型响应及本地底图，不证明第三方服务、在线地图钥匙、在线模型应答或旧 3D 工程可用。没有把未运行的旧版本或真实外部提供方算成已验证。
