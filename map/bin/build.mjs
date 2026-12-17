#!/usr/bin/env node
/**
 * Build every runtime package owned by the map layer. Upstream artifacts remain
 * owned by `pnpm run build`; this aggregate is the second clean-checkout stage
 * required before the map wrapper can link package `lib/` entries.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inlineBrowserDefines, inlineEmbeddedPrograms, stagePreparedFiles } from './release-protection.mjs'
import { mapBrowserDefines } from './browser-defines.ts'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const packages = [
  '@map-harness/spatial-storage',
  '@map-harness/spatial-realtime',
  '@map-harness/spatial-scale',
  '@map-harness/spatial-viz',
  '@map-harness/map-layers',
  '@map-harness/spatial-catalog',
  '@map-harness/client-ui-brand',
  '@map-harness/lbs-keyring',
  '@map-harness/ui-settings-lbs',
  '@map-harness/map-container',
  '@map-harness/tool-runtime',
  '@map-harness/spatial-context',
  '@map-harness/spatial-accessibility',
  '@map-harness/spatial-statistics',
  '@map-harness/spatial-decision',
  '@map-harness/spatial-collab',
  '@map-harness/spatial-terrain',
  '@map-harness/spatial-perf',
  '@map-harness/spatial-observability',
  '@map-harness/spatial-connect',
  '@map-harness/spatial-python',
  '@map-harness/map-tools',
  '@map-harness/map-cua',
  '@map-harness/arcgis-mcp',
]
const directories = new Map()
for (const folder of readdirSync(join(root, 'map'))) {
  const dir = `map/${folder}`
  const manifest = join(root, dir, 'package.json')
  if (existsSync(manifest)) directories.set(JSON.parse(readFileSync(manifest, 'utf8')).name, dir)
}
const dirs = packages.map(name => {
  const dir = directories.get(name)
  if (dir === undefined) throw new Error(`Map build cannot find workspace package ${name}.`)
  return dir
})

function run(dir, ...args) {
  const result = spawnSync('pnpm', args, { stdio: 'inherit', cwd: join(root, dir), shell: process.platform === 'win32' })
  if (result.error || result.status !== 0) throw new Error(`Map package build failed in ${dir}.`, { cause: result.error })
}

// Upstream artifacts are already built. Schedule only Map packages in dependency
// order so pnpm's workspace graph cannot pull in upstream test-only cycles.
for (const dir of dirs) run(dir, 'run', 'build')
if (process.argv.includes('--release')) {
  // Map packages resolve declarations through workspace exports rather than project references.
  const walk = dir => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const file = `${dir}/${entry.name}`
    return entry.isDirectory() ? walk(file) : file.endsWith('.js') ? [file] : []
  })
  const modules = dirs.flatMap(dir => walk(`${dir}/lib/types`))
  const prepared = new Map()
  const definitions = mapBrowserDefines(process.env)
  for (const file of modules.filter(file => /^map\/(?:client-ui-brand|ui-settings-lbs|map-container)\/lib\/types\/client\//u.test(file))) {
    prepared.set(file, inlineBrowserDefines(file, readFileSync(join(root, file)), definitions))
  }
  for (const [file, name, exported] of [
    ['map/spatial-scale/lib/types/worker.js', 'WORKER_ENTRY_SOURCE', 'SCALE_WORKER_ENTRY'],
    ['map/spatial-accessibility/lib/types/tianditu-sdk.js', 'TIANDITU_SDK_PAGE_HTML', 'TIANDITU_SDK_PAGE_HTML'],
  ]) {
    const module = await import(pathToFileURL(join(root, file)).href)
    prepared.set(file, inlineEmbeddedPrograms(file, readFileSync(join(root, file)), { [name]: module[exported] }))
  }
  const restore = stagePreparedFiles(root, prepared)
  try {
    for (const dir of dirs) {
      if (existsSync(join(root, dir, 'tsdown.config.ts'))) run(dir, 'exec', 'tsdown')
    }
  } finally { restore() }
  process.stdout.write(`map release: prepared ${prepared.size} authored compiler modules; DSH inputs unchanged.\n`)
}
