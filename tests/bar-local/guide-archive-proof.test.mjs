import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { BAR_GUIDE_DOCUMENTS } from '../../src/main/barGuides.js'
import { proveBarGuideArchive } from '../../scripts/bar-guide-archive-proof.mjs'

test('installer guide proof requires current approval and matching archived bytes', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bar-guide-archive-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'docs/bar-manual'), { recursive: true })
  mkdirSync(path.join(root, 'output/pdf'), { recursive: true })
  const entries = new Map(), documents = []
  function add(name, bytes, destination) {
    writeFileSync(path.join(root, destination), bytes)
    entries.set(`resources/bar-guides/${name}`.toLowerCase(), {
      Size: bytes.length, CRC: crc32(bytes).toString(16).toUpperCase().padStart(8, '0')
    })
  }
  for (const { id, filename } of Object.values(BAR_GUIDE_DOCUMENTS)) {
    const bytes = Buffer.from(`%PDF-1.4\n${id}`)
    add(filename, bytes, `output/pdf/${filename}`)
    documents.push({ id, filename, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
  const manifest = { productId: 'hospitality-pos', operatingMode: 'bar_only', appVersion: '2.0.0', supportedVersionRange: '2.0.0', documents }
  add('document-manifest.json', Buffer.from(JSON.stringify(manifest)), 'docs/bar-manual/document-manifest.json')
  assert.deepEqual(proveBarGuideArchive(root, '2.0.0', entries, { required: true }), { status: 'verified', files: 3 })
  assert.equal(proveBarGuideArchive(root, '2.0.1', entries).status, 'unqualified')
  entries.delete(`resources/bar-guides/${documents[0].filename}`.toLowerCase())
  assert.throws(() => proveBarGuideArchive(root, '2.0.0', entries, { required: true }), /missing or differs/)
  assert.equal(proveBarGuideArchive(root, '2.0.0', entries).status, 'unqualified')
})
