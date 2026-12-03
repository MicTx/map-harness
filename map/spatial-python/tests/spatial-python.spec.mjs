import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  Config as pluginConfigSchema,
  SPATIAL_PYTHON_SERVICE,
  SpatialPythonError,
  apply as applyPlugin,
  createSpatialPythonService,
  name as pluginName,
  sanitizePythonEnv,
} from '../src/index.ts'

const hasPython3 = spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

function writeNodeStub(dir, name, jsSource) {
  const jsPath = join(dir, `${name}.mjs`)
  writeFileSync(jsPath, jsSource, 'utf8')
  if (process.platform === 'win32') {
    const cmdPath = join(dir, `${name}.cmd`)
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8')
    return cmdPath
  }
  const shPath = join(dir, `${name}.mjs`)
  writeFileSync(shPath, `#!${process.execPath}\n${jsSource}`, 'utf8')
  chmodSync(shPath, 0o755)
  return shPath
}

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
    'HOME',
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
    const pidFile = join(dir, 'child.pid')
    // Ignore SIGTERM so close() must escalate to SIGKILL even inside the 100ms grace window.
    const stubBin = writeNodeStub(
      dir,
      'slow-python',
      `import { writeFileSync } from 'node:fs'\nprocess.on('SIGTERM', () => {})\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid))\nsetInterval(() => {}, 1000)\n`,
    )
    const svc = createSpatialPythonService({
      enabled: true,
      pythonBin: stubBin,
      timeoutMs: 80,
    })
    await assert.rejects(
      () => svc.probe(),
      err => err instanceof SpatialPythonError && err.code === 'PYTHON_TIMEOUT',
    )
    await svc.close()
    await assert.rejects(
      () => svc.probe(),
      err => err instanceof SpatialPythonError && err.code === 'PYTHON_EXECUTION_FAILED',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enforces maxStdoutBytes, non-JSON output, non-zero exit, invalid timeoutMs, and unserializable payloads', async () => {
  const err = new SpatialPythonError('PYTHON_DISABLED', 'disabled')
  assert.ok(err instanceof HarnessError)
  assert.equal(err.name, 'SpatialPythonError')
  assert.equal(err.code, 'PYTHON_DISABLED')

  const dir = mkdtempSync(join(tmpdir(), 'dsh-spatial-python-edges-'))
  try {
    const noisyBin = writeNodeStub(dir, 'noisy', `process.stdout.write('x'.repeat(2048))\n`)
    const noisySvc = createSpatialPythonService({ enabled: true, pythonBin: noisyBin, maxStdoutBytes: 512 })
    await assert.rejects(
      () => noisySvc.probe(),
      e => e instanceof SpatialPythonError && e.code === 'PYTHON_INVALID_OUTPUT',
    )
    await noisySvc.close()

    const badJsonBin = writeNodeStub(dir, 'bad-json', `process.stdout.write('not-json')\n`)
    const badJsonSvc = createSpatialPythonService({ enabled: true, pythonBin: badJsonBin })
    await assert.rejects(
      () => badJsonSvc.probe(),
      e => e instanceof SpatialPythonError && e.code === 'PYTHON_INVALID_OUTPUT',
    )
    await badJsonSvc.close()

    const failExitBin = writeNodeStub(dir, 'fail-exit', `process.stderr.write('boom'); process.exit(2)\n`)
    const failExitSvc = createSpatialPythonService({ enabled: true, pythonBin: failExitBin })
    await assert.rejects(
      () => failExitSvc.probe(),
      e => e instanceof SpatialPythonError && e.code === 'PYTHON_INVALID_OUTPUT',
    )
    await failExitSvc.close()

    const okBin = writeNodeStub(dir, 'ok', `process.stdout.write('{"ok":true,"result":{}}')\n`)
    const okSvc = createSpatialPythonService({ enabled: true, pythonBin: okBin })
    await assert.rejects(
      () => okSvc.runOp('probe', {}, { timeoutMs: Number.NaN }),
      e => e instanceof SpatialPythonError && e.code === 'PYTHON_EXECUTION_FAILED',
    )
    const circular = {}
    circular.self = circular
    await assert.rejects(
      () => okSvc.runOp('probe', circular),
      e => e instanceof SpatialPythonError && e.code === 'PYTHON_EXECUTION_FAILED',
    )
    await okSvc.close()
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

  await assert.rejects(
    () => svc.runOp('moran_i', {
      values: [1, Number.NaN, 3],
      weights: [[0, 1, 0], [1, 0, 1], [0, 1, 0]],
    }),
    err => err instanceof SpatialPythonError && err.code === 'PYTHON_EXECUTION_FAILED',
  )
})

test('Cordis plugin mounts spatialPython disabled by default and cleans up on dispose', async () => {
  assert.throws(() => pluginConfigSchema({ pythonBin: '   ' }))
  assert.throws(() => pluginConfigSchema({ timeoutMs: 150.5 }))

  const root = new Context()
  await root.plugin({ name: pluginName, inject: [], apply: applyPlugin }, { enabled: false })
  const svc = root.get(SPATIAL_PYTHON_SERVICE)
  assert.ok(svc !== undefined)
  assert.equal(svc.enabled, false)
  const avail = await svc.available()
  assert.equal(avail.reason, 'disabled')
  await root.fiber.dispose()

  const dir = mkdtempSync(join(tmpdir(), 'dsh-spatial-python-dispose-'))
  try {
    const exitFlag = join(dir, 'exited')
    const stubBin = writeNodeStub(
      dir,
      'dispose-wait',
      `import { writeFileSync } from 'node:fs'\nsetTimeout(() => {\n  writeFileSync(${JSON.stringify(exitFlag)}, '1')\n}, 5000)\n`,
    )
    const activeCtx = new Context()
    await activeCtx.plugin({ name: pluginName, inject: [], apply: applyPlugin }, {
      enabled: true,
      pythonBin: stubBin,
      timeoutMs: 10_000,
    })
    const activeSvc = activeCtx.get(SPATIAL_PYTHON_SERVICE)
    assert.ok(activeSvc !== undefined)
    const pending = activeSvc.probe()
    const rejection = assert.rejects(
      () => pending,
      err => err instanceof SpatialPythonError && err.code === 'PYTHON_EXECUTION_FAILED',
    )
    await activeCtx.fiber.dispose()
    await rejection
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
