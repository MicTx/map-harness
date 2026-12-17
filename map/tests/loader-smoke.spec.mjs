/**
 * Real-Loader composition smoke for the map-web distribution: boots the
 * upstream launcher through the map wrapper (keyless `--dump-config` path),
 * asserts the composed rows, and proves the two startup fast-fail paths —
 * missing built artifacts and presentation-mode escape. Requires upstream
 * `pnpm run build` (apps/cli) so the launcher resolves; every case uses a
 * throwaway MAPHARNESS_HOME.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stageApplicationHelpers } from '../bin/application-helpers.mjs'
import { externalMapEnvironment } from '../bin/instance-preload.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const wrapper = join(repoRoot, 'map', 'bin', 'map-harness.mjs')

/** Run the wrapper once and capture the composed output. */
function runWrapper(args, env) {
  const result = spawnSync(process.execPath, [wrapper, ...args], {
    encoding: 'utf8', env: { ...externalMapEnvironment(process.env), ...env },
    cwd: repoRoot, timeout: 30000,
  })
  assert.equal(result.error, undefined, result.stderr)
  assert.equal(result.signal, null, result.stderr)
  return result
}

/** `--dump-config` row block for one row id, comments and all. */
function rowBlock(dump, id) {
  const lines = dump.split('\n')
  const start = lines.findIndex(line => line === `- id: ${id}`)
  assert.ok(start !== -1, `dump-config has no row "${id}"`)
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('- id: ') || lines[i].startsWith('# ==')) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

test('wrapper preparation initializes the Map profile and diagnostics compose it without further data writes', () => {
  const home = mkdtempSync(join(tmpdir(), 'map-loader-smoke-'))
  try {
    const prepared = runWrapper(['--prepare'], { MAPHARNESS_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED' })
    assert.equal(prepared.status, 0, prepared.stderr)
    const marker = readFileSync(join(home, 'map-instance.json'))
    const record = readFileSync(join(home, 'map-run/instance.json'))
    const result = runWrapper(['--dump-config'], { MAPHARNESS_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED' })
    assert.deepEqual(readFileSync(join(home, 'map-instance.json')), marker)
    assert.deepEqual(readFileSync(join(home, 'map-run/instance.json')), record)
    assert.equal(existsSync(join(home, 'profiles/map-web/cordis.yml')), false)
    assert.equal(existsSync(join(home, 'schedules')), false)
    assert.equal(result.status, 0, `dump-config failed: ${result.stderr}`)
    const dump = result.stdout
    assert.match(dump, /# == @map-harness\/map-web/)

    const mapSection = dump.slice(dump.indexOf('# == @map-harness/map-web'))
    for (const row of ['map-client-ui-brand', 'map-lbs-keyring', 'map-ui-settings-lbs', 'map-container', 'map-cua', 'arcgis-mcp', 'map-tool-runtime', 'spatial-observability', 'spatial-perf', 'spatial-catalog', 'spatial-context', 'spatial-context-agent-fallback', 'spatial-accessibility', 'spatial-collab', 'spatial-connect', 'spatial-python']) {
      assert.match(mapSection, new RegExp(`^- id: ${row}\\n  name: '@map-harness/`, 'm'), `map bundle section lacks row ${row}`)
    }

    assert.match(rowBlock(dump, 'ui-brand-official'), /disabled: true/, 'the official brand row must stay disabled')
    assert.match(rowBlock(dump, 'ui-sidebar-terminal'), /disabled: true/, 'terminal tab must stay disabled')
    assert.match(rowBlock(dump, 'ui-sidebar-browser'), /disabled: true/, 'browser tab must stay disabled')

    assert.match(rowBlock(dump, 'tool-registry-native'), /disabled: true/, 'the map profile disables the default native executor in favor of map-tool-runtime')
    assert.match(rowBlock(dump, 'tool-registry-ptc'), /disabled: true/, 'the map profile keeps the root PTC executor disabled')
    assert.match(rowBlock(dump, 'agent-team'), /defaultEnabled: true/, 'the map profile enables agent-team by default')
    const toolRuntimeRow = rowBlock(dump, 'map-tool-runtime')
    assert.match(toolRuntimeRow, /name: '@map-harness\/tool-runtime'/, 'the map profile mounts @map-harness/tool-runtime')
    assert.match(toolRuntimeRow, /exposureMode: progressive/, 'the map profile configures progressive tool exposure')
    // The P0b catalog store lives under the harness home via the Loader's
    // home-path helper, never a repo or cwd-relative default.
    const catalogRow = rowBlock(dump, 'spatial-catalog')
    assert.match(catalogRow, /root: !!js dshHomePath\('spatial-store'\)/, 'the catalog store root resolves through the home helper')
    const accessibilityRow = rowBlock(dump, 'spatial-accessibility')
    assert.match(accessibilityRow, /root: !!js dshHomePath\('accessibility-store'\)/, 'the run store root resolves through the home helper')
    assert.doesNotMatch(accessibilityRow, /disabled:/, 'the road-network row stays mounted so a stored LBS key reaches it without a restart')
    assert.match(accessibilityRow, /provider: tianditu-road-network/, 'the road-network lane stays declared unconditionally')

    // Profile init side effects the launcher relies on at next real boot.
    const profileDir = join(home, 'profiles', 'map-web')
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    assert.deepEqual(manifest.dsh.profile.bundles, [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@map-harness/map-web',
    ])
    // The full wrapper link set, one name per composed map package — kept in
    // lockstep with MAP_PACKAGES in `map/bin/map-harness.mjs` (the topology
    // gate cross-checks that table against the build aggregate and patch rows).
    const linkedPackages = [
      'map-web', 'client-ui-brand', 'lbs-keyring', 'ui-settings-lbs', 'map-layers', 'map-container', 'map-cua', 'tool-runtime', 'arcgis-mcp', 'map-tools',
      'spatial-storage', 'spatial-realtime', 'spatial-scale', 'spatial-catalog',
      'spatial-context', 'spatial-accessibility', 'spatial-statistics',
      'spatial-decision', 'spatial-viz', 'spatial-collab', 'spatial-terrain',
      'spatial-perf', 'spatial-observability', 'spatial-connect', 'spatial-python',
    ]
    const scopeDir = join(profileDir, 'node_modules', '@map-harness')
    assert.deepEqual(
      readdirSync(scopeDir).sort(),
      [...linkedPackages].sort(),
      'the profile link set must match the composed map packages exactly (no missing, no extra)',
    )
    for (const name of linkedPackages) {
      assert.ok(existsSync(join(scopeDir, name)), `profile link @map-harness/${name} missing`)
    }
    const preset = readFileSync(join(home, '.agent-presets', 'map-analyst', 'agent.cordis.yml'), 'utf8')
    assert.doesNotMatch(preset, /'@map-harness\/map-tools\/mcp'/)
    assert.match(preset, /'@map-harness\/spatial-context\/agent'/, 'the preset must mount the spatial-context pre-step listener')
    assert.match(preset, /'@deepseek-ai\/dsh-tool-jobs'/, 'the installed preset must mount tool-jobs')
    assert.match(preset, /id: delegation/, 'the installed preset must mount delegation group')
    assert.match(preset, /'@deepseek-ai\/dsh-tool-subagent'/, 'the installed preset must mount tool-subagent')
    assert.match(preset, /'@deepseek-ai\/dsh-workflow-ptc'/, 'the installed preset must mount workflow-ptc')
    assert.match(preset, /'@deepseek-ai\/dsh-tool-workflow'/, 'the installed preset must mount tool-workflow')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('the composed preset roster enables preset-ptc and agent-team while keeping root native', () => {
  const home = mkdtempSync(join(tmpdir(), 'map-loader-roster-'))
  try {
    const result = runWrapper(['--dump-config'], { MAPHARNESS_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED' })
    assert.equal(result.status, 0, `dump-config failed: ${result.stderr}`)
    const dump = result.stdout

    // The registry default stays the map analyst preset; map-tool-runtime owns
    // native-compatible orchestrated execution while on-demand map_run_code,
    // workflow, and preset-ptc coexist alongside agent-team.
    assert.match(rowBlock(dump, 'agent-preset-registry'), /default: map-analyst/, 'the registry default must stay pinned to map-analyst')
    assert.match(rowBlock(dump, 'tool-registry-native'), /disabled: true/, 'the composed roster keeps the default native executor disabled')
    assert.match(rowBlock(dump, 'tool-registry-ptc'), /disabled: true/, 'the composed roster keeps the root PTC executor disabled')
    assert.match(rowBlock(dump, 'map-tool-runtime'), /name: '@map-harness\/tool-runtime'/, 'the composed roster retains map-tool-runtime')
    const team = rowBlock(dump, 'agent-team')
    assert.doesNotMatch(team, /^  disabled:/m, 'agent-team must stay enabled')
    assert.match(team, /defaultEnabled: true/, 'agent-team must default to enabled for new root map sessions')
    assert.match(team, /maxTasks: 256/, 'agent-team keeps maxTasks 256')

    // All four upstream non-analyst presets stay selectable in their own scopes.
    for (const [row, preset] of [
      ['preset-standard', 'standard'],
      ['preset-ptc', 'ptc'],
      ['preset-minimal', 'minimal'],
      ['preset-cordis', 'cordis'],
    ]) {
      const block = rowBlock(dump, row)
      assert.doesNotMatch(block, /^  disabled:/m, `${row} must stay enabled in the map profile`)
      assert.match(block, new RegExp(`^    id: ${preset}$`, 'm'), `${row} must declare preset id ${preset}`)
    }
    assert.match(rowBlock(dump, 'preset-ptc'), /'@deepseek-ai\/dsh-tool-registry-ptc'/, 'preset-ptc declares its scoped PTC executor')

    // The map analyst declaration mounts its spatial-context agent row plus
    // tool-jobs and the isolated delegation group for Agent Team & workflows.
    const analyst = rowBlock(dump, 'preset-map-analyst')
    assert.doesNotMatch(analyst, /^  disabled:/m, 'preset-map-analyst must stay enabled')
    assert.match(analyst, /'@map-harness\/spatial-context\/agent'/, 'the composed map-analyst declaration must mount the spatial-context agent row')
    assert.match(analyst, /'@deepseek-ai\/dsh-tool-jobs'/, 'preset-map-analyst must mount tool-jobs')
    assert.match(analyst, /id: delegation/, 'preset-map-analyst must mount delegation group')
    assert.match(analyst, /'@deepseek-ai\/dsh-tool-subagent'/, 'preset-map-analyst must mount tool-subagent')
    assert.match(analyst, /'@deepseek-ai\/dsh-workflow-ptc'/, 'preset-map-analyst must mount workflow-ptc')
    assert.match(analyst, /'@deepseek-ai\/dsh-tool-workflow'/, 'preset-map-analyst must mount tool-workflow')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('DSH_TOOLS_MODE cannot flip the map profile out of native presentation', () => {
  const home = mkdtempSync(join(tmpdir(), 'map-loader-ptc-'))
  try {
    for (const mode of ['ptc', 'both']) {
      const result = runWrapper(['--dump-config'], {
        MAPHARNESS_HOME: home,
        DSH_TELEMETRY_MODE: 'DISABLED',
        DSH_TOOLS_MODE: mode,
      })
      assert.equal(result.status, 0, `dump-config failed under DSH_TOOLS_MODE=${mode}: ${result.stderr}`)
      assert.match(rowBlock(result.stdout, 'tool-registry-native'), /disabled: true/, `DSH_TOOLS_MODE=${mode} keeps default native executor disabled`)
      assert.match(rowBlock(result.stdout, 'tool-registry-ptc'), /disabled: true/, `DSH_TOOLS_MODE=${mode} cannot enable the PTC executor`)
      assert.match(rowBlock(result.stdout, 'map-tool-runtime'), /name: '@map-harness\/tool-runtime'/, `DSH_TOOLS_MODE=${mode} retains map-tool-runtime`)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('the wrapper refuses to launch when the built map artifacts are missing', () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'map-wrapper-relocated-')))
  try {
    // A relocated copy resolves its repo root to the temp directory, where no
    // map/*/lib exists — the real ensureMapBuildArtifacts fast-fail path.
    const bin = join(temp, 'map/bin')
    mkdirSync(bin, { recursive: true })
    stageApplicationHelpers(repoRoot, bin)
    const relocated = join(bin, 'map-harness.mjs')
    copyFileSync(wrapper, relocated)
    const result = spawnSync(process.execPath, [relocated, '--dump-config'], { encoding: 'utf8', cwd: temp })
    assert.notEqual(result.status, 0, 'a wrapper with no built artifacts must exit non-zero')
    assert.match(result.stderr, /built map packages are missing/, 'the failure must name the missing artifacts and the build command')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test('a tilde MAPHARNESS_HOME initializes and boots the same expanded home', () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'map-loader-tilde-')))
  try {
    const work = join(temp, 'work')
    mkdirSync(work)
    const environment = { ...externalMapEnvironment(process.env), HOME: temp, USERPROFILE: temp, MAPHARNESS_HOME: '~/map-home', DSH_HOME: '', DSH_TELEMETRY_MODE: 'DISABLED' }
    const prepared = spawnSync(process.execPath, [wrapper, '--prepare'], { encoding: 'utf8', cwd: work, env: environment, timeout: 30000 })
    assert.equal(prepared.error, undefined)
    assert.equal(prepared.signal, null)
    assert.equal(prepared.status, 0, prepared.stderr)
    const result = spawnSync(process.execPath, [wrapper, '--dump-config'], {
      encoding: 'utf8', cwd: work, env: environment, timeout: 30000,
    })
    assert.equal(result.error, undefined)
    assert.equal(result.signal, null)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(existsSync(join(work, '~')), false, 'no literal tilde directory under the launch directory')
    assert.ok(existsSync(join(temp, 'map-home', 'profiles', 'map-web', 'package.json')), 'the profile lands in the expanded home')
    assert.match(rowBlock(result.stdout, 'map-container'), /@map-harness\/map-container/, 'the launcher booted the initialized map profile')
    if (process.platform !== 'win32') {
      const mapHome = join(temp, 'map-home')
      const profile = join(mapHome, 'profiles', 'map-web')
      const preset = join(mapHome, '.agent-presets', 'map-analyst')
      for (const path of [mapHome, join(mapHome, 'profiles'), profile, join(profile, 'node_modules', '@map-harness'), join(preset, '..'), preset]) {
        assert.equal(statSync(path).mode & 0o777, 0o700, `${path} is private to its owner`)
      }
      for (const path of [join(profile, 'package.json'), join(profile, 'cordis.patch.yml'), join(profile, 'pnpm-workspace.yaml'), join(preset, 'preset.yml'), join(preset, 'agent.cordis.yml')]) {
        assert.equal(statSync(path).mode & 0o777, 0o600, `${path} is private to its owner`)
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test('the wrapper relinks dangling or foreign map package links to this checkout', { skip: process.platform === 'win32' && 'POSIX symlinks' }, () => {
  const home = mkdtempSync(join(tmpdir(), 'map-loader-links-'))
  try {
    const prepared = runWrapper(['--prepare'], { MAPHARNESS_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED' })
    assert.equal(prepared.status, 0, prepared.stderr)
    const scope = join(home, 'profiles', 'map-web', 'node_modules', '@map-harness')
    unlinkSync(join(scope, 'map-tools'))
    unlinkSync(join(scope, 'map-container'))
    symlinkSync(join(home, 'removed-checkout', 'map', 'tools'), join(scope, 'map-tools'), 'dir')
    const foreign = join(home, 'other-checkout', 'map-container')
    mkdirSync(foreign, { recursive: true })
    symlinkSync(foreign, join(scope, 'map-container'), 'dir')
    const result = runWrapper(['--prepare'], { MAPHARNESS_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(realpathSync(join(scope, 'map-tools')), realpathSync(join(repoRoot, 'map', 'tools')))
    assert.equal(realpathSync(join(scope, 'map-container')), realpathSync(join(repoRoot, 'map', 'map-container')))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
