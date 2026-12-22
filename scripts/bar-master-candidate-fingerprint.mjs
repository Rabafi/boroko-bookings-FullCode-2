// Fingerprint the current checkout without changing the Git index or creating a release.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const paths = bytes => bytes.toString('utf8').split('\0').filter(Boolean)
const head = git('rev-parse', 'HEAD').toString('utf8').trim()
const tracked = new Set([
  ...paths(git('diff', '--no-renames', '--name-only', '-z', 'HEAD')),
  ...paths(git('diff', '--cached', '--no-renames', '--name-only', '-z'))
])
// Other projects retain untracked audit databases and historical evidence in
// this checkout. Include untracked product inputs without reading those data.
const productInput = /^(?:src\/|legacy-pos\/|services\/bar-local\/|packages\/bar-contracts\/|manager-pwa\/|tests\/|scripts\/|docs\/bar-manual\/|(?:package(?:-lock)?\.json|tsconfig[^/]*|electron[^/]*))/
const untracked = paths(git('ls-files', '--others', '--exclude-standard', '-z')).filter(name => productInput.test(name))
const changed = new Set([...tracked, ...untracked])
// Qualification outputs are excluded to avoid a self-referential fingerprint.
const evidencePrefix = 'docs/engineering/bar-master-2026-12-22/'
const entries = [...changed].filter(name => !name.startsWith(evidencePrefix)).sort().map(name => {
  const file = path.join(root, name)
  let stat
  try { stat = lstatSync(file) } catch (error) {
    if (error.code === 'ENOENT') return [name, 'deleted']
    throw error
  }
  if (stat.isSymbolicLink()) return [name, 'link', sha256(readlinkSync(file))]
  if (!stat.isFile()) throw new Error(`Unsupported checkout entry: ${name}`)
  return [name, 'file', sha256(readFileSync(file))]
})
const fingerprint = sha256(JSON.stringify({ version: 1, head, entries }))
process.stdout.write(JSON.stringify({ version: 1, head, fingerprint, changed_files: entries.length,
  staged_diff_sha256: sha256(git('diff', '--cached', '--binary')), excluded: evidencePrefix, entries }, null, 2) + '\n')
