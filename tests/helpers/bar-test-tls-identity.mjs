// Ephemeral self-signed TLS identity for loopback tests. No key material is stored.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

function der(tag, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.concat(value)
  const length = bytes.length < 128 ? Buffer.from([bytes.length]) : (() => {
    const hex = bytes.length.toString(16).padStart(Math.ceil(bytes.length.toString(16).length / 2) * 2, '0')
    const size = Buffer.from(hex, 'hex')
    return Buffer.concat([Buffer.from([0x80 | size.length]), size])
  })()
  return Buffer.concat([Buffer.from([tag]), length, bytes])
}
const sequence = (...items) => der(0x30, items)
const oid = (hex) => der(0x06, Buffer.from(hex, 'hex'))
const bits = (bytes) => der(0x03, [Buffer.from([0]), bytes])
const pem = (label, bytes) => `-----BEGIN ${label}-----\n${bytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`

export function createBarTestTlsIdentity() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const algorithm = sequence(oid('2a8648ce3d040302'))
  const name = sequence(der(0x31, [sequence(oid('550403'), der(0x0c, Buffer.from('Bar loopback test')))]))
  const serial = randomBytes(16)
  serial[0] = (serial[0] & 0x7f) | 1
  const validity = sequence(der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('491231235959Z')))
  const altNames = sequence(der(0x87, Buffer.from([127, 0, 0, 1])))
  const extensions = der(0xa3, [sequence(sequence(oid('551d11'), der(0x04, altNames)))])
  const body = sequence(der(0xa0, [der(0x02, Buffer.from([2]))]), der(0x02, serial), algorithm,
    name, validity, name, publicKey.export({ type: 'spki', format: 'der' }), extensions)
  const certificate = sequence(body, algorithm, bits(sign('sha256', body, privateKey)))
  return {
    cert: pem('CERTIFICATE', certificate),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    fingerprint: createHash('sha256').update(certificate).digest('hex')
  }
}
