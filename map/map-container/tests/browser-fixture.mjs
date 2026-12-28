/** Loopback Vite fixture for the map component browser tests. */
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const webRequire = createRequire(new URL('../../../apps/web/package.json', import.meta.url))

/**
 * Serve one browser entry with an isolated dependency cache. Vite and HTTP
 * share a single OS-assigned socket for the lifetime of the test.
 * @param {import('node:test').TestContext} t - Test owning the server and cache.
 * @param {string} entry - TSX entry filename in this directory.
 * @returns {Promise<number>} Port listening on IPv4 loopback.
 */
export async function serveBrowserFixture(t, entry) {
  const server = createServer()
  const cacheDir = await mkdtemp(join(tmpdir(), 'map-audit-vite-'))
  let vite
  t.after(async () => {
    try {
      await vite?.close()
    } finally {
      await rm(cacheDir, { recursive: true, force: true })
    }
  })
  const source = `map/map-container/tests/${entry}`
  vite = await webRequire('vite').createServer({
    root: fileURLToPath(new URL('../../..', import.meta.url)),
    cacheDir,
    configFile: false,
    appType: 'custom',
    optimizeDeps: { entries: [source] },
    resolve: { alias: [
      // Direct imports need the primitive styles that the app's Loader injects.
      { find: /^@deepseek-ai\/dsh-client-ui-primitives\/client$/, replacement: fileURLToPath(new URL('../../../packages/client/ui-primitives/src/client/index.ts', import.meta.url)) },
      { find: 'react-dom/client', replacement: webRequire.resolve('react-dom/client') },
    ] },
    server: { middlewareMode: true, hmr: { server }, watch: null },
  })
  server.on('request', (request, response) => {
    if (new URL(request.url, 'http://127.0.0.1').pathname !== '/') {
      vite.middlewares(request, response)
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${source}"></script></body></html>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  }))
  return server.address().port
}
