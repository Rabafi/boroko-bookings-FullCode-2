import { createHash } from 'node:crypto'
import { constants, copyFileSync, existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Promotion is exclusive and follows visual inspection of both synthetic images.
if (process.argv.length !== 3 || process.argv[2] !== '--confirm-visual-review') {
  throw new Error('Inspect the raw and annotated payment captures before promotion.')
}
const root = resolve('.')
function plain(relative, directory = false) {
  let path = root
  for (const part of relative.split('/')) {
    if (!part || part === '.' || part === '..') throw new Error('Invalid path: ' + relative)
    path = join(path, part)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) throw new Error('Linked path: ' + relative)
  }
  const stat = lstatSync(path)
  if (!(directory ? stat.isDirectory() : stat.isFile())) throw new Error('Unexpected path: ' + relative)
  return path
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const source = '.tmp/bar-payment-recovery-capture-v1'
const assets = 'docs/bar-manual/assets/screenshots'
const capture = JSON.parse(readFileSync(plain(source + '/capture.json'), 'utf8'))
const sources = ['src/renderer/src/components/hospitality-pos/HposTerminal.jsx',
  'src/renderer/src/styles/hospitality-pos.css', 'tests/bar-terminal-payment-dismiss-rendered.test.mjs']
if (Object.keys(capture.source_sha256_lf ?? {}).length !== sources.length || !sources.every(p =>
  sha(readFileSync(plain(p), 'utf8').replaceAll('\r\n', '\n')) === capture.source_sha256_lf[p])) {
  throw new Error('Payment capture source changed or is incomplete.')
}
const name = '58-payment-recovery-guard', result = capture.results?.[0]
if (capture.results?.length !== 1 || result?.name !== name || result.raw !== `raw/${name}.png`
  || result.annotated !== `annotated/${name}-annotated.png`) throw new Error('Unexpected capture entry.')
const copies = ['raw', 'annotated'].map(kind => {
  plain(`${assets}/${kind}`, true)
  const from = plain(`${source}/${result[kind]}`), bytes = readFileSync(from)
  const digest = result[`${kind}_sha256`], to = join(root, assets, result[kind])
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || sha(bytes) !== digest || existsSync(to)) {
    throw new Error('Invalid or existing image: ' + result[kind])
  }
  return { from, to, digest }
})
const manifest = join(plain(assets, true), 'payment-recovery-capture-20261223-v1.json')
if (existsSync(manifest)) throw new Error('Payment manifest already exists.')
for (const item of copies) {
  copyFileSync(item.from, item.to, constants.COPYFILE_EXCL)
  if (sha(readFileSync(item.to)) !== item.digest) throw new Error('Image copy hash mismatch.')
}
writeFileSync(manifest, JSON.stringify({ ...capture,
  limits: 'Synthetic component evidence. Visual review was asserted for this copy. Guide approval and installed verification remain separate.'
}, null, 2) + '\n', { flag: 'wx' })
console.log('Promoted two payment recovery images and their manifest.')
