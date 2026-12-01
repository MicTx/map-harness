import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  SPATIAL_PYTHON_SERVICE,
  SpatialPythonError,
  apply as applyPlugin,
  createSpatialPythonService,
  name as pluginName,
  sanitizePythonEnv,
} from '../src/index.ts'

const hasPython3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

test('disabled by default and rejects execution with PYTHON_DISABLED without spawning', async () => {
  const svc = createSpatialPythonService()
  assert.equal(svc.enabled, false)
  const status = await svc.available()
  assert.deepEqual(status, { enabled: false, available: false, reason: 'disabled' })
  await assert.rejects(
    () => svc.runOp('probe', {}),
    err => err instanceof SpatialPythonError && err.code === 'PYTHON_DISABLED',
  )
})

test('sanitizePythonEnv strips credentials, tokens, and proxy settings', () => {
  const dirtyEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/tester',
    LANG: 'en_US.UTF-8',
    DEEPSEEK_API_KEY: 'sk-secret-value',
    AMAP_KEY: 'amap-secret',
    TIANDITU_API_KEY: 'tdt-secret',
    OPENAI_API_KEY: 'openai-secret',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    HTTPS_PROXY: 'http://user:pass@proxy.local:8080',
  }
  const clean = sanitizePythonEnv(dirtyEnv)
  assert.equal(clean.PATH, '/usr/bin:/bin')
  assert.equal(clean.PYTHONNOUSERSITE, '1')
  for (const forbidden of [
    'DEEPSEEK_API_KEY',
    'AMAP_KEY',
    'TIANDITU_API_KEY',
    'OPENAI_API_KEY',
    'AWS_SECRET_ACCESS_KEY',
    'HTTPS_PROXY',
  ]) {
    assert.equal(forbidden in clean, false, `${forbidden} must never pass to child env`)
  }
})

test('gracefully degrades when python binary is missing', async () => {
  const svc = createSpatialPythonService({
    enabled: true,
    pythonBin: '/nonexistent/missing-python3-bin',
  })
  const status = await svc.available()
  assert.equal(status.enabled, true)
  assert.equal(status.available, false)
  assert.equal(status.reason, 'PYTHON_NOT_AVAILABLE')
  await assert.rejects(
    () => svc.probe(),
    err => err instanceof SpatialPythonError && err.code === 'PYTHON_NOT_AVAILABLE',
  )
})

test('rejects oversized request payloads before launching child process', async () => {
  const svc = createSpatialPythonService({
    enabled: true,
    maxPayloadBytes: 1024,
  })
  await assert.rejects(
    () => svc.runOp('moran_i', { large: 'x'.repeat(2048) }),
    err => err instanceof SpatialPythonError && err.code === 'PYTHON_PAYLOAD_TOO_LARGE',
  )
})

test('enforces execution timeout and terminates hanging worker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-spatial-python-timeout-'))
  try {
    const stubBin = join(dir, 'slow-python.sh')
    writeFileSync(stubBin, '#!/bin/sh\nsleep 5\n', 'utf8')
    chmodSync(stubBin, 0o755)
    const svc = createSpatialPythonService({
      enabled: true,
      pythonBin: stubBin,
      timeoutMs: 120,
    })
    await assert.rejects(
      () => svc.probe(),
      err => err instanceof SpatialPythonError && err.code === 'PYTHON_TIMEOUT',
    )
    svc.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('live Python worker strips secrets and computes moran_i / area_sq_m / shapely buffer_union when python3 exists', { skip: !hasPython3 }, async () => {
  const svc = createSpatialPythonService({
    enabled: true,
    ambientEnv: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: process.env.LANG,
      DEEPSEEK_API_KEY: 'sk-must-not-leak',
      AMAP_WEB_KEY: 'amap-must-not-leak',
    },
  })
  const avail = await svc.available()
  assert.equal(avail.enabled, true)
  assert.equal(avail.available, true)
  const probed = await svc.probe()
  assert.match(probed.pythonVersion, /^\d+\.\d+\.\d+/)
  assert.equal(probed.envKeys.includes('DEEPSEEK_API_KEY'), false)
  assert.equal(probed.envKeys.includes('AMAP_WEB_KEY'), false)

  const area = await svc.runOp('area_sq_m', {
    ring: [
      [116.39, 39.90],
      [116.40, 39.90],
      [116.40, 39.91],
      [116.39, 39.91],
      [116.39, 39.90],
    ],
  })
  assert.ok(area.areaSqM > 800_000 && area.areaSqM < 1_100_000, `unexpected Beijing 0.01deg square area ${area.areaSqM}`)

  const moran = await svc.runOp('moran_i', {
    values: [1, 2, 10, 12],
    weights: [
      [0, 1, 0, 0],
      [1, 0, 0, 0],
      [0, 0, 0, 1],
      [0, 0, 1, 0],
    ],
  })
  assert.ok(Math.abs(moran.moranI - 0.9460916442048517) < 1e-9)

  if (probed.packages.shapely) {
    const unionRes = await svc.runOp('buffer_union', {
      distanceMeters: 250,
      features: [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [116.397, 39.908] }, properties: {} },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [116.398, 39.908] }, properties: {} },
      ],
    })
    assert.equal(unionRes.geometry.type, 'Polygon')
    assert.equal(unionRes.inputCount, 2)
  }
})

test('Cordis plugin mounts spatialPython disabled by default and cleans up on dispose', async () => {
  const root = new Context()
  root.plugin({ name: pluginName, inject: [], apply: applyPlugin }, { enabled: false })
  await new Promise(resolve => setTimeout(resolve, 10))
  const svc = root.get(SPATIAL_PYTHON_SERVICE)
  assert.ok(svc !== undefined)
  assert.equal(svc.enabled, false)
  const avail = await svc.available()
  assert.equal(avail.reason, 'disabled')
  await root.fiber.dispose()
})
