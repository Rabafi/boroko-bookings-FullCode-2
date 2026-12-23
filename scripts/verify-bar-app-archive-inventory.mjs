import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { createReadStream, lstatSync, mkdtempSync, openSync, closeSync, rmSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'

// Usage: node scripts/verify-bar-app-archive-inventory.mjs <installer.exe|app-64.7z> <win-unpacked> <7z.exe>
// Only the inner archive is written to a new temporary directory for an installer.
// Key archive files are hashed through stdout, without unpacking the application.
export function archivePath(value) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f:]/.test(value)) throw Error(`Unsafe archive path: ${value}`)
  const normalized = value.replaceAll('\\', '/')
  if (normalized.startsWith('/') || normalized.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) {
    throw Error(`Unsafe archive path: ${value}`)
  }
  return normalized
}

export function parseListing(output, { requireCrc = true } = {}) {
  const separator = output.indexOf('----------')
  if (separator < 0) throw Error('Invalid 7-Zip listing.')
  const result = new Map()
  for (const block of output.slice(separator + 10).trim().split(/\r?\n\r?\n/)) {
    const fields = Object.fromEntries(block.split(/\r?\n/).filter(line => line.includes(' = ')).map(line => {
      const i = line.indexOf(' = ')
      return [line.slice(0, i), line.slice(i + 3)]
    }))
    if (!fields.Path) throw Error('Archive entry has no path.')
    const name = archivePath(fields.Path), key = name.toLowerCase()
    if (result.has(key)) throw Error(`Duplicate archive path: ${name}`)
    if (fields['Symbolic Link'] || fields['Hard Link'] || /(?:^|\s)l[rwx-]{9}/i.test(fields.Attributes ?? '')) throw Error(`Linked archive entry: ${name}`)
    const directory = fields.Folder === '+' || /^D/i.test(fields.Attributes ?? '') || /(?:^|\s)d[rwx-]{9}/i.test(fields.Attributes ?? '')
    const knownSize = /^\d+$/.test(fields.Size ?? '') && Number.isSafeInteger(Number(fields.Size))
    if (!directory && ((requireCrc && !knownSize)
      || (requireCrc && Number(fields.Size) > 0 && !/^[0-9a-f]{8}$/i.test(fields.CRC ?? '')))) {
      throw Error(`Missing archive size or CRC: ${name}`)
    }
    result.set(key, { name, original: fields.Path, directory, size: directory ? 0 : knownSize ? Number(fields.Size) : null, crc: (fields.CRC || '00000000').toUpperCase() })
  }
  return result
}

async function digestStream(stream) {
  const hash = createHash('sha256')
  let size = 0, crc = 0
  for await (const chunk of stream) {
    size += chunk.length
    crc = crc32(chunk, crc)
    hash.update(chunk)
  }
  return { size, crc: crc.toString(16).toUpperCase().padStart(8, '0'), sha256: hash.digest('hex') }
}

export async function directoryInventory(root) {
  const result = new Map()
  function visit(dir, prefix) {
    const stat = lstatSync(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error(`Unsafe directory: ${dir}`)
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const name = archivePath(prefix ? `${prefix}/${item.name}` : item.name), key = name.toLowerCase()
      if (result.has(key)) throw Error(`Duplicate directory path: ${name}`)
      const file = path.join(dir, item.name), info = lstatSync(file)
      if (info.isSymbolicLink()) throw Error(`Linked file: ${name}`)
      if (info.isDirectory()) { result.set(key, { name, directory: true }); visit(file, name) }
      else if (info.isFile()) result.set(key, { name, file, directory: false })
      else throw Error(`Unsupported file: ${name}`)
    }
  }
  visit(path.resolve(root), '')
  for (const [key, entry] of result) if (!entry.directory) result.set(key, { ...entry, ...await digestStream(createReadStream(entry.file)) })
  return result
}

export function compareInventory(archive, files) {
  const errors = []
  for (const [key, entry] of archive) {
    const local = files.get(key)
    if (!local && entry.directory) continue
    if (!local) errors.push(`Only in archive: ${entry.name}`)
    else if (entry.directory !== local.directory) errors.push(`Type mismatch: ${entry.name}`)
    else if (entry.name !== local.name) errors.push(`Path casing mismatch: ${entry.name}`)
    else if (!entry.directory && (entry.size !== local.size || entry.crc !== local.crc)) errors.push(`Size/CRC mismatch: ${entry.name}`)
  }
  for (const [key, entry] of files) if (!entry.directory && !archive.has(key)) errors.push(`Only in directory: ${entry.name}`)
  return errors
}

function archiveHash(sevenZip, archive, name) {
  return new Promise((resolve, reject) => {
    const child = spawn(sevenZip, ['x', '-so', '-y', '-spd', archive, '--', name], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', chunk => { if (stderr.length < 8192) stderr += chunk.toString() })
    const digest = digestStream(child.stdout)
    const exit = new Promise((done, fail) => {
      child.on('error', fail)
      child.on('close', code => code === 0 ? done() : fail(Error(`7-Zip file read failed (${code}): ${stderr}`)))
    })
    Promise.all([digest, exit]).then(([value]) => resolve(value), reject)
  })
}

export async function verifyArchive(input, root, sevenZip) {
  const run = args => execFileSync(sevenZip, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true })
  const listing = (archive, requireCrc = true) => parseListing(run(['l', '-slt', '-sccUTF-8', archive]), { requireCrc })
  let temporary
  try {
    let archive = path.resolve(input)
    if (/\.exe$/i.test(archive)) {
      const outer = listing(archive, false)
      const inner = [...outer.values()].filter(entry => !entry.directory && /(?:^|\/)app-64\.7z$/i.test(entry.name))
      if (inner.length !== 1) throw Error('Expected exactly one app-64.7z in the installer.')
      temporary = mkdtempSync(path.join(os.tmpdir(), 'bar-archive-inventory-'))
      archive = path.join(temporary, 'app-64.7z')
      const fd = openSync(archive, 'wx')
      try { execFileSync(sevenZip, ['x', '-so', '-y', '-spd', path.resolve(input), '--', inner[0].original], { stdio: ['ignore', fd, 'pipe'], windowsHide: true }) }
      finally { closeSync(fd) }
    }
    run(['t', archive])
    const entries = listing(archive), files = await directoryInventory(root)
    const errors = compareInventory(entries, files)
    if (errors.length) throw Error(`Archive inventory differs (${errors.length}):\n${errors.slice(0, 50).join('\n')}`)
    const required = ['resources/app.asar', 'resources/product.json', 'resources/bar-local-server/manifest.json',
      'resources/bar-local-server/server/dist/server.js', 'resources/bar-desktop-update-trust/trust.json']
    const guide = files.get('resources/bar-guides/document-manifest.json')
    if (guide) required.push(guide.name)
    const executables = [...files.values()].filter(entry => !entry.directory && /^[^/]+\.exe$/i.test(entry.name))
    if (!executables.length) throw Error('No application executable found.')
    required.push(...executables.map(entry => entry.name))
    const keyHashes = {}
    for (const name of required) {
      const entry = entries.get(name.toLowerCase()), local = files.get(name.toLowerCase())
      if (!entry || !local || entry.directory) throw Error(`Missing key file: ${name}`)
      const actual = await archiveHash(sevenZip, archive, entry.original)
      if (actual.sha256 !== local.sha256 || actual.size !== local.size) throw Error(`Key SHA-256 mismatch: ${name}`)
      keyHashes[name] = actual.sha256
    }
    return { archive_integrity: '7-Zip t passed', files_size_and_crc_checked: [...files.values()].filter(entry => !entry.directory).length,
      directories_checked: [...files.values()].filter(entry => entry.directory).length, key_archive_and_directory_sha256: keyHashes }
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, root, sevenZip, ...extra] = process.argv.slice(2)
  if (!input || !root || !sevenZip || extra.length) throw Error('Provide installer or archive, win-unpacked directory, and 7-Zip executable.')
  console.log(JSON.stringify(await verifyArchive(input, root, sevenZip), null, 2))
}
