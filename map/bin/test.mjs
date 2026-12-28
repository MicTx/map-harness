#!/usr/bin/env node
/**
 * Map-layer test aggregate: runs every map-owned suite in dependency order —
 * per-package source-plane specs first, then the map-level engineering gates
 * (topology, manifests, Loader smoke, built artifacts). The browser-level
 * composition e2e (`map/arcgis-mcp` `test:composition`) stays separate: it
 * needs the built web frontend and Playwright, so wire it into CI as its own
 * lane via `pnpm --filter @map-harness/arcgis-mcp run test:composition`.
 *
 * Usage:
 *   node map/bin/test.mjs            # everything below, in order
 *   node map/bin/test.mjs --build    # run `node map/bin/build.mjs` first
 *
 * Requires upstream `pnpm run build` (the wrapper smoke boots apps/cli's
 * built launcher; per-package specs import upstream built libs).
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const mapRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(mapRoot, '..')

/** Expand one `tests/*.spec.mjs` glob against its suite cwd; zero matches fail loud. */
function specFiles(cwd) {
  const files = readdirSync(join(cwd, 'tests'))
    .filter(file => file.endsWith('.spec.mjs'))
    .sort()
    .map(file => join(cwd, 'tests', file))
  if (files.length === 0) throw new Error(`no *.spec.mjs under ${join(cwd, 'tests')}`)
  return files
}

function packageSuite(label, dir, ...testOptions) {
  const cwd = resolve(mapRoot, dir)
  return {
    label,
    command: [
      '--test', '--experimental-strip-types',
      ...testOptions,
      ...specFiles(cwd),
    ],
    cwd,
  }
}

const suites = [
  packageSuite('map-container package tests (incl. plugin lifecycle)', 'map-container', '--import', './tests/register-css.mjs'),
  packageSuite('spatial-storage package tests (migrations/backup/lifecycle)', 'spatial-storage'),
  packageSuite('spatial-catalog package tests (register/resolve/artifacts)', 'spatial-catalog'),
  packageSuite('spatial-context package tests (frame/injection/budget)', 'spatial-context'),
  packageSuite('spatial-accessibility package tests (contract/provider/runs/metrics/compare)', 'spatial-accessibility'),
  packageSuite('spatial-statistics package tests (contract/weights/stats/patterns/evidence)', 'spatial-statistics'),
  packageSuite('spatial-decision package tests (contract/linalg/attribution/causal/forecast/optimize)', 'spatial-decision'),
  packageSuite('spatial-viz package tests (contract/classify/timeline/linked)', 'spatial-viz'),
  packageSuite('map-layers package tests (contract/palette)', 'layers'),
  packageSuite('spatial-collab package tests (contract/engine/lifecycle)', 'spatial-collab'),
  packageSuite('spatial-terrain package tests (contract/surface/los)', 'spatial-terrain'),
  packageSuite('spatial-realtime package tests (contract/runtime/checkpoint)', 'spatial-realtime'),
  packageSuite('spatial-scale package tests (contract/store/worker/record)', 'spatial-scale'),
  // The diagnostic CLI and the gate both measure the same CPU and storage workloads.
  packageSuite('spatial-perf package tests (workload/instrument/budgets/benchmark)', 'spatial-perf', '--test-concurrency=1'),
  packageSuite('spatial-observability package tests (contract/sanitize/instrument/health/faults/correlation)', 'spatial-observability'),
  packageSuite('spatial-connect package tests (contract/postgres/objectstore/cog/service/live)', 'spatial-connect'),
  packageSuite('spatial-python package tests (worker/isolation/degradation)', 'spatial-python'),
  packageSuite('tool-runtime package tests (packs/search/activation/pipeline/mcp-bridge)', 'tool-runtime'),
  packageSuite('map-tools package tests', 'tools'),
  packageSuite('map-cua package tests (backend/channel/handler/projection wiring)', 'map-cua'),
  packageSuite('arcgis-mcp package tests (incl. provider lifecycle)', 'arcgis-mcp'),
  packageSuite('map-community plugin tests (distribution/host/view)', 'community'),
  packageSuite('ui-settings-lbs package tests (controller/form credentials)', 'ui-settings-lbs'),
  packageSuite('lbs-keyring package tests (policy/service)', 'lbs-keyring'),
  packageSuite('client-ui-brand package tests (brand slots/edition)', 'client-ui-brand'),
  {
    label: 'map engineering topology gates',
    command: ['--test', join(mapRoot, 'tests', 'directory-layout.spec.mjs'), join(mapRoot, 'tests', 'topology.spec.mjs'), join(mapRoot, 'tests', 'build-exports.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map standalone instance gates',
    command: ['--test', ...[
      'instance-home.spec.mjs',
      'instance-launch.spec.mjs',
      'instance-lock.spec.mjs',
      'installation-support.spec.mjs',
      'install-manifest.spec.mjs',
      'runtime-payload.spec.mjs',
      'native-bundle-imports.spec.mjs',
      'browser-storage-scope.spec.mjs',
      'browser-scope-consumers.spec.mjs',
      'managed-install.spec.mjs',
      'managed-maintenance.spec.mjs',
      'legacy-import.spec.mjs',
      'portable-isolation.spec.mjs',
      'installation-docs.spec.mjs',
    ].map(file => join(mapRoot, 'tests', file))],
    cwd: mapRoot,
  },
  {
    label: 'map resource reliability gates',
    command: ['--test', join(mapRoot, 'tests', 'reliability.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map built-artifact replay parity',
    command: ['--test', join(mapRoot, 'tests', 'built-replay.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map built-artifact smoke',
    command: ['--test', join(mapRoot, 'tests', 'built-smoke.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map Loader composition smoke',
    command: ['--test', join(mapRoot, 'tests', 'loader-smoke.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map GLM/DeepSeek corpus parity gates',
    command: ['--test', join(mapRoot, 'tests', 'glm-deepseek-parity.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map runtime release and brand privacy gates',
    command: ['--test', ...[
      'web-service-contract.spec.mjs',
      'web-service-launcher.spec.mjs',
      'web-service-onboarding.spec.mjs',
      'web-service-package.spec.mjs',
      'web-service-runtime.spec.mjs',
      'web-service-release.spec.mjs',
      'runtime-release.spec.mjs',
      'release-protection.spec.mjs',
      'native-prebuilds.spec.mjs',
      'edition.spec.mjs',
      'public-brand-privacy.spec.mjs',
      'privacy-aggregate.spec.mjs',
    ].map(file => join(mapRoot, 'tests', file))],
    cwd: mapRoot,
  },
  {
    label: 'map public release and link gates',
    command: ['--test', join(mapRoot, 'bin', 'public-links.spec.mjs'), join(mapRoot, 'bin', 'public-release.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map native application sealing gate',
    command: ['--test', join(mapRoot, 'tests', 'application-sea.spec.mjs'), join(mapRoot, 'tests', 'application-package.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map GIS benchmark gate',
    command: ['--test', '--experimental-strip-types', join(mapRoot, 'tests', 'gis-benchmark.spec.mjs')],
    cwd: mapRoot,
  },
  {
    label: 'map verification matrix gate',
    command: ['--test', join(mapRoot, 'tests', 'verification-matrix.spec.mjs')],
    cwd: mapRoot,
  },
]

if (process.argv.includes('--build')) {
  const build = spawnSync(process.execPath, [resolve(mapRoot, 'bin', 'build.mjs')], {
    stdio: 'inherit',
    cwd: repoRoot,
    shell: process.platform === 'win32',
  })
  if (build.error !== undefined || build.status !== 0) {
    process.stderr.write('map test: map package build failed\n')
    process.exit(build.status ?? 1)
  }
}

let failed = false
for (const suite of suites) {
  process.stdout.write(`\n== map test: ${suite.label}\n`)
  const result = spawnSync(process.execPath, suite.command, {
    stdio: 'inherit',
    cwd: suite.cwd,
    shell: process.platform === 'win32',
  })
  if (result.error !== undefined) {
    process.stderr.write(`map test: failed to start ${suite.label}: ${String(result.error)}\n`)
    failed = true
  } else if (result.status !== 0) {
    failed = true
  }
}
process.exit(failed ? 1 : 0)
