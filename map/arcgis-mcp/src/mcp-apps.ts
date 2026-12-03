/** Optional read-only external MCP Apps (SEP-1865 `ui://`) resource host and CSP-hardened HTTP route. */
import { randomBytes } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { McpServer } from '@modelcontextprotocol/server'
import {
  ARCGIS_MAP_TOOL_NAMES,
  COLLAB_TOOL_NAMES,
  DATA_CHAIN_TOOL_NAMES,
  DATA_TOOL_NAMES,
  DECISION_MODEL_TOOL_NAMES,
  DECISION_TOOL_NAMES,
  GEO_TOOL_NAMES,
  LAYER_TOOL_NAMES,
  RUN_TOOL_NAMES,
  SCALE_TOOL_NAMES,
  STAT_TOOL_NAMES,
  STREAM_TOOL_NAMES,
  TERRAIN_TOOL_NAMES,
  VIZ_TOOL_NAMES,
} from '@map-harness/map-tools'

/** Canonical SEP-1865 MCP App resource URI for the read-only map state viewer. */
export const MAP_STATE_VIEWER_APP_URI = 'ui://map-harness/map-state-viewer'

/** SEP-1865 MIME profile for interactive HTML MCP App resources. */
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'

/** HTTP route registered on the host Connection serving MCP App manifests and viewer HTML. */
export const MAP_MCP_APPS_ROUTE = '/api/map/mcp-apps'

/** Strict Content Security Policy blocking external scripts, network exfiltration, and form posts. */
export const MCP_APP_CSP_HEADER =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"

/**
 * Build a per-render Content Security Policy header permitting only the inline viewer script carrying `nonce`.
 * @param nonce - base64 CSPRNG nonce matching `<script nonce="...">`.
 * @returns strict CSP header string without `'unsafe-inline'` in `script-src`.
 */
export function buildMcpAppCspHeader(nonce: string): string {
  return `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`
}

/** Escape HTML special characters for safe attribute and text interpolation. */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch] ?? ch))
}

/** Strict allowlist of side-effect-free spatial tools callable through the read-only MCP App bridge. */
export const READ_ONLY_MCP_APP_TOOLS: ReadonlySet<string> = new Set([
  'map_get_state',
  'map_list_basemaps',
  'map_locate',
  'geo_area',
  'geo_intersect',
  'geo_distance',
  'geo_perimeter',
  'geo_point_line_distance',
  'geo_nearest',
  'geo_contour',
  'catalog_resolve',
  'run_get',
  'viz_recommend',
  'terrain_slope',
  'scale_read',
])

const ALL_KNOWN_MAP_TOOLS: ReadonlySet<string> = new Set([
  ...ARCGIS_MAP_TOOL_NAMES,
  ...GEO_TOOL_NAMES,
  ...DATA_CHAIN_TOOL_NAMES,
  ...DATA_TOOL_NAMES,
  ...DECISION_TOOL_NAMES,
  ...RUN_TOOL_NAMES,
  ...STAT_TOOL_NAMES,
  ...DECISION_MODEL_TOOL_NAMES,
  ...VIZ_TOOL_NAMES,
  ...COLLAB_TOOL_NAMES,
  ...LAYER_TOOL_NAMES,
  ...TERRAIN_TOOL_NAMES,
  ...STREAM_TOOL_NAMES,
  ...SCALE_TOOL_NAMES,
])

/** Machine-readable error codes raised by the read-only MCP App host bridge. */
export type McpAppErrorCode =
  | 'MCP_APP_MUTATION_FORBIDDEN'
  | 'MCP_APP_UNKNOWN_TOOL'
  | 'MCP_APP_DISABLED'

/** Structured failure thrown when an MCP App attempts an unauthorized mutation or disabled call. */
export class McpAppError extends HarnessError {
  /** Machine-readable refusal code. */
  override readonly code: McpAppErrorCode

  /**
   * Construct a coded `McpAppError`.
   * @param code - stable refusal code.
   * @param message - explanation of why the MCP App request was refused.
   */
  constructor(code: McpAppErrorCode, message: string) {
    super(`${code}: ${message}`, code)
    this.name = 'McpAppError'
    this.code = code
  }
}

/** Descriptor for one built-in read-only MCP App resource. */
export interface McpAppDescriptor {
  readonly uri: string
  readonly name: string
  readonly title: string
  readonly description: string
  readonly mimeType: typeof MCP_APP_MIME_TYPE
  readonly readOnly: true
  readonly csp: string
  readonly allowedTools: readonly string[]
}

/** Built-in read-only MCP Apps shipped with `@map-harness/arcgis-mcp`. */
export const BUILT_IN_MCP_APPS: readonly McpAppDescriptor[] = Object.freeze([
  Object.freeze({
    uri: MAP_STATE_VIEWER_APP_URI,
    name: 'map-state-viewer',
    title: 'Map State Viewer (Read-Only)',
    description: 'Read-only SEP-1865 viewer inspecting current map layers, extents, basemap, and render status.',
    mimeType: MCP_APP_MIME_TYPE,
    readOnly: true,
    csp: MCP_APP_CSP_HEADER,
    allowedTools: Object.freeze([...READ_ONLY_MCP_APP_TOOLS]),
  }),
])

/** Tool execution delegate consumed by `createReadOnlyMcpAppHost`. */
export type McpAppToolInvoker = (
  name: string,
  args: Record<string, unknown>,
) => Promise<unknown>

/** Read-only host bridge mediating tool invocations on behalf of an external MCP App. */
export interface ReadOnlyMcpAppHost {
  readonly enabled: boolean
  readonly apps: readonly McpAppDescriptor[]
  /**
   * Invoke a strictly allowlisted read-only map tool; mutation tools throw `MCP_APP_MUTATION_FORBIDDEN`.
   * @param toolName - candidate spatial tool name requested by the viewer UI.
   * @param args - tool input payload.
   * @returns result from the underlying read-only tool handler.
   */
  callReadOnlyTool(toolName: string, args?: Record<string, unknown>): Promise<unknown>
}

/** Optional configuration accepted by MCP App resource/route helpers. */
export interface McpAppsOptions {
  /** Whether MCP App registration and HTTP serving are active (defaults to `true`). */
  readonly enabled?: boolean
}

/** Fetch route registration object accepted by `@deepseek-ai/dsh-client-connection`. */
export interface McpAppsRouteRegistration {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response> | Response
}

/** Structural Connection fetch host interface matching `@deepseek-ai/dsh-client-connection`. */
export interface McpAppsRouteHost {
  readonly fetch?: {
    register(route: McpAppsRouteRegistration): () => Promise<void> | void
  }
}

/**
 * Determine whether a tool name belongs to the strict read-only MCP App allowlist.
 * @param toolName - candidate spatial tool name.
 * @returns `true` only when safe to invoke from a read-only viewer.
 */
export function isReadOnlyMcpAppTool(toolName: string): boolean {
  return READ_ONLY_MCP_APP_TOOLS.has(toolName)
}

/**
 * Render self-contained HTML5 markup for the SEP-1865 read-only map state viewer resource.
 * @param descriptor - descriptor metadata embedded into the viewer initialization banner.
 * @param options - optional render options such as a pre-generated CSPRNG script `nonce`.
 * @returns HTML document string served under `text/html;profile=mcp-app`.
 */
export function renderMapStateViewerHtml(
  descriptor: McpAppDescriptor = BUILT_IN_MCP_APPS[0]!,
  options: { readonly nonce?: string } = {},
): string {
  const nonce = options.nonce ?? randomBytes(16).toString('base64')
  const cspHeader = buildMcpAppCspHeader(nonce)
  const escapedTitle = escapeHtml(descriptor.title)
  const escapedUri = escapeHtml(descriptor.uri)
  const allowedJson = JSON.stringify(descriptor.allowedTools)
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="${escapeHtml(cspHeader)}" />
  <title>${escapedTitle}</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 16px; line-height: 1.45; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; border: 1px solid currentColor; }
    pre { overflow: auto; padding: 12px; border-radius: 6px; border: 1px solid #8884; font-size: 12px; }
  </style>
</head>
<body data-mcp-app-uri="${escapedUri}" data-read-only="true">
  <header>
    <h1>${escapedTitle}</h1>
    <span class="badge">SEP-1865 Read-Only Host</span>
  </header>
  <section aria-label="Map State">
    <p id="status">Waiting for host state snapshot...</p>
    <pre id="state-json">{}</pre>
  </section>
  <script nonce="${escapeHtml(nonce)}">
    (function () {
      const ALLOWED_TOOLS = new Set(${allowedJson});
      const statusEl = document.getElementById('status');
      const stateEl = document.getElementById('state-json');
      const expectedOrigin = (function () {
        if (window.location.origin && window.location.origin !== 'null') {
          return window.location.origin;
        }
        try {
          if (document.referrer) {
            const refOrigin = new URL(document.referrer).origin;
            if (refOrigin && refOrigin !== 'null') return refOrigin;
          }
        } catch (_referrerError) {
          return null;
        }
        return null;
      })();
      window.addEventListener('message', function (event) {
        if (event.source !== window.parent) return;
        if (expectedOrigin !== null && event.origin !== expectedOrigin) return;
        const msg = event && event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.method === 'ui/notifications/tool-input' || msg.method === 'ui/initialize') {
          statusEl.textContent = 'Connected (read-only)';
          stateEl.textContent = JSON.stringify(msg.params || {}, null, 2);
        }
      });
      window.__MAP_APP_READ_ONLY__ = Object.freeze({
        uri: ${JSON.stringify(descriptor.uri)},
        isAllowedTool: function (name) { return ALLOWED_TOOLS.has(name); }
      });
      if (window.parent && window.parent !== window) {
        const targetOrigin = expectedOrigin ?? '*';
        window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/initialize', params: { uri: ${JSON.stringify(descriptor.uri)}, readOnly: true } }, targetOrigin);
      }
    })();
  </script>
</body>
</html>
`
}

/**
 * Create a read-only bridge guarding host tool execution from mutating calls triggered inside MCP Apps.
 * @param invoker - trusted host callback executing read-only spatial tools.
 * @param options - enable/disable toggle (`true` by default).
 * @returns hardened `ReadOnlyMcpAppHost` instance.
 */
export function createReadOnlyMcpAppHost(
  invoker: McpAppToolInvoker,
  options: McpAppsOptions = {},
): ReadOnlyMcpAppHost {
  const enabled = options.enabled ?? true
  return {
    enabled,
    apps: enabled ? BUILT_IN_MCP_APPS : Object.freeze([]),
    async callReadOnlyTool(toolName: string, args: Record<string, unknown> = {}): Promise<unknown> {
      if (!enabled) {
        throw new McpAppError('MCP_APP_DISABLED', 'MCP Apps host bridge is disabled')
      }
      if (!isReadOnlyMcpAppTool(toolName)) {
        if (ALL_KNOWN_MAP_TOOLS.has(toolName)) {
          throw new McpAppError(
            'MCP_APP_MUTATION_FORBIDDEN',
            `Tool "${toolName}" is not permitted inside read-only MCP Apps`,
          )
        }
        throw new McpAppError(
          'MCP_APP_UNKNOWN_TOOL',
          `Tool "${toolName}" is unknown and denied by the read-only MCP App allowlist`,
        )
      }
      return await invoker(toolName, args)
    },
  }
}

/**
 * Register built-in SEP-1865 `ui://` MCP App resources on an `McpServer`.
 * @param server - target `@modelcontextprotocol/server` instance.
 * @param options - enable/disable toggle (`true` by default).
 * @returns registered descriptors in declaration order.
 */
export function registerBuiltInMcpApps(
  server: McpServer,
  options: McpAppsOptions = {},
): readonly McpAppDescriptor[] {
  if (options.enabled === false) return Object.freeze([])
  for (const app of BUILT_IN_MCP_APPS) {
    server.registerResource(
      app.name,
      app.uri,
      {
        title: app.title,
        description: app.description,
        mimeType: app.mimeType,
      },
      async uri => ({
        contents: [
          {
            uri: uri.href,
            mimeType: app.mimeType,
            text: renderMapStateViewerHtml(app),
          },
        ],
      }),
    )
  }
  return BUILT_IN_MCP_APPS
}

/**
 * Handle one HTTP request to `GET/HEAD /api/map/mcp-apps`, serving the JSON catalog or viewer HTML with strict CSP.
 * @param request - incoming Fetch Request on the host Connection router.
 * @param options - enable/disable toggle (`true` by default).
 * @returns HTTP Response (`200`, `404`, `405`, or `503` when disabled).
 */
export async function serveMcpAppsRequest(
  request: Request,
  options: McpAppsOptions = {},
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Allow': 'GET, HEAD',
      },
    })
  }
  const isHead = request.method === 'HEAD'
  if (options.enabled === false) {
    return new Response(isHead ? null : JSON.stringify({ error: 'MCP_APP_DISABLED', apps: [] }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }
  const url = new URL(request.url, 'http://localhost')
  const uri = url.searchParams.get('uri')
  if (uri === null || uri.length === 0) {
    return new Response(
      isHead
        ? null
        : JSON.stringify({
            route: MAP_MCP_APPS_ROUTE,
            mimeType: MCP_APP_MIME_TYPE,
            csp: MCP_APP_CSP_HEADER,
            readOnlyTools: [...READ_ONLY_MCP_APP_TOOLS],
            apps: BUILT_IN_MCP_APPS,
          }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      },
    )
  }
  const match = BUILT_IN_MCP_APPS.find(app => app.uri === uri)
  if (match === undefined) {
    return new Response(isHead ? null : JSON.stringify({ error: 'MCP_APP_NOT_FOUND', uri }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }
  const nonce = randomBytes(16).toString('base64')
  const cspHeader = buildMcpAppCspHeader(nonce)
  return new Response(isHead ? null : renderMapStateViewerHtml(match, { nonce }), {
    status: 200,
    headers: {
      'Content-Type': `${MCP_APP_MIME_TYPE}; charset=utf-8`,
      'Content-Security-Policy': cspHeader,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  })
}

/**
 * Mount `GET/HEAD /api/map/mcp-apps` onto a Connection fetch host and return its cleanup disposer.
 * @param host - optional Connection host providing `fetch.register`.
 * @param options - enable/disable toggle (`true` by default).
 * @returns disposer function detaching the route.
 */
export function registerMcpAppsRoute(
  host: McpAppsRouteHost | undefined,
  options: McpAppsOptions = {},
): () => Promise<void> | void {
  if (host?.fetch === undefined) return () => {}
  return host.fetch.register({
    path: MAP_MCP_APPS_ROUTE,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: request => serveMcpAppsRequest(request, options),
  })
}
