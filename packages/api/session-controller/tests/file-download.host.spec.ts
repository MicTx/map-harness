import { mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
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
} from '../src/file-download.ts'

interface ParsedZipEntry {
  readonly name: string
  readonly flags: number
  readonly method: number
  readonly data: Buffer
}

interface MintResponse {
  readonly url: string
  readonly filename: string
  readonly bundled?: boolean
  readonly fileCount?: number
}

/** Minimal ZIP central-directory parser for verifying stored UTF-8 test archives. */
function parseStoredZip(raw: ArrayBuffer): Map<string, ParsedZipEntry> {
  const buf = Buffer.from(raw)
  let eocd = -1
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054B50) {
      eocd = i
      break
    }
  }
  expect(eocd).toBeGreaterThanOrEqual(0)
  const totalEntries = buf.readUInt16LE(eocd + 10)
  const centralOffset = buf.readUInt32LE(eocd + 16)
  const entries = new Map<string, ParsedZipEntry>()
  let cursor = centralOffset
  for (let i = 0; i < totalEntries; i++) {
    expect(buf.readUInt32LE(cursor)).toBe(0x02014B50)
    const flags = buf.readUInt16LE(cursor + 8)
    const method = buf.readUInt16LE(cursor + 10)
    const expectedCrc = buf.readUInt32LE(cursor + 16)
    const compSize = buf.readUInt32LE(cursor + 20)
    const uncompSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const localOffset = buf.readUInt32LE(cursor + 42)
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')

    expect(method).toBe(0)
    expect(compSize).toBe(uncompSize)
    expect(buf.readUInt32LE(localOffset)).toBe(0x04034B50)
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const data = buf.subarray(dataStart, dataStart + compSize)
    const actualCrc = data.byteLength === 0 ? 0 : crc32(data) >>> 0
    expect(actualCrc).toBe(expectedCrc)

    entries.set(name, { name, flags, method, data })
    cursor += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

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
    const payload = await minted.json() as { ok: boolean; url: string; filename: string; expiresAt: number; bundled?: boolean }
    expect(payload.ok).toBe(true)
    expect(payload.filename).toBe('report.txt')
    expect(payload.bundled).toBe(false)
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

  it('rejects invalid requests, missing files, oversized files, and deleted files', async () => {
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
    expect((await app.mint({ path: big })).status).toBe(413)

    const minted = await (await app.mint({ path: ephemeral })).json() as { url: string }
    await unlink(ephemeral)
    expect((await app.fetchExternal(minted.url)).status).toBe(404)
  })

  it('bundles Shapefile companions on demand without reading during mint or HEAD and excludes unrelated siblings', async () => {
    const dir = join(root, 'shp-case')
    await mkdir(dir)
    const primary = join(dir, '道路.shp')
    await writeFile(primary, 'SHP-DATA', 'utf8')
    await writeFile(join(dir, '道路.shx'), 'SHX-DATA', 'utf8')
    await writeFile(join(dir, '道路.DBF'), 'DBF-DATA', 'utf8')
    await writeFile(join(dir, '道路.prj'), 'GEOGCS["WGS 84"]', 'utf8')
    await writeFile(join(dir, '道路.cpg'), 'UTF-8', 'utf8')
    await writeFile(join(dir, '道路.shp.xml'), '<metadata/>', 'utf8')
    // Unrelated same-stem and different-stem siblings must not be included.
    await writeFile(join(dir, '道路.geojson'), '{"type":"FeatureCollection"}', 'utf8')
    await writeFile(join(dir, '道路.tif'), 'NOT-SHP', 'utf8')
    await writeFile(join(dir, 'other.shp'), 'OTHER-SHP', 'utf8')
    // Companion symlink must be ignored.
    const secret = join(root, 'secret.txt')
    await writeFile(secret, 'TOP-SECRET', 'utf8')
    await symlink(secret, join(dir, '道路.qix'))

    const app = await mount({ withWebServer: true })
    const readSpy = vi.spyOn(app.ctx.fs, 'readBytes')

    const minted = await app.mint({ path: primary })
    expect(minted.status).toBe(200)
    const payload = await minted.json() as { url: string; filename: string; bundled: boolean; fileCount: number }
    expect(payload.bundled).toBe(true)
    expect(payload.fileCount).toBe(6)
    expect(payload.filename).toBe('道路.zip')
    expect(payload.url).toContain(encodeURIComponent('道路.zip'))
    expect(readSpy).toHaveBeenCalledTimes(0)

    const head = await app.fetchExternal(payload.url, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('application/zip')
    expect(head.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent('道路.zip')}`)
    const expectedLength = Number(head.headers.get('content-length'))
    expect(expectedLength).toBeGreaterThan(0)
    expect(readSpy).toHaveBeenCalledTimes(0)

    const get = await app.fetchExternal(payload.url, 'GET')
    expect(get.status).toBe(200)
    expect(get.headers.get('content-type')).toBe('application/zip')
    const rawZip = await get.arrayBuffer()
    expect(rawZip.byteLength).toBe(expectedLength)
    expect(Number(get.headers.get('content-length'))).toBe(expectedLength)
    expect(readSpy).toHaveBeenCalledTimes(6)

    const entries = parseStoredZip(rawZip)
    expect([...entries.keys()]).toEqual([
      '道路.DBF',
      '道路.cpg',
      '道路.prj',
      '道路.shp',
      '道路.shp.xml',
      '道路.shx',
    ])
    for (const entry of entries.values()) {
      expect(entry.flags & 0x0800).toBe(0x0800)
    }
    expect(entries.get('道路.shp')?.data.toString('utf8')).toBe('SHP-DATA')
    expect(entries.get('道路.DBF')?.data.toString('utf8')).toBe('DBF-DATA')
    expect(entries.get('道路.shp.xml')?.data.toString('utf8')).toBe('<metadata/>')
  })

  it('bundles GeoTIFF sidecars on demand while serving standalone TIF directly', async () => {
    const dir = join(root, 'tif-case')
    await mkdir(dir)
    const raster = join(dir, 'dem.tif')
    await writeFile(raster, 'TIFF-BYTES', 'utf8')
    await writeFile(join(dir, 'dem.tfw'), '1.0\n0\n0\n-1.0\n0\n0\n', 'utf8')
    await writeFile(join(dir, 'dem.tif.aux.xml'), '<PAMDataset/>', 'utf8')
    await writeFile(join(dir, 'dem.tif.ovr'), 'OVR-PYRAMID', 'utf8')
    await writeFile(join(dir, 'dem.prj'), 'PROJCS["UTM"]', 'utf8')
    await writeFile(join(dir, 'dem.geojson'), '{}', 'utf8')

    const standalone = join(dir, 'cog.tif')
    await writeFile(standalone, 'STANDALONE-COG', 'utf8')

    const app = await mount({ withWebServer: true })

    const bundledMint = await (await app.mint({ path: raster })).json() as MintResponse
    expect(bundledMint.bundled).toBe(true)
    expect(bundledMint.fileCount).toBe(5)
    expect(bundledMint.filename).toBe('dem.zip')
    const zipEntries = parseStoredZip(await (await app.fetchExternal(bundledMint.url)).arrayBuffer())
    expect([...zipEntries.keys()]).toEqual([
      'dem.prj',
      'dem.tfw',
      'dem.tif',
      'dem.tif.aux.xml',
      'dem.tif.ovr',
    ])
    expect(zipEntries.get('dem.tif.ovr')?.data.toString('utf8')).toBe('OVR-PYRAMID')

    const directMint = await (await app.mint({ path: standalone })).json() as { url: string; filename: string; bundled: boolean }
    expect(directMint.bundled).toBe(false)
    expect(directMint.filename).toBe('cog.tif')
    const directRes = await app.fetchExternal(directMint.url)
    expect(directRes.status).toBe(200)
    expect(directRes.headers.get('content-type')).toBe('image/tiff')
    expect(await directRes.text()).toBe('STANDALONE-COG')
  })

  it('bundles .gdb directories and general directories recursively, skips symlinks, and reflects fresh edits on GET', async () => {
    const gdb = join(root, '城市路网.gdb')
    await mkdir(join(gdb, 'nested'), { recursive: true })
    await writeFile(join(gdb, 'gdb'), 'GDB-HDR', 'utf8')
    await writeFile(join(gdb, 'a00000001.gdbtable'), 'TABLE-V1', 'utf8')
    await writeFile(join(gdb, 'a00000001.gdbtablx'), 'INDEX-V1', 'utf8')
    await writeFile(join(gdb, 'nested', 'meta.txt'), 'META', 'utf8')
    const outside = join(root, 'outside.txt')
    await writeFile(outside, 'OUTSIDE-SECRET', 'utf8')
    await symlink(outside, join(gdb, 'escape.txt'))

    const emptyDir = join(root, 'empty-export')
    await mkdir(emptyDir)

    const app = await mount({ withWebServer: true })
    const readSpy = vi.spyOn(app.ctx.fs, 'readBytes')

    // Trailing slash on directory path works identically.
    const minted = await app.mint({ path: `${gdb}/` })
    expect(minted.status).toBe(200)
    const payload = await minted.json() as { url: string; filename: string; bundled: boolean; fileCount: number }
    expect(payload.bundled).toBe(true)
    expect(payload.fileCount).toBe(4)
    expect(payload.filename).toBe('城市路网.gdb.zip')
    expect(readSpy).toHaveBeenCalledTimes(0)

    // Update a table file after minting to verify packing happens strictly on demand during GET.
    await writeFile(join(gdb, 'a00000001.gdbtable'), 'TABLE-V2-UPDATED', 'utf8')

    const head = await app.fetchExternal(payload.url, 'HEAD')
    expect(head.status).toBe(200)
    const headLen = Number(head.headers.get('content-length'))
    expect(readSpy).toHaveBeenCalledTimes(0)

    const get = await app.fetchExternal(payload.url, 'GET')
    expect(get.status).toBe(200)
    const rawZip = await get.arrayBuffer()
    expect(rawZip.byteLength).toBe(headLen)
    const entries = parseStoredZip(rawZip)
    expect([...entries.keys()]).toEqual([
      '城市路网.gdb/a00000001.gdbtable',
      '城市路网.gdb/a00000001.gdbtablx',
      '城市路网.gdb/gdb',
      '城市路网.gdb/nested/meta.txt',
    ])
    expect(entries.get('城市路网.gdb/a00000001.gdbtable')?.data.toString('utf8')).toBe('TABLE-V2-UPDATED')

    // Deleting the directory makes subsequent GET return 404.
    await rm(gdb, { recursive: true, force: true })
    expect((await app.fetchExternal(payload.url, 'GET')).status).toBe(404)

    // Empty directories still produce a valid ZIP carrying the root directory entry.
    const emptyMint = await (await app.mint({ path: emptyDir })).json() as MintResponse
    expect(emptyMint.bundled).toBe(true)
    expect(emptyMint.fileCount).toBe(0)
    expect(emptyMint.filename).toBe('empty-export.zip')
    const emptyEntries = parseStoredZip(await (await app.fetchExternal(emptyMint.url)).arrayBuffer())
    expect([...emptyEntries.keys()]).toEqual(['empty-export/'])
  })

  it('supports other GIS companion formats, keeps ZIP valid if siblings vanish, and enforces bundle limits', async () => {
    const dir = join(root, 'gis-more')
    await mkdir(dir)
    const tab = join(dir, 'parcels.tab')
    await writeFile(tab, 'TAB', 'utf8')
    await writeFile(join(dir, 'parcels.dat'), 'DAT', 'utf8')
    await writeFile(join(dir, 'parcels.map'), 'MAP', 'utf8')

    const gpkg = join(dir, 'layers.gpkg')
    await writeFile(gpkg, 'SQLITE', 'utf8')
    await writeFile(join(dir, 'layers.gpkg-wal'), 'WAL', 'utf8')

    const app = await mount({ withWebServer: false })
    const tabMint = await (await app.mint({ path: tab })).json() as { url: string; filename: string; fileCount: number }
    expect(tabMint.filename).toBe('parcels.zip')
    expect(tabMint.fileCount).toBe(3)
    const tabEntries = parseStoredZip(await (await app.fetchFallback(tabMint.url)).arrayBuffer())
    expect([...tabEntries.keys()]).toEqual(['parcels.dat', 'parcels.map', 'parcels.tab'])

    const gpkgMint = await (await app.mint({ path: gpkg })).json() as { url: string; filename: string; fileCount: number }
    expect(gpkgMint.filename).toBe('layers.zip')
    expect(gpkgMint.fileCount).toBe(2)
    // Remove WAL before GET: the already-minted .zip URL still serves a valid ZIP containing layers.gpkg.
    await unlink(join(dir, 'layers.gpkg-wal'))
    const gpkgEntries = parseStoredZip(await (await app.fetchFallback(gpkgMint.url)).arrayBuffer())
    expect([...gpkgEntries.keys()]).toEqual(['layers.gpkg'])

    // Enforce maxBundleEntries and maxBundleDepth limits with 413.
    const deepDir = join(root, 'deep')
    await mkdir(join(deepDir, 'a', 'b'), { recursive: true })
    await writeFile(join(deepDir, 'a', 'b', 'leaf.txt'), 'leaf', 'utf8')
    const constrained = await mount({
      withWebServer: true,
      config: { maxBundleEntries: 2, maxBundleDepth: 1, maxDownloadBytes: 512 },
    })
    expect((await constrained.mint({ path: deepDir })).status).toBe(413)
    expect((await constrained.mint({ path: tab })).status).toBe(413)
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
