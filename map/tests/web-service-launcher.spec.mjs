import runtimeLock from '../../scripts/primary-runtime/lock.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { detectHostTarget } from '../bin/install-layout.mjs'
import { verifyWebPackage } from '../bin/web-onboarding.mjs'

const repo = join(import.meta.dirname, '../..')
const sha = value => createHash('sha256').update(value).digest('hex')

function fixture(t, name = 'map-web-launcher') {
  const root = mkdtempSync(join(tmpdir(), `${name}-`))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = detectHostTarget()
  const directory = join(root, target)
  mkdirSync(directory)
  copyFileSync(join(repo, 'map/release/start-web.sh'), join(root, 'start-web.sh'))
  chmodSync(join(root, 'start-web.sh'), 0o755)
  const service = join(directory, 'map-harness')
  writeFileSync(service, '#!/bin/sh\nprintf \'service\\n\'\nprintf \'%s\\n\' "$@"\n')
  chmodSync(service, 0o755)
  const helper = join(directory, 'map-harness-rg')
  writeFileSync(helper, 'ripgrep helper\n')
  chmodSync(helper, 0o755)
  const buildRecord = {
    format: 'map-harness-native-1',
    version: '0.1.13',
    target,
    engine: { node: `v${runtimeLock.nodeVersion}`, platform: process.platform, arch: process.arch },
    executable: 'map-harness',
    sha256: sha(readFileSync(service)),
    webService: { format: 1, mode: 'web', profile: 'map-web' },
    sourceCoreFiles: 0,
    resources: { rg: { file: 'map-harness-rg', sha256: sha(readFileSync(helper)) } },
  }
  const buildRecordPath = join(directory, 'map-harness.json')
  writeFileSync(buildRecordPath, JSON.stringify(buildRecord, null, 2) + '\n')
  const license = join(root, 'LICENSE')
  writeFileSync(license, 'license\n')
  const entries = [
    { path: 'LICENSE', role: 'license', target: null, executable: false, sha256: sha(readFileSync(license)) },
    { path: `${target}/map-harness`, role: 'service', target, executable: true, sha256: buildRecord.sha256 },
    { path: `${target}/map-harness-rg`, role: 'helper:rg', target, executable: true, sha256: buildRecord.resources.rg.sha256 },
    { path: `${target}/map-harness.json`, role: 'build-record', target, executable: false, sha256: sha(readFileSync(buildRecordPath)) },
  ]
  const writeManifest = overrides => writeFileSync(join(root, 'web-service-manifest.json'), JSON.stringify({
    format: 1,
    product: 'map-harness',
    version: '0.1.13',
    targets: [{ target, record: `${target}/map-harness.json` }],
    supportedTargets: [target],
    unsupportedTargets: [],
    files: entries,
    ...overrides,
  }, null, 2) + '\n')
  writeManifest({})
  return { root, target, service, helper, license, buildRecordPath, writeManifest, entries }
}

function launch(root, args = ['--no-open', '--port', '6425'], environment = {}) {
  return spawnSync(join(root, 'start-web.sh'), args, {
    encoding: 'utf8',
    env: { ...environment, PATH: '/usr/bin:/bin', HOME: environment.HOME },
    timeout: 30000,
  })
}

test('the POSIX launcher dispatches manage directly and forwards every other argument through onboarding', (t) => {
  const item = fixture(t, 'map-web-launcher-manage')
  const managed = launch(item.root, ['manage', 'status', '--json'])
  assert.equal(managed.status, 0, managed.stderr)
  assert.deepEqual(managed.stdout.trim().split('\n'), ['service', 'manage', 'status', '--json'])
  const web = launch(item.root, ['--no-open', '--port', '6425'])
  assert.deepEqual(web.stdout.trim().split('\n'), ['service', '--web-onboarding', '--no-open', '--port', '6425'])
})

test('the POSIX launcher verifies every package file and forwards Web arguments without Node', (t) => {
  const item = fixture(t)
  const result = launch(item.root, ['--no-onboarding', '--no-open', '--port', '6425'])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), ['service', '--web-onboarding', '--no-onboarding', '--no-open', '--port', '6425'])
  const source = readFileSync(join(repo, 'map/release/start-web.sh'), 'utf8')
  assert.equal(source.includes('\r'), false)
  assert.doesNotMatch(source, /python|node|npm|pnpm|\bdsh\b/iu)
})

test('the POSIX launcher ignores install sidecars and fails closed on ambiguous services', (t) => {
  const item = fixture(t, 'map-web-launcher-sidecar')
  try {
    writeFileSync(join(item.root, item.target, 'map-install-manifest.json'), '{}\n')
    assert.equal(launch(item.root).status, 0)
    copyFileSync(item.buildRecordPath, join(item.root, item.target, 'map-harness-other.json'))
    const result = launch(item.root)
    assert.equal(result.status, 87)
    assert.match(result.stderr, /multiple native build records/u)
  } finally { rmSync(item.root, { recursive: true, force: true }) }
})

test('the POSIX wrapper only selects a native service and leaves validation to it', (t) => {
  const item = fixture(t, 'map-web-launcher-bad-json')
  writeFileSync(join(item.root, 'web-service-manifest.json'), '{broken\n')
  assert.equal(launch(item.root).status, 0)

  const missing = fixture(t, 'map-web-launcher-missing-manifest')
  rmSync(join(missing.root, 'web-service-manifest.json'))
  assert.equal(launch(missing.root).status, 0)
})

test('the POSIX wrapper never invokes Python, including missing manifests', (t) => {
  const item = fixture(t, 'map-web-launcher-no-python')
  rmSync(join(item.root, 'web-service-manifest.json'))
  writeFileSync(item.service, '#!/bin/sh\nprintf \'%s\\n\' "$@"\n')
  chmodSync(item.service, 0o755)
  assert.equal(launch(item.root, []).stdout.trim(), '--web-onboarding')
})

test('native verification rejects missing or malformed manifests', async (t) => {
  const item = fixture(t, 'map-web-launcher-bad-json')
  writeFileSync(join(item.root, 'web-service-manifest.json'), '{broken\n')
  await assert.rejects(() => verifyWebPackage(item.root), /invalid web-service manifest/u)
  rmSync(join(item.root, 'web-service-manifest.json'))
  await assert.rejects(() => verifyWebPackage(item.root), /No such file|invalid web-service manifest/u)
})

test('native verification rejects wrong targets, versions, files and digests', async (t) => {
  const wrongTarget = fixture(t, 'map-web-launcher-target')
  wrongTarget.writeManifest({ supportedTargets: [], unsupportedTargets: [wrongTarget.target] })
  await assert.rejects(() => verifyWebPackage(wrongTarget.root), new RegExp(`does not support ${wrongTarget.target}`, 'u'))
  const wrongVersion = fixture(t, 'map-web-launcher-version')
  const record = JSON.parse(readFileSync(wrongVersion.buildRecordPath, 'utf8'))
  record.version = '0.1.12'
  writeFileSync(wrongVersion.buildRecordPath, JSON.stringify(record, null, 2) + '\n')
  await assert.rejects(() => verifyWebPackage(wrongVersion.root), /build record does not match/u)
  const missing = fixture(t, 'map-web-launcher-missing-file')
  rmSync(missing.license)
  await assert.rejects(() => verifyWebPackage(missing.root), /missing package file/u)
  const changed = fixture(t, 'map-web-launcher-changed')
  writeFileSync(changed.license, 'changed license\n')
  await assert.rejects(() => verifyWebPackage(changed.root), /verification failed for LICENSE/u)
})

test('native verification rejects duplicates, helpers and lost executable bits', async (t) => {
  const duplicate = fixture(t, 'map-web-launcher-duplicate')
  duplicate.writeManifest({ files: [...duplicate.entries, duplicate.entries.find(row => row.role === 'service')] })
  await assert.rejects(() => verifyWebPackage(duplicate.root), /duplicate manifest file/u)
  const helper = fixture(t, 'map-web-launcher-helper')
  const record = JSON.parse(readFileSync(helper.buildRecordPath, 'utf8'))
  record.resources.rg.sha256 = '0'.repeat(64)
  writeFileSync(helper.buildRecordPath, JSON.stringify(record, null, 2) + '\n')
  await assert.rejects(() => verifyWebPackage(helper.root), /build record does not match|helper rg does not match|verification failed/u)
  const permission = fixture(t, 'map-web-launcher-permission')
  chmodSync(permission.helper, 0o644)
  await assert.rejects(() => verifyWebPackage(permission.root), /not executable/u)
})

test('the POSIX wrapper does not duplicate native validation', (t) => {
  const wrongTarget = fixture(t, 'map-web-launcher-target')
  wrongTarget.writeManifest({ supportedTargets: [], unsupportedTargets: [wrongTarget.target] })
  assert.equal(launch(wrongTarget.root).status, 0)

  const wrongVersion = fixture(t, 'map-web-launcher-version')
  const record = JSON.parse(readFileSync(wrongVersion.buildRecordPath, 'utf8'))
  record.version = '0.1.12'
  writeFileSync(wrongVersion.buildRecordPath, JSON.stringify(record, null, 2) + '\n')
  assert.equal(launch(wrongVersion.root).status, 0)

  const missingFile = fixture(t, 'map-web-launcher-missing-file')
  rmSync(missingFile.license)
  assert.equal(launch(missingFile.root).status, 0)

  const changed = fixture(t, 'map-web-launcher-changed')
  writeFileSync(changed.license, 'changed license\n')
  assert.equal(launch(changed.root).status, 0)
})

test('the POSIX wrapper leaves duplicate and helper checks to the native verifier', (t) => {
  const duplicate = fixture(t, 'map-web-launcher-duplicate')
  duplicate.writeManifest({ files: [...duplicate.entries, duplicate.entries.find(row => row.role === 'service')] })
  assert.equal(launch(duplicate.root).status, 0)

  const helperMismatch = fixture(t, 'map-web-launcher-helper')
  const record = JSON.parse(readFileSync(helperMismatch.buildRecordPath, 'utf8'))
  record.resources.rg.sha256 = '0'.repeat(64)
  writeFileSync(helperMismatch.buildRecordPath, JSON.stringify(record, null, 2) + '\n')
  assert.equal(launch(helperMismatch.root).status, 0)
})

test('start-web.sh supports Linux:arm64 and resolves physical script directory via pwd -P', { skip: process.platform === 'win32' ? 'POSIX launcher execution' : false }, (t) => {
  const item = fixture(t, 'map-web-launcher-arm64')
  const linuxDir = join(item.root, 'linux-arm64')
  mkdirSync(linuxDir, { recursive: true })
  const svc = join(linuxDir, 'map-harness')
  writeFileSync(svc, '#!/bin/sh\nprintf "linux-arm64:%s\\n" "$*"\n', { mode: 0o755 })
  writeFileSync(join(linuxDir, 'map-harness.json'), '{}\n')

  const linkDir = join(item.root, 'linked')
  symlinkSync(item.root, linkDir, 'dir')
  const binDir = join(item.root, 'fake-bin')
  mkdirSync(binDir)
  writeFileSync(join(binDir, 'uname'), '#!/bin/sh\nif [ "${1:-}" = "-s" ]; then echo Linux; else echo arm64; fi\n', { mode: 0o755 })

  const result = spawnSync(join(linkDir, 'start-web.sh'), ['--no-open'], {
    encoding: 'utf8',
    env: { PATH: `${binDir}:/usr/bin:/bin` },
    timeout: 30000,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'linux-arm64:--web-onboarding --no-open')
})

test('Windows launchers use PowerShell and preserve CRLF or LF conventions', () => {
  const cmd = readFileSync(join(repo, 'map/release/start-web.cmd'), 'utf8')
  const ps1 = readFileSync(join(repo, 'map/release/start-web.ps1'), 'utf8')
  assert.equal(cmd.split('\n').slice(0, -1).every(line => line.endsWith('\r')), true)
  assert.equal(ps1.includes('\r'), false)
  assert.match(cmd, /-NoProfile -ExecutionPolicy Bypass/u)
  assert.match(ps1, /\$args\[0\] -eq 'manage'/u)
  assert.doesNotMatch(ps1, /python|node|npm|pnpm|\bdsh\b/iu)
})
