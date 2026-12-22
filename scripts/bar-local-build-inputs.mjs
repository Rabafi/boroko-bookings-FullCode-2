// Content fingerprint for inputs that determine the packaged local Bar service.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const INPUTS = [
  'services/bar-local/src', 'services/bar-local/db', 'services/bar-local/scripts',
  'services/bar-local/packaging', 'services/bar-local/package.json',
  'services/bar-local/package-lock.json', 'services/bar-local/tsconfig.json',
  'packages/bar-contracts/src', 'packages/bar-contracts/package.json', 'packages/bar-contracts/tsconfig.json',
  'src/main/bar-local/client.js', 'legacy-pos/src/main/bar-local/client.js',
  'scripts/stage-bar-local-server.mjs', 'scripts/bar-local-build-inputs.mjs',
  'scripts/bar-local-compatibility.mjs', 'package-lock.json'
]

export function barLocalInputFingerprint(root) {
  const base = resolve(root)
  const hash = createHash('sha256')
  hash.update(process.version).update('\0')
  const files = []
  function visit(path) {
    if (!existsSync(path)) { files.push([relative(base, path).split(sep).join('/'), null]); return }
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) throw new Error(`Refusing a symbolic link in local Bar build inputs: ${path}`)
    if (stat.isDirectory()) { for (const name of readdirSync(path).sort()) visit(join(path, name)); return }
    if (!stat.isFile()) throw new Error(`Unsupported local Bar build input: ${path}`)
    files.push([relative(base, path).split(sep).join('/'), path])
  }
  for (const input of INPUTS) visit(join(base, input))
  for (const [name, path] of files) {
    hash.update(name).update('\0')
    if (path === null) hash.update('missing\0')
    else { const bytes = readFileSync(path); hash.update(String(bytes.length)).update('\0').update(bytes).update('\0') }
  }
  return hash.digest('hex')
}
