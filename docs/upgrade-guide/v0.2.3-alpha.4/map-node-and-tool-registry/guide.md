---
kind: upgrade-guide
description: "Map Harness requires a supported Node.js version and uses new root tool registry IDs in profile overlays."
---

# Update Node.js and Map profile overlays

English | [中文](guide.zh.md)

## Change

Map Harness source builds and runtime archive setup require Node.js 24.22.3 or later in the 24.x series, or Node.js 26.13.1 or later. Profile overlays that target the upstream tool executor IDs use renamed registry IDs.

## Migration

1. Install a supported Node.js version and check it with `node --version`. Source builds also need the Node-API headers.
2. If an overlay targets `tool-executor-native` or `tool-executor-ptc`, change the row ID to `tool-registry-native` or `tool-registry-ptc`, respectively. Run `node map/bin/map-harness.mjs --dump-config` to confirm that the intended configuration reaches the matching row.
