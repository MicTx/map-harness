import { mkdir, mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  EXTERNAL_DOWNLOAD_PREFIX,
  FILE_DOWNLOAD_LINK_PATH,
  FILE_DOWNLOAD_ROUTE_PATH,
  SessionFileDownloads,
  type FileDownloadConfig,
} from '../src/index.ts'

describe('SessionFileDownloads', () => {
  let root: string
  const contexts: Context[] = []

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-file-downloads-')))
  })

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    await rm(root, { recursive: true, force: true })
  })

  async function mount(options: {
    config?: FileDownloadConfig
    withWebServer?: boolean
    sessionCwd?: { id: SessionId; cwd: string; persistedOnly?: boolean }
    denySession?: boolean
  } = {}) {
    const ctx = new Context()
    contexts.push(ctx)
    const routes = new Map<string, (request: Request) => Promise<Response>>()
    ctx.provide('connection', {
      fetch: {
        register: (registered: { path: string; fetch: (request: Request) => Promise<Response> }) => {
          routes.set(registered.path, registered.fetch)
          return () => { routes.delete(registered.path) }
        },
      },
    } as never)
    ctx.provide('attachments', { imageLimits: { maxImageBytes: 1024 * 1024 } } as never)

    let externalResource: ((request: Request) => Promise<Response>) | undefined
    let externalAuth: unknown
    if (options.withWebServer === true) {
      ctx.provide('webServer', {
        register: (route: { path: string; auth?: unknown; resource?: (request: Request) => Promise<Response> }) => {
          if (route.path === EXTERNAL_DOWNLOAD_PREFIX) {
            externalResource = route.resource
            externalAuth = route.auth
          }
          return () => { externalResource = undefined }
        },
      } as never)
    }

    if (options.sessionCwd !== undefined) {
      const { id, cwd, persistedOnly } = options.sessionCwd
      if (persistedOnly === true) {
        ctx.provide('sessionPersistence', {
          stat: vi.fn(async (sid: SessionId) => sid === id ? { header: { cwd } } : undefined),
        } as never)
      } else {
        ctx.provide('sessions', {
          get: (sid: SessionId) => sid === id ? { header: { cwd } } : undefined,
        } as never)
      }
    }

    if (options.denySession === true) {
      ctx.provide('remoteAccess', { allows: () => false } as never)
    }

    await ctx.plugin(LocalFileSystem, { cwd: root }).await()
    await ctx.plugin(SessionFileDownloads, options.config ?? {}).await()

    const mint = (body: unknown, rawText?: string) => {
      const handler = routes.get(FILE_DOWNLOAD_LINK_PATH)
      if (handler === undefined) throw new Error('mint route not registered')
      return handler(new Request(`http://127.0.0.1${FILE_DOWNLOAD_LINK_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: rawText ?? JSON.stringify(body),
      }))
    }

    const fetchExternal = (relativeOrAbsUrl: string, method: 'GET' | 'HEAD' = 'GET') => {
      if (externalResource === undefined) throw new Error('external route not registered')
      const url = new URL(relativeOrAbsUrl, 'http://127.0.0.1/').href
      return externalResource(new Request(url, { method }))
    }

    const fetchFallback = (relativeOrAbsUrl: string, method: 'GET' | 'HEAD' = 'GET') => {
      const handler = routes.get(FILE_DOWNLOAD_ROUTE_PATH)
      if (handler === undefined) throw new Error('fallback download route not registered')
      const url = new URL(relativeOrAbsUrl, 'http://127.0.0.1/').href
      return handler(new Request(url, { method }))
    }

    return {
      ctx,
      mint,
      fetchExternal,
      fetchFallback,
      externalAuth: () => externalAuth,
      hasExternal: () => externalResource !== undefined,
      dispose: () => ctx.fiber.dispose(),
    }
  }

  it('mints an anonymous external download link when webServer is mounted and serves GET and HEAD', async () => {
    const file = join(root, 'report.txt')
    await writeFile(file, 'HELLO_DOWNLOAD\n', 'utf8')
    const app = await mount({ withWebServer: true })
    expect(app.externalAuth()).toBe('anonymous')

    const minted = await app.mint({ path: file })
    expect(minted.status).toBe(200)
    const payload = await minted.json() as { ok: boolean; url: string; filename: string; expiresAt: number }
    expect(payload.ok).toBe(true)
    expect(payload.filename).toBe('report.txt')
    expect(payload.url).toMatch(/^downloads\/[A-Za-z0-9_-]{32}\/report\.txt$/u)

    const head = await app.fetchExternal(payload.url, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.body).toBeNull()
    expect(head.headers.get('content-disposition')).toBe('attachment; filename="report.txt"')
    expect(head.headers.get('content-length')).toBe(String(Buffer.byteLength('HELLO_DOWNLOAD\n')))
    expect(head.headers.get('x-content-type-options')).toBe('nosniff')
    expect(head.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(head.headers.get('cache-control')).toBe('private, no-store')

    const get = await app.fetchExternal(payload.url, 'GET')
    expect(get.status).toBe(200)
    expect(await get.text()).toBe('HELLO_DOWNLOAD\n')
    expect(get.headers.get('content-type')).toBe('text/plain')
  })

  it('preserves Unicode filenames using RFC 5987 Content-Disposition', async () => {
    const file = join(root, '说明.txt')
    await writeFile(file, '中文内容', 'utf8')
    const app = await mount({ withWebServer: true })
    const minted = await app.mint({ path: file })
    const payload = await minted.json() as { url: string; filename: string }
    expect(payload.filename).toBe('说明.txt')

    const response = await app.fetchExternal(payload.url)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent('说明.txt')}`)
    expect(await response.text()).toBe('中文内容')
  })

  it('resolves relative paths through live and persisted session workspaces and enforces remoteAccess', async () => {
    const sub = join(root, 'out')
    await mkdir(sub)
    await writeFile(join(sub, 'result.csv'), 'a,b\n1,2\n', 'utf8')
    const sid = brandString<SessionId>('sess-dl-1')

    const live = await mount({ withWebServer: true, sessionCwd: { id: sid, cwd: root } })
    const liveMint = await live.mint({ path: 'out/result.csv', sessionId: sid })
    expect(liveMint.status).toBe(200)
    const livePayload = await liveMint.json() as { url: string }
    expect(await (await live.fetchExternal(livePayload.url)).text()).toBe('a,b\n1,2\n')

    const persisted = await mount({ withWebServer: true, sessionCwd: { id: sid, cwd: root, persistedOnly: true } })
    const persistedMint = await persisted.mint({ path: 'out/result.csv', sessionId: sid })
    expect(persistedMint.status).toBe(200)

    const denied = await mount({ withWebServer: true, sessionCwd: { id: sid, cwd: root }, denySession: true })
    expect((await denied.mint({ path: 'out/result.csv', sessionId: sid })).status).toBe(403)
  })

  it('falls back to /api/file/download when webServer is absent', async () => {
    const file = join(root, 'notes.md')
    await writeFile(file, '# Notes\n', 'utf8')
    const app = await mount({ withWebServer: false })
    expect(app.hasExternal()).toBe(false)

    const minted = await app.mint({ path: file })
    expect(minted.status).toBe(200)
    const payload = await minted.json() as { url: string }
    expect(payload.url).toMatch(/^api\/file\/download\?token=[A-Za-z0-9_-]{32}$/u)

    const response = await app.fetchFallback(payload.url)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('# Notes\n')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="notes.md"')
  })

  it('expires tickets after TTL, evicts oldest tickets past capacity, and rejects malformed tokens', async () => {
    let clock = 1_000_000
    const fileA = join(root, 'a.txt')
    const fileB = join(root, 'b.txt')
    const fileC = join(root, 'c.txt')
    await writeFile(fileA, 'A', 'utf8')
    await writeFile(fileB, 'B', 'utf8')
    await writeFile(fileC, 'C', 'utf8')

    const app = await mount({
      withWebServer: true,
      config: { ttlMs: 5_000, maxTickets: 2, now: () => clock },
    })
    const a = await (await app.mint({ path: fileA })).json() as { url: string }
    const b = await (await app.mint({ path: fileB })).json() as { url: string }
    const c = await (await app.mint({ path: fileC })).json() as { url: string }

    // Capacity 2 evicted ticket A while keeping B and C.
    expect((await app.fetchExternal(a.url)).status).toBe(404)
    expect((await app.fetchExternal(b.url)).status).toBe(200)
    expect((await app.fetchExternal(c.url)).status).toBe(200)

    // Extra path segments and non-token paths are refused.
    expect((await app.fetchExternal(`${b.url}/extra`)).status).toBe(404)
    expect((await app.fetchExternal('downloads/not-a-valid-token/a.txt')).status).toBe(404)

    // Advancing past TTL expires remaining tickets.
    clock += 5_000
    expect((await app.fetchExternal(b.url)).status).toBe(404)
    expect((await app.fetchExternal(c.url)).status).toBe(404)
  })

  it('rejects invalid requests, missing files, directories, oversized files, and deleted files', async () => {
    const dir = join(root, 'folder')
    await mkdir(dir)
    const big = join(root, 'big.bin')
    await writeFile(big, new Uint8Array(32))
    const ephemeral = join(root, 'ephemeral.txt')
    await writeFile(ephemeral, 'temp', 'utf8')

    const app = await mount({ withWebServer: true, config: { maxDownloadBytes: 16 } })
    expect((await app.mint(null, '{not-json')).status).toBe(400)
    expect((await app.mint([])).status).toBe(400)
    expect((await app.mint({ path: '' })).status).toBe(400)
    expect((await app.mint({ path: '/tmp/a\0b' })).status).toBe(400)
    expect((await app.mint({ path: 'relative.txt' })).status).toBe(400)
    expect((await app.mint({ path: join(root, 'missing.txt') })).status).toBe(404)
    expect((await app.mint({ path: dir })).status).toBe(403)
    expect((await app.mint({ path: big })).status).toBe(413)

    const minted = await (await app.mint({ path: ephemeral })).json() as { url: string }
    await unlink(ephemeral)
    expect((await app.fetchExternal(minted.url)).status).toBe(404)
  })

  it('invalidates active tickets and unregisters routes on disposal', async () => {
    const file = join(root, 'live.txt')
    await writeFile(file, 'ok', 'utf8')
    const app = await mount({ withWebServer: true })
    const minted = await (await app.mint({ path: file })).json() as { url: string }
    expect((await app.fetchExternal(minted.url)).status).toBe(200)
    await app.dispose()
    expect(app.hasExternal()).toBe(false)
  })
})
