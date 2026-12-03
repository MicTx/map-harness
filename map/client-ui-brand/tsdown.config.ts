import { defineConfig } from 'tsdown'
import { mapBrowserDefines } from '../bin/browser-defines.ts'
import { mapCssModules } from '../bin/map-css-modules.ts'

/** Plugin id stamped into the browser loader handoff — must equal the package name. */
const ID = '@map-harness/client-ui-brand'

/**
 * Specifiers provided by the browser loader (`dsh.client.inject` plus the
 * shared platform React runtime) stay external; everything else inlines.
 */
const REQUESTED = new Set([
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-client-ui-conversation',
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
])

export default defineConfig([
  // Node half: the no-op host plugin body.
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
  },
  // Browser half: the closure-factory artifact the client module system loads.
  {
    name: `${ID}/client`,
    entry: { client: 'lib/types/client/index.js' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2024',
    dts: false,
    sourcemap: true,
    clean: false,
    deps: {
      neverBundle: (specifier: string) => REQUESTED.has(specifier),
      alwaysBundle: (specifier: string) => !REQUESTED.has(specifier),
    },
    inputOptions: {
      resolve: {
        conditionNames: ['production', 'browser', 'import', 'module', 'default'],
      },
    },
    plugins: [mapCssModules(ID)],
    outputOptions: {
      entryFileNames: 'client.js',
      chunkFileNames: 'client.[name].js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
    define: mapBrowserDefines(process.env),
  },
])
