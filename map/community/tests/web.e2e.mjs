/** Exercise the exported bundle in an isolated DSH Web profile using a local Messages stream. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { stage } from '../release.mjs'

const root = resolve(import.meta.dirname, '../../..')
const cli = process.env.DSH_TEST_CLI || join(root, 'apps/cli/lib/bin.js')
const { chromium } = createRequire(join(root, 'apps/web/package.json'))('playwright')
const line = {
  type: 'Feature', properties: { name: 'Trail' },
  geometry: { type: 'LineString', coordinates: [[120.137, 30.25], [120.15, 30.255], [120.157, 30.247]] },
}

function replay(tool) {
  const args = { layers: [{ name: 'Walk', features: [line] }] }
  const events = [
    { type: 'message_start', message: { id: 'map-test', model: 'mock', usage: { input_tokens: 4, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: tool
      ? { type: 'tool_use', id: 'map1', name: 'map_view', input: {} }
      : { type: 'text', text: 'Map ready' } },
    ...(tool ? [{ type: 'content_block_delta', index: 0, delta: {
      type: 'input_json_delta', partial_json: JSON.stringify(args),
    } }] : []),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 15 } },
    { type: 'message_stop' },
  ]
  return events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const closed = once(child, 'close')
  child.kill()
  const timer = setTimeout(() => child.kill('SIGKILL'), 8000)
  try { await closed } finally { clearTimeout(timer) }
}

function ready(child) {
  return new Promise((resolveReady, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error('DSH Web startup timeout')), 45000)
    child.once('error', reject)
    child.once('exit', () => {
      clearTimeout(timer)
      reject(new Error('DSH Web exited before startup'))
    })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      output = (output + chunk).slice(-4096)
      const url = /dsh web: (http:\/\/[^\s]+)\s/.exec(output)?.[1]
      if (url) {
        clearTimeout(timer)
        resolveReady(url)
      }
    })
  })
}

test('install, render a measured map, hide a layer, reload and uninstall', async () => {
  const home = mkdtempSync(join(tmpdir(), 'map-web-'))
  const env = { PATH: process.env.PATH, HOME: home, DSH_HOME: join(home, 'dsh'), DSH_AGENTS_HOME: join(home, 'agents') }
  const profile = join(env.DSH_HOME, 'profiles/web/package.json')
  const bundles = () => JSON.parse(readFileSync(profile, 'utf8')).dsh.profile.bundles
  function plugin(...args) {
    execFileSync(process.execPath, [cli, 'plugin', '--profile', 'web', ...args],
      { cwd: home, env, timeout: 90000, stdio: 'pipe' })
  }
  let invoked = false
  let measured = false
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const input = JSON.parse(body)
      const names = input.tools?.map(tool => tool.name) ?? []
      const tool = !invoked && names.includes('map_view') && names.includes('map_search')
      if (tool) invoked = true
      else if (invoked && body.includes('lengthKm')) measured = true
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(replay(tool))
    })
  })
  try {
    const dir = join(home, 'bundle')
    stage(dir)
    plugin('add', process.env.DSH_TEST_INSTALL || 'file:' + dir)
    const installed = bundles()
    assert.deepEqual(installed.slice(-1), ['dsh-plugin-map'])
    assert.ok(installed.includes('@deepseek-ai/dsh-web-app'))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const child = spawn(process.execPath, [
      cli, 'web', '--patch', join(root, 'apps/web/tests/pin-browse-picker.overlay.yml'), '--no-open', '--port', '0',
    ], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...env, DEEPSEEK_API_KEY: 'keyless-web-test', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    } })
    try {
      const url = await ready(child)
      const browser = await chromium.launch()
      try {
        const errors = []
        const page = await browser.newPage({ locale: 'en-US' })
        page.on('pageerror', error => errors.push(error.name))
        await page.goto(url)
        const composer = page.locator('[contenteditable=true]').first()
        await composer.waitFor()
        await page.getByRole('button', { name: 'Continue', exact: true }).click()
        await composer.click()
        await page.keyboard.insertText('Draw the walk')
        assert.match(await composer.innerText(), /Draw the walk/)
        await page.keyboard.press('Enter')
        const map = page.locator('[data-turn-tail] .dpm-map')
        await map.waitFor({ timeout: 16000 }).catch(error => {
          throw new Error('Map missing. Tool invoked=' + invoked + ', measured=' + measured + ', errors=' + errors.join(','), { cause: error })
        })
        assert.ok(measured)
        assert.match(await map.innerText(), /Length [0-9.]+ km/)
        await map.getByRole('button', { name: 'Zoom in' }).click()
        assert.match(await map.innerText(), /2×/)
        const layer = map.locator('.dpm-layers button')
        await layer.click()
        assert.equal(await layer.getAttribute('aria-pressed'), 'false')
        await page.reload()
        await map.waitFor()
        assert.equal(await layer.getAttribute('aria-pressed'), 'true')
        assert.deepEqual(errors, [])
      } finally { await browser.close() }
    } finally { await stop(child) }
    plugin('remove', 'dsh-plugin-map')
    assert.deepEqual(bundles(), installed.slice(0, -1))
  } finally {
    server.closeAllConnections()
    if (server.listening) await new Promise(resolveClose => server.close(resolveClose))
    rmSync(home, { recursive: true, force: true })
  }
})
