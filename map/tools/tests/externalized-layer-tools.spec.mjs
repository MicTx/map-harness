import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAP_META_SCHEMA_VERSION } from '../../map-container/src/protocol.ts'
import { mapRig } from '../../map-container/tests/map-rig.mjs'
import * as spatialCatalogPlugin from '../../spatial-catalog/src/plugin.ts'
import { catalogRegister } from '../src/catalog-tools.ts'
import { mapAddLayer, mapFitView } from '../src/map-tools.ts'
import { vizClassify } from '../src/viz-tools.ts'
import { layerSetStyle } from '../src/layer-tools.ts'

function largeFeatureCollection(count) {
  return {
    type: 'FeatureCollection',
    features: Array.from({ length: count }, (_, index) => ({
      type: 'Feature',
      id: `pt-${index}`,
      geometry: { type: 'Point', coordinates: [Number((116 + index * 0.001).toFixed(6)), Number((39 + (index % 20) * 0.001).toFixed(6))] },
      properties: { val: index + 1, label: `feature-padding-text-${index}-ext` },
    })),
  }
}

test('catalog-backed map_add_layer >= 16 KiB externalizes via dataRef while small layers stay inline and tools resolve transparently', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'map-tools-ext-'))
  const storeRoot = join(dir, 'store')
  const rig = await mapRig({ cwd: dir })
  await rig.ctx.plugin(spatialCatalogPlugin, { root: storeRoot })
  t.after(async () => {
    await rig.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  const session = await rig.session('ext-session')
  let callCounter = 0
  const runTool = async (tool, args) => {
    const callId = `c-${callCounter += 1}`
    const callEvt = rig.call(session, callId, tool.name, args)
    const out = await tool.execute(args, rig.exec(session, { callId }))
    if (out?.meta !== undefined) {
      rig.result(session, callEvt, { meta: out.meta })
    }
    return out
  }

  const smallPath = 'small.geojson'
  const bigPath = 'large.geojson'
  writeFileSync(join(dir, smallPath), JSON.stringify(largeFeatureCollection(3)))
  const largeJson = JSON.stringify(largeFeatureCollection(320))
  assert.ok(Buffer.byteLength(largeJson, 'utf8') > 16 * 1024, 'fixture exceeds 16 KiB externalization threshold')
  writeFileSync(join(dir, bigPath), largeJson)

  const regSmall = await runTool(catalogRegister, { path: smallPath, crs: 'EPSG:4326', name: 'small-res' })
  const regBig = await runTool(catalogRegister, { path: bigPath, crs: 'EPSG:4326', name: 'big-res' })

  const addSmall = await runTool(mapAddLayer, { ref: regSmall.resource.ref, layer_id: 'small-layer' })
  assert.equal(addSmall.meta.schemaVersion, MAP_META_SCHEMA_VERSION)
  assert.ok(addSmall.meta.change.layer.data !== undefined, 'small layer stays inline')
  assert.equal(addSmall.meta.change.layer.dataRef, undefined)

  const addBig = await runTool(mapAddLayer, { ref: regBig.resource.ref, layer_id: 'big-layer' })
  assert.equal(addBig.meta.schemaVersion, MAP_META_SCHEMA_VERSION)
  assert.equal(addBig.meta.change.layer.data, undefined, 'large catalog layer omits inline data')
  assert.equal(addBig.meta.change.layer.dataRef.ref, regBig.resource.ref)
  assert.equal(addBig.meta.change.layer.featureCount, 320)
  assert.ok(Array.isArray(addBig.meta.change.layer.bbox))
  assert.equal(rig.state(session).layers.find(l => l.id === 'big-layer')?.data, undefined)

  // Downstream map_fit_view works from bbox without inline data.
  const fit = await runTool(mapFitView, { layer_id: 'big-layer' })
  assert.equal(fit.source.layer_id, 'big-layer')

  // Downstream layer_set_style validates point geometry & override feature ids through resolveLayerFeatureCollection.
  const styled = await runTool(layerSetStyle, {
    layer_id: 'big-layer',
    preset: 'heatmap-viridis',
    overrides: [{ featureIds: ['pt-0'], patch: { opacity: 0.9 } }],
  })
  assert.equal(styled.layer.layer_id, 'big-layer')

  // Downstream viz_classify resolves externalized GeoJSON transparently.
  const cleared = await runTool(layerSetStyle, { layer_id: 'big-layer', symbol: null })
  assert.equal(cleared.layer.layer_id, 'big-layer')
  const classified = await runTool(vizClassify, {
    layer_id: 'big-layer',
    field: 'val',
    unit: 'count',
    class_count: 4,
  })
  assert.equal(classified.layers[0].layer_id, 'big-layer')
  assert.equal(classified.layers[0].rendered_value_count, 320)
})
