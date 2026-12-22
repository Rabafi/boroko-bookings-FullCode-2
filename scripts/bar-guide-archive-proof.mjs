import { readFileSync } from 'node:fs'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { BAR_GUIDE_DOCUMENTS } from '../src/main/barGuides.js'
import { verifyBarGuidePackage } from './verify-bar-guide-package.mjs'

// Archive entries come from the extracted NSIS application archive listing.
export function proveBarGuideArchive(root, version, entries, { required = false } = {}) {
  try {
    verifyBarGuidePackage(root, version)
    const sources = [
      ['document-manifest.json', 'docs/bar-manual/document-manifest.json'],
      ...Object.values(BAR_GUIDE_DOCUMENTS).map(({ filename }) => [filename, `output/pdf/${filename}`])
    ]
    for (const [name, source] of sources) {
      const bytes = readFileSync(path.join(root, source))
      const entry = entries.get(`resources/bar-guides/${name}`.toLowerCase())
      const crc = crc32(bytes).toString(16).toUpperCase().padStart(8, '0')
      if (!entry || Number(entry.Size) !== bytes.length || entry.CRC?.toUpperCase() !== crc) {
        throw new Error(`Packaged Bar guide is missing or differs from the approved source: ${name}`)
      }
    }
    return { status: 'verified', files: sources.length }
  } catch (error) {
    if (required) throw error
    return { status: 'unqualified', reason: error instanceof Error ? error.message : String(error) }
  }
}
