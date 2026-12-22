// Stage only an explicitly pinned Ed25519 public key for the hospitality POS.
import { createHash, createPublicKey } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const args = process.argv.slice(2)
let output = join(root, 'build', 'bar-desktop-update-trust')
let required = false
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--require-trust') required = true
  else if (args[index] === '--output' && args[index + 1]) output = resolve(args[++index])
  else throw new Error(`Unknown or incomplete argument ${args[index]}`)
}
const file = process.env.BAR_DESKTOP_UPDATE_PUBLIC_KEY_FILE?.trim()
const id = process.env.BAR_DESKTOP_UPDATE_KEY_ID?.trim()
const expected = process.env.BAR_DESKTOP_UPDATE_PUBLIC_KEY_SHA256?.trim().toLowerCase()
let bundle = { schema_version: 1, configured: false }
if (file || id || expected) {
  if (!file || !id || !expected || !/^[A-Za-z0-9._-]{1,80}$/.test(id) || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error('Supply the approved public key file, key ID and SPKI SHA-256 together.')
  }
  const pem = readFileSync(resolve(file), 'utf8').trim() + '\n'
  if (!/^-----BEGIN PUBLIC KEY-----\r?\n[\s\S]+-----END PUBLIC KEY-----\s*$/.test(pem)) {
    throw new Error('Only a PEM-encoded public key may be packaged.')
  }
  const key = createPublicKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The update public key must be Ed25519.')
  const digest = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex')
  if (digest !== expected) throw new Error('The update public key does not match the approved SPKI fingerprint.')
  bundle = { schema_version: 1, configured: true, key_id: id, public_key_pem: pem, spki_sha256: digest }
} else if (required) {
  throw new Error('Approved desktop update public trust is required for publication.')
}
mkdirSync(output, { recursive: true })
writeFileSync(join(output, 'trust.json'), JSON.stringify(bundle, null, 2) + '\n')
console.log(`[bar-update-trust] ${bundle.configured ? 'Pinned public trust staged' : 'Unconfigured; online and offline signed updates remain unavailable'}.`)
