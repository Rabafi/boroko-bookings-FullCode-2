import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const assets = 'docs/bar-manual/assets/screenshots'
const digest = data => createHash('sha256').update(data).digest('hex')

test('Shared Till and readiness candidate captures retain portable source and image evidence', () => {
  const evidence = JSON.parse(readFileSync(join(assets, 'shared-till-readiness-capture-20261223-v2.json'), 'utf8'))
  const csv = readFileSync('docs/bar-manual/screenshots.csv', 'utf8')
  assert.deepEqual(evidence.results.map(r => r.name), [
    '53-shared-till-keyboard-v2', '54-ready-to-trade-unknown-v2', '55-ready-to-trade-blocked-v2'
  ])
  for (const [file, hash] of Object.entries(evidence.source_sha256_lf)) {
    assert.equal(digest(readFileSync(file, 'utf8').replaceAll('\r\n', '\n')), hash, `Review capture after changes to ${file}`)
  }
  for (const [index, result] of evidence.results.entries()) {
    assert.equal(result.raw, `raw/${result.name}.png`)
    assert.equal(result.annotated, `annotated/${result.name}-annotated.png`)
    const row = csv.split(/\r?\n/).find(line => line.startsWith(`"S${index + 53}",`))
    assert.ok(row?.includes(`"${result.name}.png"`) && row.includes(`"${result.name}-annotated.png"`))
    for (const kind of ['raw', 'annotated']) {
      const image = readFileSync(join(assets, result[kind]))
      assert.equal(digest(image), result[kind + '_sha256'])
      assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
      assert.ok(image.readUInt32BE(16) >= 600 && image.readUInt32BE(20) >= 600)
    }
  }
})
