/** Accessibility-tree projection of a map snapshot and element action binding. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MapCuaError } from '../src/actions.ts'
import {
  MAP_ELEMENT_ACTIONS, MAP_SELECTION_LIST_LIMIT, actionSchemaOf, describeElementAction, diffOutline, isMapJsonValue, listActionsOf,
  mapElementIdOf, projectMapTree, resolveMapTreeOptions,
} from '../src/tree.ts'

const source = {
  revision: 42,
  camera: { center: [116.39, 39.9], zoom: 12 },
  basemap: { id: 'esri-world-imagery', title: 'World Imagery' },
  layers: [
    { id: 'roads', title: 'Roads', visible: true, featureCount: 1234, kind: 'feature' },
    { id: 'parks', title: 'Parks', visible: false },
  ],
  annotations: [{ id: 'a1', title: 'Site A' }],
  selectedFeatureIds: ['f1', 'f2'],
}
const defaults = { maxElements: 2000, maxDepth: 25 }
const full = resolveMapTreeOptions({}, defaults)
const refuses = (run, code, pattern) => {
  assert.throws(run, error => {
    assert.ok(error instanceof MapCuaError, `expected MapCuaError, got ${error?.name}`)
    assert.equal(error.code, code)
    if (pattern !== undefined) assert.match(error.message, pattern)
    return true
  })
}
const byRef = (projection, ref) => [...projection.elements.values()].find(element => element.ref === ref)

test('the outline lists window, camera, basemap, layers with visibility and feature count, annotations, and the selection', () => {
  const { tree, snapshotId } = projectMapTree(source, full)
  assert.equal(snapshotId, 'map-snapshot:42')
  assert.equal(tree, [
    `window "Session map" [${mapElementIdOf('window', 'main')}]`,
    '  camera center 116.39, 39.9 zoom 12',
    `  basemap "World Imagery" [${mapElementIdOf('basemap', 'esri-world-imagery')}]`,
    '  layers (2)',
    `    layer "Roads" [${mapElementIdOf('layer', 'roads')}] visible, 1234 features`,
    `    layer "Parks" [${mapElementIdOf('layer', 'parks')}] hidden`,
    '  annotations (1)',
    `    annotation "Site A" [${mapElementIdOf('annotation', 'a1')}]`,
    '  selection 2 features: f1, f2',
  ].join('\n'))
})

test('a sparse snapshot omits what it lacks and falls back to ids for missing titles', () => {
  const { tree } = projectMapTree({ revision: 'v7', basemap: { id: 'gray' }, layers: [{ id: 'l', title: '', visible: true }], annotations: [{ id: 'n1' }] }, full)
  assert.equal(tree, [
    `window "Session map" [${mapElementIdOf('window', 'main')}]`,
    `  basemap "gray" [${mapElementIdOf('basemap', 'gray')}]`,
    '  layers (1)',
    `    layer "" [${mapElementIdOf('layer', 'l')}] visible`,
    '  annotations (1)',
    `    annotation "n1" [${mapElementIdOf('annotation', 'n1')}]`,
    '  selection none',
  ].join('\n'))
})

test('element ids are opaque, stable across snapshots, unique within one, and never contain the map id', () => {
  const first = projectMapTree(source, full)
  const again = projectMapTree({ ...source, revision: 43 }, full)
  assert.equal(first.elements.size, 5)
  for (const [id, element] of first.elements) {
    assert.match(id, /^el-[0-9a-z]+$/)
    assert.ok(!id.includes(element.ref))
    assert.equal(again.elements.get(id)?.ref, element.ref)
  }
  assert.equal(new Set(first.elements.keys()).size, first.elements.size)
  assert.equal(mapElementIdOf('layer', 'roads'), mapElementIdOf('layer', 'roads'))
  assert.notEqual(mapElementIdOf('layer', 'roads'), mapElementIdOf('layer', 'parks'))
  assert.notEqual(mapElementIdOf('layer', 'roads'), mapElementIdOf('annotation', 'roads'))
  assert.notEqual(mapElementIdOf('layer', 'roads', 0), mapElementIdOf('layer', 'roads', 1))
})

test('duplicate map ids still receive distinct element ids', () => {
  const projection = projectMapTree({
    revision: 1, layers: [{ id: 'x', title: 'A', visible: true }, { id: 'x', title: 'B', visible: true }], annotations: [],
  }, full)
  assert.equal(projection.elements.size, 3)
  assert.equal(new Set(projection.elements.keys()).size, 3)
  assert.deepEqual([...projection.elements.values()].filter(element => element.ref === 'x').map(element => element.label), ['A', 'B'])
})

test('many elements stay unique', () => {
  const layers = Array.from({ length: 500 }, (_, index) => ({ id: `layer-${index}`, title: `Layer ${index}`, visible: index % 2 === 0 }))
  const projection = projectMapTree({ revision: 1, layers, annotations: [] }, full)
  assert.equal(projection.elements.size, 501)
  assert.equal(new Set(projection.elements.keys()).size, 501)
  assert.equal(projection.truncated, false)
})

test('each element kind advertises its actions, and the first is the invoke default', () => {
  assert.deepEqual(MAP_ELEMENT_ACTIONS, {
    window: ['zoom-in', 'zoom-out'], basemap: ['select'], layer: ['toggle-visibility', 'zoom-to'], annotation: ['zoom-to', 'delete'],
  })
  const projection = projectMapTree(source, full)
  assert.deepEqual(byRef(projection, 'main')?.actions, ['zoom-in', 'zoom-out'])
  assert.deepEqual(byRef(projection, 'esri-world-imagery')?.actions, ['select'])
  assert.deepEqual(byRef(projection, 'roads')?.actions, ['toggle-visibility', 'zoom-to'])
  assert.deepEqual(byRef(projection, 'a1')?.actions, ['zoom-to', 'delete'])
  assert.equal(byRef(projection, 'roads')?.kind, 'layer')
})

test('details adds the map id, the kind, and the actions to every element line', () => {
  const { tree } = projectMapTree(source, resolveMapTreeOptions({ details: true }, defaults))
  assert.ok(tree.includes(`layer "Roads" [${mapElementIdOf('layer', 'roads')}] visible, 1234 features (id roads, feature; actions toggle-visibility, zoom-to)`))
  assert.ok(tree.includes(`basemap "World Imagery" [${mapElementIdOf('basemap', 'esri-world-imagery')}] (id esri-world-imagery, basemap; actions select)`))
  assert.ok(tree.includes(`window "Session map" [${mapElementIdOf('window', 'main')}] (id main, window; actions zoom-in, zoom-out)`))
  assert.ok(tree.includes(`layer "Parks" [${mapElementIdOf('layer', 'parks')}] hidden (id parks; actions toggle-visibility, zoom-to)`))
  assert.ok(!projectMapTree(source, full).tree.includes('(id '))
})

test('maxElements cuts the element list in visiting order and reports the cut', () => {
  const projection = projectMapTree(source, resolveMapTreeOptions({ maxElements: 3 }, defaults))
  assert.deepEqual([...projection.elements.values()].map(element => element.ref), ['main', 'esri-world-imagery', 'roads'])
  assert.equal(projection.truncated, true)
  assert.ok(projection.tree.includes('"Roads"'))
  assert.ok(!projection.tree.includes('"Parks"'))
  assert.ok(!projection.tree.includes('"Site A"'))
  assert.ok(projection.tree.includes('selection 2 features: f1, f2'))
  assert.ok(projection.tree.endsWith('… 2 elements not shown (maxElements 3)'))
  assert.equal(projectMapTree(source, resolveMapTreeOptions({ maxElements: 5 }, defaults)).truncated, false)
})

test('maxDepth cuts deeper nodes and reports the cut', () => {
  const two = projectMapTree(source, resolveMapTreeOptions({ maxDepth: 2 }, defaults))
  assert.deepEqual([...two.elements.values()].map(element => element.ref), ['main', 'esri-world-imagery'])
  assert.ok(two.tree.includes('layers (2)'))
  assert.ok(two.tree.includes('camera center 116.39, 39.9 zoom 12'))
  assert.ok(!two.tree.includes('layer "Roads"'))
  assert.equal(two.truncated, true)
  assert.ok(two.tree.endsWith('… 3 nodes not shown (maxDepth 2)'))
  const one = projectMapTree(source, resolveMapTreeOptions({ maxDepth: 1 }, defaults))
  assert.equal(one.tree, `window "Session map" [${mapElementIdOf('window', 'main')}]\n… 8 nodes not shown (maxDepth 1)`)
})

test('a long selection is summarized, and the two limits report their cuts separately', () => {
  const ids = Array.from({ length: MAP_SELECTION_LIST_LIMIT + 3 }, (_, index) => `f${index}`)
  const summarized = projectMapTree({ revision: 1, layers: [], annotations: [], selectedFeatureIds: ids }, full)
  const shown = ids.slice(0, MAP_SELECTION_LIST_LIMIT).join(', ')
  assert.ok(summarized.tree.endsWith(`selection 23 features: ${shown}, 3 more`))
  const both = projectMapTree(source, resolveMapTreeOptions({ maxElements: 1, maxDepth: 2 }, defaults))
  assert.equal(both.elements.size, 1)
  assert.ok(both.tree.endsWith('… 1 element not shown (maxElements 1)\n… 3 nodes not shown (maxDepth 2)'))
  assert.equal(both.truncated, true)
})

test('listActionsOf and describeElementAction bind an element action and refuse stale or unknown targets', () => {
  const { elements } = projectMapTree(source, full)
  const roads = byRef({ elements }, 'roads').elementId
  assert.deepEqual(listActionsOf(elements, roads), ['toggle-visibility', 'zoom-to'])
  assert.deepEqual(describeElementAction(elements, roads, 'toggle-visibility', true, 42), { kind: 'element', elementId: roads, ref: 'roads', action: 'toggle-visibility', argument: true, revision: 42 })
  assert.deepEqual(describeElementAction(elements, roads, 'toggle-visibility', false, 42), { kind: 'element', elementId: roads, ref: 'roads', action: 'toggle-visibility', argument: false, revision: 42 })
  assert.deepEqual(describeElementAction(elements, roads, 'toggle-visibility', null, 42), { kind: 'element', elementId: roads, ref: 'roads', action: 'toggle-visibility', revision: 42 })
  assert.deepEqual(describeElementAction(elements, roads, 'toggle-visibility', undefined, 42), { kind: 'element', elementId: roads, ref: 'roads', action: 'toggle-visibility', revision: 42 })
  assert.deepEqual(describeElementAction(elements, roads, 'zoom-to', undefined, 42), { kind: 'element', elementId: roads, ref: 'roads', action: 'zoom-to', revision: 42 })
  const site = byRef({ elements }, 'a1').elementId
  assert.deepEqual(describeElementAction(elements, site, 'delete', null, 42), { kind: 'element', elementId: site, ref: 'a1', action: 'delete', revision: 42 })
  refuses(() => listActionsOf(elements, 'el-missing'), 'STALE_SNAPSHOT', /el-missing/)
  refuses(() => describeElementAction(elements, 'el-missing', 'zoom-to', undefined, 42), 'STALE_SNAPSHOT')
  refuses(() => describeElementAction(elements, roads, 'delete', undefined, 42), 'UNSUPPORTED_ACTION', /layer "Roads"/)
  refuses(() => describeElementAction(elements, roads, 'toggle-visibility', 'yes', 42), 'INVALID_ARGUMENT', /boolean/)
  refuses(() => describeElementAction(elements, roads, 'zoom-to', true, 42), 'INVALID_ARGUMENT', /no argument/)
  refuses(() => describeElementAction(elements, site, 'select', { id: 1 }, 42), 'UNSUPPORTED_ACTION', /annotation "Site A"/)
})

test('actionSchemaOf describes a boolean argument for toggle-visibility and none for every other action', () => {
  assert.deepEqual(actionSchemaOf('toggle-visibility'), {
    type: 'object',
    properties: { argument: { type: 'boolean', description: 'New layer visibility; omit or pass null to flip the current one.' } },
    required: [],
    additionalProperties: false,
  })
  for (const action of ['zoom-to', 'select', 'delete', 'zoom-in', 'zoom-out']) {
    const schema = actionSchemaOf(action)
    assert.equal(schema.type, 'object')
    assert.equal(schema.additionalProperties, false)
    assert.deepEqual(schema.required, [])
    assert.deepEqual(Object.keys(schema.properties), ['argument'])
    assert.equal(schema.properties.argument.type, 'null')
    assert.equal(typeof schema.properties.argument.description, 'string')
  }
  refuses(() => actionSchemaOf('press'), 'UNSUPPORTED_ACTION', /press/)
  refuses(() => actionSchemaOf(''), 'UNSUPPORTED_ACTION')
})

test('diffOutline marks added and removed lines and reports an unchanged outline', () => {
  const before = projectMapTree(source, full).tree
  const after = projectMapTree({ ...source, layers: [{ id: 'roads', title: 'Roads', visible: false }, { id: 'water', title: 'Water', visible: true }], selectedFeatureIds: [] }, full).tree
  const diff = diffOutline(before, after)
  const lines = diff.split('\n')
  assert.equal(lines[0], 'changes since the previous read (+ added, - removed; unchanged lines omitted)')
  assert.ok(lines.includes(`-    layer "Roads" [${mapElementIdOf('layer', 'roads')}] visible, 1234 features`))
  assert.ok(lines.includes(`+    layer "Roads" [${mapElementIdOf('layer', 'roads')}] hidden`))
  assert.ok(lines.includes(`+    layer "Water" [${mapElementIdOf('layer', 'water')}] visible`))
  assert.ok(lines.includes('-  selection 2 features: f1, f2'))
  assert.ok(lines.includes('+  selection none'))
  assert.ok(!lines.some(line => line.includes('basemap')))
  assert.equal(diffOutline(before, before), 'no changes since the previous read')
  assert.equal(diffOutline('a\nb', 'b\na'), 'no changes since the previous read')
})

test('isMapJsonValue admits finite JSON and rejects anything a direct caller could pass instead', () => {
  for (const value of [null, true, 0, -1.5, 'x', [], [1, 'a', null], { a: [false], b: { c: 'd' } }]) assert.equal(isMapJsonValue(value), true)
  for (const value of [undefined, Number.NaN, Number.POSITIVE_INFINITY, () => 1, Symbol('s'), { f: () => 1 }, [undefined]]) {
    assert.equal(isMapJsonValue(value), false)
  }
})

test('resolveMapTreeOptions fills omitted limits from the defaults and reads details strictly', () => {
  assert.deepEqual(resolveMapTreeOptions({}, defaults), { details: false, maxElements: 2000, maxDepth: 25 })
  assert.deepEqual(resolveMapTreeOptions({ details: true, maxElements: 10, maxDepth: 2, includeMenus: true, showDiff: false }, defaults), { details: true, maxElements: 10, maxDepth: 2 })
  assert.deepEqual(resolveMapTreeOptions({ details: false }, { maxElements: 7, maxDepth: 3 }), { details: false, maxElements: 7, maxDepth: 3 })
})
