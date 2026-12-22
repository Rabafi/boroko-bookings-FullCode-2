import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BAR_GUIDE_DOCUMENTS } from '../src/main/barGuides.js'
import { verifyBarGuidePackage } from '../scripts/verify-bar-guide-package.mjs'

test('guide packaging requires the matching approved version and exact PDF bytes', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tsa-guide-package-fixture-'))
  try {
    mkdirSync(path.join(root, 'docs/bar-manual'), { recursive: true })
    mkdirSync(path.join(root, 'output/pdf'), { recursive: true })
    const documents = Object.values(BAR_GUIDE_DOCUMENTS).map(definition => {
      const bytes = Buffer.from('%PDF-1.4 fictional fixture ' + definition.id)
      writeFileSync(path.join(root, 'output/pdf', definition.filename), bytes)
      return { id: definition.id, filename: definition.filename, sha256: createHash('sha256').update(bytes).digest('hex') }
    })
    const manifest = { productId: 'hospitality-pos', operatingMode: 'bar_only',
      appVersion: '1.5.8', supportedVersionRange: '1.5.8', documents }
    writeFileSync(path.join(root, 'docs/bar-manual/document-manifest.json'), JSON.stringify(manifest))
    assert.equal(verifyBarGuidePackage(root, '1.5.8'), true)
    assert.throws(() => verifyBarGuidePackage(root, '1.5.9'), /version/)
    writeFileSync(path.join(root, 'output/pdf', documents[0].filename), '%PDF-1.4 changed')
    assert.throws(() => verifyBarGuidePackage(root, '1.5.8'), /checksum/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
