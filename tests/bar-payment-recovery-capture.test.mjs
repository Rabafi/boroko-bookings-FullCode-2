import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const root = 'docs/bar-manual/assets/screenshots'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
test('Payment recovery draft retains reviewed source and synthetic image identities', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'payment-recovery-capture-20261223-v1.json'), 'utf8'))
  for (const [file, hash] of Object.entries(manifest.source_sha256_lf)) {
    assert.equal(sha(readFileSync(file, 'utf8').replaceAll('\r\n', '\n')), hash, file)
  }
  const [entry] = manifest.results
  assert.equal(entry.name, '58-payment-recovery-guard')
  for (const type of ['raw', 'annotated']) {
    const image = readFileSync(join(root, entry[type]))
    assert.equal(sha(image), entry[type + '_sha256'])
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  }
  assert.match(readFileSync('docs/bar-manual/screenshots.csv', 'utf8'), /"S58","58-payment-recovery-guard\.png"/)
})
