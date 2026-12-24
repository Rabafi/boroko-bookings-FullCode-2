import test from 'node:test'
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { createEntitlementDeliveryCoordinator } from '../../src/main/bar-local/entitlementDelivery.js'

const source = async name => readFile(new URL(`../../services/bar-local/src/operations/${name}.ts`, import.meta.url), 'utf8')
const transpile = (text, module) => ts.transpileModule(text, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module
} }).outputText
const workerJs = transpile(await source('cloudSyncLicenceWorker'), ts.ModuleKind.ESNext)
const { createCloudSyncLicenceWorker } = await import(`data:text/javascript;base64,${Buffer.from(workerJs).toString('base64')}`)
const featuresJs = transpile(await source('entitlementFeatures'), ts.ModuleKind.CommonJS)
const featuresModule = { exports: {} }
runInNewContext(featuresJs, { exports: featuresModule.exports, module: featuresModule })
const features = featuresModule.exports.ENTITLEMENT_FEATURES
const scope = { business_id: '11111111-1111-4111-8111-111111111111',
  authority_id: '22222222-2222-4222-8222-222222222222', authority_epoch: 3,
  device_id: '33333333-3333-4333-8333-333333333333', owner_eligible: true }
const actor = { role: 'owner', staff_id: '44444444-4444-4444-8444-444444444444',
  device_id: scope.device_id, capabilities: ['settings.manage'] }

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
  return JSON.stringify(value)
}

test('lost install reply reuses the delivery identity and reconciles the verified grant', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
  const pem = publicKey.export({ type: 'spki', format: 'pem' })
  const unsigned = { business_id: scope.business_id, version: 5, features: ['bar_stock_purchasing_pro'],
    key_id: 'fixture-key', issued_at: '2026-12-23T00:00:00Z', expires_at: null }
  const digest = crypto.createHash('sha256').update(canonical(unsigned)).digest('hex')
  const grant = { ...unsigned, signature: crypto.sign(null, Buffer.from(digest, 'hex'), privateKey).toString('base64') }
  const db = { state: { business_id: scope.business_id, entitlement_version: 0,
    entitlement_features: [], entitlement_digest: null, entitlement_signer_key_id: null }, installs: 0, loseReply: true }
  const pool = { query: async () => ({ rows: [{ authority: { ...db.state } }] }) }
  const contracts = { BAR_LOCAL_ERROR_CODES: { VALIDATION_FAILED: 'VALIDATION_FAILED', SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE' },
    BarLocalError: class extends Error { constructor(code, message) { super(message); this.code = code } } }
  const dbModule = { callFunction: async (_pool, name, args) => {
    assert.equal(name, 'bar_local.service_install_signed_entitlement')
    const values = args.map(arg => arg.value)
    const [, , business, version, installedFeatures, keyId, , , installedDigest] = values
    if (db.state.entitlement_version === version) assert.equal(db.state.entitlement_digest, installedDigest)
    else {
      assert.ok(version > db.state.entitlement_version)
      db.state = { business_id: business, entitlement_version: version, entitlement_features: installedFeatures,
        entitlement_digest: installedDigest, entitlement_signer_key_id: keyId }
      db.installs++
    }
    if (db.loseReply) { db.loseReply = false; throw Object.assign(new Error('Connection lost after commit'), { code: 'SERVICE_UNAVAILABLE' }) }
  } }
  const grantModule = { exports: {} }
  const grantJs = transpile(await source('entitlementGrants'), ts.ModuleKind.CommonJS)
  const imports = { 'node:crypto': crypto, 'node:fs/promises': { readFile: async () => pem },
    '../db.js': dbModule, '@tsa-bonno/bar-contracts': contracts, './entitlementFeatures.js': featuresModule.exports }
  runInNewContext(grantJs, { exports: grantModule.exports, module: grantModule, Buffer,
    require: name => { if (!(name in imports)) throw Error(`Unexpected import ${name}`); return imports[name] } })
  const config = { entitlement: { keyId: 'fixture-key', publicKeyFile: 'fixture-public-key' } }
  const deliveries = []
  const worker = createCloudSyncLicenceWorker({ supportedFeatures: [...features], getPolicy: () => 'licence_only',
    getAuthority: async () => scope,
    sessions: { getVerifiedOwnerSession: async () => ({ ...scope, auth_email_verified: true, owner_link_verified: true,
      auth_user_id: 'auth-user', local_owner_staff_id: actor.staff_id }),
      getStatus: async () => ({ signed_in: true, user_id: 'auth-user', binding_id: 'binding', local_owner_staff_id: actor.staff_id }) },
    transport: { deliver: async input => { deliveries.push(input.delivery_id); return { delivery_id: input.delivery_id,
      request_digest: input.request_digest, grant } } },
    installVerifiedGrant: async (_actor, raw) => grantModule.exports.activateEntitlementGrant(config, pool,
      { tokenHash: 'fixture-token-hash', deviceId: scope.device_id }, raw)
  })
  let stored = null
  const makeCoordinator = () => createEntitlementDeliveryCoordinator({ getScope: () => scope,
    supportedFeatures: [...features], getPolicy: () => 'licence_only',
    store: { load: () => stored && structuredClone(stored), save: value => { stored = structuredClone(value) } },
    refresh: input => worker.deliver({ actor, delivery_id: input.delivery_id, request_digest: input.request_digest }) })
  await assert.rejects(makeCoordinator().runManual(), { code: 'SERVICE_UNAVAILABLE' })
  assert.equal(db.installs, 1)
  const result = await makeCoordinator().runManual()
  assert.equal(result.delivery_status, 'installed')
  assert.equal(result.entitlement.digest, digest)
  assert.equal(db.installs, 1)
  assert.equal(deliveries.length, 2)
  assert.equal(deliveries[0], deliveries[1])
})
