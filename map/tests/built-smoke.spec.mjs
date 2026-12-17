/**
 * Built-artifact smoke for the map layer: loads every runtime entry the
 * wrapper links under plain Node (never tsx), proving the shipped plugin
 * contract survives bundling, including the tool-runtime service class, and
 * checks the browser halves keep the
 * closure-factory banner the Web module loader requires. Also gates generated
 * declaration JSDoc, the map layer's stand-in for the upstream
 * verify-export-jsdoc gate (which scans only upstream package sources).
 *
 * Requires `node map/bin/build.mjs` (and upstream `pnpm run build`) first;
 * on a clean checkout this spec fails loud with that instruction.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const mapRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const runtimePackages = readdirSync(mapRoot, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name !== 'application-runtime' && entry.name !== 'profiles'
    && existsSync(join(mapRoot, entry.name, 'package.json')))
  .map(entry => entry.name)
  .sort()

const hostStubs = new Set(['@map-harness/client-ui-brand', '@map-harness/ui-settings-lbs'])
const noInjectPlugins = new Set(['@map-harness/spatial-collab'])
const libraryPackages = new Set([
  '@map-harness/map-layers',
  '@map-harness/spatial-storage',
  '@map-harness/spatial-statistics',
  '@map-harness/spatial-decision',
  '@map-harness/spatial-viz',
  '@map-harness/spatial-terrain',
  '@map-harness/spatial-realtime',
  '@map-harness/spatial-scale',
])
const librarySubpaths = new Set([
  '@map-harness/lbs-keyring/contract',
  '@map-harness/lbs-keyring/policy',
  '@map-harness/tool-runtime/pack',
  '@map-harness/tool-runtime/mcp-adapter',
  '@map-harness/tool-runtime/pipeline',
  '@map-harness/map-cua/channel',
  '@map-harness/map-cua/handler',
  '@map-harness/map-cua/actions',
  '@map-harness/map-cua/tree',
  '@map-harness/map-cua/guidance',
  '@map-harness/map-cua/surface',
])
const skippedNodeSubpaths = new Set(['./src/*', './package.json', './client', './parquet', './wayback-worker'])

const pluginEntries = []
const libraryEntries = []
for (const dir of runtimePackages) {
  const manifest = JSON.parse(readFileSync(join(mapRoot, dir, 'package.json'), 'utf8'))
  for (const [subpath, entry] of Object.entries(manifest.exports ?? {})) {
    if (skippedNodeSubpaths.has(subpath)) continue
    const target = typeof entry === 'string' ? entry : entry?.default
    if (typeof target !== 'string') continue
    const id = subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`
    const relPath = `${dir}/${target.replace(/^\.\//, '')}`
    const row = [id, relPath, dir]
    if (libraryPackages.has(manifest.name) || librarySubpaths.has(id)) libraryEntries.push(row)
    else pluginEntries.push(row)
  }
}

/** Browser-plane closure artifacts consumed by the Web module loader. */
const clientEntries = [
  ['@map-harness/map-container', 'map-container/lib/client.js'],
  ['@map-harness/client-ui-brand', 'client-ui-brand/lib/client.js'],
  ['@map-harness/ui-settings-lbs', 'ui-settings-lbs/lib/client.js'],
]

function assertBuilt(path) {
  assert.ok(
    existsSync(join(mapRoot, path)),
    `${path} is missing — run \`pnpm run build\` then \`node map/bin/build.mjs\` at the repository root first`,
  )
}

test('every built Node entry loads under plain Node with named plugin or library exports', async () => {
  assert.equal(runtimePackages.length, 24, 'must cover all 24 runtime map packages')
  const coveredDirs = new Set([...pluginEntries, ...libraryEntries].map(([, , dir]) => dir))
  assert.deepEqual([...coveredDirs].sort(), runtimePackages, 'every runtime package must expose a tested Node entry')

  for (const [id, path] of pluginEntries) {
    assertBuilt(path)
    const namespace = await import(join(mapRoot, path))
    if (id === '@map-harness/tool-runtime') {
      assert.equal(typeof namespace.default, 'function', `${id} must export its default service class`)
      assert.ok(Array.isArray(namespace.default.inject), `${id} service must declare its dependencies`)
      continue
    }
    assert.equal('default' in namespace, false, `${id} must not grow a default export (Loader would mount it instead of the named plugin face)`)
    assert.equal(typeof namespace.apply, 'function', `${id} must export apply()`)
    if (hostStubs.has(id)) continue
    assert.equal(typeof namespace.name, 'string', `${id} must export its plugin name`)
    assert.equal(namespace.name, id, `${id} name export must equal the package id`)
    if (noInjectPlugins.has(id)) continue
    assert.ok(Array.isArray(namespace.inject), `${id} must export its inject array`)
  }

  for (const [id, path] of libraryEntries) {
    assertBuilt(path)
    const namespace = await import(join(mapRoot, path))
    assert.equal('default' in namespace, false, `${id} library entry must not grow a default export`)
    assert.equal('apply' in namespace, false, `${id} pure library must not expose a plugin apply()`)
    assert.ok(Object.keys(namespace).length > 0, `${id} library entry must export public symbols`)
  }
})

test('browser halves stay closure-factory artifacts for the Web module loader', () => {
  for (const [id, path] of clientEntries) {
    assertBuilt(path)
    const text = readFileSync(join(mapRoot, path), 'utf8')
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    assert.match(
      text,
      new RegExp(`window\\.__ModuleLoader__\\.load\\(\\{\\s*id:\\s*["'\`]${escapedId}["'\`]`),
      `${id} client artifact must open with its loader registration`,
    )
    assert.match(text, /factory:\s*(?:\(require\)|[A-Za-z_$][\w$]*)\s*=>/, `${id} client artifact must keep the closure factory`)
  }
  const entryPath = join(mapRoot, 'map-container/lib/client.js')
  const entryText = readFileSync(entryPath, 'utf8')
  assert.ok(statSync(entryPath).size < 1_500_000, `map-container/lib/client.js must stay split and minified (<1.5 MB), got ${statSync(entryPath).size} bytes`)
  assert.match(entryText, /\.async\(\s*["'`]\.\/client\.occurrence\.js["'`]\s*\)/, 'map-container/lib/client.js must lazily load client.occurrence.js via require.async')
  const chunkPath = join(mapRoot, 'map-container/lib/client.occurrence.js')
  assertBuilt('map-container/lib/client.occurrence.js')
  const chunkText = readFileSync(chunkPath, 'utf8')
  assert.match(
    chunkText,
    /window\.__ModuleLoader__\.load\(\{\s*id:\s*["'`]@map-harness\/map-container["'`]\s*,\s*chunk:\s*["'`]client\.occurrence\.js["'`]/,
    'map-container/lib/client.occurrence.js must carry its chunk loader registration',
  )
  assert.match(chunkText, /factory:\s*(?:\(require\)|[A-Za-z_$][\w$]*)\s*=>/, 'map-container/lib/client.occurrence.js must keep the closure factory')
})

test('generated declarations document every map-layer export', () => {
  const typeRoots = runtimePackages.map(dir => `${dir}/lib/types`)
  const missing = []
  for (const root of typeRoots) {
    const abs = join(mapRoot, root)
    assert.ok(existsSync(abs), `${root} is missing — run \`node map/bin/build.mjs\` first`)
    for (const file of walkDeclarations(abs)) {
      const lines = readFileSync(file, 'utf8').split('\n')
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!/^export (declare )?(function|const|class|interface|type|enum)\b/.test(line)) continue
        if (/^export type \{/.test(line)) continue
        // typedef one-liners like `export type X = ...` keep their doc above.
        let j = i - 1
        while (j >= 0 && lines[j].trim() === '') j--
        const above = j >= 0 ? lines[j].trim() : ''
        if (!above.startsWith('/**') && !above.endsWith('*/')) {
          missing.push(`${file.replace(`${mapRoot}/`, '')}:${i + 1} ${line.trim().slice(0, 60)}`)
        }
      }
    }
  }
  assert.deepEqual(missing, [], 'every map-layer export needs preceding JSDoc in its emitted declaration')
})

function* walkDeclarations(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) yield* walkDeclarations(full)
    else if (entry.endsWith('.d.ts')) yield full
  }
}
