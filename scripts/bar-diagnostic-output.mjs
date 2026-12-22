import { existsSync, lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'

// A diagnostic build must never replace a retained installer or write outside dist.
export function barDiagnosticOutput(root, name) {
  if (typeof name !== 'string' || !/^hospitality-pos-diagnostic-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error('Use a new hospitality-pos-diagnostic-<label> output name.')
  }
  const base = path.join(realpathSync(root), 'dist')
  if (!existsSync(base) || !lstatSync(base).isDirectory() || lstatSync(base).isSymbolicLink()
    || realpathSync(base) !== base) throw new Error('The project dist directory must be a local directory.')
  const output = path.join(base, name)
  if (existsSync(output)) throw new Error('The diagnostic output already exists. Choose a new name to preserve it.')
  return output
}
