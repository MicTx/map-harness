# 可扩展工具运行时（@map-harness/tool-runtime）

本文记录 `@map-harness/tool-runtime` 的设计契约与扩展面：单一真源 `ToolPack` 注册、渐进式按需加载与 KV-cache 前缀稳定、`spatial_pipeline` DAG 编排与投影折叠、可插拔 `ExecutionStrategy`，以及外部 MCP 桥接。

## 架构概览

`map-web` profile 在 `map/profiles/map-web/cordis.patch.yml` 禁用默认 `tool-registry-native`（并保持 `tool-registry-ptc` 禁用），在 `map-tools` 之前挂载 `@map-harness/tool-runtime`（`id: map-tool-runtime`），并在 `system-prompt` 中配置 `toolOrder` 固定核心工具前缀。

```text
system-prompt (toolOrder pin) ──▶ ToolRuntimeService (ctx.toolRuntime)
                                      ├── ToolPackRegistry (14 packs / 75 tools + bridged MCP packs)
                                      ├── HybridToolIndex (Exact + BM25 + 中英文 GIS 同义词表)
                                      ├── toolActivation projection (stateVersion: 1)
                                      ├── Core meta-tools: tool_search / tool_activate / spatial_pipeline
                                      └── OrchestratedToolExecutor (ExecutionStrategy + middleware)
                                            ├── EnhancedNativeStrategy (dsh-tools/pipeline + native)
                                            └── PipelineEngine (Kahn waves + MapShadowAdapter)
```

Map Web 保留 `spatial_tool_search`、`spatial_tool_call` 与 `map_run_code`。Lead 可以执行 `spatial_pipeline`，队友继续使用只读与计算工具。

## 单一真源 `ToolPack` 与注册

每个功能域通过 `defineToolPack()`（`map/tool-runtime/src/pack.ts`）声明一个不可变 `ToolPack`：

- **暴露层级（`ToolExposureTier`）**：`'core'`（随会话暴露，含 `map-core` 工具与现有 compact 核心工具）或 `'deferred'`（按需激活）。
- **并发策略（`ToolConcurrencyPolicy`）**：`'safe'`、`'exclusive'` 或 `(args: unknown) => boolean`（例如 `geo_buffer` 在无 `ref` 时并发安全，携带 `ref` 发布制品时互斥）。对未知策略或抛错谓词采取 fail-closed（视为 `false`）。
- **流水线能力（`PipelineCapability`）**：`'read'`（同波次受 `maxParallel` 约束并发执行）、`'map-mutation'`（经 `MapShadowAdapter` 串行执行并推进影子版本）、`'publish'`（受控串行执行）、`'unsupported'`（禁止进入 `spatial_pipeline`，例如需要用户/浏览器回合配对的 `map_observe`、`map_use`、`decision_update`）。
- **注册与可逆清理**：`ToolPackRegistry.register(pack)` 拒绝重复包名与跨包重名工具，并返回幂等 `disposer`；`ToolRuntimeService.registerPack(pack)` 通过 `ctx.effect()` 挂载工具定义、`isConcurrencySafe` 策略与 按会话激活门控。

在 `map/tools/src/packs.ts` 中，75 个空间工具按语义组织为 14 个 `ToolPack`（1 个核心包 `map-core` + 13 个延迟包），并派生 `SPATIAL_TOOL_CATALOG`。ArcGIS MCP 沿用现有 Zod 参数转换与结构化错误。

## 渐进式加载与 KV-Cache 前缀稳定

为了在不破坏 LLM KV-cache 前缀的前提下支持大规模工具集与外部 MCP 工具，运行时采用「静态前缀 + 后置动态指导」的双段结构：

1. **工具 Schema 前缀固定**：`map/profiles/map-web/cordis.patch.yml` 在 `system-prompt` 行配置 `toolOrder`，将 3 个核心元工具（`tool_search`、`tool_activate`、`spatial_pipeline`）、现有 compact 核心工具与发现代理固定在 `'<unlisted-tools>'` 之前；已激活的延迟工具按字典序追加在 `'<unlisted-tools>'` 位置，不扰动前缀。平台条件工具（`bash`/`pwsh`）不写入 `toolOrder`。
2. **静态目录索引段（`order: 4400`）**：`tool-runtime:catalog-index` 在提示词静态区列出全部已注册 `ToolPack` 的名称、工具数量、摘要与示例名，随模型会话保持稳定。
3. **动态激活指导段（`order: 4500`）**：`tool-runtime:active-packs` 位于静态段之后，仅在 `exposureMode: 'all'` 或会话已激活延迟包/工具时渲染对应包的领域规则（`pack.guidance`）与已激活工具摘要。
4. **会话持久化与重放**：`toolActivationProjectionDefinition`（`key: 'toolActivation'`，`stateVersion: 1`）只折叠非错误 `tool/result` 中携带 `tool-activation` v1 元数据的记录，单调去重维护 `{ activatedPacks, activatedTools }`，确保重启、fork 与冷重放恢复一致的工具可见面。
5. **自愈与检索**：`HybridToolIndex`（`map/tool-runtime/src/search-index.ts`）按三层确定性排序响应 `tool_search`：(a) 精确工具名/包 ID 置顶；(b) 名称/子词/摘要/描述/关键词/参数名的 BM25 词法打分；(c) 内置中英文 GIS 同义词词典（缓冲区、面积、通视、视域、热点、路网可达性等）。若模型在未激活前误调延迟工具，`tools/post-execute` 中间件将其转为结构化 `TOOL_NOT_ACTIVATED` 提示并附带精确 `tool_activate` 调用建议。

## `spatial_pipeline` DAG 编排与双投影折叠

`spatial_pipeline` 允许模型在单回合内提交至多 `maxPipelineSteps`（默认 16）步的 DAG 批次，支持：

- **`$ref` 输出引用**：参数树中任意 `{ "$ref": "steps.<stepId>.output" }` 或 `{ "$ref": "steps.<stepId>.output.<dot.or.index.path>" }` 节点自动建立隐式边，并在前驱完成后深拷贝替换。
- **静态校验与波次调度**：执行前检查步骤数量、ID 唯一性、禁止递归调用 `spatial_pipeline`、工具已注册且已激活、`unsupported` 拒绝、`$ref` 语法与目标存在性，并通过 Kahn 算法检测环并划分拓扑波次。
- **波次执行语义**：每波次内并发安全的 `'read'` 步骤受 `maxParallel`（默认 10）并发执行；`'map-mutation'` 步骤经 `MapShadowAdapter` 串行执行，在内存影子 `MapProjectionState` 上校验与推进版本，并输出引用外层 `spatial_pipeline` `callSeq` 的 `map-change` 等元数据。
- **原子性（`atomicity: 'atomic' | 'best-effort'`）**：默认 `'atomic'` 在任一步失败后跳过后续未执行步骤、回滚影子变更并将 `rolledBack: true`、`ok: false` 写入 `spatial-pipeline-batch` v1 元数据。
- **投影折叠**：
  - `@map-harness/map-container`（`map/map-container/src/protocol.ts`、`src/projection.ts`）在 `pendingCalls` 中跟踪 `spatial_pipeline`；结算时验证 `spatial-pipeline-batch` v1、`outerCallSeq`/`sourceEventSeqs` 配对及 `!isError && ok && !rolledBack`，按顺序把成功的地图变更步派发给 `settleAgentAnnotation`、`settleVisualProposalResult`、`settleVisualChangeResult` 或 `settleMapResult`（使用外层 `callSeq` 逐笔推进 `revision` 与 `operations` 账本）。
  - `@map-harness/spatial-context`（`map/spatial-context/src/protocol.ts`、`src/frame.ts`）同样在 `pendingCalls` 中跟踪 `spatial_pipeline`；成功批次为各已执行空间步骤记入 `seenTools`，以步骤作用域证据 ID `ev-<resultSeq>:<stepId>` 传入 `settleFrameResult` 避免同批次证据 ID 碰撞，并按整批净字节计入 `budget.metaBytes`。

## 可插拔 `ExecutionStrategy` 与中间件

`OrchestratedToolExecutor`（`map/tool-runtime/src/executor.ts`）实现 `@deepseek-ai/dsh-tools` 的 `ToolExecutor` 契约，将批次调度委托给已注册的 `ExecutionStrategy`：

- 默认策略 `EnhancedNativeStrategy`（`strategy: 'enhanced-native'`）复用 `@deepseek-ai/dsh-tools/pipeline` 与 `@deepseek-ai/dsh-tool-registry-native`，并结合 `ToolPackRegistry.resolveConcurrency` 与活动状态门控执行每批调用。
- 宿主插件或实验模块可通过 `ctx.toolRuntime.registerStrategy(strategy)` 注册自定义策略，并获得可逆清理函数。
- `ToolTelemetryCollector` 记录每工具与每批次调用计数、成功/失败数、时延与错误码；`MapFeedbackProvider` 可在工具成功后追加紧凑的地图状态回执上下文。

## 外部 MCP 桥接

`map/tool-runtime/src/mcp-bridge.ts` 提供两项能力（配置 `enableExternalMcpBridge: true` 控制，关闭时调用 `registerMcpPack` 显式报错）：

1. `jsonSchemaToStandardSchema(jsonSchema, validateFn?)`：将 JSON Schema 对象转换为兼容 `@modelcontextprotocol/server@2.0.0` 的 `@standard-schema/spec` V1 验证器。
2. `createExternalMcpToolPack(connectionId, service, options?)` / `ToolRuntimeService.registerMcpPack(...)`：把已连接的外部 MCP 工具目录桥接为延迟 `ToolPack`（默认 `exposure: 'deferred'`），依据 `annotations.readOnlyHint` 推导并发策略（`true` → `'safe'` / `'read'`，否则 `'exclusive'` / `'publish'`），并在需要时支持工具列表与调用转发。
