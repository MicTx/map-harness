/** Model-facing map guidance for both tool forms. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAP_CUA_METHODS } from '../src/surface.ts'
import { mapGuidance } from '../src/guidance.ts'

const both = [['raw'], ['standalone']]

for (const [kind] of both) {
  test(`${kind} guidance states the observe → act → verify loop and the facts a model needs to operate the map`, () => {
    const text = mapGuidance(kind)
    assert.match(text, /getApp/)
    assert.match(text, /screenshot before any coordinate input/)
    assert.match(text, /thousandths \(0–999\)/)
    assert.match(text, /SCREENSHOT_REQUIRED/)
    assert.match(text, /latest getState/)
    assert.match(text, /snapshotId/)
    assert.match(text, /STALE_SNAPSHOT/)
    assert.match(text, /least disruptive action/)
    assert.match(text, /dispatch evidence only/)
    assert.match(text, /hit test/)
    assert.match(text, /candidate revision/)
    assert.match(text, /Observe again/)
    assert.match(text, /UNSUPPORTED_KEY/)
    assert.match(text, /UNSUPPORTED_METHOD/)
    assert.match(text, /Escape finishes continuous use/)
    assert.match(text, /no desktop, helper process, or system mouse and keyboard/)
    assert.equal(text.includes('System input is disabled'), false)
  })
}

test('raw guidance spells the cua call forms and standalone guidance the program forms', () => {
  const raw = mapGuidance('raw')
  const program = mapGuidance('standalone')
  assert.match(raw, /Call forms \(method, params\): getApp \{ selector: "map" \}/)
  assert.match(raw, /pressKey \{ appHandle, key, modifiers\? \}/)
  assert.match(raw, /performAction \{ appHandle, windowId: "main", snapshotId, elementId, action, argument\? \}/)
  assert.doesNotMatch(raw, /cua\.getApp\(/)
  assert.match(program, /const app = await cua\.getApp\('map'\)/)
  assert.match(program, /await win\.click\(\[500, 500\], \{ relative: true \}\)/)
  assert.match(program, /await win\.getAccessibilityTree\(\{ details: true \}\)/)
  assert.doesNotMatch(program, /Call forms/)
  assert.notEqual(raw, program)
})

test('guidance names every bound key and every unsupported operation, and only served methods', () => {
  const text = mapGuidance('raw')
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ZoomIn', 'ZoomOut', 'Escape']) assert.ok(text.includes(key), key)
  assert.match(text, /Enter is unbound/)
  assert.match(text, /sendKeyEvent fails with UNSUPPORTED_ACTION/)
  assert.equal(text.includes('sendKeyEvent {'), false)
  for (const method of ['launchApp', 'activate', 'show', 'setValue', 'selectText', 'typeText', 'paste']) assert.ok(text.includes(method), method)
  for (const method of MAP_CUA_METHODS) assert.ok(text.includes(method), method)
})
