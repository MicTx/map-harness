import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { defineToolPack, ToolPackRegistry } from '../src/pack.ts'
import { HybridToolIndex } from '../src/search-index.ts'

function toolDef(name, description, paramNames = ['input']) {
  const parameters = {}
  for (const param of paramNames) {
    parameters[param] = { type: 'string', description: `Parameter ${param}` }
  }
  return defineTool({
    name,
    description,
    parameters,
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute() {
      return { ok: true }
    },
  })
}

function buildSampleRegistry() {
  const registry = new ToolPackRegistry()
  registry.register(defineToolPack({
    id: 'geo',
    title: 'Spatial Geometry',
    description: 'Euclidean and geodesic vector geometry operations.',
    tools: [
      { definition: toolDef('geo_buffer', 'Create buffer polygon around geometry.', ['distance_m']), keywords: ['radius'] },
      { definition: toolDef('geo_area', 'Measure polygon surface area.'), keywords: ['polygon'] },
      { definition: toolDef('geo_intersect', 'Compute intersection of two geometries.') },
      { definition: toolDef('geo_distance', 'Measure distance between geometries.') },
      { definition: toolDef('geo_union', 'Merge multiple geometries into one union.') },
      { definition: toolDef('geo_difference', 'Subtract one geometry from another.') },
      { definition: toolDef('geo_perimeter', 'Measure polygon boundary perimeter.') },
      { definition: toolDef('geo_nearest', 'Find nearest feature to a target.') },
      { definition: toolDef('geo_contour', 'Generate contour isolines from elevation grid.') },
    ],
  }))

  registry.register(defineToolPack({
    id: 'map-view',
    title: 'Map View & Imagery',
    description: 'Manage basemap, historical wayback imagery, markup annotations, AOI, styles, layers, undo, and compare views.',
    tools: [
      { definition: toolDef('map_set_basemap', 'Switch active map basemap style.') },
      { definition: toolDef('map_set_imagery', 'Select historical wayback satellite imagery release.') },
      { definition: toolDef('map_compare_views', 'Compare two map views for visual change detection.') },
      { definition: toolDef('map_markup', 'Add visual annotation markup proposals.') },
      { definition: toolDef('map_refine_aoi', 'Refine area of interest boundary.', ['aoi_bbox']) },
      { definition: toolDef('layer_set_style', 'Configure layer symbol and style overrides.') },
      { definition: toolDef('map_undo', 'Undo last operation or apply compensating patch.') },
    ],
  }))

  registry.register(defineToolPack({
    id: 'data-catalog',
    title: 'Catalog & Data IO',
    description: 'Register catalog resources, import/export datasets, and save maps.',
    tools: [
      { definition: toolDef('catalog_register', 'Register dataset in catalog.') },
      { definition: toolDef('data_import', 'Import GeoJSON, CSV, KML, or Shapefile.') },
      { definition: toolDef('data_export', 'Export layer dataset artifact.') },
      { definition: toolDef('map_save', 'Save current map state.') },
    ],
  }))

  registry.register(defineToolPack({
    id: 'analysis',
    title: 'Spatial Analytics & Decision',
    description: 'Accessibility modeling, hotspot stats, attribution, forecasting, scenarios, visualization, terrain, realtime stream, and scale tiling.',
    tools: [
      { definition: toolDef('run_submit', 'Submit network accessibility isochrone modeling job.') },
      { definition: toolDef('stats_hotspot', 'Run Getis-Ord hotspot spatial statistics analysis.') },
      { definition: toolDef('pattern_cluster', 'Detect spatial clusters.') },
      { definition: toolDef('pattern_flow', 'Analyze origin-destination flow patterns.') },
      { definition: toolDef('attribution_explain', 'Explain spatial attribution drivers.') },
      { definition: toolDef('forecast_predict', 'Predict future spatial metric trends.') },
      { definition: toolDef('scenario_compare', 'Compare planning scenarios.') },
      { definition: toolDef('location_allocate', 'Solve facility location allocation.') },
      { definition: toolDef('viz_density', 'Compute kernel density heatmap visualization.') },
      { definition: toolDef('viz_classify', 'Classify choropleth breaks for visualization.') },
      { definition: toolDef('terrain_viewshed', 'Compute terrain viewshed visibility.') },
      { definition: toolDef('geo_line_of_sight', 'Evaluate terrain line of sight.') },
      { definition: toolDef('terrain_slope', 'Calculate terrain slope surface.') },
      { definition: toolDef('stream_open', 'Open realtime stream feed.') },
      { definition: toolDef('scale_ingest', 'Ingest large dataset into tiled scale store.') },
    ],
  }))

  return registry
}

test('HybridToolIndex Tier (a) exact tool name and pack id overrides rank at top', () => {
  const registry = new ToolPackRegistry()
  registry.register(defineToolPack({
    id: 'noisy',
    title: 'Noisy Descriptions',
    description: 'Mentions geo_buffer many times',
    tools: [
      {
        definition: toolDef('noisy_helper', 'Helper that mentions geo_buffer geo_buffer geo_buffer repeatedly'),
        keywords: ['geo_buffer'],
      },
    ],
  }))
  registry.register(defineToolPack({
    id: 'geo',
    title: 'Geo',
    description: 'Geometry pack',
    tools: [
      { definition: toolDef('geo_buffer', 'Buffer geometry') },
    ],
  }))

  const index = new HybridToolIndex(registry)
  const exactToolHits = index.search('geo_buffer')
  assert.equal(exactToolHits[0]?.tool.definition.name, 'geo_buffer')
  assert.equal(exactToolHits[0]?.matchTier, 'exact-tool')

  const exactPackHits = index.search('geo')
  assert.equal(exactPackHits[0]?.tool.definition.name, 'geo_buffer')
  assert.equal(exactPackHits[0]?.matchTier, 'exact-pack')
})

test('HybridToolIndex Tier (b) BM25 indexes parameter names and lexical fields deterministically', () => {
  const registry = buildSampleRegistry()
  const index = new HybridToolIndex(registry)

  const paramHits = index.search('aoi_bbox')
  assert.equal(paramHits[0]?.tool.definition.name, 'map_refine_aoi')

  const firstRun = index.search('spatial').map(h => h.tool.definition.name)
  const secondRun = index.search('spatial').map(h => h.tool.definition.name)
  assert.deepEqual(firstRun, secondRun)
})

test('HybridToolIndex Tier (c) Chinese-English GIS synonym lexicon recalls expected tools', () => {
  const registry = buildSampleRegistry()
  const index = new HybridToolIndex(registry)

  const expectations = [
    ['缓冲区', 'geo_buffer'],
    ['面积', 'geo_area'],
    ['求交', 'geo_intersect'],
    ['距离', 'geo_distance'],
    ['合并', 'geo_union'],
    ['差集', 'geo_difference'],
    ['周长', 'geo_perimeter'],
    ['最近', 'geo_nearest'],
    ['等值线', 'geo_contour'],
    ['底图', 'map_set_basemap'],
    ['影像', 'map_set_imagery'],
    ['变化检测', 'map_compare_views'],
    ['标注', 'map_markup'],
    ['选区', 'map_refine_aoi'],
    ['样式', 'layer_set_style'],
    ['撤销', 'map_undo'],
    ['注册', 'catalog_register'],
    ['导入', 'data_import'],
    ['导出', 'data_export'],
    ['保存', 'map_save'],
    ['可达性', 'run_submit'],
    ['等时圈', 'run_submit'],
    ['热点', 'stats_hotspot'],
    ['聚类', 'pattern_cluster'],
    ['流向', 'pattern_flow'],
    ['归因', 'attribution_explain'],
    ['预测', 'forecast_predict'],
    ['情景', 'scenario_compare'],
    ['选址', 'location_allocate'],
    ['核密度', 'viz_density'],
    ['分类', 'viz_classify'],
    ['视域', 'terrain_viewshed'],
    ['通视', 'geo_line_of_sight'],
    ['坡度', 'terrain_slope'],
    ['实时流', 'stream_open'],
    ['切片', 'scale_ingest'],
  ]

  for (const [query, expectedTop] of expectations) {
    const hits = index.search(query, { limit: 5 })
    assert.ok(hits.length > 0, `expected hits for Chinese query "${query}"`)
    assert.equal(
      hits[0]?.tool.definition.name,
      expectedTop,
      `expected "${query}" top hit to be "${expectedTop}", got "${hits[0]?.tool.definition.name}"`,
    )
  }
})

test('HybridToolIndex supports packId browsing, exposure filter, and dynamic registry updates', () => {
  const registry = buildSampleRegistry()
  const index = new HybridToolIndex(registry)

  const geoTools = index.search('', { packId: 'geo', limit: 20 })
  assert.equal(geoTools.length, 9)

  assert.deepEqual(index.search('   '), [])

  const extraDispose = registry.register(defineToolPack({
    id: 'custom',
    title: 'Custom',
    description: 'Custom tools',
    tools: [{ definition: toolDef('custom_ping', 'Ping test tool'), exposure: 'core' }],
  }))
  assert.equal(index.search('custom_ping')[0]?.tool.definition.name, 'custom_ping')
  assert.equal(index.search('custom_ping', { includeCore: false }).length, 0)

  extraDispose()
  assert.equal(index.search('custom_ping').length, 0)
})
