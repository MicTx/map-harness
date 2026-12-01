---
kind: upgrade-guide
description: "Map Harness switches the default spatial tool surface from all 75 top-level schemas to a compact 21-core surface with on-demand spatial_tool_search and spatial_tool_call proxies, while preserving toolSurface: 'full' for compatibility."
---

# Map spatial tools default to compact discovery surface

English | [中文](guide.zh.md)

## Change

`@map-harness/map-tools` previously exposed all 75 spatial tools simultaneously at the top level of every model request, inflating per-turn tool schema size and token cost. `map/tools` and `map-web` now default `toolSurface` to `'compact'`: each turn exposes the 21 high-frequency core spatial tools (`CORE_SPATIAL_TOOL_NAMES`) plus `spatial_tool_search` and `spatial_tool_call` (`23` top-level tools total, keeping the top-level spatial schema budget under 35,000 bytes). Agents discover the remaining spatial tools by keyword or family through `spatial_tool_search` and execute them through `spatial_tool_call`, whose calls are unwrapped before `teammateMapWriteGuard` and across all four spatial session projections (`mapContainer`, `spatialCatalog`, `spatialAccessibility`, `decisionFrame`). All 75 spatial tools remain registered in the in-process `@map-harness/arcgis-mcp` server from a single schema source of truth in `map/tools/src/schema-registry.ts`, and `map_run_code` remains available when enabled.

## Migration

1. No action is needed for interactive `map-analyst` workflows unless scripted callers or eval harnesses hardcode all 75 tools as top-level tools without calling `spatial_tool_search` / `spatial_tool_call`.
2. To restore all 75 top-level spatial tools for a deployment, agent preset, or recorded session fixture, set `toolSurface: full` in the `@map-harness/map-tools` plugin configuration (`cordis.yml` / `cordis.patch.yml` / `agent.cordis.yml`).
3. Custom scripts or replay fixtures running on the default `compact` surface should wrap non-core spatial tool calls with `spatial_tool_call` (`{ name, arguments }`), or pin `toolSurface: full` if asserting flat 75-tool requests.
