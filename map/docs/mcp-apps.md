# 只读外部 MCP Apps 宿主适配（SEP-1865）

`@map-harness/arcgis-mcp` 在保留全部 75 个内部工具由 `mapContainer` session projection 单一权威折叠的前提下，提供符合 MCP Apps（SEP-1865）规范的可选只读 `ui://` 资源暴露与 CSP 硬化同源 HTTP 服务，用于外部或嵌入式只读状态查看器，而不授予外部 UI 任何地图修改或工作区写入权限。

## MCP 资源注册（`ui://` 与 MIME Profile）

- 内置资源描述位于 `map/arcgis-mcp/src/mcp-apps.ts`：`MAP_STATE_VIEWER_APP_URI = 'ui://map-harness/map-state-viewer'`，声明 MIME 为 `MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'`，`readOnly: true`。
- `registerBuiltInMcpApps(server, { enabled })` 在 `createArcgisMcpRuntime` 初始化阶段通过 `McpServer.registerResource` 注册内置应用（默认 `enabled: true`，设 `mcpAppsEnabled: false` 可关闭），支持标准 MCP `resources/list` 与 `resources/read` 协议方法；页面通过 `window.parent.postMessage` 使用 `ui/initialize` / `ui/notifications/tool-input` 协议接收只读状态快照，不内联外部脚本或第三方 CDN。

## 同源 HTTP 路由与严格 CSP

- `@map-harness/arcgis-mcp` 插件挂接宿主 `connection` 服务注册 `GET/HEAD /api/map/mcp-apps`（`MAP_MCP_APPS_ROUTE`）：不带 `uri` 查询参数返回包含路由、CSP 策略、允许只读工具名单与 `apps` 清单的 JSON（`200`）；带 `?uri=ui://map-harness/map-state-viewer` 返回携带 `Content-Type: text/html;profile=mcp-app; charset=utf-8`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store` 的只读 HTML 查看器；未知 `uri` 返回 `404`；`HEAD` 请求返回与对应 `GET` 相同的状态码和响应头且响应体为空；非 `GET`/`HEAD` 请求返回 `405`。
- 严格内容安全策略 `MCP_APP_CSP_HEADER` 锁定为 `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`（`script-src` 不含 `'unsafe-inline'`），实际渲染时由 `buildMcpAppCspHeader(nonce)` 为每次响应生成随机 `'nonce-<random>'` 并写入 `script-src`，同时在 HTTP 响应头与 HTML `<meta>` 标签双重声明，阻止跨源脚本、表单提交与数据外泄。

## 只读工具桥与写操作拒绝

- `READ_ONLY_MCP_APP_TOOLS` 与 `isReadOnlyMcpAppTool(name)` 采用闭表白名单（仅包含 `map_get_state`、`map_list_basemaps`、`map_locate`、`geo_area`、`geo_intersect`、`geo_distance`、`geo_perimeter`、`geo_point_line_distance`、`geo_nearest`、`geo_contour`、`catalog_resolve`、`run_get`、`viz_recommend`、`terrain_slope`、`scale_read` 等无副作用工具）。
- `createReadOnlyMcpAppHost(invoker, options)` 在桥接调用前先查表放行：凡属于内部 75 工具目录但不在只读白名单上的写/变更工具（例如 `map_add_layer`、`map_set_view`、`map_remove_layer`、`map_draw`、`map_observe`、`geo_buffer`、`catalog_register`、`data_import`、`layer_set_state`、`map_apply_patch`、`run_submit`、`scale_ingest`）直接抛出 `McpAppError('MCP_APP_MUTATION_FORBIDDEN', ...)`；未知工具名抛出 `MCP_APP_UNKNOWN_TOOL`，保证被拒绝调用绝不触达宿主执行器。验证见 `map/arcgis-mcp/tests/mcp-apps.spec.mjs`。
