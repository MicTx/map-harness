import { defineConfig } from 'tsdown'
import { typertPlugin } from '../../packages/typert/generator/lib/types/tsdown-plugin.js'

const isNativeDuckDb = (specifier: string): boolean =>
  specifier === '@duckdb/node-api' || specifier.startsWith('@duckdb/node-bindings')

/** Two Node entries: the pure core scale plane (`index`) and the native DuckDB GeoParquet backend (`parquet`). */
export default defineConfig([
  {
    name: '@map-harness/spatial-scale',
    entry: { index: 'lib/types/index.js' },
    deps: {
      alwaysBundle: () => true,
      neverBundle: () => false,
    },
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
    name: '@map-harness/spatial-scale/parquet',
    entry: { parquet: 'lib/types/parquet.js' },
    deps: {
      alwaysBundle: (specifier: string) => !isNativeDuckDb(specifier),
      neverBundle: (specifier: string) => isNativeDuckDb(specifier),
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
