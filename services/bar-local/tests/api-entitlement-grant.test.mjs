import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET, sha256Text } from './harness.mjs'

const KEY_ID = 'test-grant-key-1'

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

test('signed grant installs through the runtime path exactly once per version (F09/F15)', async (t) => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bar-entitlement-test-'))
  const publicKeyFile = path.join(dir, 'entitlement-public.pem')
  writeFileSync(publicKeyFile, publicKey.export({ type: 'spki', format: 'pem' }), 'utf8')

  const h = await createApiHarness(t, {
    env: {
      BAR_LOCAL_ENTITLEMENT_PUBLIC_KEY_FILE: publicKeyFile,
      BAR_LOCAL_ENTITLEMENT_KEY_ID: KEY_ID
    }
  })
  const setup = await h.request('/v1/setup/owner', {
    body: {
      setup_secret: TEST_SETUP_SECRET,
      business_name: 'Grant Test Bar',
      outlet_name: 'Main Bar',
      owner_name: 'Owner Grant',
      pin: '1234',
      device_name: 'Till Grant'
    }
  })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const deviceId = setup.body.device_id
  const businessId = setup.body.business_id
  const login = await h.request('/v1/sessions', {
    deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' }
  })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId }

  const signGrant = (overrides = {}) => {
    const unsigned = {
      version: 1,
      features: ['bar_accounting_workforce', 'bar_stock_purchasing_pro'],
      business_id: businessId,
      issued_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString(),
      key_id: KEY_ID,
      ...overrides
    }
    const digest = createHash('sha256').update(canonicalJson(unsigned), 'utf8').digest('hex')
    const signature = sign(null, Buffer.from(digest, 'hex'), privateKey).toString('base64')
    return { grant: { ...unsigned, signature }, digest }
  }

  const authority = async () => (await h.migrator.query(
    `SELECT entitlement_version, entitlement_features, license_expires_at,
            entitlement_canonical_digest, entitlement_signer_key_id, export_key_id
       FROM bar_local.authority WHERE singleton`
  )).rows[0]
  const historyCount = async () => Number((await h.migrator.query(
    'SELECT count(*)::int AS n FROM bar_local.entitlement_installations'
  )).rows[0].n)
  const auditCount = async () => Number((await h.migrator.query(
    "SELECT count(*)::int AS n FROM bar_local.audit_log WHERE action = 'entitlement.updated'"
  )).rows[0].n)

  // Owner installs a valid dated signed grant through the real service
  // verifier and the runtime role (no direct table writes).
  const first = signGrant()
  const installed = await h.request('/v1/admin/entitlement', { ...auth, body: { grant: first.grant } })
  assert.equal(installed.status, 200, JSON.stringify(installed.body))
  assert.equal(installed.body.entitlement.version, 1)
  let row = await authority()
  assert.equal(row.entitlement_version, '1')
  assert.deepEqual([...row.entitlement_features].sort(), ['bar_accounting_workforce', 'bar_stock_purchasing_pro'])
  assert.equal(row.entitlement_canonical_digest, first.digest)
  assert.equal(row.entitlement_signer_key_id, KEY_ID)
  assert.equal(row.export_key_id, null, 'grant signing identity must not overwrite export_key_id')
  assert.equal(await historyCount(), 1)
  assert.equal(await auditCount(), 1)

  // Exact replay of the same signed grant is idempotent: no second history
  // row or audit change.
  const replay = await h.request('/v1/admin/entitlement', { ...auth, body: { grant: first.grant } })
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.equal(await historyCount(), 1)
  assert.equal(await auditCount(), 1)

  // Different validly signed content at the same version conflicts and
  // leaves the installed grant untouched.
  const conflict = signGrant({ features: ['bar_growth_multi_outlet'] })
  const conflicted = await h.request('/v1/admin/entitlement', { ...auth, body: { grant: conflict.grant } })
  assert.notEqual(conflicted.status, 200, JSON.stringify(conflicted.body))
  assert.match(JSON.stringify(conflicted.body), /ENTITLEMENT_VERSION_CONFLICT/)
  row = await authority()
  assert.equal(row.entitlement_canonical_digest, first.digest)
  assert.equal(await historyCount(), 1)

  // A higher version installs; the older grant is then stale.
  const second = signGrant({ version: 2, features: ['bar_stock_purchasing_pro'] })
  const upgraded = await h.request('/v1/admin/entitlement', { ...auth, body: { grant: second.grant } })
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.body))
  assert.equal((await authority()).entitlement_canonical_digest, second.digest)
  assert.equal(await historyCount(), 2)
  const stale = await h.request('/v1/admin/entitlement', { ...auth, body: { grant: first.grant } })
  assert.notEqual(stale.status, 200, JSON.stringify(stale.body))
  assert.match(JSON.stringify(stale.body), /ENTITLEMENT_VERSION_STALE|newer add-on grant/)

  // Wrong business and tampered content are refused before any install.
  const wrongBusiness = signGrant({ version: 3, business_id: randomUUID() })
  const refusedBusiness = await h.request('/v1/admin/entitlement', { ...auth, body: { grant: wrongBusiness.grant } })
  assert.notEqual(refusedBusiness.status, 200, JSON.stringify(refusedBusiness.body))
  assert.match(JSON.stringify(refusedBusiness.body), /TENANT_SCOPE_MISMATCH/)

  const tampered = signGrant({ version: 3 })
  tampered.grant = { ...tampered.grant, features: ['bar_growth_multi_outlet'] }
  const refusedTamper = await h.request('/v1/admin/entitlement', { ...auth, body: { grant: tampered.grant } })
  assert.notEqual(refusedTamper.status, 200, JSON.stringify(refusedTamper.body))
  assert.equal((await authority()).entitlement_version, '2')
  assert.equal(await historyCount(), 2)

  // A non-owner session holding settings.manage still cannot install: the
  // SQL entrypoint requires the owner role inside the transaction.
  const manager = await h.migrator.query(
    `INSERT INTO bar_local.staff (business_id, display_name, role, capabilities, pin_hash, pin_salt, pin_iterations)
     VALUES ($1,'Manager Grant','manager',ARRAY['settings.manage'],$2,'test-salt',100000) RETURNING id`,
    [businessId, sha256Text('5678')]
  )
  const managerTokenHash = sha256Text(`manager-grant-${randomUUID()}`)
  await h.migrator.query('SELECT bar_local.service_create_session($1,$2,$3,$4)',
    [manager.rows[0].id, deviceId, setup.body.outlet_id, managerTokenHash])
  const managerGrant = signGrant({ version: 3, features: ['bar_growth_multi_outlet'] })
  // The manager session was created with a token hash, so drive the same
  // SQL entrypoint the service uses with that session identity.
  await assert.rejects(
    h.migrator.query('SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [managerTokenHash, deviceId, businessId, 3, managerGrant.grant.features, KEY_ID,
       managerGrant.grant.issued_at, managerGrant.grant.expires_at, managerGrant.digest]),
    (error) => error.detail === 'CAPABILITY_DENIED' || /owner/i.test(error.message || '')
  )
  assert.equal((await authority()).entitlement_version, '2')
})
