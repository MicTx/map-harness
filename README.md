# Map Harness

English | [中文](README.zh.md)

Map Harness is a self-hosted AI agent for geographic tasks that draws, inspects, and analyzes on a live map.

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

When a task is geographic — siting, coverage, overlap, distribution — the agent puts data on the map, inspects the rendered result when its model can see images, and runs versioned spatial analysis instead of reasoning from plain text. Each conversation owns its map: replaying the session log rebuilds the same map after a restart, a context compaction, or a fork. This page serves as the internal developer full-feature reference across both the `map/` spatial layer and the underlying DeepSeek Harness runtime.

> [!WARNING]
>
> Developer preview: versions can break compatibility. The agent can run model-generated commands and access files, processes, and the network; read [SAFETY.md](SAFETY.md) before running it.

## Table of Contents

- [Architecture overview](#architecture-overview)
- [Quick start](#run)
- [Dual-system capability matrix](#dual-system-capability-matrix)
- [End-to-end demonstrations](#end-to-end-demonstrations)
- [Map Harness capability catalog](#map-harness-capability-catalog)
- [DeepSeek Harness capability catalog](#deepseek-harness-capability-catalog)
- [Developer commands and quality checks](#developer-commands)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [License](#license)

<a id="architecture-overview"></a>

## Architecture overview

Map Harness attaches as a one-way Cordis layer (`map/`) over [DeepSeek Harness](README.upstream.md) using official bundle and profile patch composition (`base` -> `web-app` -> `map-web`) and the `map-analyst` agent preset (`map/presets/map-analyst/agent.cordis.yml`), without modifying core runtime files ([upstream integration boundary](map/UPSTREAM.md)). Every spatial operation writes durable metadata into the conversation session log so `mapContainer` `v23` and `decisionFrame` projections reconstruct identical map state across restarts, context compactions, and forks.

```mermaid
flowchart TB
  subgraph Surfaces["User Surfaces and APIs"]
    WebUI["Web UI (map-web :6425 / ArcGIS 5.1.24 2D+3D / Wayback 1.2.0)"]
    CLI["dsh CLI / Electron Desktop / ACP"]
    SDKs["TS and Python SDKs / Typert RPC / 9 api/* Controllers"]
  end

  subgraph MapLayer["Map Harness Layer (map/ — 23 MAP_PACKAGES)"]
    MapPreset["map-analyst Preset + DecisionFrame (spatial-context)"]
    MapMcp["arcgis-mcp and map-tools (75 Spatial Tools / 21+2 Compact + map_run_code)"]
    MapContainer["map-container v23 (map-change@v9, map-observation@v3/4, CAS Collab/Undo)"]
    MapEngines["Engines: DuckDB + SQLite, PostGIS/S3/COG, 6 LBS Vendors, Python GIS Worker"]
  end

  subgraph DshCore["DeepSeek Harness Runtime (packages/ — 53 Groups, 382 Packages)"]
    Cordis["Cordis 4.1.0 DI + Cosmokit + Schemastery (5+1 Profiles, 6+18+2 Bundles)"]
    Loop["Agent Loop + LLM Providers (DeepSeek / llm-pi-ai) + TypeScript PTC (run_code)"]
    Session["v4 JSONL+Zstd Sessions, Projections, Compaction, Spill, Replay"]
    Exec["OS Sandboxes (bwrap+Landlock / Seatbelt / WinACL) + 5 ssh/* + Subagents/Teams/Workflows"]
  end

  WebUI --> SDKs
  CLI --> Cordis
  SDKs --> Cordis
  WebUI <-->|"STATE_SNAPSHOT / STATE_DELTA + /api/map/*"| MapContainer
  MapPreset --> MapMcp
  MapMcp -->|"Internal MCP tools/list and tools/call"| MapContainer
  MapMcp --> MapEngines
  MapLayer -->|"Cordis Patch Layering and SessionProjection"| Cordis
  Cordis --> Loop
  Loop --> Session
  Loop --> Exec
```

<!-- Keep these anchors: docs/user/guide/index.md and docs/user/guide/providers.md link to #run; docs/user/develop/basic/{index,publish}.md link to #run-from-source. -->
<a id="run"></a>

<a id="run-from-source"></a>

## Quick start

Map Harness runs from a source checkout. It requires Node.js `^24.22.3 || >=26.13.1`, the pnpm version pinned in `package.json` (`packageManager`), and, on Linux and macOS, a C compiler for the `@deepseek-ai/node-addon-system` native addon.

```sh
pnpm install                       # install workspace dependencies
node map/bin/build-web.mjs         # build the agent runtime, map packages, and the Web frontend
node map/bin/map-harness.mjs web   # start the Web UI with the map-web profile
```

The Web UI starts at `http://127.0.0.1:6425` and opens in your default browser (`--no-open` skips browser launch; `--port <n>` overrides the port; `--patch <path>` applies a loader overlay). On first start, open **Settings → Models** and enter your own DeepSeek API key, or export `DEEPSEEK_API_KEY` before starting. `pnpm run start:web`, `pnpm run dev:web`, and `make web` run the same profile, while `pnpm dsh --profile headless "task"` runs headless CLI tasks.

A source checkout stores isolated data under `~/.map-harness-dev/<checkout-key>` (set `MAPHARNESS_HOME` to override). Provider keys for Tianditu, AMap, Baidu, Tencent, and Mapbox are optional and configured in **Settings → LBS Keys**; Esri basemaps require no key. DeepSeek is the default model provider; [add other providers](docs/user/guide/providers.md) on the Models page. Managed installation layouts and data import rules live in the [installation reference](map/docs/installation.md) (Chinese).

<a id="dual-system-capability-matrix"></a>

## Dual-system capability matrix

| System | Capability group | Primary entry points / packages | Verified scope and invariants |
|---|---|---|---|
| Map Harness | 2D / 3D map control and vision loop | `@map-harness/map-container`, `@arcgis/core` `5.1.24`, `map_locate`, `map_draw`, `map_set_view`, `map_set_mode`, `map_observe`, `map_use` | `MapView` (2D) + `SceneView` (3D), `mapContainer` `v23`, `map-change@v9`, `map-observation@3` / `v4`, interactive gesture priority |
| Map Harness | Layers, styling, and visualization workbench | `@map-harness/map-layers`, `@map-harness/spatial-viz`, `layer_set_state`, `layer_set_style`, `viz_recommend`, `viz_classify`, `viz_create_style`, `viz_density` | Versioned `SymbolStyle` (`ovr-*@v1`, `sty-*@v1`), `spatial-viz@1`, quantile/equal-interval/rate classification, synchronized legend/chart/table |
| Map Harness | Basemaps and historical imagery | `sources.ts`, `@esri/wayback-core` `1.2.0`, `map_set_basemap`, `map_set_imagery`, `map_list_basemaps`, `map_compare_views`, `map_mark_changes` | `9` built-in basemaps (`esri-wayback`, Esri, OSM, Tianditu, AMap) + `custom` tiles, dual-date overlay blending and visual comparison |
| Map Harness | Data catalog, storage, and connectors | `@map-harness/spatial-catalog`, `@map-harness/spatial-storage`, `@map-harness/spatial-connect`, `data_import`, `data_export`, `catalog_register` | Per-conversation SQLite + lazy DuckDB (`2.0.1-r.1`), GeoJSON/CSV/ZIP Shapefile/KML, PostGIS/S3/COG/Tianditu/Overpass, `spatial-governance@2` |
| Map Harness | Spatial geometry and terrain analysis | `@map-harness/map-tools`, `@map-harness/spatial-terrain`, `geo_buffer`, `geo_intersect`, `terrain_add_layer`, `geo_line_of_sight`, `terrain_viewshed`, `terrain_slope` | `10` Turf/proj4 WGS84 geometry tools + `4` `spatial-terrain@1` curvature/refraction terrain and line-of-sight tools |
| Map Harness | Accessibility and spatial statistics | `@map-harness/spatial-accessibility`, `@map-harness/spatial-statistics`, `run_submit`, `run_get`, `stats_zonal`, `stats_hotspot`, `stats_autocorrelation`, `pattern_change` | `6` LBS vendors (`round-robin`/`priority`/`random`, max 8 keys/vendor), async run jobs, Moran's I, Getis-Ord Gi*, change/cluster/flow |
| Map Harness | Spatial decision and siting models | `@map-harness/spatial-decision`, `@map-harness/spatial-context`, `location_allocate`, `scenario_compare`, `attribution_*`, `forecast_*`, `decision_update` | `p3-spatial-decision@2` with `causal`/`association`/`unknown` labels, time-forward holdouts, greedy/global siting, `DecisionFrame` injection |
| Map Harness | Annotations, collab, realtime, scale, ops | `@map-harness/spatial-collab`, `spatial-realtime`, `spatial-scale`, `spatial-perf`, `spatial-observability`, `spatial-python`, `map_markup`, `map_edit_annotation`, `map_apply_patch`, `map_undo`, `stream_*`, `scale_*` | `expected_revision` CAS + compensating undo, `spatial-realtime@1` tumbling windows, `spatial-scale@1` Zstd GeoParquet chunks, `spatial-perf@2` admission budgets, opt-in Python worker |
| DeepSeek Harness | Kernel, profiles, bundles, and presets | `vendor/*` (`Cordis` `4.1.0`, `Cosmokit` `1.9.0`, `Schemastery` `3.19.0`), `packages/{bundle,preset,util}`, `5+1 profiles`, `6+18+2 bundles`, `4` Web presets | `382` DSH workspace packages across `53` groups, `9` vendored packages (`21` active mods `V1`–`V28`), `map-web` + `map-analyst` attachment |
| DeepSeek Harness | Model providers, accounting, and retry | `packages/llm/*` (`deepseek-official`, `deepseek-account`, `llm-pi-ai`, `token-meter`, `llm-retry`) | `DeepSeek-V4.1-Flash` / `DeepSeek-V4-Pro` (1M ctx), `reasoningEffort`, Files API (128 MiB / 600 images), `4` custom `llm-pi-ai` protocols |
| DeepSeek Harness | v4 sessions, projections, compaction, replay | `packages/{session,session-query,compaction,spill,attachment,test-support}` | `v4` Zstd+JSONL (`v0`–`v4` migrations), `SessionProjectionRegistry`, `ToolResultPruner`, `LocalSpillStore`, SQLite FTS, `/export`, keyless replay |
| DeepSeek Harness | User surfaces, APIs, and SDKs | `apps/{web,cli,desktop}`, `packages/{host,client,api,typert,sdk,acp}`, `python/*` | Web UI (`74` `client/` packages), `dsh` CLI, Electron Desktop, ACP, TS & Python SDKs, Typert RPC + `9` `api/*` controllers |
| DeepSeek Harness | OS sandboxes, SSH, PTC, tools, commands | `packages/{sandbox,ssh,ptc-runtime,shell,fs,guard}`, `native/system` (`landlock-run`, `flock`) | Linux `bwrap`+Landlock / macOS `sandbox-exec` / Windows ACL, `5` `ssh/*` packages, `run_code` PTC, `bash`/`pwsh`, `52` core tools, `7` slash commands |
| DeepSeek Harness | Subagents, teams, workflows, MCP, skills | `packages/{subagent,team,workflow,goal,plan,todo,schedule,jobs,mcp,skill,extensions}` | `6+1` subagent providers, `TeamService` (`team_task_*`), `WorkflowEngine`, `GoalService`, `plan-mode`, `mcp-client`, `skill` loader |
| DeepSeek Harness | Experimental capabilities | `packages/experimental/*` (`65` experimental packages across `11` categories) | Browser Use (4), CUA (7), Voice (5), Translation (3), Action Cards (7), Forge/Worktree/Webhook (9), Hooks/Mods (5), Terminals (3), Timeline/Ralph/OAR (5), Search/Inspector/Stats (9), LiveShare/AutoReview/WebWorker (8) |

<a id="end-to-end-demonstrations"></a>

## End-to-end demonstrations

All six scenarios below were executed against the built worktree runtime using isolated workspaces and synthetic urban datasets. Scenarios 1 through 5 were captured from live `map-web` browser sessions via Playwright (`1440x900`, `reducedMotion: reduce`, `< 5 MiB` GIF recordings), and Scenario 6 was captured from a live `dsh --profile headless --json` run.

### Scenario 1: Location search, AOI footprint refinement, interactive map-use loop, and 3D Scene mode

![Scenario 1: Location search, AOI refinement, 2D map_use, and 3D SceneView](docs/assets/demos/scenario-1-locate-aoi-3d.gif)

This two-turn `map-web` workflow (`session-79789685-e686-4556-ba02-515ed5bbf611`, `map-analyst` preset) geocodes Beijing Guomao (`"国贸"`), draws and refines a study AOI into real OSM building footprints, runs a vision-guided 2D `map_observe` + `map_use` zoom loop, applies 3D-compatible Esri imagery and labels, and switches into an oblique 3D `SceneView`.

1. **Turn 1 prompt (locate, draw, refine, and 2D vision zoom)**: Locate `"国贸"` within `bbox: [116.40, 39.88, 116.52, 39.95]` via `map_locate`, draw `cbd-aoi-rect` (`[116.458, 39.907]` to `[116.463, 39.911]`) via `map_draw`, style with `layer_set_style` (`fill-outline-only`), discover and call `map_refine_aoi` (`limit: 40`, `confidence: "likely"`), restyle `fill-solid-teal`, fit view (`map_fit_view`), observe (`map_observe`), zoom via `map_use` (`delta_zoom: 1`), re-observe, and finish with `map_use` (`action: "finish"`).
2. **Turn 2 prompt (basemap switch and 3D transition)**: Switch basemap layers via `map_set_basemap` (`source_id: "esri-world-imagery"`, `label_source_id: "esri-world-boundaries-places"`), switch to `mode: "scene"` via `map_set_mode`, attempt a 3D `map_observe`, and verify final state via `map_get_state`.
3. **Executed tool chain**: `map_locate` -> `spatial_tool_search` -> `map_draw` -> `layer_set_style` -> `spatial_tool_call` (`map_refine_aoi`) -> `layer_set_style` -> `map_fit_view` -> `map_observe` -> `map_use` (`zoom`) -> `map_observe` -> `map_use` (`finish`) -> `map_set_basemap` -> `map_set_mode` (`scene`) -> `map_observe` (`CAPTURE_TIMEOUT`) -> `map_get_state` -> 2D diagnostic `map_set_mode` (`map`) + `map_observe` -> restored `map_set_mode` (`scene`) + `map_get_state`.
4. **Verified receipts and observed caveat**: `map_locate` returned `5` Tianditu candidates (`EPSG:4490`); `map_refine_aoi` materialized `9` OSM Overpass footprints in `cbd-aoi-rect-refined` (`sym-be19e790716b@v1`, `opacity: 0.85`); observations `obs-c650eddd-c0be-4f1e-a032-b6186827a796` (`rev 5`), `obs-bd7de80b-02eb-42de-8ab1-322dac5221a4` (`rev 6`, zoom `18.0`), and 2D diagnostic `obs-e62ca33d-8fbb-49d3-907d-1470f42d39df` (`rev 10`) settled cleanly, ending in 3D `SceneView` (`mode: "scene"`, `revision: 11`, `Usage 353K tok`). Headless WebGL 3D `map_observe` timed out with `CAPTURE_TIMEOUT` and was surfaced honestly in Chat alongside the 2D diagnostic capture while the browser `SceneView` rendered the tilted 3D scene directly.

### Scenario 2: Esri Wayback multi-date imagery blending, release switching, and visual comparison

![Scenario 2: Esri Wayback multi-date blending and visual comparison](docs/assets/demos/scenario-2-wayback-compare.gif)

This two-turn historical imagery workflow (`session-fcb97aa0-53ca-44a0-9bc3-385f3ae1dfb7`) centers on `[116.462, 39.910]` (`wkid: 3857`, zoom `16`), blends an earlier Esri Wayback archive release beneath recent imagery, switches cleanly between historical releases, compares observations, and marks unconfirmed candidate change polygons.

1. **Turn 1 prompt (Wayback discovery and dual-date blend)**: Set 2D view via `map_set_view` (`wkid: 3857`), discover `map_list_basemaps` for `esri-wayback`, blend release `1052` (`2017-04-19`) beneath recent imagery via `map_set_imagery` (`early_release_id: 1052`, `early_visible: true`, `recent_visible: true`, then `recent_opacity: 0.5`), capture with `map_observe`, and persist via `map_save`.
2. **Turn 2 prompt (release switching and visual diff)**: Disable the early blend (`early_visible: false`), switch basemap release `1052` then `44710` (`2022-06-08`) via `map_set_basemap` (`label_source_id: null`) capturing `map_observe` for each, compare both observations via `map_compare_views`, invoke `map_mark_changes`, and finalize via `map_save`.
3. **Executed tool chain**: `map_set_view` -> `spatial_tool_search` -> `spatial_tool_call` (`map_list_basemaps`) -> `map_set_imagery` -> `map_observe` (`obs-23799e02...`) -> `map_set_imagery` (`recent_opacity: 0.5`) -> `map_observe` (`obs-a0444351...`) -> `map_save` (`rev 3`) -> `map_set_imagery` (`early_visible: false`) -> `map_set_basemap` (`esri-wayback@1052`) -> `map_observe` (`obs-dd487953...`) -> `map_set_basemap` (`esri-wayback@44710`) -> `map_observe` (`obs-e59c949e...`) -> `map_compare_views` -> `map_mark_changes` (`UNKNOWN_COMPARISON`) -> `map_draw` + `layer_set_style` -> `map_observe` -> `map_save` (`rev 10`).
4. **Verified receipts and observed caveat**: `map_compare_views` returned `vcompare-50a10adf96a9a8178d4d7614` at `revision: 10` (`failedLayers: []`, `pageErrors: []`, `consoleErrors: []`). Because `map_mark_changes` rejected `vcompare-...` with `UNKNOWN_COMPARISON` when schema validation rejected 10-character `publishedAt` date strings, the agent drew `visual-change-unconfirmed-A` (`sym-5d47e557080c@v1`) and `visual-change-unconfirmed-B` (`sym-bca637a963cc@v1`) explicitly marked as unconfirmed candidate zones.

### Scenario 3: Spatial catalog registration, buffer/intersect geometry analysis, quantile choropleth, and GeoJSON export

![Scenario 3: Spatial catalog registration, buffer/intersect analysis, quantile choropleth, and GeoJSON export](docs/assets/demos/scenario-3-data-viz-export.gif)

This end-to-end vector analysis workflow (`session-fc18818f-8f50-422d-ae53-fd13ed0fe77a`) ingests CSV stations and GeoJSON parcels into the per-conversation spatial catalog, runs Turf/proj4 geometry analysis (`geo_buffer` and `geo_intersect`), classifies parcel floor-area ratios (`viz_recommend` + `viz_classify`), and exports GeoJSON (`data_export`).

1. **Turn 1 prompt (catalog ingestion and map framing)**: Discover and call `data_import` on `data/poi_stations.csv` (`lon_column: "lon"`, `lat_column: "lat"`, `id_column: "id"`, `name: "cbd-stations"`), register `data/land_parcels.geojson` via `catalog_register` (`name: "cbd-parcels"`), add `parcels` and `stations` layers via `map_add_layer`, and center via `map_fit_view`.
2. **Turn 2 prompt (buffer, intersection, choropleth, and export)**: Discover and call `geo_buffer` (`distance_m: 350`) on the first station ref, load `station-buffer-350m` via `map_add_layer`, compute `geo_intersect` against the first parcel ref, run `viz_recommend` (`scenario: "magnitude"`, `field: "floor_area_ratio"`, `unit: "FAR"`) and `viz_classify` (`classification: "quantile"`, `class_count: 4`), fit view, export via `data_export` (`geojson`), and save via `map_save`.
3. **Executed tool chain**: `spatial_tool_search` -> `spatial_tool_call` (`data_import`) -> `catalog_register` -> `map_add_layer` (`parcels`, `stations`) -> `map_fit_view` -> `map_get_state` -> `map_save` (`rev 3`) -> `spatial_tool_search` -> `spatial_tool_call` (`geo_buffer`, `viz_recommend`) -> `map_add_layer` (`station-buffer-350m`) -> `spatial_tool_call` (`geo_intersect`, `viz_classify`) -> `map_fit_view` -> `data_export` -> `map_get_state` -> `map_save` (`rev 6`).
4. **Verified receipts**: Catalog stored `res-fe8a4bce38f2dd3ec379bd5d@v1` (`8` points) and `res-4ede93bd84089bbf80fd62e0@v1` (`6` polygons); `geo_buffer` produced `art-a38bed6d-64d5-4f61-9be9-2581e5453379@v1` (`384,227.19 m²`); `geo_intersect` confirmed `intersects: true` with `312,315.301695 m²` overlap (`f-5aed05fa9807382f`); `viz_classify` applied `sty-6e8c02b30692@v1` (`spatial-viz@1`, breaks `[2.1, 3.65, 4.5]`, class counts `[1, 2, 1, 2]`); `data_export` emitted `art-777e6791-b81c-4a2d-a81e-c6fc297603e4@v1` (`6` features, `1,543` bytes) with an interactive `Download` card in Chat at `revision: 6`.

### Scenario 4: Zonal statistics, Gi* hotspot detection, walk accessibility job, location-allocation, and scenario comparison

![Scenario 4: Zonal statistics, Gi* hotspot detection, accessibility run, location-allocation, and scenario comparison](docs/assets/demos/scenario-4-stats-access-siting.gif)

This analytical and siting workflow (`session-de4627af-7bd4-4b26-96dc-a63ce532b485`) registers urban demand points and service facilities, computes zonal statistics and Getis-Ord Gi* hotspots, executes an asynchronous 15-minute `walk` accessibility job, optimizes facility siting (`location_allocate`), compares candidate schemes (`scenario_compare`), and saves the session.

1. **Turn 1 prompt (statistics and hotspot detection)**: Register `data/urban_demand.geojson` and `data/service_facilities.geojson` via `catalog_register`, add `demand` and `facilities` layers (`map_add_layer`), style with `layer_set_style`, discover and run `stats_zonal` (`field: "demand_score"`, `zone_field: "zone"`, `denominator_field: "area_km2"`) and `stats_hotspot` (`band_meters: 1500` followed by `400` m sensitivity check), inspect via `map_observe`, and save (`map_save`).
2. **Turn 2 prompt (walk accessibility job and siting optimization)**: Submit and poll a 15-minute `walk` job via `run_submit` / `run_get` (`time_slices: ["morning-peak"]`, `fac-west` + `fac-east`), run `location_allocate` (`coverage_radius_meters: 1200`, `budget: 150`, `mode: "global"`, weights `{ coverage: 0.5, equity: 0.3, cost: 0.2 }`), run `scenario_compare` on `scheme-a` vs `scheme-b` (`budget: 160`), add the `allocation` layer, observe (`map_observe`), and save (`map_save`).
3. **Executed tool chain**: `catalog_register` -> `spatial_tool_search` -> `spatial_tool_call` (`stats_zonal`, `stats_hotspot`) -> `map_add_layer` -> `layer_set_style` -> `map_fit_view` -> `map_observe` -> `spatial_tool_call` (`stats_hotspot` 400 m) -> `map_save` (`rev 5`) -> `spatial_tool_search` -> `spatial_tool_call` (`run_submit`, `run_get`, `location_allocate`, `scenario_compare`) -> `map_add_layer` (`allocation`) -> `map_observe` -> `map_save` (`rev 7`).
4. **Verified receipts and observed caveat**: `stats_zonal` measured `cbd-core` mean `85.275` (`rate: 232.04`), `cbd-east` `55.25` (`122.10`), and `cbd-south` `24.225` (`43.07`); `stats_hotspot` at `400 m` flagged `u1`, `u2`, `u4` (`correctedP: 0.02`); `location_allocate` opened `site-north` + `site-south` covering `30,000 / 42,600` (`objective: 0.3817`); `scenario_compare` ranked `scheme-a` `#1` (`70.42%`, `objective: 0.3915`) over `scheme-b` (`62.44%`, `objective: 0.3049`) at `revision: 7`. `run_submit` (`run-1ed307b8-89d6-4800-b793-93cce476e961`) settled in terminal `partial` (`provider-read-partial: TEMPORARILY_UNAVAILABLE` for `fac-west`/`fac-east`), faithfully surfaced without substituting straight-line buffers.

### Scenario 5: Visual markup proposals, revision-checked annotations, atomic conditional patch, undo, and panel export

![Scenario 5: Visual markup proposals, revision-checked annotations, conditional patch, undo, and panel export](docs/assets/demos/scenario-5-annotations-collab.gif)

This collaborative editing workflow (`session-79e288f8-c090-4b6f-bb83-7aaa7ac06163`) proposes target markers via visual markup, promotes a proposal onto the protected `user-annotations` layer with optimistic `expected_revision` checking, applies and compensates an atomic conditional patch (`map_apply_patch` -> `map_undo`), and triggers GeoJSON export directly from the browser `Annotations` panel.

1. **Turn 1 prompt (visual markup and revision-checked annotation)**: Center at `[116.462, 39.910]` (`map_set_view`), register and load `data/collab_sites.geojson` (`catalog_register`, `map_add_layer`, `layer_set_style`), call `map_observe` and `map_markup` (`purpose: "target"`), read `revision` via `map_get_state`, and apply the first proposal via `map_edit_annotation` (`op: "visual-proposal-apply"`, `expected_revision: 4`).
2. **Turn 2 prompt (conditional patch and compensating undo)**: Read `map_get_state` (`rev 5`), apply an atomic `update-layer` patch (`operation_id: "demo-patch-1"`, `opacity: 0.6`, title `"Candidate Sites (Reviewed)"`) via `map_apply_patch`, confirm `rev 6`, revert it via `map_undo` (`demo-undo-1`), and verify `user-annotations` stays intact at `rev 7`.
3. **Turn 3 UI action (panel export)**: Trigger **Annotations → Annotation actions → Export annotations** in the map workbench panel, dispatching `data_export` (`layer: "user-annotations"`, `format: "geojson"`).
4. **Executed tool chain and verified receipts**: `map_set_view` -> `catalog_register` -> `map_add_layer` -> `layer_set_style` -> `map_observe` -> `map_markup` (`2` proposals: `vprop-39b443e4d89a12642d2435e2`, `vprop-af35ec351b7fac22699ddf14`) -> `map_get_state` (`rev 4`) -> `map_edit_annotation` (`ann-029efdcd32821f0c2804d954`, `rev 5`) -> `map_apply_patch` (`rev 6`) -> `map_undo` (`rev 7`) -> `data_export` (`art-62ec5cb1-7878-4444-823c-d57341233e69@v1`, `591` bytes, `User annotations / GeoJSON / Download` card in Chat).

### Scenario 6: DeepSeek Harness (`dsh`) headless PTC execution, subagent delegation, and v4 Zstd session persistence

This live `dsh` CLI workflow validates the core DeepSeek Harness runtime outside the Web UI: programmatic TypeScript tool execution (`run_code` via `NodePtcRuntime`), concurrent `Promise.all` subagent delegation (`subagent`), `todo_write` checklist tracking, and `v4` Zstd-compressed root and child session logs.

1. **Command executed**: Run `apps/cli/lib/bin.js` with `--profile headless`, `--patch apps/cli/config/examples/ptc.yml`, and `--json` inside the synthetic `city-analysis` workspace using isolated `DSH_HOME` and `DSH_AGENTS_HOME` directories.
2. **Executed PTC tool chain**: `run_code` step 1 initialized `2` tasks via `tools.todo_write` and discovered `5` dataset files via `tools.glob`; steps 2–4 concurrently invoked `tools.subagent` (`schema-summarizer`), `tools.bash`, and `tools.read` via `Promise.all` to count `23` GeoJSON features and `8` CSV rows (`31` total records); step 5 marked `2/2` todos completed.

```sh
node apps/cli/lib/bin.js \
  --profile headless \
  --patch apps/cli/config/examples/ptc.yml \
  --json \
  "Use todo_write to create a 2-step checklist, then use run_code to inspect all .geojson and .csv files under ./data/ and compute total feature/row counts concurrently with Promise.all, delegate a quick schema summary of data/urban_demand.geojson via subagent, mark todos completed, and output a concise JSON summary."
```

```json
{
  "status": "passed",
  "exitCode": 0,
  "ndjsonEventCount": 34,
  "datasets": {
    "filesScanned": 5,
    "totalGeoJsonFeatures": 23,
    "totalCsvRows": 8,
    "allRecords": 31
  },
  "rootSession": {
    "sessionId": "session-538e8a3b-bf5a-4b20-893c-91020fa662a5",
    "format": "session.v4.jsonl.zstd",
    "version": 4,
    "delegationDepth": 0,
    "compressedBytes": 35215,
    "eventRecords": 86
  },
  "childSubagentSession": {
    "sessionId": "e9e40050-24fd-4b60-a6b7-cc4cf435f532",
    "origin": "subagent",
    "version": 4,
    "delegationDepth": 1,
    "compressedBytes": 22136,
    "eventRecords": 39
  }
}
```

<a id="map-harness-capability-catalog"></a>

## Map Harness capability catalog

### Spatial tool catalog governance and surfaces

Map Harness registers **75 frozen spatial tools** (`SPATIAL_MCP_TOOL_NAMES` in `map/tools/src/spatial-catalog.ts`) partitioned across **14 roster arrays** (`map/tools/src/mcp-service.ts`), **26 spatial families** (`SpatialToolFamily`), and **18 non-null `metaKind` schemas** plus `null`, served by `@map-harness/arcgis-mcp` over in-process MCP (`tools/list` / `tools/call`) and optional read-only SEP-1865 MCP Apps (`/api/map/mcp-apps`).

- **Compact vs. full surface (`21+2` compact + `map_run_code`)**: By default (`toolSurface: "compact"` in `map/profiles/map-web/cordis.patch.yml`), the model receives `21` core spatial tools (`CORE_SPATIAL_TOOL_NAMES`: `map_get_state`, `map_set_view`, `map_fit_view`, `map_locate`, `map_add_layer`, `map_remove_layer`, `map_draw`, `map_set_basemap`, `map_set_imagery`, `map_set_mode`, `map_observe`, `map_use`, `map_markup`, `map_compare_views`, `map_mark_changes`, `map_save`, `layer_set_state`, `layer_set_style`, `catalog_register`, `catalog_resolve`, `data_export`) alongside `spatial_tool_search` and `spatial_tool_call`. Setting `toolSurface: "full"` exposes all `75` tools directly, while `map_run_code` enables batched TypeScript PTC execution when `ptcRuntime` is injected.
- **Lead-only and concurrency-safe partitions**: **30 lead-only spatial tools** (`LEAD_ONLY_MAP_TOOL_NAMES` — `25` `MAP_MUTATION_TOOL_NAMES`, `2` `MAP_PENDING_TOOL_NAMES`, `map_observe`, `map_save`, `decision_update`) are denied to subagent teammates (`TEAMMATE_MAP_WRITE_DENIAL`), including when unwrapped through `spatial_tool_call`. **15 concurrency-safe spatial tools** (`CONCURRENCY_SAFE_SPATIAL_TOOLS`: `map_get_state`, `map_list_basemaps`, `map_locate`, `geo_area`, `geo_intersect`, `geo_distance`, `geo_perimeter`, `geo_point_line_distance`, `geo_nearest`, `geo_contour`, `catalog_resolve`, `run_get`, `viz_recommend`, `terrain_slope`, `scale_read`) allow parallel execution.

### Complete 14-roster and 75-tool reference

| # | Roster (`map/tools/src/mcp-service.ts`) | Count | Registered tool names | `SpatialToolFamily` and `metaKind` values |
|---|---|---|---|---|
| 1 | `ARCGIS_MAP_TOOL_NAMES` | 18 | `map_add_layer`, `map_draw`, `map_remove_layer`, `map_set_view`, `map_fit_view`, `map_set_mode`, `map_set_basemap`, `map_set_imagery`, `map_list_basemaps`, `map_get_state`, `map_locate`, `map_observe`, `map_compare_views`, `map_use`, `map_markup`, `map_edit_annotation`, `map_mark_changes`, `map_refine_aoi` | `map-mutation`, `map-read`, `visual-change-read`, `visual-change-write`; `map-change@v9`, `map-observation@3` (`v4` delegated), `map-visual-comparison@2`, `map-use@1`, `map-visual-proposal@1`, `map-agent-annotation@1`, `map-visual-change@2`, `null` (`map_list_basemaps`) |
| 2 | `GEO_TOOL_NAMES` | 10 | `geo_buffer`, `geo_area`, `geo_intersect`, `geo_distance`, `geo_union`, `geo_difference`, `geo_perimeter`, `geo_point_line_distance`, `geo_nearest`, `geo_contour` | `geo-analysis`; `analysis-result@2` |
| 3 | `DATA_CHAIN_TOOL_NAMES` | 4 | `catalog_register`, `catalog_merge`, `catalog_resolve`, `map_save` | `catalog-write`, `catalog-read`, `map-save`; `catalog-result@1`, `map-save-receipt@1` |
| 4 | `DATA_TOOL_NAMES` | 2 | `data_import`, `data_export` | `catalog-data`; `catalog-result@1`, `data-export@1` |
| 5 | `DECISION_TOOL_NAMES` | 1 | `decision_update` | `decision-write`; `decision-change@1` |
| 6 | `RUN_TOOL_NAMES` | 3 | `run_submit`, `run_get`, `run_cancel` | `run-submit`, `run-read`, `run-cancel`; `accessibility-run@1` |
| 7 | `STAT_TOOL_NAMES` | 6 | `stats_zonal`, `stats_autocorrelation`, `stats_hotspot`, `pattern_change`, `pattern_cluster`, `pattern_flow` | `stat-analysis`; `spatial-stat@1` |
| 8 | `DECISION_MODEL_TOOL_NAMES` | 8 | `attribution_association`, `attribution_explain`, `attribution_effect`, `forecast_validate`, `forecast_fit`, `forecast_predict`, `scenario_compare`, `location_allocate` | `decision-model`; `spatial-decision@1` |
| 9 | `VIZ_TOOL_NAMES` | 7 | `viz_recommend`, `viz_create_style`, `viz_density`, `viz_export_kml`, `viz_classify`, `viz_compare`, `viz_aggregate` | `viz-read`, `viz-style`; `viz-style@1`, `map-change@v9`, `null` (`viz_recommend`) |
| 10 | `COLLAB_TOOL_NAMES` | 2 | `map_apply_patch`, `map_undo` | `collab-write`; `map-change@v9` |
| 11 | `LAYER_TOOL_NAMES` | 2 | `layer_set_state`, `layer_set_style` | `layer-write`; `map-change@v9` |
| 12 | `TERRAIN_TOOL_NAMES` | 4 | `terrain_add_layer`, `geo_line_of_sight`, `terrain_viewshed`, `terrain_slope` | `terrain-display`, `terrain-analysis`; `map-change@v9`, `spatial-terrain@1` |
| 13 | `STREAM_TOOL_NAMES` | 5 | `stream_open`, `stream_advance`, `stream_pause`, `stream_resume`, `stream_materialize` | `stream-workbench`, `stream-materialize`; `map-change@v9` |
| 14 | `SCALE_TOOL_NAMES` | 3 | `scale_ingest`, `scale_read`, `scale_scan` | `scale-ingest`, `scale-read`, `scale-scan`; `spatial-scale@1` |

### Protocols, rendering, connectors, and 23 MAP_PACKAGES

- **Projection, rendering, and HTTP surface**: `mapContainer` `v23` (`map/map-container/src/protocol/constants.ts`) collapses `map-change@v9` deltas (with `>= 16 KiB` externalized `dataRef` layers), renders 2D `MapView` and 3D `SceneView` via `@arcgis/core` `5.1.24`, hosts `LayerPanel` (`imagery` / `ai` / `annotation`), exposes `13` `/api/map/*` routes (`/api/map/health`, `change`, `artifact`, `tiles`, `sources/{catalog,render,resource}`, `wayback`, `wayback/admit`, `observation`, `use`, `viewport`, `mcp-apps`), and supports `9` `BASEMAP_PRESET_IDS` (`esri-world-imagery`, `esri-world-boundaries-places`, `osm-standard`, `tianditu-img-w`, `tianditu-vec-w`, `tianditu-cia-w`, `tianditu-cva-w`, `amap-imagery-labels`, `esri-wayback`) plus `CustomBasemapSourceConfig` and `@esri/wayback-core` `1.2.0`.
- **Storage, connectors, LBS keyring, and Python worker**: Each conversation receives an isolated SQLite library (`store.db`) and lazy offline DuckDB handle (`spatial.duckdb`, `@duckdb/node-api` `2.0.1-r.1`) plus MVT tile encoding (`spatial-storage`), bounded external connectors for PostGIS (PG v3 wire), S3 (SigV4), COG (HTTP-range TIFF/BigTIFF), Tianditu search, and OSM Overpass (`spatial-connect`), a `6` LBS vendor pool (`tianditu`, `tiandituSdk`, `amap`, `baidu`, `tencent`, `mapbox`, `round-robin`/`priority`/`random`, max `8` keys per vendor via `lbs-keyring` + `ui-settings-lbs`), and an opt-in Python 3 GIS subprocess worker (`spatial-python`, `enabled: false` by default).

| # | Package (`MAP_PACKAGES`) | Directory | Role in `map-web` / runtime |
|---|---|---|---|
| 1 | `@map-harness/map-web` | `map/profiles/map-web/` | Web profile bundle (`127.0.0.1:6425`, `map-analyst` default preset, `agent-team` enabled, `tool-executor-ptc` disabled) |
| 2 | `@map-harness/client-ui-brand` | `map/client-ui-brand/` | Sidebar brand replacement overriding `ui-brand-official` |
| 3 | `@map-harness/lbs-keyring` | `map/lbs-keyring/` | Ordered per-vendor LBS key pool and rotation service (`ctx.lbsKeyring`) |
| 4 | `@map-harness/ui-settings-lbs` | `map/ui-settings-lbs/` | Write-only **Settings → LBS Keys** UI page backed by `credentials` |
| 5 | `@map-harness/map-layers` | `map/layers/` | Versioned `SymbolStyle`, `FeatureOverride` (`ovr-*@v1`), `preset:<name>`, `legendOfSymbol`, `autoSymbolOf` |
| 6 | `@map-harness/map-container` | `map/map-container/` | Authoritative `mapContainer` `v23` projection, `map-change@v9` codec, ArcGIS 2D/3D workbench, HTTP `/api/map/*` routes |
| 7 | `@map-harness/arcgis-mcp` | `map/arcgis-mcp/` | In-process `McpServer` freezing the `75` tools and optional SEP-1865 MCP App (`/api/map/mcp-apps`) |
| 8 | `@map-harness/map-tools` | `map/tools/` | Implementations for all `75` spatial tools, `21+2` compact discovery, `map_run_code`, and `LEAD_ONLY` enforcement |
| 9 | `@map-harness/spatial-storage` | `map/spatial-storage/` | Per-session SQLite store, lazy DuckDB handle (`2.0.1-r.1`), schema migrations, backup/restore, MVT encoder |
| 10 | `@map-harness/spatial-realtime` | `map/spatial-realtime/` | `spatial-realtime@1` tumbling windows, watermark/dedup, deterministic pull runtime, digest-pinned exports |
| 11 | `@map-harness/spatial-scale` | `map/spatial-scale/` | `spatial-scale@1` Zstd GeoParquet chunked store, bbox pruning, worker backpressure, scan records |
| 12 | `@map-harness/spatial-catalog` | `map/spatial-catalog/` | `spatialCatalog` service, immutable resource versions, `RetrievalBundle`, `spatial-governance@2` ACLs |
| 13 | `@map-harness/spatial-context` | `map/spatial-context/` | `decisionFrame` projection, `DecisionFrame` pre-step snapshot injection, `decision-change` codec |
| 14 | `@map-harness/spatial-accessibility` | `map/spatial-accessibility/` | `AccessibilitySpec`, `6` LBS routing adapters, durable `run_submit`/`run_get`/`run_cancel` job service |
| 15 | `@map-harness/spatial-statistics` | `map/spatial-statistics/` | `StatisticSpec`/`PatternSpec`, zonal stats, Moran's I, Getis-Ord Gi*, change/cluster/flow patterns |
| 16 | `@map-harness/spatial-decision` | `map/spatial-decision/` | `p3-spatial-decision@2` attribution/effect (`causal`/`association`/`unknown`), forecasts, scenario compare, siting |
| 17 | `@map-harness/spatial-viz` | `map/spatial-viz/` | `spatial-viz@1` `StyleSpec`/`LegendSpec`, classification, timezone time-axis state machine, workbench panels |
| 18 | `@map-harness/spatial-collab` | `map/spatial-collab/` | `spatial-collab@1` serial `expected_revision` CAS engine, compensating undo checks, writer leases |
| 19 | `@map-harness/spatial-terrain` | `map/spatial-terrain/` | `spatial-terrain@1` gridded elevation, curvature/refraction line of sight, viewshed, slope |
| 20 | `@map-harness/spatial-perf` | `map/spatial-perf/` | `spatial-perf@2` admission budgets on `/api/map/change` and `scale_*`, 5-workload benchmark suite |
| 21 | `@map-harness/spatial-observability` | `map/spatial-observability/` | `spatial-observability@1` trace propagation, 6 health planes, credential/path sanitization, fault injection |
| 22 | `@map-harness/spatial-connect` | `map/spatial-connect/` | `spatial-connect@1` PostGIS/S3/COG connectors, bounded read-only DuckDB import, Tianditu/Overpass clients |
| 23 | `@map-harness/spatial-python` | `map/spatial-python/` | Opt-in isolated Python 3 GIS subprocess worker (`enabled: false` by default, `SIGKILL` timeout) |

<a id="deepseek-harness-capability-catalog"></a>

## DeepSeek Harness capability catalog

### Workspace topology, kernel, profiles, and bundles

DeepSeek Harness comprises **382 DSH workspace packages** across **53 package groups** (`packages/README.md`), **6 apps** (`@deepseek-ai/dsh`, `dsh-desktop`, `dsh-desktop-host`, `dsh-desktop-publisher`, `dsh-plugin-market-generator`, `dsh-web-frontend`), **2 Python distributions** (`deepseek-harness-sdk`, `deepseek-harness-runtime-bin`), **1 native addon** (`@deepseek-ai/node-addon-system` providing `landlock-run` and `flock`), and **9 vendored packages** (`@deepseek-ai/cosmokit` `1.9.0`, `@deepseek-ai/schemastery` `3.19.0`, `@deepseek-ai/cordis` `4.1.0`, plus `cordis-plugin-{loader,include,group,timer,hmr,logger-console}`) carrying **21** active local modifications (`V1`–`V28` with 7 retired in `vendor/README.md`).

- **Profiles (`5+1 profiles`)**: `5` upstream `PROFILE_TEMPLATES` (`acp`, `web`, `headless`, `sdk`, `sdk-minimal`) plus `1` Map profile (`map-web`), alongside the Electron-reserved `$DSH_HOME/profiles/desktop`.
- **Bundles (`6+18+2 bundles`) and `4` Web presets**: `6` core bundles (`base`, `web-app`, `headless`, `sdk-app`, `sdk-minimal`, `acp-app`), `18` optional bundles (`OPTIONAL_BUNDLES`), `2` on-demand bundles (`dsh-subagent-claude-code`, `dsh-subagent-codex`), and `2` retired bundles; Web supports `4` Web presets (`standard`, `ptc`, `minimal`, `cordis`) in addition to `map-analyst`.

### Complete 53-group DeepSeek Harness package map (`382` packages)

| Group | Packages | Role | Group | Packages | Role |
|---|---|---|---|---|---|
| `acp` | 1 | Automation-only Agent Client Protocol server | `plan` | 1 | Logged plan mode and reviewed exit |
| `api` | 9 | Remote BFF assembly and `9` Typert RPC controllers | `preset` | 3 | Per-session `cordis.yml` agent composition |
| `attachment` | 2 | Content-addressed binary attachment identity and store | `ptc-runtime` | 2 | Sandboxed `NodePtcRuntime` for TypeScript `run_code` |
| `boot` | 6 | Shared app boot glue, `plugin-manager`, `plugin-market` | `sandbox` | 4 | `bwrap`+Landlock, `sandbox-exec`, Windows ACL confinement |
| `browser-use` | 1 | Named browser-provider registry seam | `schedule` | 2 | Host-owned scheduled follow-up jobs |
| `bundle` | 6 | Installable `dsh --profile` patch bundles | `sdk` | 3 | Out-of-process JSON-RPC protocol, TS client, and server |
| `client` | 74 | Web-GUI browser shell, wire, slots, and `ui-*` plugins | `session` | 22 | `v4` session plane, projections, titles, reporting |
| `compaction` | 5 | `compaction-basic`, `ToolResultPruner`, image offload | `session-query` | 3 | Session corpus, lineage, SQLite FTS, `/export` |
| `computer-use` | 1 | Exclusive named desktop-provider registration | `settings` | 1 | File-backed user settings seam and provider |
| `context` | 7 | Workspace instructions, time, and model-visible context | `shell` | 10 | `bash` / `pwsh` persistent and ephemeral execution |
| `core` | 10 | Product API spine, `agent-loop`, tools, `run_code` PTC | `skill` | 5 | Skill registry, local loader, workspace dependency skills |
| `credentials` | 4 | Credential references, env-over-`.env`, interactive auth | `spill` | 3 | Output spill storage seam (`LocalSpillStore`) and policy |
| `deliverables` | 3 | Explicit file delivery (`present`) and workspace changes | `ssh` | 5 | POSIX remote SSH filesystem, subprocess, and sandbox |
| `document` | 2 | Office rendering, conversion, and recalculation tools | `storage` | 4 | Non-session storage hub and backends |
| `experimental` | 65 | Evaluated prototypes across `11` capability categories | `subagent` | 9 | Subagent provider registry (`6` core providers) and tools |
| `extensions` | 4 | Runtime inspection (`cordis_inspect_*`) and self-mount | `subprocess` | 3 | Subprocess Service Definition and local process-tree |
| `feedback` | 2 | Human feedback capture service and `/feedback` | `team` | 2 | `TeamService` shared task board and `team_task_*` tools |
| `fs` | 8 | Filesystem seam, local impl, file and search tools | `telemetry` | 1 | Shared Cordis OTel reporting channels |
| `goal` | 4 | Same-session `GoalService` persistence and `/goal` | `terminal` | 2 | Persistent PTY service and local shell backend |
| `guard` | 2 | `repeat-tool-reminder` (`[3, 5, 8]`) and `timeout-policy` | `test-support` | 8 | Testkits, keyless `llm-replay`, `session-snapshot`, `llm-mock-server` |
| `host` | 11 | Web GUI `WebServer` (`127.0.0.1:3080`), launcher, picker | `todo` | 1 | Model-facing `todo_write` checklist tool |
| `identity` | 1 | Shared anonymous installation identity | `typert` | 4 | Type graph generation, loader, and runtime registry |
| `interaction` | 5 | Approvals, `/permission` presets, `ask_user_question` | `util` | 24 | `Branded<B>`, path helpers, retention, `official-bundles` |
| `jobs` | 3 | Background job runtime (`jobs-local`) and `job_*` tools | `web` | 5 | Web search and fetch seam, providers, and tools |
| `llm` | 9 | DeepSeek & `llm-pi-ai` adapters, `TokenMeter`, `llm-retry` | `workflow` | 3 | `WorkflowEngine`, `workflow-ptc`, and `workflow` tool |
| `lsp` | 3 | Language Server Protocol stdio provider and `lsp` tool | `workspace` | 1 | Workspace entity and path management |
| `mcp` | 3 | External MCP client tools and MCP resource tools | — | — | Total: `53` groups, `382` workspace packages |

### Providers, PTC, sessions, surfaces, sandboxes, and orchestration

- **Model providers and accounting**: Supports `deepseek-official` (`llm-deepseek-api-key`), `deepseek-account` (`llm-deepseek-account`, `DeepSeek-V4.1-Flash` text+image and `DeepSeek-V4-Pro` at `1,048,576` context tokens, `reasoningEffort` `off`/`low`/`high`/`max`, Files API `128 MiB` / `600` images / `20 MiB` inline image fallback), `llm-pi-ai` (catalog providers plus `4` custom protocols: `openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`), `TokenMeter`, and `llm-retry`.
- **v4 sessions, projections, compaction, and replay**: Persists durable `v4` Zstd-compressed JSONL logs (`session.v4.jsonl.zstd`, static `v0`→`v1`→`v2`→`v3`→`v4` migrations), folds state via `SessionProjectionRegistry`, compacts long histories via `compaction-basic`, `ToolResultPruner` (`8192`/`4096`/`1024`), and `compaction-image-offload`, spills oversized tool outputs via `LocalSpillStore` (`maxInlineTokens: 12500`), stores binary attachments via `LocalAttachmentStore`, supports SQLite FTS (`session-query-sqlite`) and `/export`, and runs keyless regression tests via `llm-replay` and `session-snapshot` (plus `@deepseek-ai/dsh-llm-mock-server` for test-double endpoints).
- **Surfaces, APIs, sandboxes, and orchestration**: Ships Web (`WebServer` + `74` `packages/client/*` packages), `dsh` CLI, Electron Desktop, ACP (`@deepseek-ai/dsh-acp`), TS SDK (`@deepseek-ai/dsh-sdk-client` / `server`), Python SDK (`deepseek-harness-sdk`), and Typert RPC with `9` `packages/api/*` controllers; isolates execution via Linux `bwrap`+Landlock, macOS Seatbelt `sandbox-exec`, Windows `sandbox-windows-acl`, and `5` `packages/ssh/*` remote providers; orchestrates `6` core subagent providers (`spawn`, `fork`, `dsh-sdk`, `acp`, `codex`, `claude-code`) plus `subagent-oar`, `TeamService`, `WorkflowEngine` (`workflow-ptc`), `GoalService`, `plan-mode`, `schedule`, `jobs-local`, `repeat-tool-reminder`, and `timeout-policy`.

### Non-experimental model tools (`52` distinct) and `7` slash commands

| Functional category | Tool count | Registered tool names (`docs/tool-catalog.md`) |
|---|---|---|
| Filesystem and search | 8 | `read`, `read_image`, `write`, `edit`, `apply_patch`, `glob`, `grep`, `str_replace_editor` |
| Shell and background jobs | 5 | `bash`, `pwsh`, `job_output`, `job_list`, `job_kill` (`bash` & `pwsh` have persistent variants) |
| Core TypeScript PTC | 1 | `run_code` (`NodePtcRuntime`) |
| Subagents, team, and workflow | 11 | `subagent` (`subagent_fork` alias), `list_subagent_models`, `send_message`, `interrupt_agent`, `wait_agent`, `list_agents`, `team_task_create`, `team_task_list`, `team_task_get`, `team_task_update`, `workflow` (plus internal `structured_output`) |
| Planning, goals, todos, schedules, interaction, session | 11 | `todo_write`, `exit_plan_mode`, `get_goal`, `create_goal`, `update_goal`, `schedule_create`, `schedule_list`, `schedule_view`, `schedule_edit`, `ask_user_question` (standard + timed), `working_directory` |
| Web, LSP, Office, MCP resources, skills, deliverables, boot, extensions | 16 | `web_search`, `web_fetch`, `lsp`, `office_render`, `office_convert`, `office_recalculate`, `list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`, `skill`, `load_workspace_dependencies`, `present`, `plugin_manager`, `plugin_market`, `cordis_inspect_list`, `cordis_inspect_query` |

Host plugins register **7 slash commands** via `commands.register`: `6` core commands (`/plan`, `/goal`, `/compact`, `/permission`, `/feedback`, `/export`) and `1` experimental command (`/timeline`). The Web conversation composer also provides a client-side `file` attachment action.

### Experimental capabilities (`65` experimental packages across `11` categories)

| # | Category (`packages/experimental/README.md`) | Count | Packages and model-facing tools |
|---|---|---|---|
| 1 | Browser Use | 4 | `browser-use-chrome-devtools-mcp`, `browser-use-playwright-mcp`, `browser-use-runtime`, `browser-use-stagehand-native` (`stagehand_{act,extract,navigate,observe,screenshot,tabs}`) |
| 2 | Computer Use (CUA) | 7 | `computer-use-cua-driver-mcp`, `computer-use-cua-driver-native` (`cua_driver_native__*`), `cua` (`cua_run_code`), `cua-bundle`, `cua-macos`, `cua-mcp` (`cua_get_api_reference`, `cua_reset`), `cua-windows` |
| 3 | Voice / Speech-to-Text | 5 | `api-speech-to-text`, `client-ui-voice-input`, `speech-to-text`, `speech-to-text-sensevoice`, `voice-input-bundle` |
| 4 | Translation | 3 | `client-ui-cot-translation`, `cot-translation-bundle`, `translator` |
| 5 | Action Cards and Recommendations | 7 | `action-cards` (`propose_action`), `client-ui-action-cards`, `client-ui-creation-recommendations`, `client-ui-plugin-recommendations`, `creation-recommendations`, `personalized-recommendations`, `plugin-recommendations` |
| 6 | Forge, Worktree, and Webhooks | 9 | `client-ui-forge`, `forge`, `forge-bundle`, `forge-github`, `forge-session`, `tool-worktree` (`create_worktree`), `webhook`, `webhook-github`, `worktree` |
| 7 | Hooks and Claude Code Mods | 5 | `claude-code-mods`, `client-ui-claude-code-mods`, `hook-protocol`, `hooks-claude-code`, `hooks-codex` |
| 8 | Terminals | 3 | `terminal-bundle`, `terminal-panel` (`user_terminal_{list,read}`), `tool-terminal` (`terminal_{open,send,read,signal,close,list}`) |
| 9 | Timeline, Ralph, and OAR | 5 | `ralph-bundle`, `subagent-oar`, `timeline` (`/timeline`, `timeline_{tree,tasks,pull,read,reply}`), `tool-ralph` (`ralph`), `tool-subagent-oar` (`subagent_oar`) |
| 10 | Session Search, Inspector, Titles, Stats, and Import | 9 | `client-ui-stats`, `deepseek-chat-import`, `inspector`, `inspector-profile`, `session-inspector`, `session-search`, `session-title-all-prompts-llm`, `session-titles-bundle`, `tool-session-query` (`session_{search,event_search,trace,event_trace,event_read}`) |
| 11 | LiveShare, Auto-Review, Badges, Plugin Market, and WebWorker | 8 | `auto-review`, `badge-skill-bundle`, `liveshare`, `liveshare-protocol`, `plugin-market-bundle`, `skill-badge`, `webworker-packer`, `webworker-runtime` |

<a id="developer-commands"></a>

## Developer commands and quality checks

| Command | Purpose |
|---|---|
| `node map/bin/build-web.mjs` | Clean and build DSH artifacts, Web frontend, and `22` buildable map packages |
| `node map/bin/test.mjs` | Run all Map Harness package tests, topology checks, and privacy checks |
| `pnpm run test` / `pnpm run test:coverage` | Run DSH unit tests or CI 100% per-file coverage checks |
| `pnpm run test:snapshot` | Run keyless recorded-session replay snapshots (`llm-replay` + `session-snapshot`) |
| `pnpm run typecheck` / `pnpm run lint` / `pnpm run duplication` | Run workspace TypeScript checks, linting, and cross-file clone checks |
| `pnpm run build` / `pnpm run hygiene` | Build all artifacts, verify test/script consumers, and run publint/NodeNext checks |
| `pnpm run test:docs` / `pnpm run doc-sync` | Run quick doc gates or full doc sync (`doc-typecheck`, `verify-mermaid`, VitePress build) |

<a id="documentation"></a>

## Documentation

- [Installation reference](map/docs/installation.md) (Chinese): data directories, managed installs, upgrades, and data import.
- [Capability index](map/docs/capability-index.md) (Chinese): every model-visible map tool and how it is registered.
- [Map package map](map/README.md) & [engineering guide](map/docs/engineering.md): map packages, Cordis attachment slots, and release gates.
- [DeepSeek Harness architecture](docs/architecture.md), [subsystems](docs/subsystems/README.md), and [tool catalog](docs/tool-catalog.md): kernel composition, capability seams, and generated tool schemas.
- [DeepSeek Harness packages](packages/README.md) & [experimental policy](packages/experimental/README.md): all `53` workspace groups and `65` experimental packages.
- [Runtime user guide](docs/user/guide/index.md): the Web UI, model providers, and other runtime features.
- [Safety notice](SAFETY.md): risks of running an agent with file, process, and network access.

The public source tree excludes private working notes and session recordings. Replay suites that use these recordings require the development checkout.

<a id="contributing"></a>

## Contributing

Bug reports and observations are welcome in the [issue tracker](https://github.com/MicTx/map-harness/issues); external pull requests are not accepted yet. See [CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md) for private vulnerability reports.

<a id="license"></a>

## License

Map Harness is released under the [PolyForm Noncommercial License 1.0.0](LICENSE); commercial use requires separate written authorization. Earlier releases keep the licenses they shipped with. The DeepSeek Harness code in this repository is Copyright (c) 2026 DeepSeek and remains available under the MIT License, reproduced in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) together with the licenses of third-party dependencies.
