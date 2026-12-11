---
description: "提供可扩展的 ToolPack 发现、基于会话回放的按需激活、依赖图空间流水线、可插拔执行策略与 MCP 桥接能力。"
kind: package-reference
---

# @map-harness/tool-runtime

[English](README.md) | 中文

## 概述

当 Agent 组合需要在大量领域工具包之间按需发现与激活工具、避免初始提示词 Schema 膨胀时选择本包。`ToolRuntimeService`（`ctx.toolRuntime`）常驻固定三个核心元工具（`tool_search`、`tool_activate`、`spatial_pipeline`），使用三层混合检索（精确匹配 + BM25 词法 + 中英 GIS 同义词表）索引 `ToolPack`，通过 `toolActivation` 会话投影单调折叠激活状态，按拓扑并行波与顺序 `MapShadowAdapter` 修订编排 DAG 批处理，并将外部 MCP 连接桥接为延迟工具包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在提供 `tools`、`systemPrompt` 和 `sessionProjections` 服务的组合中挂载 `ToolRuntimeService`。

### 何时选择

当需要渐进式工具暴露（`exposureMode: 'progressive'`）、中英双语空间工具检索、多步 `spatial_pipeline` DAG 编排或外部 MCP 工具包桥接时，选择 `@map-harness/tool-runtime`。

### 最小配置

```yaml
- id: tool-runtime
  name: '@map-harness/tool-runtime'
  config:
    exposureMode: progressive
    maxParallel: 10
    maxPipelineSteps: 16
    enableExternalMcpBridge: true
    strategy: enhanced-native
```

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 展开查看</summary>

- `src/pack.ts`（`./pack`）：定义 `ToolExposureTier`、`ToolConcurrencyPolicy`、`PipelineCapability`、`SpatialToolSpec`、`ToolPack`、`defineToolPack()` 与支持冲突检测和可逆注销的 `ToolPackRegistry`。
- `src/search-index.ts`：实现 `HybridToolIndex`，结合精确工具名/包名置顶、Okapi BM25 词法评分与内置中英 GIS 同义词表。
- `src/activation-projection.ts`：定义 `toolActivationProjectionDefinition`（`key: 'toolActivation'`、`stateVersion: 1`），仅折叠携带 `tool-activation` v1 元数据的非错误 `tool/result` 事件，并提供 `isToolActive()`。
- `src/pipeline-protocol.ts` 与 `src/pipeline-engine.ts`（`./pipeline`）：定义 `spatial-pipeline-batch` v1 元数据、递归 `{ "$ref": "steps.<stepId>.output.<path>" }` 引用解析、Kahn 拓扑波调度、`MapShadowAdapter` 顺序变更钩子及 `'atomic' | 'best-effort'` 原子性策略。
- `src/meta-tools.ts`：构建带宿主卡片呈现器的 `tool_search`、`tool_activate` 与 `spatial_pipeline`。
- `src/executor.ts` 与 `src/middleware.ts`：提供 `ExecutionStrategy`、`EnhancedNativeStrategy`、`OrchestratedToolExecutor`、`TOOL_NOT_ACTIVATED` 自愈拦截器、紧凑地图状态反馈钩子及 `ToolTelemetryCollector`。
- `src/mcp-bridge.ts`（`./mcp-adapter`）：提供面向 `@modelcontextprotocol/server@2.0.0` 的 `jsonSchemaToStandardSchema()`，以及遵循 `annotations.readOnlyHint` 的 `createExternalMcpToolPack()`。
- `src/plugin.ts` 与 `src/index.ts`：暴露 `ToolRuntimeService`，注册静态目录索引（`order: 4400`）与动态已激活工具包指导（`order: 4500`）。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Map tools 包](../tools/README.zh.md) — 直连与 ArcGIS MCP 空间工具定义。
- [Map container 包](../map-container/README.zh.md) — 会话投影地图状态与修订契约。

-----

<a id="model-experience"></a>
## 模型体验

### 渐进式工具激活与流水线编排

#### 请求上下文与条件

在 `'progressive'` 模式下，未激活前仅暴露 `tool_search`、`tool_activate`、`spatial_pipeline` 及显式声明为 `'core'` 的工具。

#### 模型看到的内容

静态目录索引（`order: 4400`）概览可用工具包，动态已激活工具包指导（`order: 4500`）在工具激活后追加于静态前缀之后。调用未激活工具时返回 `TOOL_NOT_ACTIVATED` 与精确 `tool_activate` 指引。

#### Token 效果

初始轮次的提示词工具声明保持精简，仅对会话实际激活的工具包增量展开。

#### KV Cache 效果

静态目录索引位于动态段落（`order: 4500`）之前，在工具激活发生前保持前缀缓存命中稳定。

## 已知限制与延期工作

- 当 `spatial_pipeline` 在无日志记录的独立调用中运行时，会话日志中不存在对应 `tool/call` 事件，因此 `spatial-pipeline-batch` 元数据将省略 `outerCallSeq`。
