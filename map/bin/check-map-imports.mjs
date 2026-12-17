/** Inspect the Git index so partial staging cannot hide an imported dataset. */
import { execFileSync } from 'node:child_process'
import { isMapImport } from './public-release-privacy.mjs'

const git = (...args) => execFileSync('git', args, { maxBuffer: 64 * 1024 * 1024 })
const paths = git('diff', '--cached', '--name-only', '--no-renames', '--diff-filter=AMT', '-z')
for (const file of paths.toString('utf8').split('\0')) {
  if (!file || !isMapImport(file, git('show', `:${file}`))) continue
  console.error(`Map import blocked: ${file}. Keep point exports and workspace snapshots outside the repository.`)
  process.exitCode = 1
}
