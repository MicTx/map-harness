/** Release tests use an isolated staging root and the repository's actual market reader. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'
import { marketIndex, stage } from '../release.mjs'

const plugin = resolve(import.meta.dirname, '../plugin')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-export-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('the packed plugin contains only approved bytes and its listing pins the Git source', async t => {
  const tmp = temporary(t)
  const output = join(tmp, 'package')
  stage(output)
  const pkg = json(join(output, 'package.json'))
  assert.equal(readFileSync(join(output, pkg.dsh.bundle.patch), 'utf8'),
    '- insert:\n    - id: dsh-plugin-map\n      name: dsh-plugin-map\n')
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', tmp],
    { cwd: output, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmp } }))
  const expected = ['package.json', ...pkg.files].sort()
  assert.deepEqual(pack.files.map(f => f.path).sort(), expected)
  const archive = join(tmp, pack.filename)
  for (const name of expected) {
    const bytes = execFileSync('tar', ['-xOf', archive, 'package/' + name])
    assert.deepEqual(bytes, readFileSync(join(output, name)))
  }
  const sha = '3'.repeat(40)
  const listing = await marketIndex(output, sha, 1797033600)
  const reader = await tsImport('../../../packages/util/plugin-market-index/src/index.ts', import.meta.url)
  const [entry] = reader.parseMarketIndex(listing, pkg.homepage).plugins
  const [version] = entry.versions
  assert.deepEqual(version.engines, pkg.engines)
  assert.equal(version.version, pkg.version)
  assert.equal(reader.marketInstallTarget(entry.name, version).spec, 'git+' + pkg.homepage + '.git#' + sha)
  await assert.rejects(marketIndex(output, 'main', 1797033600), /commit/u)
})

test('unexpected files, links and secrets stop an export without disclosing input', t => {
  const tmp = temporary(t)
  const source = join(tmp, 'input')
  const out = join(tmp, 'out')
  cpSync(plugin, source, { recursive: true })
  const extra = join(source, '.env')
  writeFileSync(extra, 'ignored')
  assert.throws(() => stage(out, source), /inventory/)
  rmSync(extra)
  const file = join(source, 'README.md')
  for (const marker of ['sk-' + 'a'.repeat(34), 'https://example.invalid/private', 'tk=' + 'B'.repeat(18)]) {
    writeFileSync(file, marker)
    assert.throws(() => stage(out, source), { message: 'Private or unexpected content in README.md' })
  }
  rmSync(file)
  symlinkSync(join(plugin, 'README.md'), file)
  assert.throws(() => stage(out, source), /Non-regular/)
})
