#!/usr/bin/env node
// Vendor tool for signed Bar entitlement grants.
//
//   init     generate the vendor Ed25519 grant-signing key
//   sign     sign one grant for a Bar business
//   publish  store a signed grant in the hosted delivery table
//
// The private key never leaves the file you choose; the Bar only ever receives
// the signed public grant.
import { createHash, generateKeyPairSync, sign, createPrivateKey } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function usage(message) {
  if (message) console.error(`error: ${message}`)
  console.error('usage: entitlement-grant.mjs <init|sign|publish> [options]')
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
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

const [command, ...rest] = process.argv.slice(2)
const values = args(rest)

if (command === 'init') {
  const keyFile = required(values, 'key-file')
  const publicFile = required(values, 'public-key-file')
  if (existsSync(path.resolve(keyFile))) usage(`refusing to overwrite existing key: ${keyFile}`)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  writeFileSync(path.resolve(keyFile), privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
  writeFileSync(path.resolve(publicFile), publicKey.export({ format: 'pem', type: 'spki' }), { mode: 0o600 })
  console.log(JSON.stringify({ ok: true, key_file: path.resolve(keyFile), public_key_file: path.resolve(publicFile) }))
} else if (command === 'sign') {
  const keyFile = required(values, 'key-file')
  const keyId = required(values, 'key-id')
  const businessId = required(values, 'business-id')
  const features = required(values, 'features').split(',').map((value) => value.trim()).filter(Boolean)
  const version = Number(required(values, 'version'))
  const outFile = required(values, 'out')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(businessId)) usage('--business-id must be a UUID')
  if (!features.length) usage('--features must list at least one feature')
  if (!Number.isSafeInteger(version) || version < 1) usage('--version must be a positive integer')
  const expiresAt = values['expires-at'] && values['expires-at'] !== 'null' ? values['expires-at'] : null
  if (expiresAt !== null && !Number.isFinite(Date.parse(expiresAt))) usage('--expires-at must be an ISO time or null')
  const unsigned = {
    version,
    features,
    business_id: businessId,
    issued_at: new Date().toISOString(),
    expires_at: expiresAt,
    key_id: keyId
  }
  const digest = createHash('sha256').update(canonicalJson(unsigned), 'utf8').digest()
  const privateKey = createPrivateKey(readFileSync(path.resolve(keyFile), 'utf8'))
  if (privateKey.asymmetricKeyType !== 'ed25519') usage('the signing key is not Ed25519')
  const grant = { ...unsigned, signature: sign(null, digest, privateKey).toString('base64') }
  writeFileSync(path.resolve(outFile), `${JSON.stringify(grant, null, 2)}\n`, { mode: 0o600 })
  console.log(JSON.stringify({ ok: true, out: path.resolve(outFile), business_id: businessId, version, features }))
} else if (command === 'publish') {
  const grantFile = required(values, 'grant-file')
  const grant = JSON.parse(readFileSync(path.resolve(grantFile), 'utf8'))
  if (!grant || typeof grant !== 'object' || Array.isArray(grant)
    || typeof grant.business_id !== 'string' || !Number.isSafeInteger(grant.version)
    || typeof grant.key_id !== 'string' || typeof grant.signature !== 'string') {
    usage('the grant file is incomplete')
  }
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
  const url = new URL(values['db-url'] || readFileSync(path.join(repo, 'supabase/.temp/pooler-url'), 'utf8').trim())
  if (!url.password) {
    const envLine = readFileSync(path.join(repo, '.env.db'), 'utf8').split(/\r?\n/).find((line) => line.startsWith('SUPABASE_DB_PASSWORD='))
    url.password = envLine.slice('SUPABASE_DB_PASSWORD='.length).trim().replace(/^"|"$/g, '')
  }
  const { default: pg } = await import(path.join(repo, 'services/bar-local/node_modules/pg/lib/index.js'))
  const client = new pg.Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: false } })
  await client.connect()
  try {
    const saved = await client.query(
      `insert into public.bar_entitlement_grants(business_id, version, key_id, grant_document)
       values ($1::uuid, $2::bigint, $3, $4::jsonb)
       on conflict (business_id, version) do update
         set key_id = excluded.key_id, grant_document = excluded.grant_document, published_at = now()
       returning grant_id, business_id, version`,
      [grant.business_id, grant.version, grant.key_id, JSON.stringify(grant)]
    )
    console.log(JSON.stringify({ ok: true, published: saved.rows[0] }))
  } finally { await client.end() }
} else {
  usage(command ? `unknown command: ${command}` : 'a command is required')
}
