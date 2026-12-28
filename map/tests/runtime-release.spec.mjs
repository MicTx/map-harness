/**
 * Runtime release gates: the shared privacy rule every published artifact
 * uses, the product version source behind client builds and release tags,
 * the setup script's argument and Node checks, the mirror order, and
 * the Windows launchers' CRLF form. Runs on a clean checkout; no build.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { filterPublicSources, packRuntime, publicReleaseInputs } from '../bin/pack-runtime.mjs'
import { assertCommunityEnvironment, assertReleaseVersion, isPrivate, MAX_GIT_OUTPUT_BYTES, PUBLIC_SNAPSHOT_FIXTURES, readProductVersion, recordPublicBuild } from '../bin/public-release-privacy.mjs'
import { MIRRORS, nodeSupported, parseArgs } from '../bin/setup.mjs'
import { assertRuntimeContent, isDevelopmentFile, runtimeBytes, runtimePackageManifests, runtimeTrackedFiles } from '../bin/release-content.mjs'

const mapRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const repo = join(mapRoot, '..')

test('only real package locations can contribute build output', () => {
  assert.deepEqual(runtimePackageManifests(['map/tools/package.json', 'packages/core/agent/package.json', 'snapshots/example/workspace/plugin/package.json', 'map/tools/tests/fixture/package.json']), ['map/tools/package.json', 'packages/core/agent/package.json'])
})

test('runtime root manifest preserves dependency resolution and removes developer lifecycle commands', () => {
  const bytes = readFileSync(join(repo, 'package.json'))
  const before = JSON.parse(bytes)
  const after = JSON.parse(runtimeBytes('package.json', bytes))
  assert.equal(after.scripts, undefined)
  const { scripts, ...expected } = before
  assert.deepEqual(after, expected)
  assert.ok(scripts.postinstall.includes('install-lefthook'))
  assert.deepEqual(runtimeBytes('packages/app/package.json', bytes), bytes)
})

test('runtime selection excludes source and development files while preserving install resources', () => {
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: MAX_GIT_OUTPUT_BYTES })
  assert.equal(listed.status, 0)
  const { published } = filterPublicSources(listed.stdout.split('\0').filter(Boolean))
  const files = runtimeTrackedFiles(repo, published)
  for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'map/bin/setup.mjs', 'map/bin/native-prebuilds.mjs', 'map/bin/map-harness.mjs', 'map/profiles/map-web/cordis.patch.yml', 'map/profiles/map-web/presets/map-analyst.patch.yml', 'map/presets/map-analyst/agent.cordis.yml', 'packages/core/agent/locale/en.json', 'packages/subprocess/subprocess-local/scripts/ensure-spawn-helper.mjs']) {
    assert.ok(files.includes(file), file)
  }
  for (const file of ['map/tools/src/index.ts', 'map/bin/publish-release.mjs', 'scripts/build.ts', 'map/docs/engineering.md', 'packages/core/agent/tests/agent.spec.ts']) assert.ok(!files.includes(file), file)
  assert.ok(files.every(file => !isDevelopmentFile(file)))
})

test('staged runtime rejects disguised source files and inline maps', t => {
  const root = mkdtempSync(join(tmpdir(), 'map-source-refusal-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of ['lib/hidden.ts', 'lib/types/index.d.ts', 'lib/chunk.js.map', 'lib/probe.spec.js']) {
    assert.throws(() => assertRuntimeContent(root, [file]), /development source/u)
  }
  assert.equal(isDevelopmentFile('map/spatial-storage/lib/types/index.js'), false)
  for (const [file, content] of [['chunk.js', '//# sourceMappingURL=data:application/json;base64,AAAA'], ['style.css', '/*# sourceMappingURL=data:application/json;base64,AAAA */'], ['data.json', '{"sourcesContent":["private source"]}']]) {
    writeFileSync(join(root, file), content)
    assert.throws(() => assertRuntimeContent(root, [file]), /embedded source map/u)
  }
})

test('the privacy rule drops every .env* file at any depth, including value-free templates', () => {
  for (const path of ['.env', 'apps/x/.env', '.env.local', '.env.example', 'apps/desktop/.env.macos.example', 'apps/desktop/config/windows-packaging/production.env.example', 'map/tools/.env.production', '.spec/a.md', '.claude/settings.json', 'user/s.jsonl', 'logs/a.log', '.github/workflows/ci.yml', '.github/workflows/privacy-probe.yml', 'map/docs/github-release.md', 'packages/app/.spec/state.json', 'snapshots/session/w/workspace/.agents/AGENTS.md', 'packages/webworker/tests/fixtures/workspace/.claude/settings.json', 'map/tools/.pi/cache.bin', 'packages/deep/.codex/notes.md', 'packages/nested/.zcode/config.json', 'packages/app/.cursor/rules.md', 'packages/app/.paseo/state.json', 'packages/app/.env.production', 'packages/deep/.github/workflows/ci.yml']) {
    assert.equal(isPrivate(path), true, path)
  }
  for (const path of ['map/bin/setup.mjs', 'docs/env.md', 'map/.envoy/readme.md', '.github/review-ownership/README.md', 'map/docs/engineering.md', 'map/docs/release-install-guide.md', 'docs/user/develop/basic/index.md', 'packages/app/workflows/build.yml', 'website/logs-guide.md']) {
    assert.equal(isPrivate(path), false, path)
  }
})

test('session data and replay material stay private outside the top-level snapshot tree too', () => {
  for (const path of ['snapshots/session/map-analyst-turn/session.v4.jsonl', 'snapshots/session/map-analyst-turn/writer.expected.jsonl',
    'snapshots/web/map-use-session/tool-schemas.expected.json', 'snapshots/session/headless.snapshot.ts', 'snapshots/acp/escalation-approved/cordis.yml',
    'scripts/snapshots/python-sdk-single-exe/restart/requests.json',
    'packages/experimental/webworker-runtime/tests/fixtures/vfs-example/home/storages/session_projcache.json',
    'apps/cli/tests/profiles/acp/tests/goal-expected/goal-wrapup/input.json',
    'apps/cli/tests/profiles/headless/tests/expected/goal-tools/input.json',
    'packages/test-support/session-snapshot/tests/fixtures/record-suite/rec-pin/system-prompt.expected.md',
    'apps/web/tests/fixtures/model-badge/session.v4.jsonl', 'map/tests/unknown/events.jsonl.zstd', 'sessions/workspace/session/metadata.json',
    'map/tests/unknown/request.ndjson', 'apps/web/tests/expected/steer-all/replay.override.json']) {
    assert.equal(isPrivate(path), true, path)
  }
  assert.equal(PUBLIC_SNAPSHOT_FIXTURES.size, 6)
  for (const path of PUBLIC_SNAPSHOT_FIXTURES) assert.equal(isPrivate(path), false, path)
  for (const path of ['manager.ts', 'service.ts', 'history-records.ts']) {
    const source = `packages/api/session-controller/src/client/sessions/${path}`
    assert.equal(isPrivate(source), false, source)
  }
  assert.equal(isPrivate('map/arcgis-mcp/tests/fixtures/layer-workbench/roads.shp.zip'), false)
})

test('every tracked path is either private or on the public source allowlist', () => {
  const listed = spawnSync('git', ['-c', 'core.quotepath=false', 'ls-files'], { cwd: repo, encoding: 'utf8', maxBuffer: MAX_GIT_OUTPUT_BYTES })
  assert.equal(listed.status, 0, listed.stderr)
  const tracked = listed.stdout.split('\n').filter(file => file.length > 0)
  assert.ok(tracked.length > 1000, 'the repository file list is present')
  const { published, excluded } = filterPublicSources(tracked)
  assert.equal(published.length + excluded.length, tracked.length)
  // Root-level agent state is tracked but never publishable.
  assert.ok(excluded.includes('.spec/specs/archive/README.md') || excluded.some(file => file.startsWith('.spec/')))
  assert.ok(published.includes('README.md') && published.includes('map/bin/publish-release.mjs'))
})

test('the product version source is public environment and feeds the build entry', () => {
  const product = readProductVersion(join(mapRoot, '..'))
  assert.match(product, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u, 'committed version.json names a release version')
  assertCommunityEnvironment({ DSH_CLIENT_VERSION: product })
  const buildWeb = readFileSync(join(mapRoot, 'bin', 'build-web.mjs'), 'utf8')
  assert.ok(buildWeb.includes('DSH_CLIENT_VERSION: readProductVersion(root)'), 'build-web injects the product version')
  const publisher = readFileSync(join(mapRoot, 'bin', 'publish-release.mjs'), 'utf8')
  assert.ok(publisher.includes('assertReleaseVersion('), 'publisher validates the requested tag against the version source')
})

test('release requests must cite the committed product version', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'map-product-version-'))
  try {
    mkdirSync(join(fixture, 'map', 'release'), { recursive: true })
    writeFileSync(join(fixture, 'map', 'release', 'version.json'), '{"version":"0.1.10"}\n')
    assert.equal(readProductVersion(fixture), '0.1.10')
    assertReleaseVersion(fixture, 'v0.1.10')
    assert.throws(() => assertReleaseVersion(fixture, 'v0.1.11'), /does not match the product version/)
    writeFileSync(join(fixture, 'map', 'release', 'version.json'), '{"version":"0.1"}\n')
    assert.throws(() => readProductVersion(fixture), /must carry/)
    writeFileSync(join(fixture, 'map', 'release', 'version.json'), 'not json')
    assert.throws(() => readProductVersion(fixture), /missing or unreadable/)
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('setup accepts only http(s) registries and reads MAPHARNESS_REGISTRY', () => {
  assert.deepEqual(parseArgs(['--registry', 'https://r.example/npm'], {}), { registry: 'https://r.example/npm', check: false })
  assert.deepEqual(parseArgs(['--check'], { MAPHARNESS_REGISTRY: ' https://m.example ' }), { registry: 'https://m.example', check: true })
  assert.deepEqual(parseArgs([], {}), { registry: undefined, check: false })
})

test('setup supports exactly the workspace Node engines range', () => {
  assert.equal(JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).engines.node, '^24.22.3 || >=26.13.1')
  for (const version of ['24.22.3', '24.23.0', '26.13.1', '26.14.0', '27.0.0']) assert.equal(nodeSupported(version), true, version)
  for (const version of ['20.18.0', '22.19.0', '22.20.1', '23.5.0', '24.0.0', '24.22.2', '25.2.1', '26.0.0', '26.13.0', '26.13.1-rc.1']) assert.equal(nodeSupported(version), false, version)
})

test('the mirror order tries mainland China mirrors before the official registry', () => {
  assert.deepEqual(MIRRORS.map(mirror => mirror.url), [
    'https://registry.npmmirror.com',
    'https://mirrors.cloud.tencent.com/npm',
    'https://registry.npmjs.org',
  ])
})

test('Windows launchers keep CRLF line endings and the shell launchers are LF', () => {
  for (const name of ['install.cmd', 'start.cmd']) {
    const text = readFileSync(join(mapRoot, 'release', name), 'utf8')
    assert.equal(text.split('\n').slice(0, -1).every(line => line.endsWith('\r')), true, name)
  }
  for (const name of ['install.sh', 'start.sh']) {
    assert.equal(readFileSync(join(mapRoot, 'release', name), 'utf8').includes('\r'), false, name)
  }
})

test('packRuntime writes deterministic UTF-8 ZIP with POSIX permissions without requiring zip on PATH', { skip: process.platform === 'win32' ? 'POSIX PATH/mode fixture' : false }, t => {
  const root = mkdtempSync(join(tmpdir(), 'map-pack-runtime-fflate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
  for (const file of ['apps/cli/lib/bin.js', 'apps/web/dist/index.html', 'map/map-container/lib/client.js', 'map/tools/lib/index.js', 'native/system/packages/entry/lib/index.js']) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), '// fixture\n')
  }
  mkdirSync(join(root, 'map/client-ui-brand/lib'), { recursive: true })
  writeFileSync(join(root, 'map/client-ui-brand/package.json'), '{"name":"@map-harness/client-ui-brand","type":"module"}\n')
  writeFileSync(join(root, 'map/client-ui-brand/lib/说明.js'), 'export {};\n')
  mkdirSync(join(root, 'map/release'), { recursive: true })
  for (const file of ['install.cmd', 'install.sh', 'start.cmd', 'start.sh']) {
    const path = join(root, 'map/release', file)
    writeFileSync(path, 'fixture\n')
    if (file.endsWith('.sh')) chmodSync(path, 0o755)
  }
  const tracked = ['map/client-ui-brand/package.json']
  const publicEnv = { DSH_CLIENT_MAP_ORG_NAME: '', DSH_CLIENT_TITLE: 'Map Harness · 社区版' }
  recordPublicBuild(root, publicReleaseInputs(root, tracked), publicEnv, tracked)

  const fakeBin = join(root, 'bin')
  mkdirSync(fakeBin)
  // GNU tar delegates compression to gzip. Keep the ZIP tool unavailable.
  for (const command of ['tar', 'gzip']) {
    const path = spawnSync('which', [command], { encoding: 'utf8' }).stdout.trim()
    assert.ok(path.length > 0, `${command} must exist on host`)
    symlinkSync(path, join(fakeBin, command))
  }
  writeFileSync(join(fakeBin, 'zip'), '#!/bin/sh\necho "zip must not be called" >&2\nexit 16\n', { mode: 0o755 })

  const previousPath = process.env.PATH
  const out = join(root, 'out')
  process.env.PATH = fakeBin
  let packed
  try {
    packed = packRuntime({ root, version: 'v0.0.0', out, tracked })
  } finally {
    process.env.PATH = previousPath
  }
  const zipBytes = readFileSync(packed.zip)
  const end = zipBytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.notEqual(end, -1)
  let pos = zipBytes.readUInt32LE(end + 16)
  let sawUtf8 = false
  let sawExecSh = false
  for (let count = zipBytes.readUInt16LE(end + 10); count > 0; count -= 1) {
    assert.equal(zipBytes.readUInt32LE(pos), 0x02014b50)
    const flags = zipBytes.readUInt16LE(pos + 8)
    const nameLen = zipBytes.readUInt16LE(pos + 28)
    const extraLen = zipBytes.readUInt16LE(pos + 30)
    const commentLen = zipBytes.readUInt16LE(pos + 32)
    const name = zipBytes.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    assert.equal(extraLen, 0, `unexpected extra field on ${name}`)
    if (name.endsWith('说明.js')) {
      assert.notEqual(flags & 0x800, 0, 'UTF-8 bit 0x800 must be set')
      sawUtf8 = true
    }
    if (name.endsWith('.sh')) {
      const attrs = zipBytes.readUInt32LE(pos + 38) >>> 16
      assert.notEqual(attrs & 0o111, 0, `executable mode missing on ${name}`)
      sawExecSh = true
    }
    pos += 46 + nameLen + extraLen + commentLen
  }
  assert.equal(sawUtf8, true)
  assert.equal(sawExecSh, true)
})
