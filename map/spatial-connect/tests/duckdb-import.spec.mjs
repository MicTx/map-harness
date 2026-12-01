/**
 * Unit tests for `@map-harness/spatial-connect` bounded DuckDB read-only
 * import and immutable catalog publication (`importReadOnly`).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectError } from '../src/errors.ts'
import { buildSpatialConnectService } from '../src/plugin.ts'
import { openSessionDuckDb } from '../../spatial-storage/src/duckdb.ts'
import { openCatalogStore } from '../../spatial-catalog/src/store.ts'
import { registerResource, readResourceBytes } from '../../spatial-catalog/src/register.ts'

function makeTestCatalogSession(storeRoot, sessionId) {
  const catalogStore = openCatalogStore(storeRoot, { tenant: 'default' })
  return {
    catalogStore,
    session: {
      deploymentDomain: () => 'local',
      openDuckDb: (options = {}) => openSessionDuckDb(storeRoot, sessionId, options),
      register: (input) => registerResource(catalogStore.db, catalogStore.root, input, { tenant: 'default' }),
    },
  }
}

test('importReadOnly reads a local Parquet fixture through session DuckDB and publishes an immutable catalog resource', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'connect-duckdb-import-'))
  const { catalogStore, session } = makeTestCatalogSession(join(dir, 'catalog'), 'sess-import-1')
  try {
    const parquetPath = join(dir, 'stations.parquet')
    const writerDb = await openSessionDuckDb(join(dir, 'scratch'), 'writer')
    await writerDb.run(`
      COPY (
        SELECT 1 AS id, 'North' AS label, 116.40::DOUBLE AS lon, 39.90::DOUBLE AS lat
        UNION ALL
        SELECT 2 AS id, 'South' AS label, 116.42::DOUBLE AS lon, 39.88::DOUBLE AS lat
      ) TO '${parquetPath.replaceAll("'", "''")}' (FORMAT PARQUET);
    `)
    await writerDb.close()

    const service = buildSpatialConnectService(new Map())
    const result = await service.importReadOnly(
      {
        sessionId: 'sess-import-1',
        resourceName: 'beijing-stations',
        source: { kind: 'local-parquet', path: parquetPath },
        maxRows: 100,
      },
      { catalogSession: session },
    )

    assert.match(result.resourceRef, /^res-.+@v1$/)
    assert.equal(result.featureCount, 2)
    assert.equal(result.sourceKind, 'local-parquet')
    assert.ok(result.bytes > 0)

    const stored = await readResourceBytes(catalogStore.db, catalogStore.root, result.resourceRef, 'local', 1024 * 1024, 'default')
    const fc = JSON.parse(Buffer.from(stored.bytes).toString('utf8'))
    assert.equal(fc.type, 'FeatureCollection')
    assert.equal(fc.features.length, 2)
    assert.deepEqual(fc.features[0].geometry, { type: 'Point', coordinates: [116.4, 39.9] })
    assert.equal(fc.features[0].properties.label, 'North')
  } finally {
    catalogStore.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('importReadOnly enforces maxRows and maxBytes before publishing anything to the catalog', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'connect-duckdb-bounds-'))
  const { catalogStore, session } = makeTestCatalogSession(join(dir, 'catalog'), 'sess-bounds')
  try {
    const geojsonPath = join(dir, 'points.geojson')
    writeFileSync(geojsonPath, JSON.stringify({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [116.1, 39.1] }, properties: { name: 'a' } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [116.2, 39.2] }, properties: { name: 'b' } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [116.3, 39.3] }, properties: { name: 'c' } },
      ],
    }))

    const service = buildSpatialConnectService(new Map())
    await assert.rejects(
      () => service.importReadOnly(
        {
          sessionId: 'sess-bounds',
          resourceName: 'over-rows',
          source: { kind: 'local-geojson', path: geojsonPath },
          maxRows: 2,
        },
        { catalogSession: session },
      ),
      error => error instanceof ConnectError && error.code === 'CONNECT_IMPORT_TOO_LARGE',
    )

    await assert.rejects(
      () => service.importReadOnly(
        {
          sessionId: 'sess-bounds',
          resourceName: 'over-bytes',
          source: { kind: 'local-geojson', path: geojsonPath },
          maxBytes: 64,
        },
        { catalogSession: session },
      ),
      error => error instanceof ConnectError && error.code === 'CONNECT_IMPORT_TOO_LARGE',
    )
  } finally {
    catalogStore.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('importReadOnly rejects symlinks, parent traversal, DDL/DML predicates, and scrubs credentials from errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'connect-duckdb-sec-'))
  const { catalogStore, session } = makeTestCatalogSession(join(dir, 'catalog'), 'sess-sec')
  try {
    const realFile = join(dir, 'real.geojson')
    const linkFile = join(dir, 'link.geojson')
    writeFileSync(realFile, '{"type":"FeatureCollection","features":[]}')
    symlinkSync(realFile, linkFile)

    const secretPassword = 'super-secret-pg-password-xyz'
    const registry = new Map([
      ['pg1', {
        kind: 'postgis',
        spec: { id: 'pg1', host: '127.0.0.1', port: 1, database: 'gis', user: 'reader', passwordEnv: 'PW', ssl: 'disable', timeoutMs: 2000 },
        credentials: { password: secretPassword },
      }],
    ])
    const service = buildSpatialConnectService(registry)

    await assert.rejects(
      () => service.importReadOnly(
        { sessionId: 'sess-sec', resourceName: 'symlink', source: { kind: 'local-geojson', path: linkFile } },
        { catalogSession: session },
      ),
      error => error instanceof ConnectError && error.code === 'CONNECT_IMPORT_REFUSED',
    )

    await assert.rejects(
      () => service.importReadOnly(
        { sessionId: 'sess-sec', resourceName: 'traversal', source: { kind: 'local-geojson', path: '../outside.geojson' } },
        { catalogSession: session },
      ),
      error => error instanceof ConnectError && error.code === 'CONNECT_IMPORT_REFUSED',
    )

    await assert.rejects(
      () => service.importReadOnly(
        {
          sessionId: 'sess-sec',
          resourceName: 'ddl-predicate',
          source: { kind: 'local-parquet', path: realFile, whereClause: '1=1; DROP TABLE x' },
        },
        { catalogSession: session },
      ),
      error => error instanceof ConnectError && error.code === 'CONNECT_IMPORT_REFUSED',
    )

    await assert.rejects(
      () => service.importReadOnly(
        {
          sessionId: 'sess-sec',
          resourceName: 'pg-fail',
          source: { kind: 'postgres', connectionId: 'pg1', table: 'public.stations' },
        },
        { catalogSession: session },
      ),
      error => error instanceof ConnectError && !error.message.includes(secretPassword),
    )
  } finally {
    catalogStore.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
