import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadConfig } from '../dist/config.js'
import { createCloudSyncController } from '../dist/operations/cloudSync.js'
import { assertEntitlementReadBack } from '../dist/operations/entitlementGrants.js'
import { assertNetworkPurpose } from '../dist/admin.js'

// §5 items 1+4+5 (service side): the reporting worker itself — not only the
// admin route — must refuse all egress under policy 'offline', and licence
// install read-back must reconcile exact version/digest/features.
// No database: a fake pool answers every function read with null, and any
// pool.connect() call throws, proving the policy gate runs before locking.

const SECRET = 'cloud-sync-policy-secret-0123456789abcdef0123'

function fakePool() {
  const queries = []
  return {
    queries,
    async query(text, params) {
      queries.push(text)
      return { rows: [{ result: null }] }
    },
    async connect() { throw new Error('pool.connect must not be called behind the policy gate') }
  }
}

function controllerFor(policy) {
  const pool = fakePool()
  let fetches = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { fetches += 1; throw new Error('network must not be used') }
  const config = {
    networkPolicy: policy,
    networkRole: 'single_host',
    cloudSync: {
      transport: 'local_test',
      secret: SECRET,
      keyId: 'test-key-1',
      maxBatchesPerRun: 1,
      requestTimeoutMs: 1000
    }
  }
  const controller = createCloudSyncController({ config, pool, logger: null })
  return {
    controller, pool,
    fetches: () => fetches,
    restoreFetch: () => { globalThis.fetch = originalFetch }
  }
}

test('reporting run under offline policy performs zero network calls and never locks a batch', async () => {
  const h = controllerFor('offline')
  try {
    const result = await h.controller.runNow({ reason: 'test' })
    assert.equal(result.status, 'disabled')
    assert.equal(result.last_error_code, 'CLOUD_SYNC_NETWORK_POLICY_OFFLINE')
    assert.equal(h.fetches(), 0)
    assert.ok(h.pool.queries.every((sql) => !/cloud_sync_take_batch|cloud_sync_next_batch/.test(sql)))
  } finally { h.restoreFetch() }
})

test('reporting scheduler start under offline policy schedules no network work', async () => {
  const h = controllerFor('offline')
  try {
    h.controller.start()
    // start() would schedule via scheduleNext>s1s; runNow proves the run gate
    // behind any timer that might fire.
    const result = await h.controller.runNow({ final: true, reason: 'test-final' })
    assert.equal(result.final_state, 'disabled')
    assert.equal(h.fetches(), 0)
    await h.controller.stop()
  } finally { h.restoreFetch() }
})

test('reporting_only policy passes the reporting gate (no policy refusal)', async () => {
  const h = controllerFor('reporting_only')
  try {
    const result = await h.controller.runNow({ reason: 'test' })
    assert.notEqual(result.last_error_code, 'CLOUD_SYNC_NETWORK_POLICY_OFFLINE')
    assert.equal(h.fetches(), 0)
  } finally { h.restoreFetch() }
})

test('licence-only cannot start reporting, and direct public recovery and licence routes remain closed', async () => {
  const h = controllerFor('licence_only')
  try {
    h.controller.start()
    const result = await h.controller.runNow({ reason: 'test' })
    assert.equal(result.status, 'disabled')
    assert.equal(h.fetches(), 0)
    await h.controller.stop()
    for (const networkPolicy of ['offline', 'licence_only', 'reporting_only', 'full']) {
      const ctx = { config: { networkPolicy } }
      assert.throws(() => assertNetworkPurpose(ctx, 'licence', 'sync_entitlement_grant'))
      for (const action of ['status', 'list_restore_points', 'download', 'link', 'load_recovery_key', 'upload']) {
        assert.throws(() => assertNetworkPurpose(ctx, 'encrypted_recovery', action))
      }
      if (['reporting_only', 'full'].includes(networkPolicy)) {
        assert.doesNotThrow(() => assertNetworkPurpose(ctx, 'reporting', 'cloud_sync_upload'))
      } else {
        assert.throws(() => assertNetworkPurpose(ctx, 'reporting', 'cloud_sync_upload'))
      }
    }
  } finally { h.restoreFetch() }
})

test('service config: an explicitly present but empty network policy fails closed at load', () => {
  assert.throws(
    () => loadConfig({
      BAR_LOCAL_NETWORK_POLICY: '',
      BAR_LOCAL_DB_NAME: 'bar_local_policy_test',
      BAR_LOCAL_RUNTIME_PASSWORD: 'policy-test-password'
    }),
    /BAR_LOCAL_NETWORK_POLICY must be one of/
  )
})

test('service config: absent network policy defaults offline (fail closed, NEXT-02)', () => {
  // The installer always writes an explicit BAR_LOCAL_NETWORK_POLICY
  // (install-server.ps1: recorded value preserved on upgrade, else offline),
  // so absence can only occur in a non-installed dev context or a hand-edited
  // env file, where missing consent must not widen egress. Present-but-empty
  // (above) is the malformed-file case and refuses to load.
  const config = loadConfig({
    BAR_LOCAL_DB_NAME: 'bar_local_policy_test',
    BAR_LOCAL_RUNTIME_PASSWORD: 'policy-test-password'
  })
  assert.equal(config.networkPolicy, 'offline')
})

const GRANT = Object.freeze({
  version: 5,
  features: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'],
  business_id: '11111111-1111-4111-8111-111111111111',
  digest: 'a'.repeat(64),
  key_id: 'grant-key-1'
})

test('entitlement read-back accepts the exact installed version/digest/features', () => {
  const updated = {
    version: 5,
    features: ['bar_accounting_workforce', 'bar_stock_purchasing_pro'],
    business_id: GRANT.business_id,
    digest: GRANT.digest,
    signer_key_id: 'grant-key-1'
  }
  const result = assertEntitlementReadBack(updated, GRANT)
  assert.equal(result.superseded_by_version, null)
})

test('entitlement read-back reconciles a later-version supersession instead of failing', () => {
  const updated = {
    version: 6,
    features: ['bar_stock_purchasing_pro'],
    business_id: GRANT.business_id,
    digest: 'b'.repeat(64),
    signer_key_id: 'grant-key-1'
  }
  const result = assertEntitlementReadBack(updated, GRANT)
  assert.equal(result.superseded_by_version, 6)
})

test('licence install path never touches local add-on preferences (intentional disable survives sync)', () => {
  // The owner's per-add-on on/off preference lives renderer-side; the
  // service install/read-back path must contain no preference mutation, so
  // a sync can never silently re-enable a deliberately disabled add-on.
  const source = readFileSync(new URL('../src/operations/entitlementGrants.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /preference|localStorage|addon_enabled|disabled_addons/)
  const install = source.slice(source.indexOf('export async function activateEntitlementGrant'))
  assert.doesNotMatch(install, /update.*entitlement_features.*preference|setAddonEnabled/)
})

test('entitlement read-back refuses digest/feature/business mismatches at the same version', () => {
  const base = {
    version: 5,
    features: [...GRANT.features],
    business_id: GRANT.business_id,
    digest: GRANT.digest,
    signer_key_id: 'grant-key-1'
  }
  assert.throws(() => assertEntitlementReadBack({ ...base, digest: 'c'.repeat(64) }, GRANT), /does not match the verified grant/)
  assert.throws(() => assertEntitlementReadBack({ ...base, features: ['bar_stock_purchasing_pro'] }, GRANT), /does not match the verified grant/)
  assert.throws(() => assertEntitlementReadBack({ ...base, digest: null }, GRANT), /does not match the verified grant/)
  assert.throws(
    () => assertEntitlementReadBack({ ...base, business_id: '22222222-2222-4222-8222-222222222222' }, GRANT),
    /does not match the verified grant/
  )
})
