import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { BAR_GUIDE_DOCUMENTS } from '../src/main/barGuides.js'

// Only the approved manifest and its exact PDF pair may qualify a release.
export function verifyBarGuidePackage(root, appVersion) {
  const manifest = JSON.parse(readFileSync(path.join(root, 'docs/bar-manual/document-manifest.json'), 'utf8'))
  if (manifest.productId !== 'hospitality-pos' || manifest.operatingMode !== 'bar_only'
    || manifest.appVersion !== appVersion || manifest.supportedVersionRange !== appVersion
    || !Array.isArray(manifest.documents) || manifest.documents.length !== Object.keys(BAR_GUIDE_DOCUMENTS).length) {
    throw new Error('The approved Bar guide manifest does not cover this application version.')
  }
  for (const definition of Object.values(BAR_GUIDE_DOCUMENTS)) {
    const row = manifest.documents.find(document => document.id === definition.id)
    if (!row || row.filename !== definition.filename || typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(row.sha256)) {
      throw new Error('The approved Bar guide manifest is incomplete.')
    }
    const bytes = readFileSync(path.join(root, 'output/pdf', definition.filename))
    if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))
      || createHash('sha256').update(bytes).digest('hex').toLowerCase() !== row.sha256.toLowerCase()) {
      throw new Error(`${definition.filename} does not match the approved guide checksum.`)
    }
  }
  return true
}
