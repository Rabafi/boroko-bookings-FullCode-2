import { createHash } from 'node:crypto'
import { constants, copyFileSync, existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

// Run only after inspecting the raw and annotated images. This copies evidence
// to new paths and never changes approved documents, existing assets or manifests.
if (process.argv.length !== 3 || process.argv[2] !== '--confirm-visual-review') {
  throw new Error('Inspect both capture sets first, then pass --confirm-visual-review.')
}
const root = resolve('.')
const assets = 'docs/bar-manual/assets/screenshots'
const specs = [
  { folder: '.tmp/bar-shared-till-readiness-capture-v2', manifest: 'shared-till-readiness-capture-20261223-v2.json',
    names: ['53-shared-till-keyboard-v2', '54-ready-to-trade-unknown-v2', '55-ready-to-trade-blocked-v2'],
    sources: ['src/renderer/src/components/hospitality-pos/HposTillOperatorDialog.jsx',
      'src/renderer/src/components/hospitality-pos/useBarDialogKeyboard.js',
      'src/renderer/src/components/hospitality-pos/HposSetupReadiness.jsx',
      'src/renderer/src/components/hospitality-pos/bar-local/hposSetupReadiness.js',
      'src/renderer/src/styles/hospitality-pos.css'] },
  { folder: '.tmp/bar-licence-delivery-capture-v1', manifest: 'licence-delivery-capture-20261223-v1.json',
    names: ['57-licence-delivery-status'],
    sources: ['src/renderer/src/components/hospitality-pos/BarCloudSyncSetupTask.jsx', 'src/shared/cloudSyncIntent.js'],
    outputNames: ['57-licence-delivery-status-v1'] }
]
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const absolute = relative => join(root, ...relative.split('/'))
// All paths are fixed above. Reject links at every component, including files.
function requirePlain(relative, directory = false) {
  let current = root
  for (const part of relative.split('/')) {
    if (!part || part === '.' || part === '..') throw new Error('Invalid path: ' + relative)
    current = join(current, part)
    const stat = lstatSync(current)
    if (stat.isSymbolicLink() || (current === absolute(relative) && !(directory ? stat.isDirectory() : stat.isFile()))) {
      throw new Error('Unexpected file type or link: ' + relative)
    }
  }
  return current
}
for (const dir of [assets, assets + '/raw', assets + '/annotated']) requirePlain(dir, true)
const copies = [], manifests = [], destinations = new Set()
function reserve(relative) {
  const destination = absolute(relative)
  if (existsSync(destination) || destinations.has(destination)) throw new Error('Destination already exists: ' + relative)
  destinations.add(destination)
  return destination
}
for (const spec of specs) {
  requirePlain(spec.folder, true)
  const capture = JSON.parse(readFileSync(requirePlain(spec.folder + '/capture.json'), 'utf8'))
  const fingerprints = capture.source_sha256_lf
  if (!fingerprints || Object.keys(fingerprints).length !== spec.sources.length
    || !spec.sources.every(source => typeof fingerprints[source] === 'string')) throw new Error('Unexpected source list: ' + spec.folder)
  for (const source of spec.sources) {
    const actual = sha(readFileSync(requirePlain(source), 'utf8').replaceAll('\r\n', '\n'))
    if (actual !== fingerprints[source]) throw new Error('Source changed since capture: ' + source)
  }
  if (!Array.isArray(capture.results) || capture.results.length !== spec.names.length) throw new Error('Unexpected capture count: ' + spec.folder)
  const results = spec.names.map((name, i) => {
    const result = capture.results[i]
    if (result?.name !== name || result.raw !== `raw/${name}.png` || result.annotated !== `annotated/${name}-annotated.png`
      || !Array.isArray(result.notes) || !result.notes.every(note => typeof note === 'string' && note.length <= 500)) {
      throw new Error('Unexpected capture entry: ' + name)
    }
    const output = spec.outputNames?.[i] ?? name
    const normalized = { ...result, name: output, raw: `raw/${output}.png`, annotated: `annotated/${output}-annotated.png` }
    for (const kind of ['raw', 'annotated']) {
      const source = requirePlain(`${spec.folder}/${result[kind]}`)
      const bytes = readFileSync(source)
      const digest = result[`${kind}_sha256`]
      if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || !/^[0-9a-f]{64}$/.test(digest) || sha(bytes) !== digest) {
        throw new Error('Invalid PNG or hash: ' + result[kind])
      }
      copies.push({ source, destination: reserve(`${assets}/${normalized[kind]}`), digest })
    }
    return normalized
  })
  manifests.push({ destination: reserve(`${assets}/${spec.manifest}`), content: JSON.stringify({
    scope: capture.scope, source_sha256_lf: fingerprints, results,
    limits: 'Synthetic component evidence. Visual review was asserted for this copy. Guide approval and installed verification remain separate.'
  }, null, 2) + '\n' })
}
// Preflight both sets before writing. Exclusive creation preserves existing work.
// A write failure leaves any already copied files for explicit inspection.
for (const item of copies) {
  copyFileSync(item.source, item.destination, constants.COPYFILE_EXCL)
  if (sha(readFileSync(item.destination)) !== item.digest) throw new Error('Copied file hash mismatch: ' + basename(item.destination))
}
for (const item of manifests) writeFileSync(item.destination, item.content, { flag: 'wx' })
console.log(`Copied ${copies.length} images and ${manifests.length} manifests to ${assets}.`)
