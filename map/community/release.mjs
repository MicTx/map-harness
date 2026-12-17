/** Create a clean plugin export or a commit-pinned index. No network or Git writes. */
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tsImport } from 'tsx/esm/api'

const root = import.meta.dirname
const repo = 'https://github.com/MicTx/dsh-plugin-map'
const allow = [
  'README.md', 'README.zh.md', 'client/index.js', 'cordis.patch.yml', 'host/geometry.js',
  'host/index.js', 'icon.svg', 'locale/en.json', 'locale/zh.json', 'package.json',
]
const read = path => readFileSync(path, 'utf8')
const json = path => JSON.parse(read(path))

function checkText(path, bytes) {
  const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const privateContent = [
    /\0|-----BEGIN [\w ]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{16,}/iu,
    /\b(?:api[_-]?key|token|password|secret|authorization|tk)\s*["']?\s*[:=]\s*["']?[\w.-]{8,}/iu,
    /\b[A-F0-9]{32,}\b/iu,
    /(?:\/Users\/|\/home\/|[a-z]:[\\/]Users[\\/]|\.local\b|localhost|127\.0\.0\.1)/iu,
    /https?:\/\/(?!github\.com\/MicTx\/dsh-plugin-map\b|api\.tianditu\.gov\.cn\/v2\/search\b|polyformproject\.org\/licenses\/|www\.w3\.org\/2000\/svg\b|raw\.githubusercontent\.com\/MicTx\/dsh-plugin-map\/)/iu,
  ]
  const checked = path === 'LICENSE' ? value.replace('Copyright Yoyodyne, Inc. (http://example.com)', '') : value
  if (privateContent.some(pattern => pattern.test(checked))) throw new Error('Private or unexpected content in ' + path)
}

function inventory(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap(item => {
    const path = prefix + item.name
    if (item.isDirectory()) return inventory(join(dir, item.name), path + '/')
    if (!item.isFile()) throw new Error('Non-regular input in plugin')
    return [path]
  }).sort()
}

/**
 * Fail closed on extra paths, links, unsupported text or a failed Gitleaks scan.
 * @param {string} target - New empty export path, created by this call.
 * @param {string} source - Plugin source directory.
 */
export function stage(target, source = join(root, 'plugin')) {
  if (!lstatSync(source).isDirectory() || JSON.stringify(inventory(source).filter(path => path !== 'README.i18n.yaml')) !== JSON.stringify(allow)) {
    throw new Error('Unexpected plugin inventory')
  }
  mkdirSync(target, { mode: 0o700 })
  try {
    for (const path of [...allow, 'LICENSE']) {
      const file = path === 'LICENSE' ? resolve(root, '../../LICENSE') : join(source, path)
      if (!lstatSync(file).isFile()) throw new Error('Expected a regular file')
      const bytes = readFileSync(file)
      checkText(path, bytes)
      const output = join(target, path)
      mkdirSync(dirname(output), { recursive: true })
      writeFileSync(output, bytes, { flag: 'wx' })
    }
    const pkg = json(join(target, 'package.json'))
    if (pkg.name !== 'dsh-plugin-map' || pkg.private || pkg.scripts || pkg.dependencies || pkg.devDependencies
      || pkg.license !== 'PolyForm-Noncommercial-1.0.0' || pkg.homepage !== repo
      || !read(join(target, 'LICENSE')).startsWith('# PolyForm Noncommercial License 1.0.0')) {
      throw new Error('Unexpected plugin manifest or license')
    }
    execFileSync('gitleaks', ['dir', '--no-banner', '--redact', '--no-color', '.'], {
      cwd: target, env: { PATH: process.env.PATH }, stdio: 'pipe',
    })
  } catch (error) {
    rmSync(target, { recursive: true })
    throw error
  }
}

/**
 * Derive the bilingual listing solely from the exported product and a public revision.
 * @param {string} directory - Audited package root.
 * @param {string} commit - Full public Git commit id.
 * @param {number} timestamp - Publication time in Unix seconds.
 * @returns {Promise<object>} Validated DSH market index.
 */
export async function marketIndex(directory, commit, timestamp) {
  const pkg = json(join(directory, 'package.json'))
  const en = json(join(directory, 'locale/en.json')).meta
  const zh = json(join(directory, 'locale/zh.json')).meta
  const index = {
    format: 1, title: { en: 'Map Harness community plugins', zh: 'Map Harness 社区插件' },
    plugins: [{
      name: pkg.name, title: { en: en.title, zh: zh.title }, description: { en: en.description, zh: zh.description },
      author: 'MicTx', homepage: repo, repository: { url: repo },
      icon: 'data:image/svg+xml;base64,' + readFileSync(join(directory, 'icon.svg')).toString('base64'),
      versions: [{
        version: pkg.version, publishTimestamp: timestamp,
        engines: { dsh: pkg.engines.dsh }, source: { type: 'git', url: repo, commit },
      }],
    }],
  }
  const { parseMarketIndex } = await tsImport('../../packages/util/plugin-market-index/src/index.ts', import.meta.url)
  parseMarketIndex(index, 'https://raw.githubusercontent.com/MicTx/dsh-plugin-map/main/index.json')
  return index
}

if (import.meta.main) {
  const [, , mode, directory, commit, time] = process.argv
  if (mode === 'stage' && directory) stage(directory)
  else if (mode === 'index' && directory && commit && time) {
    const listing = await marketIndex(directory, commit, Number(time))
    process.stdout.write(JSON.stringify(listing, null, 2) + '\n')
  } else throw new Error('Expected stage <new-directory> or index <directory> <public-commit> <unix-seconds>')
}
