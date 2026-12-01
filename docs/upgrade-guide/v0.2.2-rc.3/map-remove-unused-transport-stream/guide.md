---
kind: upgrade-guide
description: "Map Harness removes the unconsumed stream-providers and mcp-transport plugin rows and workspace packages from the map-web profile and runtime closure."
---

# Unused stream-providers and mcp-transport packages removed

English | [中文](guide.zh.md)

## Change

`@map-harness/stream-providers` and `@map-harness/mcp-transport` previously shipped in the `map-web` bundle patch, application runtime dependencies, and wrapper link list without any runtime consumers in `map/tools`, `map/spatial-realtime`, or `map/arcgis-mcp`. Both workspace packages, their host patch rows (`stream-providers` and `mcp-transport`), and their documentation pages have been removed to cut dead build, test, and startup surface. `map/spatial-realtime` retains `advanceLive` as a caller-supplied live-batch ingestion API, and internal spatial tools continue serving through `@map-harness/arcgis-mcp`.

## Migration

1. Remove any deployment overrides or patch snippets in `<map-home>/profiles/map-web/cordis.patch.yml` or `--patch` overlays that reference plugin rows `id: stream-providers` (`@map-harness/stream-providers`) or `id: mcp-transport` (`@map-harness/mcp-transport`).
2. Remove any `stream-providers` / `mcp-transport` credential environment expectations (`MCP_TRANSPORT_LIVE_URL`, `MCP_TRANSPORT_LIVE_TOKEN`, `STREAM_PROVIDERS_LIVE_MODEL`) from operator runbooks if unused.
3. For custom caller-supplied live stream batches, feed validated event batches directly through `StreamRuntime.advanceLive` in `@map-harness/spatial-realtime`.
