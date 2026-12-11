import { defineConfig } from 'tsdown'
import { typertPlugin } from '../../packages/typert/generator/lib/types/tsdown-plugin.js'

const sharedDeps = {
  alwaysBundle: (specifier: string) => specifier !== '@deepseek-ai/cordis',
  neverBundle: (specifier: string) => specifier === '@deepseek-ai/cordis',
}

/** Node plugin and subpath entries for @map-harness/tool-runtime. */
export default defineConfig([
  {
    name: '@map-harness/tool-runtime',
    entry: { index: 'lib/types/index.js' },
    deps: sharedDeps,
    plugins: [typertPlugin({ mode: 'package', faces: ['host'] })],
    outDir: 'lib',
    clean: false,
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
  },
  {
    name: '@map-harness/tool-runtime/pack',
    entry: { pack: 'lib/types/pack.js' },
    deps: sharedDeps,
    plugins: [typertPlugin({ mode: 'package', faces: ['host'] })],
    outDir: 'lib',
    clean: false,
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
  },
  {
    name: '@map-harness/tool-runtime/mcp-adapter',
    entry: { 'mcp-adapter': 'lib/types/mcp-adapter.js' },
    deps: sharedDeps,
    plugins: [typertPlugin({ mode: 'package', faces: ['host'] })],
    outDir: 'lib',
    clean: false,
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
  },
  {
    name: '@map-harness/tool-runtime/pipeline',
    entry: { pipeline: 'lib/types/pipeline.js' },
    deps: sharedDeps,
    plugins: [typertPlugin({ mode: 'package', faces: ['host'] })],
    outDir: 'lib',
    clean: false,
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
  },
])
