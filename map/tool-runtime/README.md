---
description: "Provide scalable ToolPack discovery, session-replayed activation, dependency-graph spatial pipelines, pluggable execution strategies, and MCP bridging."
kind: package-reference
---

# @map-harness/tool-runtime

English | [中文](README.zh.md)

## Summary

Choose this package when an Agent composition needs scalable tool discovery across many domain packs without bloating initial prompt schemas. `ToolRuntimeService` (`ctx.toolRuntime`) pins three core meta-tools (`tool_search`, `tool_activate`, `spatial_pipeline`), indexes registered `ToolPack`s with 3-tier exact + BM25 + bilingual Chinese-English GIS synonym ranking (`HybridToolIndex`), folds monotonic activations through the `toolActivation` session projection, orchestrates DAG tool batches with parallel read waves and sequential `MapShadowAdapter` revisions, and bridges external MCP servers into deferred packs.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount `ToolRuntimeService` in a composition that also provides `tools`, `systemPrompt`, and `sessionProjections`.

### When to choose it

Choose `@map-harness/tool-runtime` when progressive tool disclosure (`exposureMode: 'progressive'`), bilingual spatial tool search, multi-step `spatial_pipeline` DAG execution, or external MCP pack bridging is needed.

### Minimal configuration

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
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

- `src/pack.ts` (`./pack`): defines `ToolExposureTier`, `ToolConcurrencyPolicy`, `PipelineCapability`, `SpatialToolSpec`, `ToolPack`, `defineToolPack()`, and `ToolPackRegistry` with conflict rejection and reversible disposers.
- `src/search-index.ts`: implements `HybridToolIndex` combining exact tool-name/pack-id overrides, Okapi BM25 over names/summaries/descriptions/keywords/parameter names, and a compact Chinese-English GIS synonym lexicon.
- `src/activation-projection.ts`: defines `toolActivationProjectionDefinition` (`key: 'toolActivation'`, `stateVersion: 1`) folding non-error `tool/result` events carrying `tool-activation` v1 metadata, plus `isToolActive()`.
- `src/pipeline-protocol.ts` & `src/pipeline-engine.ts` (`./pipeline`): define `spatial-pipeline-batch` v1 metadata, recursive `{ "$ref": "steps.<stepId>.output.<path>" }` resolution, Kahn's topological wave scheduling, `MapShadowAdapter` sequential mutation hooks, and `'atomic' | 'best-effort'` failure semantics.
- `src/meta-tools.ts`: builds `tool_search`, `tool_activate`, and `spatial_pipeline` with host card presenters.
- `src/executor.ts` & `src/middleware.ts`: provide `ExecutionStrategy`, `EnhancedNativeStrategy`, `OrchestratedToolExecutor`, `TOOL_NOT_ACTIVATED` self-healing interception, compact map feedback notices, and `ToolTelemetryCollector`.
- `src/mcp-bridge.ts` (`./mcp-adapter`): provides `jsonSchemaToStandardSchema()` for `@modelcontextprotocol/server@2.0.0` and `createExternalMcpToolPack()` respecting `annotations.readOnlyHint`.
- `src/plugin.ts` & `src/index.ts`: expose `ToolRuntimeService` with static catalog index (`order: 4400`) and dynamic active-pack guidance (`order: 4500`).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Map tools package](../tools/README.md) — direct and ArcGIS MCP spatial tool definitions.
- [Map container package](../map-container/README.md) — session-projected map state and revision contracts.

-----

<a id="model-experience"></a>
## Model Experience

### Progressive Tool Activation and Pipeline Execution

#### Request context and condition

In `'progressive'` mode, only `tool_search`, `tool_activate`, and `spatial_pipeline` (plus any explicit `'core'` pack tools) are exposed until a pack or tool is activated.

#### What the model sees

A static catalog index (`order: 4400`) summarizes available packs, while active-pack guidance (`order: 4500`) is appended after the static prefix as packs are activated. Unactivated calls receive `TOOL_NOT_ACTIVATED` with exact `tool_activate` instructions.

#### Token effect

Prompt schemas stay compact on initial turns and grow only for packs the session activates.

#### KV Cache effect

The static catalog index precedes the dynamic active-pack section (`order: 4500`), preserving prefix cache hits across activation boundaries until new tool schemas are appended.

## Known Limitations and Deferred Work

- When `spatial_pipeline` runs outside a logged agent step, `outerCallSeq` is omitted from `spatial-pipeline-batch` metadata because no `tool/call` event exists in the Session log.
