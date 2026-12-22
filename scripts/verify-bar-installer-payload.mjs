import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { barLocalInputFingerprint } from './bar-local-build-inputs.mjs'
import { proveBarGuideArchive } from './bar-guide-archive-proof.mjs'

// Verify a locally built NSIS installer without installing or executing it.
// Usage: node scripts/verify-bar-installer-payload.mjs <installer> <7z> <stage>
const [installerArg, sevenZipArg, stageArg, ...options] = process.argv.slice(2)
if (!installerArg || !sevenZipArg || !stageArg) throw Error('Provide installer, 7z executable and local Bar stage paths.')
if (options.some(option => option !== '--require-approved-guides')) throw Error('Unknown installer verification option.')
const installer = path.resolve(installerArg), sevenZip = path.resolve(sevenZipArg), stage = path.resolve(stageArg)
const run = args => execFileSync(sevenZip, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true })
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function entries(archive) {
  const output = run(['l', '-slt', archive])
  const separator = output.indexOf('----------')
  if (separator < 0) throw Error('Invalid archive listing.')
  const result = new Map()
  for (const block of output.slice(separator + 10).split(/\r?\n\r?\n/)) {
    const values = Object.fromEntries(block.split(/\r?\n/).filter(s => s.includes(' = ')).map(s => {
      const i = s.indexOf(' = '); return [s.slice(0, i), s.slice(i + 3)]
    }))
    if (values.Path) result.set(values.Path.replaceAll('\\', '/').toLowerCase(), values)
  }
  return result
}
const manifestBytes = readFileSync(path.join(stage, 'manifest.json'))
const manifest = JSON.parse(manifestBytes)
if (manifest.source_fingerprint !== barLocalInputFingerprint(process.cwd())) throw Error('Stage source fingerprint is stale.')
run(['t', installer])
const outer = entries(installer)
const innerName = [...outer.keys()].find(p => p.endsWith('/app-64.7z'))
if (!innerName) throw Error('The NSIS application archive is missing.')
const temporary = mkdtempSync(path.join(process.cwd(), '.tmp', 'bar-installer-verify-'))
try {
  const originalName = outer.get(innerName).Path
  run(['x', '-y', `-o${temporary}`, installer, originalName])
  const inner = path.join(temporary, ...originalName.split(/[\\/]/))
  if (!existsSync(inner)) throw Error('The NSIS application archive could not be extracted.')
  run(['t', inner])
  const archive = entries(inner)
  let checked = 0
  for (const [name, expected] of [...Object.entries(manifest.files), ['manifest.json', sha(manifestBytes)]]) {
    const file = path.resolve(stage, name), relative = path.relative(stage, file)
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error(`Unsafe manifest path ${name}`)
    const bytes = readFileSync(file)
    if (sha(bytes) !== expected) throw Error(`Stage SHA-256 mismatch ${name}`)
    const archived = archive.get(`resources/bar-local-server/${name}`.toLowerCase())
    const crc = crc32(bytes).toString(16).toUpperCase().padStart(8, '0')
    if (!archived || Number(archived.Size) !== bytes.length || archived.CRC?.toUpperCase() !== crc) {
      throw Error(`Installer archive mismatch ${name}`)
    }
    checked++
  }
  for (const name of ['resources/app.asar', 'resources/product.json']) {
    if (!archive.has(name)) throw Error(`Missing packaged application file ${name}`)
  }
  const version = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).version
  const guides = proveBarGuideArchive(process.cwd(), version, archive, { required: options.includes('--require-approved-guides') })
  console.log(JSON.stringify({ installer, installer_sha256: sha(readFileSync(installer)), archive_integrity: '7-Zip t passed', bar_guides: guides,
    service_files_sha256_and_archive_crc_checked: checked, source_fingerprint: manifest.source_fingerprint,
    migrations: Object.keys(manifest.files).filter(n => n.startsWith('server/db/migrations/')).length }, null, 2))
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
