---
kind: upgrade-guide
description: "Map Harness 默认将空间工具表面从全部 75 个顶级 schema 切换为 21 个核心工具加按需发现代理 spatial_tool_search / spatial_tool_call，同时保留 toolSurface: 'full' 兼容开关。"
---

# Map 空间工具默认启用紧凑按需发现面

[English](guide.md) | 中文

## 变更

`@map-harness/map-tools` 此前在每次模型请求的顶级列表中同时暴露全部 75 个空间工具，导致每轮请求 schema 体积与 token 开销偏高。`map/tools` 与 `map-web` 现默认将 `toolSurface` 设为 `'compact'`：每轮顶级工具仅暴露 21 个高频核心空间工具（`CORE_SPATIAL_TOOL_NAMES`）以及 `spatial_tool_search` 与 `spatial_tool_call`（共 23 个顶级工具，使顶级空间 schema 体积控制在 35,000 字节以内）。模型可通过 `spatial_tool_search` 按关键词或家族检索其余空间工具，并经 `spatial_tool_call` 传参执行；代理调用会在 `teammateMapWriteGuard` 与全部四个空间会话投影（`mapContainer`、`spatialCatalog`、`spatialAccessibility`、`decisionFrame`）中自动解包。进程内 `@map-harness/arcgis-mcp` 服务仍从 `@map-harness/map-tools` 单一 schema 真源（`schema-registry.ts`）注册并冻结全部 75 个工具，按需 `map_run_code` 亦保持不变。

## 迁移

1. 交互式 `map-analyst` 对话通常无需修改；若脚本化调用方或评测框架假定 75 个空间工具均直接位于顶级工具列表中且不会改走 `spatial_tool_call`，则需做兼容调整。
2. 如需为特定部署、agent preset 或录制会话夹具恢复全部 75 个顶级空间工具，请在 `@map-harness/map-tools` 插件配置（`cordis.yml` / `cordis.patch.yml` / `agent.cordis.yml`）中显式设置 `toolSurface: full`。
3. 运行在默认 `compact` 工具面上的自定义脚本或回放夹具应通过 `spatial_tool_call`（`{ name, arguments }`）调用非核心空间工具，或在断言全量 75 工具顶级请求时固定 `toolSurface: full`。
