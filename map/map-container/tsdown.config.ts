import { stat, utimes } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'
import { defineConfig } from 'tsdown'
import { mapBrowserDefines } from '../bin/browser-defines.ts'

/** Plugin id stamped into the browser loader handoff — must equal the package name. */
const ID = '@map-harness/map-container'

/** Lazy chunk name for the ArcGIS MapView/SceneView occurrence runtime. */
const OCCURRENCE_CHUNK = 'client.occurrence.js'

/** Injected loader module-table rows stay external. */
const REQUESTED = new Set([
  '@deepseek-ai/dsh-client-ui-sidebar-right',
  '@deepseek-ai/dsh-client-ui-session',
  '@deepseek-ai/dsh-client-ui-conversation',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-tool',
  '@deepseek-ai/dsh-client-ui-primitives/client',
  // Platform module rows: the single React copy lives in the UI tree.
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  'clsx',
])

/** Whether a module specifier names the lazy occurrence chunk. */
function isOccurrenceSpecifier(specifier: string): boolean {
  return specifier === './occurrence.js'
    || specifier.endsWith('/client/occurrence.js')
    || specifier.endsWith('\\client\\occurrence.js')
}

/** Rewrite dynamic `./occurrence.js` imports to `require.async("./client.occurrence.js")` per upstream client-modules contract. */
function occurrenceChunkRequirePlugin() {
  return {
    name: 'dsh-client-occurrence-chunk-require',
    renderChunk(code: string, _chunk: unknown, outputOptions: { readonly format?: string }) {
      if (outputOptions.format !== 'cjs') return null
      // Match externalized `import("./occurrence.js")` as well as CJS Promise-wrapped require.
      const pattern = /\bimport\((['"])\.\/occurrence\.js\1\)|Promise\.resolve\(\)\.then\(\(\)\s*=>\s*(?:__toESM\()?require\((['"])\.\/occurrence\.js\2\)\)?\)|Promise\.resolve\(\)\.then\(function\(\)\s*\{\s*return\s*(?:__toESM\()?require\((['"])\.\/occurrence\.js\3\)\)?\s*;?\s*\}\)/gu
      const next = code.replace(pattern, `require.async(${JSON.stringify(`./${OCCURRENCE_CHUNK}`)})`)
      if (next === code) {
        if (code.includes('occurrence.js')) {
          const idx = code.indexOf('occurrence.js')
          const snippet = code.slice(Math.max(0, idx - 80), idx + 80)
          throw new Error(`map-container client build: unmatched dynamic import for occurrence.js: ${snippet}`)
        }
        throw new Error('map-container client build: occurrence.js dynamic import missing from client entry')
      }
      return { code: next }
    },
    async writeBundle(outputOptions: { readonly dir?: string }, bundle: Record<string, { readonly type: string; readonly isEntry?: boolean; readonly fileName: string }>) {
      const entry = Object.values(bundle).find(output => output.type === 'chunk' && output.isEntry)
      if (entry === undefined || outputOptions.dir === undefined) return
      const entryPath = resolvePath(outputOptions.dir, entry.fileName)
      const current = await stat(entryPath)
      const completedAt = new Date(Math.max(Date.now(), current.mtimeMs + 1))
      await utimes(entryPath, current.atime, completedAt)
    },
  }
}

/**
 * Platform module rows (the UI tree's single React copy) match by resolved
 * path: deps hooks receive the absolute module id, so bare-specifier matching
 * alone would inline a second React and split the hooks dispatcher.
 */
export default defineConfig([
  // Node half: `ctx.map` service plugin; value deps inline (single-file lib).
  {
    name: ID,
    entry: ['lib/types/index.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    deps: {
      // These upstream modules are duplicate-install-safe value primitives and
      // are inlined here: a compiled SEA facade must not require() a
      // late-loading ESM module concurrently with the loader graph.
      alwaysBundle: (specifier: string) =>
        specifier === 'zod' || specifier === '@map-harness/spatial-viz'
        || specifier === '@deepseek-ai/dsh-brand' || specifier === '@deepseek-ai/dsh-error'
        || specifier === '@deepseek-ai/dsh-util-values'
        || specifier === '@deepseek-ai/dsh-session/types' || specifier === '@deepseek-ai/dsh-credentials',
      neverBundle: (specifier: string) =>
        specifier.startsWith('@deepseek-ai/')
        && !['@deepseek-ai/dsh-brand', '@deepseek-ai/dsh-error', '@deepseek-ai/dsh-util-values',
          '@deepseek-ai/dsh-session/types', '@deepseek-ai/dsh-credentials'].includes(specifier),
    },
  },
  {
    name: `${ID}/wayback-worker`,
    entry: { 'wayback-worker': 'lib/types/wayback-worker.js' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    deps: { neverBundle: () => true },
  },
  // Browser lazy chunk: self-contained ArcGIS MapView/SceneView occurrence runtime.
  {
    name: `${ID}/client-occurrence`,
    entry: { 'client.occurrence': 'lib/types/client/occurrence.js' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2024',
    dts: false,
    sourcemap: true,
    minify: true,
    clean: false,
    deps: {
      neverBundle: (specifier: string) => REQUESTED.has(specifier),
      alwaysBundle: (specifier: string) => !REQUESTED.has(specifier),
    },
    inputOptions: {
      experimental: { attachDebugInfo: 'none' },
      resolve: { conditionNames: ['production', 'browser', 'import', 'module', 'default'] },
    },
    outputOptions: {
      codeSplitting: false,
      entryFileNames: OCCURRENCE_CHUNK,
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, chunk: ${JSON.stringify(OCCURRENCE_CHUNK)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
    define: mapBrowserDefines(process.env),
  },
  // Browser entry: closure-factory artifact without ArcGIS; loads client.occurrence.js on demand.
  {
    name: `${ID}/client`,
    entry: { client: 'lib/types/client/index.js' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2024',
    dts: false,
    sourcemap: true,
    minify: true,
    clean: false,
    plugins: [occurrenceChunkRequirePlugin()],
    deps: {
      neverBundle: (specifier: string) => REQUESTED.has(specifier) || isOccurrenceSpecifier(specifier),
      alwaysBundle: (specifier: string) => !REQUESTED.has(specifier) && !isOccurrenceSpecifier(specifier),
    },
    inputOptions: {
      experimental: { attachDebugInfo: 'none' },
      resolve: { conditionNames: ['production', 'browser', 'import', 'module', 'default'] },
    },
    outputOptions: {
      codeSplitting: false,
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
    define: mapBrowserDefines(process.env),
  },
])
