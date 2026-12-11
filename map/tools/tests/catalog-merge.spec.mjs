/**
 * Unit and integration tests for `catalog_merge`: combining multiple catalog
 * resources/artifacts into one immutable resource with deduplication, CRS
 * normalization, idempotent retry_of, single-layer map loading, and loud
 * refusals on invalid inputs.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mapRig } from '../../map-container/tests/map-rig.mjs'
import * as catalogPlugin from '../../spatial-catalog/src/plugin.ts'
import { catalogMerge, catalogRegister, catalogResolve } from '../src/catalog-tools.ts'
import { geoBuffer } from '../src/geo-tools.ts'
import { mapAddLayer } from '../src/map-tools.ts'

async function setupRig(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const rig = await mapRig({ cwd: root })
  t.after(async () => {
    await rig.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  await rig.ctx.plugin(catalogPlugin, { root: join(root, 'catalog') })
  return { root, rig, session: await rig.session('merge-session') }
}

async function registerJson(rig, session, root, callId, filename, name, collection, crs) {
  const fullPath = join(root, filename)
  writeFileSync(fullPath, JSON.stringify(collection), 'utf8')
  const args = { path: filename, name, ...(crs === undefined ? {} : { crs }) }
  const call = rig.call(session, callId, 'catalog_register', args)
  const result = await catalogRegister.execute(args, rig.exec(session, { callId }))
  rig.result(session, call, { meta: result.meta })
  return result
}

test('catalog_merge combines multiple resources, deduplicates overlapping POIs, preserves shared EPSG:4490, and loads as one layer', async t => {
  const { root, rig, session } = await setupRig(t, 'map-merge-dedup-')
  const partA = await registerJson(rig, session, root, 'r1', 'part-a.geojson', '广场A', {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [87.60, 43.80] }, properties: { provider: 'tianditu', poi_id: 'p-1', name: '人民广场', address: '人民路1号' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [87.61, 43.81] }, properties: { provider: 'tianditu', poi_id: 'p-2', name: '南湖广场', address: '南湖路2号' } },
    ],
  }, 'EPSG:4490')
  const partB = await registerJson(rig, session, root, 'r2', 'part-b.geojson', '广场B', {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [87.61001, 43.81001] }, properties: { provider: 'tianditu', poi_id: 'p-2', name: '南湖广场(东)', address: '南湖路2号' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [87.62, 43.82] }, properties: { provider: 'tianditu', poi_id: 'p-3', name: '红山广场', address: '红山路3号' } },
    ],
  }, 'EPSG:4490')

  const mergeArgs = { refs: [partA.resource.ref, partB.resource.ref], name: '乌鲁木齐广场合并' }
  const mergeCall = rig.call(session, 'm1', 'catalog_merge', mergeArgs)
  const merged = await catalogMerge.execute(mergeArgs, rig.exec(session, { callId: 'm1' }))
  rig.result(session, mergeCall, { meta: merged.meta })

  assert.equal(merged.status, 'succeeded')
  assert.match(merged.resource.ref, /@v1$/)
  assert.equal(merged.resource.featureCount, 3)
  assert.equal(merged.resource.nativeCrs, 'EPSG:4490')
  assert.equal(merged.merge.input_feature_count, 4)
  assert.equal(merged.merge.merged_feature_count, 3)
  assert.equal(merged.merge.deduplicated_feature_count, 1)
  assert.equal(merged.merge.deduplicate, true)
  assert.deepEqual(merged.merge.input_refs, [partA.resource.ref, partB.resource.ref])

  const loadCall = rig.call(session, 'l1', 'map_add_layer', { ref: merged.resource.ref, name: '乌鲁木齐广场合并' })
  const loaded = await mapAddLayer.execute({ ref: merged.resource.ref, name: '乌鲁木齐广场合并' }, rig.exec(session, { callId: 'l1' }))
  rig.result(session, loadCall, { meta: loaded.meta })
  assert.equal(rig.state(session).layers.length, 1)
  assert.equal(rig.state(session).layers[0].data.features.length, 3)

  // retry_of returns the same immutable resource without recomputing
  rig.call(session, 'm1-retry', 'catalog_merge', { retry_of: mergeCall.seq })
  const retried = await catalogMerge.execute({ retry_of: mergeCall.seq }, rig.exec(session, { callId: 'm1-retry' }))
  assert.equal(retried.resource.ref, merged.resource.ref)
  assert.equal(retried.retry_of, mergeCall.seq)
  assert.equal(retried.deduplicated, true)

  // deduplicate: false preserves overlapping features verbatim and publishes @v2 under the same name
  const noDedupArgs = { refs: [partA.resource.ref, partB.resource.ref], name: '乌鲁木齐广场合并', deduplicate: false }
  const m2Call = rig.call(session, 'm2', 'catalog_merge', noDedupArgs)
  const m2 = await catalogMerge.execute(noDedupArgs, rig.exec(session, { callId: 'm2' }))
  rig.result(session, m2Call, { meta: m2.meta })
  assert.match(m2.resource.ref, /@v2$/)
  assert.equal(m2.resource.featureCount, 4)
  assert.equal(m2.merge.deduplicated_feature_count, 0)
  assert.equal(m2.merge.deduplicate, false)

  const resolved = await catalogResolve.execute({ resource: merged.resource.ref }, rig.exec(session))
  assert.equal(resolved.schema.feature_count, 3)
})

test('catalog_merge supports mixing resource refs and artifact refs normalized to EPSG:4326', async t => {
  const { root, rig, session } = await setupRig(t, 'map-merge-art-')
  const pointRes = await registerJson(rig, session, root, 'p1', 'pt.geojson', '起点', {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [87.60, 43.80] }, properties: { name: '中心' } }],
  })
  const bufArgs = { ref: { resource: pointRes.resource.ref, feature: pointRes.feature_refs[0].feature_ref }, distance_m: 500 }
  const bufCall = rig.call(session, 'b1', 'geo_buffer', bufArgs)
  const buffered = await geoBuffer.execute(bufArgs, rig.exec(session, { callId: 'b1' }))
  rig.result(session, bufCall, { meta: buffered.meta })

  const mergeArgs = { refs: [pointRes.resource.ref, buffered.artifact.ref], name: '中心与缓冲区' }
  const mergeCall = rig.call(session, 'm-art', 'catalog_merge', mergeArgs)
  const merged = await catalogMerge.execute(mergeArgs, rig.exec(session, { callId: 'm-art' }))
  rig.result(session, mergeCall, { meta: merged.meta })

  assert.equal(merged.resource.featureCount, 2)
  assert.equal(merged.resource.nativeCrs, 'EPSG:4326')
})

test('catalog_merge rejects invalid refs, conflicting retry_of, and foreign authorization domains', async t => {
  const { root, rig, session } = await setupRig(t, 'map-merge-err-')
  const res = await registerJson(rig, session, root, 'r1', 'one.geojson', '单份', {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [87.6, 43.8] }, properties: { name: '点' } }],
  })

  rig.call(session, 'bad-1', 'catalog_merge', { refs: [res.resource.ref] })
  await assert.rejects(
    catalogMerge.execute({ refs: [res.resource.ref] }, rig.exec(session, { callId: 'bad-1' })),
    /INVALID_ARGUMENT/,
  )

  rig.call(session, 'bad-2', 'catalog_merge', { refs: [res.resource.ref, res.resource.ref], retry_of: 1 })
  await assert.rejects(
    catalogMerge.execute({ refs: [res.resource.ref, res.resource.ref], retry_of: 1 }, rig.exec(session, { callId: 'bad-2' })),
    /INVALID_ARGUMENT/,
  )

  rig.call(session, 'bad-3', 'catalog_merge', { refs: [res.resource.ref, res.resource.ref], authorization: 'foreign-domain' })
  await assert.rejects(
    catalogMerge.execute({ refs: [res.resource.ref, res.resource.ref], authorization: 'foreign-domain' }, rig.exec(session, { callId: 'bad-3' })),
    /INVALID_ARGUMENT/,
  )
})
