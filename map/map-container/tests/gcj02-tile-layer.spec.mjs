import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const doublesUrl = new URL('./arcgis-doubles.mjs', import.meta.url).href
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@arcgis/core/layers/BaseTileLayer.js') {
      const source = `export { FakeTileLayer as default } from ${JSON.stringify(doublesUrl)}`
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
void hook

const {
  Gcj02XYZTileLayer,
  sourceTileRange,
  sourcePixelOf,
  tileLatitudeOf,
  tileLongitudeOf,
  tileXOf,
  tileYOf,
  wgs84ToGcj02,
} = await import('../src/client/gcj02-tile-layer.ts')

test('GCJ-02 tile correction round-trips WGS84 screen coordinates', () => {
  const level = 13
  const wgsX = tileXOf(116.404, level) * 256
  const wgsY = tileYOf(39.915, level) * 256
  const row = Math.floor(wgsY / 256)
  const col = Math.floor(wgsX / 256)
  const pixelX = Math.round(wgsX - col * 256)
  const pixelY = Math.round(wgsY - row * 256)
  const [longitude, latitude] = wgs84ToGcj02(
    tileLongitudeOf((col * 256 + pixelX + 0.5) / 256, level),
    tileLatitudeOf((row * 256 + pixelY + 0.5) / 256, level),
  )
  const corrected = sourcePixelOf(level, row, col, pixelX, pixelY)
  assert.ok(Math.abs(tileLongitudeOf(corrected[0] / 256, level) - longitude) < 1e-10)
  assert.ok(Math.abs(tileLatitudeOf(corrected[1] / 256, level) - latitude) < 1e-10)
})

test('GCJ-02 source range covers every requested pixel and validates tile coordinates', () => {
  const level = 13
  const wgsX = tileXOf(116.404, level) * 256
  const wgsY = tileYOf(39.915, level) * 256
  const row = Math.floor(wgsY / 256)
  const col = Math.floor(wgsX / 256)
  const range = sourceTileRange(level, row, col)
  for (const [pixelX, pixelY] of [[0, 0], [255, 255], [128, 128]]) {
    const [sourceX, sourceY] = sourcePixelOf(level, row, col, pixelX, pixelY)
    assert.ok(sourceX >= range.min.x * 256 && sourceX <= (range.max.x + 1) * 256)
    assert.ok(sourceY >= range.min.y * 256 && sourceY <= (range.max.y + 1) * 256)
  }
  assert.throws(() => sourceTileRange(level, -1, 0), RangeError)
  assert.throws(() => sourceTileRange(level, 0, 2 ** level), RangeError)
})

test('Gcj02XYZTileLayer.fetchTile closes decoded ImageBitmaps even when drawImage throws', async t => {
  const savedDocument = globalThis.document
  const savedFetch = globalThis.fetch
  const savedCreateImageBitmap = globalThis.createImageBitmap
  t.after(() => {
    if (savedDocument === undefined) delete globalThis.document
    else globalThis.document = savedDocument
    globalThis.fetch = savedFetch
    if (savedCreateImageBitmap === undefined) delete globalThis.createImageBitmap
    else globalThis.createImageBitmap = savedCreateImageBitmap
  })
  let closed = 0
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })
  globalThis.createImageBitmap = async () => ({
    width: 256,
    height: 256,
    close() { closed += 1 },
  })
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage() { throw new Error('draw boom') },
      }),
    }),
  }
  const layer = new Gcj02XYZTileLayer({ urlTemplate: 'https://example.invalid/{z}/{x}/{y}.png', title: 'GCJ02', copyright: 'test' })
  await assert.rejects(() => layer.fetchTile(13, 3098, 6743), /draw boom/)
  assert.equal(closed, 1)
})
