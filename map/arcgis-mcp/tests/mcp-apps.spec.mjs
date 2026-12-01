import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BUILT_IN_MCP_APPS,
  MAP_MCP_APPS_ROUTE,
  MAP_STATE_VIEWER_APP_URI,
  MCP_APP_CSP_HEADER,
  MCP_APP_MIME_TYPE,
  McpAppError,
  READ_ONLY_MCP_APP_TOOLS,
  createArcgisMcpRuntime,
  createReadOnlyMcpAppHost,
  isReadOnlyMcpAppTool,
  registerMcpAppsRoute,
  serveMcpAppsRequest,
} from '../src/index.ts'

test('MCP runtime registers SEP-1865 ui://map-harness/map-state-viewer with profile=mcp-app mimeType', async () => {
  const runtime = await createArcgisMcpRuntime()
  try {
    assert.equal(runtime.mcpApps.length, BUILT_IN_MCP_APPS.length)
    const listed = await runtime.listResources()
    const entry = listed.resources.find(r => r.uri === MAP_STATE_VIEWER_APP_URI)
    assert.ok(entry !== undefined, 'map-state-viewer resource must appear in resources/list')
    assert.equal(entry.mimeType, MCP_APP_MIME_TYPE)

    const read = await runtime.readResource(MAP_STATE_VIEWER_APP_URI)
    assert.equal(read.contents.length, 1)
    assert.equal(read.contents[0].uri, MAP_STATE_VIEWER_APP_URI)
    assert.equal(read.contents[0].mimeType, MCP_APP_MIME_TYPE)
    assert.match(read.contents[0].text, /<!doctype html>/)
    assert.match(read.contents[0].text, /data-read-only="true"/)
    assert.match(read.contents[0].text, /ui\/initialize/)
  } finally {
    await runtime.dispose()
  }
})

test('MCP runtime can omit MCP Apps when mcpAppsEnabled is false', async () => {
  const runtime = await createArcgisMcpRuntime({ mcpAppsEnabled: false })
  try {
    assert.deepEqual(runtime.mcpApps, [])
    const listed = await runtime.listResources()
    assert.deepEqual(listed.resources, [])
  } finally {
    await runtime.dispose()
  }
})

test('serveMcpAppsRequest & registerMcpAppsRoute serve manifest, viewer HTML with strict CSP, and fail closed on unknown URIs/methods', async () => {
  const manifestRes = await serveMcpAppsRequest(new Request('http://localhost/api/map/mcp-apps'))
  assert.equal(manifestRes.status, 200)
  const manifest = await manifestRes.json()
  assert.equal(manifest.route, MAP_MCP_APPS_ROUTE)
  assert.equal(manifest.mimeType, MCP_APP_MIME_TYPE)
  assert.equal(manifest.csp, MCP_APP_CSP_HEADER)
  assert.equal(manifest.apps[0].uri, MAP_STATE_VIEWER_APP_URI)

  const htmlRes = await serveMcpAppsRequest(
    new Request(`http://localhost/api/map/mcp-apps?uri=${encodeURIComponent(MAP_STATE_VIEWER_APP_URI)}`),
  )
  assert.equal(htmlRes.status, 200)
  assert.equal(htmlRes.headers.get('content-type'), `${MCP_APP_MIME_TYPE}; charset=utf-8`)
  assert.equal(htmlRes.headers.get('content-security-policy'), MCP_APP_CSP_HEADER)
  assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff')
  const html = await htmlRes.text()
  assert.match(html, /Map State Viewer \(Read-Only\)/)

  const missingRes = await serveMcpAppsRequest(new Request('http://localhost/api/map/mcp-apps?uri=ui://unknown/app'))
  assert.equal(missingRes.status, 404)

  const postRes = await serveMcpAppsRequest(new Request('http://localhost/api/map/mcp-apps', { method: 'POST' }))
  assert.equal(postRes.status, 405)

  let registeredRoute = null
  let unregistered = false
  const unregister = registerMcpAppsRoute({
    fetch: {
      register(route) {
        registeredRoute = route
        return () => { unregistered = true }
      },
    },
  })
  assert.equal(registeredRoute?.path, MAP_MCP_APPS_ROUTE)
  assert.deepEqual(registeredRoute?.methods, ['GET'])
  assert.equal(registeredRoute?.requestBody, 'buffered')
  const routedRes = await registeredRoute.fetch(new Request('http://localhost/api/map/mcp-apps'))
  assert.equal(routedRes.status, 200)
  unregister()
  assert.equal(unregistered, true)
})

test('createReadOnlyMcpAppHost permits allowlisted read tools and rejects all mutation and unknown tools', async () => {
  const seen = []
  const host = createReadOnlyMcpAppHost(async (name, args) => {
    seen.push({ name, args })
    return { ok: true, name }
  })

  for (const readTool of READ_ONLY_MCP_APP_TOOLS) {
    assert.equal(isReadOnlyMcpAppTool(readTool), true)
  }
  const readResult = await host.callReadOnlyTool('map_get_state', {})
  assert.deepEqual(readResult, { ok: true, name: 'map_get_state' })
  assert.equal(seen.length, 1)

  for (const mutationTool of [
    'map_add_layer',
    'map_set_view',
    'map_remove_layer',
    'map_draw',
    'map_set_basemap',
    'map_observe',
    'geo_buffer',
    'catalog_register',
    'data_import',
    'layer_set_state',
    'map_apply_patch',
    'run_submit',
    'scale_ingest',
  ]) {
    assert.equal(isReadOnlyMcpAppTool(mutationTool), false)
    await assert.rejects(
      () => host.callReadOnlyTool(mutationTool, {}),
      err => err instanceof McpAppError && err.code === 'MCP_APP_MUTATION_FORBIDDEN',
    )
  }

  await assert.rejects(
    () => host.callReadOnlyTool('totally_nonexistent_tool', {}),
    err => err instanceof McpAppError && err.code === 'MCP_APP_UNKNOWN_TOOL',
  )
  // Verify rejected calls never reached the underlying invoker.
  assert.equal(seen.length, 1)
})
