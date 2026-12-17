import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsdown'

/**
 * Node host entries for @map-harness/map-cua. Production dependencies stay
 * external so the upstream `@deepseek-ai/dsh-cua` host keeps one module
 * instance (its program bridge URL is resolved from its own `import.meta.url`)
 * and the map tools keep one registration; only development dependencies are
 * inlined. The package has no typert faces, so no typert plugin runs.
 */
const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { dependencies?: Record<string, string> }
const external = ['@deepseek-ai/cordis', ...Object.keys(manifest.dependencies ?? {})]
/** Whether a specifier is the Cordis peer or a production dependency, including its subpaths. */
const isExternal = (specifier: string): boolean => external.some(name => specifier === name || specifier.startsWith(`${name}/`))

export default defineConfig([
  {
    name: '@map-harness/map-cua',
    entry: {
      index: 'lib/types/index.js',
      channel: 'lib/types/channel.js',
      handler: 'lib/types/handler.js',
      actions: 'lib/types/actions.js',
      tree: 'lib/types/tree.js',
      guidance: 'lib/types/guidance.js',
      surface: 'lib/types/surface.js',
    },
    deps: {
      alwaysBundle: (specifier: string) => !isExternal(specifier),
      neverBundle: (specifier: string) => isExternal(specifier),
    },
    outDir: 'lib',
    clean: false,
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
  },
])
