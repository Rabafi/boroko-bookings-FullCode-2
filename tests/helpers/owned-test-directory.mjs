import fs from 'node:fs'
import path from 'node:path'

// Only directories created by this process are eligible for test cleanup.
const owned = new Map()
const samePath = (a, b) => process.platform === 'win32'
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b)

export function createOwnedTestDirectory(parent, prefix) {
  parent = path.resolve(parent)
  if (!samePath(fs.realpathSync(parent), parent) || fs.lstatSync(parent).isSymbolicLink()
      || !/^[a-z0-9-]+-$/.test(prefix)) throw Error('Unsafe test scratch parent or prefix')
  const directory = fs.mkdtempSync(path.join(parent, prefix))
  const identity = fs.lstatSync(directory)
  owned.set(directory, { parent, identity })
  return directory
}

export function cleanupOwnedTestDirectory(directory) {
  const record = owned.get(directory)
  if (!record) throw Error('Test scratch was not created by this process')
  if (!fs.existsSync(directory)) { owned.delete(directory); return }
  const current = fs.lstatSync(directory)
  if (!samePath(path.dirname(directory), record.parent) || !samePath(fs.realpathSync(directory), directory)
      || current.isSymbolicLink() || !current.isDirectory()
      || current.dev !== record.identity.dev || current.ino !== record.identity.ino) throw Error('Test scratch identity changed')
  const pending = [directory]
  while (pending.length) {
    const parent = pending.pop()
    for (const name of fs.readdirSync(parent)) {
      const entry = path.join(parent, name), stat = fs.lstatSync(entry)
      if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))
          || !samePath(fs.realpathSync(entry), entry)) throw Error('Linked or unsupported test scratch entry')
      if (stat.isDirectory()) pending.push(entry)
    }
  }
  fs.rmSync(directory, { recursive: true })
  owned.delete(directory)
}

process.once('exit', () => {
  for (const directory of owned.keys()) {
    try { cleanupOwnedTestDirectory(directory) }
    catch (error) { process.stderr.write('Retained uncertain test scratch: ' + error.message + '\n') }
  }
})
