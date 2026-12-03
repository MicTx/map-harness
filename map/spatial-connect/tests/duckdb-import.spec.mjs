/**
 * Unit tests for `@map-harness/spatial-connect` bounded DuckDB read-only
 * import and immutable catalog publication (`importReadOnly`).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectError } from '../src/errors.ts'
import { importReadOnlyWithDuckDb } from '../src/duckdb-import.ts'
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

    // Pre-normalize traversal: sub/../../outside.parquet collapses if checked only after normalize().
    const subDir = join(dir, 'sub')
    mkdirSync(subDir, { recursive: true })
    await assert.rejects(
      () => service.importReadOnly(
        {
          sessionId: 'sess-sec',
          resourceName: 'prenorm-traversal',
          source: { kind: 'local-parquet', path: join(dir, 'sub', '..', 'real.geojson') },
        },
        { catalogSession: session },
      ),
      error => error instanceof ConnectError && error.code === 'CONNECT_IMPORT_REFUSED',
    )

    // SQL injection attempts in whereClause must be rejected.
    for (const badWhere of [
      '1=1) UNION ALL SELECT 1 WHERE (1=1',
      "lon = length(getenv('PATH'))",
      'id IN (SELECT 1)',
      'id = 1 -- comment',
      'id = 1 /* comment */',
    ]) {
      await assert.rejects(
        () => service.importReadOnly(
          {
            sessionId: 'sess-sec',
            resourceName: 'sqli-where',
            source: { kind: 'local-parquet', path: realFile, whereClause: badWhere },
          },
          { catalogSession: session },
        ),
        error => error instanceof ConnectError && error.code === 'CONNECT_IMPORT_REFUSED',
        `expected rejection for whereClause: ${badWhere}`,
      )
    }

    // Malformed local .geojson throws CONNECT_IMPORT_REFUSED instead of raw SyntaxError.
    const badJsonPath = join(dir, 'malformed.geojson')
    writeFileSync(badJsonPath, '{not-valid-json')
    await assert.rejects(
      () => service.importReadOnly(
        { sessionId: 'sess-sec', resourceName: 'bad-json', source: { kind: 'local-geojson', path: badJsonPath } },
        { catalogSession: session },
      ),
      error => error instanceof ConnectError && error.code === 'CONNECT_IMPORT_REFUSED',
    )
  } finally {
    catalogStore.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('importReadOnly supports allowlisted whereClause, rejects Null Island coercion, preserves feature.id, and configures PostGIS/S3', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'connect-duckdb-import-fixes-'))
  const { catalogStore, session } = makeTestCatalogSession(join(dir, 'catalog'), 'sess-fixes')
  try {
    const parquetPath = join(dir, 'stations-mixed.parquet')
    const writerDb = await openSessionDuckDb(join(dir, 'scratch'), 'writer2')
    await writerDb.run(`
      COPY (
        SELECT 1 AS id, 'North' AS label, 116.40::DOUBLE AS lon, 39.90::DOUBLE AS lat, 'not-json' AS geojson
        UNION ALL
        SELECT 2 AS id, 'NullLon' AS label, NULL::DOUBLE AS lon, NULL::DOUBLE AS lat, NULL::VARCHAR AS geojson
        UNION ALL
        SELECT 3 AS id, 'EmptyStr' AS label, NULL::DOUBLE AS lon, 39.5::DOUBLE AS lat, '' AS geojson
      ) TO '${parquetPath.replaceAll("'", "''")}' (FORMAT PARQUET);
    `)
    await writerDb.close()

    const service = buildSpatialConnectService(new Map())
    const filtered = await service.importReadOnly(
      {
        sessionId: 'sess-fixes',
        sourceCallSeq: 1,
        resourceName: 'filtered-stations',
        source: { kind: 'local-parquet', path: parquetPath, whereClause: "id = 1 AND label = 'North'" },
      },
      { catalogSession: session },
    )
    assert.equal(filtered.featureCount, 1)

    const allRows = await service.importReadOnly(
      {
        sessionId: 'sess-fixes',
        sourceCallSeq: 2,
        resourceName: 'null-island-check',
        source: { kind: 'local-parquet', path: parquetPath },
      },
      { catalogSession: session },
    )
    const storedRows = await readResourceBytes(catalogStore.db, catalogStore.root, allRows.resourceRef, 'local', 1024 * 1024, 'default')
    const fc = JSON.parse(Buffer.from(storedRows.bytes).toString('utf8'))
    assert.deepEqual(fc.features[0].geometry, { type: 'Point', coordinates: [116.4, 39.9] })
    assert.equal(fc.features[1].geometry, null, 'null coordinates must yield null geometry, not [0, 0]')
    assert.equal(fc.features[2].geometry, null, 'missing lon with non-null lat must yield null geometry')

    // Local GeoJSON preserves feature.id.
    const idGeoJsonPath = join(dir, 'with-id.geojson')
    writeFileSync(idGeoJsonPath, JSON.stringify({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', id: 'station-42', geometry: { type: 'Point', coordinates: [116.5, 39.5] }, properties: { name: 'Alpha' } },
        { type: 'Feature', id: 99, geometry: { type: 'Point', coordinates: [116.6, 39.6] }, properties: { name: 'Beta' } },
      ],
    }))
    const withIdRes = await service.importReadOnly(
      { sessionId: 'sess-fixes', sourceCallSeq: 3, resourceName: 'with-ids', source: { kind: 'local-geojson', path: idGeoJsonPath } },
      { catalogSession: session },
    )
    const storedWithId = await readResourceBytes(catalogStore.db, catalogStore.root, withIdRes.resourceRef, 'local', 1024 * 1024, 'default')
    const fcWithId = JSON.parse(Buffer.from(storedWithId.bytes).toString('utf8'))
    assert.equal(fcWithId.features[0].id, 'station-42')
    assert.equal(fcWithId.features[1].id, 99)

    // Stubbed DuckDB verifies PostGIS sslmode + escaping + schema/table split, and S3 session settings + redaction.
    const recordedCalls = []
    const stubSession = {
      deploymentDomain: () => 'local',
      openDuckDb: async () => ({
        all: async (sql, params) => {
          recordedCalls.push({ kind: 'all', sql, params })
          return [{ id: 1, lon: 116.4, lat: 39.9 }]
        },
        run: async (sql) => {
          recordedCalls.push({ kind: 'run', sql })
        },
        close: async () => {},
      }),
      register: (input) => registerResource(catalogStore.db, catalogStore.root, input, { tenant: 'default' }),
    }
    const stubSecretProvider = {
      resolve(id) {
        if (id === 'pg-tls') {
          return {
            kind: 'postgis',
            spec: { host: 'db.example.org', port: 5432, database: 'gis', user: 'reader', ssl: 'require' },
            secrets: ["pw'with\\quote"],
            envValues: { password: "pw'with\\quote" },
          }
        }
        if (id === 's3-main') {
          return {
            kind: 'object-storage',
            spec: { bucket: 'geo-bucket', endpoint: 'https://s3.example.org:9000', region: 'us-west-2', addressing: 'path' },
            secrets: ['s3-secret-xyz', 's3-session-tok'],
            envValues: { accessKeyId: 'AKIA123', secretAccessKey: 's3-secret-xyz', sessionToken: 's3-session-tok' },
          }
        }
        return undefined
      },
    }

    await importReadOnlyWithDuckDb(
      { sessionId: 'sess-fixes', sourceCallSeq: 4, resourceName: 'pg-tls-res', source: { kind: 'postgres', connectionId: 'pg-tls', table: 'gis.stations' } },
      stubSecretProvider,
      undefined,
      { catalogSession: stubSession },
    )
    const pgCall = recordedCalls.find(c => c.kind === 'all' && c.sql.includes('postgres_scan'))
    assert.ok(pgCall)
    assert.equal(pgCall.params[1], 'gis')
    assert.equal(pgCall.params[2], 'stations')
    assert.match(pgCall.params[0], /sslmode='require'/)
    assert.ok(pgCall.params[0].includes("password='pw\\'with\\\\quote'"))

    recordedCalls.length = 0
    await importReadOnlyWithDuckDb(
      { sessionId: 'sess-fixes', sourceCallSeq: 5, resourceName: 's3-res', source: { kind: 's3', connectionId: 's3-main', objectKey: 'data/points.parquet', format: 'parquet' } },
      stubSecretProvider,
      undefined,
      { catalogSession: stubSession },
    )
    const s3Settings = recordedCalls.filter(c => c.kind === 'run').map(c => c.sql).join('\n')
    assert.match(s3Settings, /SET s3_access_key_id = 'AKIA123'/)
    assert.match(s3Settings, /SET s3_secret_access_key = 's3-secret-xyz'/)
    assert.match(s3Settings, /SET s3_session_token = 's3-session-tok'/)
    assert.match(s3Settings, /SET s3_region = 'us-west-2'/)
    assert.match(s3Settings, /SET s3_endpoint = 's3\.example\.org:9000'/)
    assert.match(s3Settings, /SET s3_use_ssl = true/)
    assert.match(s3Settings, /SET s3_url_style = 'path'/)

    // S3 failure redacts secretAccessKey and sessionToken.
    const failingS3Session = {
      ...stubSession,
      openDuckDb: async () => ({
        all: async () => { throw new Error('HTTP error using s3-secret-xyz and s3-session-tok') },
        run: async () => {},
        close: async () => {},
      }),
    }
    await assert.rejects(
      () => importReadOnlyWithDuckDb(
        { sessionId: 'sess-fixes', resourceName: 's3-fail', source: { kind: 's3', connectionId: 's3-main', objectKey: 'data/points.parquet', format: 'parquet' } },
        stubSecretProvider,
        undefined,
        { catalogSession: failingS3Session },
      ),
      error => error instanceof ConnectError && !error.message.includes('s3-secret-xyz') && !error.message.includes('s3-session-tok'),
    )
  } finally {
    catalogStore.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
