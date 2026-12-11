# 地图能力索引与注册铁律

本文是 map 层模型可见能力的唯一注册规范：能力索引的真源、新增能力必须完成的注册链、各层禁止的行为，以及锁定索引一致性的门禁。协议与联动细节见 [arcgis-mcp.md](arcgis-mcp.md)；已知工程陷阱见 [engineering.md](engineering.md)。

## 真源

地图能力索引的真源是 `map/tools/src/spatial-catalog.ts` 的统一身份表 `SPATIAL_TOOL_CATALOG` 与 `map/tools/src/schema-registry.ts` 的单一参数 schema 真源：当前 75 个模型可见空间工具，每个名字一行，逐行记录 `name`、`family`、`owner`、`provider`、durable `metaKind` 与 `metaSchemaVersion`，并由 `schema-registry.ts` 导出每个工具的冻结参数定义与描述。名册层由 `map/tools/src/mcp-service.ts` 的 14 个家族名册数组构成，其并集就是冻结的 `SPATIAL_MCP_TOOL_NAMES`；家族（family，26 个）是比名册更细的能力语义分组，一个名册可承载多个家族。`map/tools` 默认通过 `toolSurface: 'compact'`（可经配置切回 `'full'`）向模型暴露 21 个核心空间工具与 `spatial_tool_search`/`spatial_tool_call` 按需发现代理（使顶级 schema 控制在 35,000 字节内）；代理调用会在 `teammateMapWriteGuard` 与四个空间投影（`mapContainer`、`spatialCatalog`、`spatialAccessibility`、`decisionFrame`）中被透明解包为目标空间工具。provider 的 `tools/list` 冻结、agent 侧 adapter、最终模型 assemble 全部对照这张表，未知、重复、缺失名在定义期抛错。

Map Web 同时挂载 [工具运行时](tool-runtime.md)，保留 compact 核心工具和发现代理，并通过 `tool_search`、`tool_activate` 和 `spatial_pipeline` 提供会话级工具激活与批处理。

durable meta kinds：`map-agent-annotation`、`map-change`、`map-visual-comparison`、`map-use`、`map-visual-proposal`、`map-visual-change`、`analysis-result`、`catalog-result`、`map-save-receipt`、`data-export`、`decision-change`、`accessibility-run`、`spatial-stat`、`spatial-decision`、`viz-style`、`spatial-terrain`、`spatial-scale`、`map-observation`。`map-observation` 由 `map-container` 的 observation protocol 定义，`map_observe` 的固定来源结果为 v3、委托读图结果为 v4。只读无协议元数据的工具：`map_list_basemaps`、`viz_recommend`。

## 注册铁律

新开发任何模型可见地图操作能力——新工具名、新家族、新 meta kind——必须一次性完成以下六件套注册，缺任何一件都算索引漂移，而不是"以后再补"：

1. **名册**：在 `mcp-service.ts` 对应家族名册数组加入新名字。名册之间互斥，并集必须等于 `SPATIAL_MCP_TOOL_NAMES`；确需新名册时同步扩展该并集定义。
2. **身份行**：在 `packs.ts` 的 `SPATIAL_TOOL_METADATA` 表加行并加入对应工具包，声明 family、owner、provider 与成对的 `metaKind`/`metaSchemaVersion`（只读无协议元数据的结果两者同置 null）。新 meta kind 同时在 `map-container` 协议与 fold 侧注册，保持单一地图真源。
3. **直连 handler**：在 `packs.ts` 的 `DIRECT_SPATIAL_HANDLERS` 加条目。该记录的键类型是 `Record<SpatialToolName, ToolDefinition>`，漏条目直接编译失败——这是类型层面的注册强制，不要绕过它恢复手写数组。
4. **MCP 声明**：在 `arcgis-mcp/src/catalog.ts` 从 `schema-registry.ts` 经 `toolParametersToZodObject` 派生并注册同名工具；工具参数说明与 Zod input schema 仅在 `@map-harness/map-tools` 单源维护，不再在 MCP catalog 中手写重复拷贝，并由 parity 测试逐字段对照。
5. **帧名册**：在 `map/spatial-context/src/protocol.ts` 的 `FRAME_SPATIAL_TOOL_NAMES` 加名（空间上下文帧的工具折叠名单，与目录名册由 projection parity 测试钉住）。该包被 `map/tools` 依赖（身份表引用其 `DECISION_META_KIND`），不能反向 import 目录表，所以名单独立维护、靠测试对齐。
6. **文档**：在 [arcgis-mcp.md](arcgis-mcp.md) 工具表格加行，写明 MCP 结果与持久化作用。新增测试文件还须把路径登记进 [verification-matrix.md](verification-matrix.md)（verification-matrix.spec.mjs 强制）。

完成六件套后，能力才进入会话：tools/list 冻结名单、adapter、assemble、mapContainer fold 与文档表格由同一批门禁看住（见下）。

## 摩擦消解：会话、Agent、地图各层职责

- **会话层**只消费 tools/list 冻结名单与已注册的 durable meta kind；不得在会话配置里临时拼装地图工具。
- **Agent 层**只调用已注册名。map-analyst persona 明确：全部地图能力已在会话工具清单中，不得编造未提供的工具或参数；目录外需求用已注册工具组合实现，并在回答中说明限制。这是"不现场重写已有能力"的模型面表达。
- **地图层**只 fold 已注册 metaKind 的 `tool/result.meta`；未注册 meta 的结果被忽略，不产生第二份地图真源。

## 禁止行为

- 绕过 `DIRECT_SPATIAL_HANDLERS` 或 `SPATIAL_TOOL_CATALOG`，在插件体内现场写 handler 数组或按名字分支派发。
- 复制 direct schema 语义到 MCP 声明之外的任何第三份描述；文档表格是描述，不是真源。
- 在 preset、prompt 或 profile 里私加未注册的工具名；persona 提到的能力必须能在名册里查到。
- 改写进程内地图工具名册。运行时可按会话激活名册中的工具。
- 把工具 schema 写入 prompt 后解析 JSON 文本代替真实 MCP 交换。

## 门禁

- `map/tools/tests/capability-index.spec.mjs`：名册唯一且并集等于名单、身份行完整且与名单一一对应、直连 handler 穷尽覆盖且仅覆盖名单、MCP `registerTool` 集合等于名单、[arcgis-mcp.md](arcgis-mcp.md) 覆盖全部名字。漏注册在此失败并点名工具。
- `map/tools/tests/mcp-tools.spec.mjs`：direct 注册暴露完整目录、tools/list schema 与 direct definitions 逐字段 parity。
- 定义期校验：未知、重复、缺失名在 provider freeze、adapter、assemble 三处立即抛错。
