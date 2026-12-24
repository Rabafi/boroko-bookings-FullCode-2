import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const assets = 'docs/bar-manual/assets/screenshots'
const digest = data => createHash('sha256').update(data).digest('hex')

test('Licence delivery candidate retains reviewed source, image and catalogue evidence', () => {
  const evidence = JSON.parse(readFileSync(join(assets, 'licence-delivery-capture-20261223-v1.json'), 'utf8'))
  for (const [file, hash] of Object.entries(evidence.source_sha256_lf)) {
    assert.equal(digest(readFileSync(file, 'utf8').replaceAll('\r\n', '\n')), hash, `Review capture after changes to ${file}`)
  }
  assert.equal(evidence.results.length, 1)
  const [result] = evidence.results
  assert.equal(result.name, '57-licence-delivery-status-v1')
  for (const kind of ['raw', 'annotated']) {
    const png = readFileSync(join(assets, result[kind]))
    assert.equal(digest(png), result[kind + '_sha256'])
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.ok(png.readUInt32BE(16) >= 600 && png.readUInt32BE(20) >= 400)
  }
  const row = readFileSync('docs/bar-manual/screenshots.csv', 'utf8').split(/\r?\n/).find(line => line.startsWith('"S57",'))
  assert.ok(row?.includes('"57-licence-delivery-status-v1.png"') && row.includes('"57-licence-delivery-status-v1-annotated.png"'))
})
