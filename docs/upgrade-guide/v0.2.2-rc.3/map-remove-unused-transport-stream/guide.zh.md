---
kind: upgrade-guide
description: "Map Harness 从 map-web profile 与运行时依赖闭包中移除未消费的 stream-providers 和 mcp-transport 插件行与工作区包。"
---

# 移除未消费的 stream-providers 与 mcp-transport 包

[English](guide.md) | 中文

## 变更

`@map-harness/stream-providers` 与 `@map-harness/mcp-transport` 此前虽包含在 `map-web` bundle patch、应用运行时依赖与启动器链接列表中，但在 `map/tools`、`map/spatial-realtime` 与 `map/arcgis-mcp` 中均无实际运行时消费方。现已彻底移除这两个工作区包、对应的 host patch 行（`stream-providers` 与 `mcp-transport`）及其文档，以削减无效构建、测试与启动面。`map/spatial-realtime` 仍保留 `advanceLive` 作为调用方供给实时批次的接缝，内部空间工具继续通过 `@map-harness/arcgis-mcp` 提供服务。

## 迁移

1. 在 `<map-home>/profiles/map-web/cordis.patch.yml` 或自定义 `--patch` 叠加层中删除引用 `id: stream-providers`（`@map-harness/stream-providers`）与 `id: mcp-transport`（`@map-harness/mcp-transport`）的插件配置行。
2. 如运维手册或启动脚本中配置了仅供这两个包使用的环境变量（`MCP_TRANSPORT_LIVE_URL`、`MCP_TRANSPORT_LIVE_TOKEN`、`STREAM_PROVIDERS_LIVE_MODEL`），请一并清理。
3. 如需接入调用方供给的实时流事件批次，请直接调用 `@map-harness/spatial-realtime` 的 `StreamRuntime.advanceLive`。
