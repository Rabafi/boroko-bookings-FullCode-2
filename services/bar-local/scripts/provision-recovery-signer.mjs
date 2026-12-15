#!/usr/bin/env node
// Provision the cloud-recovery authority signer for one Bar.
//
//   init               generate the Bar-side Ed25519 key and a certificate request
//   sign-certificate   (root holder, offline) sign a request into a certificate
//   install-certificate validate and install the signed certificate
//   verify             validate the installed key + certificate
//
// The private key is never printed, exported or overwritten. Files are created
// with owner-only access; on Windows inherited ACLs are removed with icacls.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CERTIFICATE_KEYS = ['version', 'certificate_id', 'root_id', 'business_id', 'authority_id', 'authority_epoch',
  'public_key', 'public_key_fingerprint', 'issued_at', 'expires_at', 'signature']

function usage(message) {
  if (message) console.error(`error: ${message}`)
  console.error('usage: provision-recovery-signer.mjs <init|sign-certificate|install-certificate|verify> [options]')
  process.exit(2)
}
function args(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (!flag?.startsWith('--') || value === undefined) usage(`expected --name value, got ${flag ?? 'nothing'}`)
    values[flag.slice(2)] = value
  }
  return values
}
function required(values, name) {
  const value = values[name]
  if (typeof value !== 'string' || !value.trim()) usage(`--${name} is required`)
  return value.trim()
}
function uuidArg(values, name) {
  const value = required(values, name)
  if (!UUID.test(value)) usage(`--${name} must be a UUID`)
  return value.toLowerCase()
}
function epochArg(values) {
  const value = Number(required(values, 'authority-epoch'))
  if (!Number.isSafeInteger(value) || value < 1) usage('--authority-epoch must be a positive integer')
  return value
}
function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
}
function rawPublicKey(privateKey) {
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  if (spki.length !== 44) throw new Error('unsupported Ed25519 public-key encoding')
  return spki.subarray(12)
}
function loadPrivateKey(file, label) {
  const key = createPrivateKey(readFileSync(path.resolve(file), 'utf8'))
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`${label} is not an Ed25519 key`)
  return key
}
function protect(file, serviceAccount) {
  if (process.platform !== 'win32') return
  const account = serviceAccount || `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
  const grants = [`${account}:F`]
  if (serviceAccount && serviceAccount !== account) grants.push(`${account}:F`)
  // Directory grants must inherit to children; a plain file grant does not.
  const inherited = statSync(file).isDirectory()
  const result = spawnSync('icacls', [file, '/inheritance:r',
    ...grants.flatMap((grant) => ['/grant:r', inherited ? grant.replace(/:F$/, ':(OI)(CI)F') : grant])], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`Could not restrict access to ${file}: ${(result.stderr || result.stdout || '').trim().slice(0, 300)}`)
}
function ensureDirectory(file, serviceAccount) {
  const directory = path.dirname(path.resolve(file))
  mkdirSync(directory, { recursive: true })
  protect(directory, serviceAccount)
}
function writeExclusive(file, contents, serviceAccount) {
  const resolved = path.resolve(file)
  ensureDirectory(resolved, serviceAccount)
  writeFileSync(resolved, contents, { flag: 'wx', mode: 0o600 })
  protect(resolved, serviceAccount)
  return resolved
}
function writeReplaceable(file, contents, serviceAccount) {
  const resolved = path.resolve(file)
  ensureDirectory(resolved, serviceAccount)
  writeFileSync(resolved, contents, { mode: 0o600 })
  protect(resolved, serviceAccount)
  return resolved
}
function readJson(file, label) {
  let value
  try { value = JSON.parse(readFileSync(path.resolve(file), 'utf8')) } catch { throw new Error(`${label} is not readable JSON`) }
  return value
}
function validateCertificate(certificate, scope, publicKey, now = new Date()) {
  if (!certificate || typeof certificate !== 'object' || Array.isArray(certificate)
    || JSON.stringify(Object.keys(certificate).sort()) !== JSON.stringify([...CERTIFICATE_KEYS].sort())
    || certificate.version !== 1 || !UUID.test(String(certificate.certificate_id))
    || !UUID.test(String(certificate.root_id)) || !UUID.test(String(certificate.business_id))
    || !UUID.test(String(certificate.authority_id)) || !Number.isSafeInteger(certificate.authority_epoch)) {
    throw new Error('The authority certificate has an invalid shape or scope.')
  }
  if (scope && (certificate.business_id !== scope.business_id || certificate.authority_id !== scope.authority_id
    || certificate.authority_epoch !== scope.authority_epoch)) {
    throw new Error('The authority certificate belongs to a different Bar or authority epoch.')
  }
  const certificateKey = Buffer.from(String(certificate.public_key || ''), 'base64')
  if (certificateKey.length !== 32 || !certificateKey.equals(publicKey)
    || certificate.public_key_fingerprint !== createHash('sha256').update(publicKey).digest('hex')) {
    throw new Error('The authority certificate does not match the protected signer key.')
  }
  const issued = Date.parse(certificate.issued_at)
  const expires = Date.parse(certificate.expires_at)
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued
    || issued > now.getTime() + 300_000 || expires <= now.getTime()) {
    throw new Error('The authority certificate is expired or not yet valid.')
  }
  return certificate
}
function verifyRoot(certificate, rootPublicKeyFile) {
  if (!rootPublicKeyFile) return
  const root = createPublicKey(readFileSync(path.resolve(rootPublicKeyFile), 'utf8'))
  if (root.asymmetricKeyType !== 'ed25519') throw new Error('The issuer public key is not Ed25519.')
  const unsigned = { ...certificate }
  delete unsigned.signature
  if (!verify(null, Buffer.from(stableJson(unsigned), 'utf8'), root, Buffer.from(String(certificate.signature), 'base64'))) {
    throw new Error('The authority certificate is not signed by the supplied issuer key.')
  }
}

const [command, ...rest] = process.argv.slice(2)
const values = args(rest)

if (command === 'init') {
  const keyFile = required(values, 'key-file')
  const requestFile = required(values, 'request-file')
  const businessId = uuidArg(values, 'business-id')
  const authorityId = uuidArg(values, 'authority-id')
  const authorityEpoch = epochArg(values)
  const rootId = uuidArg(values, 'root-id')
  const serviceAccount = values['service-account'] || null
  if (existsSync(path.resolve(keyFile))) usage(`refusing to overwrite existing key: ${keyFile}`)
  const { privateKey } = generateKeyPairSync('ed25519')
  const publicKey = rawPublicKey(privateKey)
  const fingerprint = createHash('sha256').update(publicKey).digest('hex')
  const savedKey = writeExclusive(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), serviceAccount)
  const request = {
    version: 1,
    request_type: 'bar_recovery_authority_certificate',
    business_id: businessId,
    authority_id: authorityId,
    authority_epoch: authorityEpoch,
    root_id: rootId,
    public_key: publicKey.toString('base64'),
    public_key_fingerprint: fingerprint,
    requested_at: new Date().toISOString()
  }
  const savedRequest = writeReplaceable(requestFile, `${JSON.stringify(request, null, 2)}\n`, serviceAccount)
  console.log(JSON.stringify({ ok: true, key_file: savedKey, request_file: savedRequest, public_key_fingerprint: fingerprint }))
} else if (command === 'init-root') {
  const keyFile = required(values, 'root-key-file')
  const publicFile = required(values, 'root-public-key-file')
  const rootId = values['root-id'] ? uuidArg(values, 'root-id') : randomUUID()
  const serviceAccount = values['service-account'] || null
  if (existsSync(path.resolve(keyFile))) usage(`refusing to overwrite existing key: ${keyFile}`)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  const savedKey = writeExclusive(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), serviceAccount)
  const savedPublic = writeReplaceable(publicFile, publicKey.export({ format: 'pem', type: 'spki' }).toString(), serviceAccount)
  console.log(JSON.stringify({
    ok: true,
    root_id: rootId,
    root_key_file: savedKey,
    root_public_key_file: savedPublic,
    public_key_b64: raw.toString('base64'),
    public_key_fingerprint: createHash('sha256').update(raw).digest('hex'),
    next: 'Register public_key_b64 in the hosted bar_recovery_authority_roots row, then keep the private root key offline.'
  }))
} else if (command === 'init-issuer') {
  const keyFile = required(values, 'issuer-key-file')
  const publicFile = required(values, 'issuer-public-key-file')
  const issuerId = values['issuer-id'] ? uuidArg(values, 'issuer-id') : randomUUID()
  const serviceAccount = values['service-account'] || null
  if (existsSync(path.resolve(keyFile))) usage(`refusing to overwrite existing key: ${keyFile}`)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  const savedKey = writeExclusive(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), serviceAccount)
  const savedPublic = writeReplaceable(publicFile, publicKey.export({ format: 'pem', type: 'spki' }).toString(), serviceAccount)
  console.log(JSON.stringify({
    ok: true,
    issuer_id: issuerId,
    issuer_key_file: savedKey,
    issuer_public_key_file: savedPublic,
    public_key_b64: raw.toString('base64'),
    public_key_fingerprint: createHash('sha256').update(raw).digest('hex'),
    next: 'Register this issuer under the root, then sign Bar certificates with --issuer-key-file.'
  }))
} else if (command === 'sign-certificate') {
  const request = readJson(required(values, 'request'), 'The certificate request')
  if (request?.version !== 1 || request?.request_type !== 'bar_recovery_authority_certificate'
    || !UUID.test(String(request.business_id)) || !UUID.test(String(request.authority_id))
    || !Number.isSafeInteger(request.authority_epoch) || !UUID.test(String(request.root_id))
    || typeof request.public_key !== 'string' || !/^[a-f0-9]{64}$/.test(String(request.public_key_fingerprint))
    || createHash('sha256').update(Buffer.from(request.public_key, 'base64')).digest('hex') !== request.public_key_fingerprint) {
    usage('the certificate request is invalid')
  }
  const issuerKeyFile = values['issuer-key-file']
  const signingKey = loadPrivateKey(issuerKeyFile || required(values, 'root-key-file'),
    issuerKeyFile ? 'The intermediate issuer key' : 'The issuer-root key')
  const rootId = uuidArg(values, 'root-id')
  if (rootId !== request.root_id) usage('--root-id does not match the request')
  const validDays = Number(values['valid-days'] || 365)
  if (!Number.isSafeInteger(validDays) || validDays < 1 || validDays > 3650) usage('--valid-days must be 1..3650')
  const now = new Date()
  const unsigned = {
    version: 1,
    certificate_id: randomUUID(),
    root_id: rootId,
    business_id: request.business_id,
    authority_id: request.authority_id,
    authority_epoch: request.authority_epoch,
    public_key: request.public_key,
    public_key_fingerprint: request.public_key_fingerprint,
    issued_at: now.toISOString(),
    expires_at: new Date(now.getTime() + validDays * 86_400_000).toISOString()
  }
  const certificate = { ...unsigned, signature: sign(null, Buffer.from(stableJson(unsigned), 'utf8'), signingKey).toString('base64') }
  const saved = writeReplaceable(required(values, 'certificate-file'), `${JSON.stringify(certificate, null, 2)}\n`, values['service-account'] || null)
  console.log(JSON.stringify({ ok: true, certificate_file: saved, certificate_id: certificate.certificate_id }))
} else if (command === 'install-certificate' || command === 'verify') {
  const keyFile = required(values, 'key-file')
  const certificateFile = required(values, 'certificate-file')
  const privateKey = loadPrivateKey(keyFile, 'The recovery signer key')
  const publicKey = rawPublicKey(privateKey)
  const scope = values['business-id'] || values['authority-id'] || values['authority-epoch']
    ? { business_id: uuidArg(values, 'business-id'), authority_id: uuidArg(values, 'authority-id'), authority_epoch: epochArg(values) }
    : null
  const certificate = validateCertificate(readJson(certificateFile, 'The authority certificate'), scope, publicKey)
  verifyRoot(certificate, values['issuer-public-key-file'] || values['issuer-root-public-key-file'])
  if (command === 'install-certificate') {
    const installed = writeReplaceable(required(values, 'certificate-out'), `${JSON.stringify(certificate, null, 2)}\n`, values['service-account'] || null)
    console.log(JSON.stringify({ ok: true, certificate_file: installed, certificate_id: certificate.certificate_id }))
  } else {
    console.log(JSON.stringify({ ok: true, certificate_id: certificate.certificate_id, expires_at: certificate.expires_at }))
  }
} else {
  usage(command ? `unknown command: ${command}` : 'a command is required')
}
