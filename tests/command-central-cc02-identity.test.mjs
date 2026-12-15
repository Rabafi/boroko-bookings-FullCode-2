// CC02 (identity, authority, intent): synthetic fixtures only — no network,
// no live Supabase, no customer data. Run: node --test tests/command-central-cc02-identity.test.mjs
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_ELEVATION_TTL_MS,
  MASTER_ADMIN_SESSION_MAX_AGE_MS,
  MASTER_ADMIN_BOOTSTRAP_STATUS_VERSION,
  createActorBoundElevationGate,
  createSerialisedTaskRunner,
  masterAdminBootstrapStatusFromCount
} from '../src/main/commandCentralAuthorization.js'

const indexSrc = readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8')
const masterSetupSrc = readFileSync(new URL('../src/renderer/src/components/MasterSetup.jsx', import.meta.url), 'utf8')
const adminDomainSrc = readFileSync(new URL('../src/main/domains/admin.js', import.meta.url), 'utf8')
const adminCentralSrc = readFileSync(new URL('../src/renderer/src/components/AdminCentral.jsx', import.meta.url), 'utf8')

describe('CC02 bootstrap status decoding (error/offline = unknown)', () => {
  it('verified zero count is available, positive count is present', () => {
    assert.deepEqual(masterAdminBootstrapStatusFromCount({ count: 0, error: null }), { version: 1, status: 'available' })
    assert.deepEqual(masterAdminBootstrapStatusFromCount({ count: 2, error: null }), { version: 1, status: 'present' })
  })

  it('offline is unknown even if a stale count is supplied', () => {
    assert.equal(masterAdminBootstrapStatusFromCount({ count: 0, error: null }, { isOnline: false }).status, 'unknown')
    assert.equal(masterAdminBootstrapStatusFromCount(null, { isOnline: false }).status, 'unknown')
  })

  it('query error, missing result, and malformed counts are unknown — never available', () => {
    for (const result of [
      { count: 0, error: { message: 'boom' } },
      { count: null, error: null },
      {},
      null,
      undefined,
      { count: '0', error: null },
      { count: -1, error: null },
      { count: Number.NaN, error: null }
    ]) {
      assert.equal(masterAdminBootstrapStatusFromCount(result).status, 'unknown', JSON.stringify(result))
    }
    assert.equal(MASTER_ADMIN_BOOTSTRAP_STATUS_VERSION, 1)
  })
})

describe('CC02 serialised bootstrap lock', () => {
  it('runs tasks one at a time in order and survives a rejection', async () => {
    const runner = createSerialisedTaskRunner()
    const order = []
    let active = 0
    let maxActive = 0
    const task = (label, fail = false) => async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setImmediate(resolve))
      order.push(label)
      active -= 1
      if (fail) throw new Error(label)
      return label
    }
    const results = await Promise.allSettled([runner.run(task('a')), runner.run(task('b', true)), runner.run(task('c'))])
    assert.deepEqual(order, ['a', 'b', 'c'])
    assert.equal(maxActive, 1)
    assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled'])
  })
})

describe('CC02 elevation gate (10-min elevation, 4-hour master session)', () => {
  it('defaults are 10 minutes and four hours', () => {
    assert.equal(DEFAULT_ELEVATION_TTL_MS, 10 * 60 * 1000)
    assert.equal(MASTER_ADMIN_SESSION_MAX_AGE_MS, 4 * 60 * 60 * 1000)
  })

  it('actor switch and expiry both refuse and clear the grant', () => {
    let clock = 0
    const gate = createActorBoundElevationGate({ ttlMs: 100, now: () => clock })
    gate.grant('master-a')
    assert.throws(() => gate.assertFresh('master-b'), /Re-authenticate/)
    // The mismatched query cleared the grant: master-a no longer passes.
    assert.throws(() => gate.assertFresh('master-a'), /Re-authenticate/)
    gate.grant('master-a')
    clock = 100
    assert.throws(() => gate.assertFresh('master-a'), /Re-authenticate/)
    assert.deepEqual(gate.status('master-a'), { verified: false, expiresAt: null })
  })

  it('clear() (session change) drops a live grant; grant requires an actor', () => {
    const gate = createActorBoundElevationGate({ ttlMs: 1000, now: () => 0 })
    assert.throws(() => gate.grant(''), /master administrator is required/i)
    gate.grant('master-a')
    gate.clear()
    assert.throws(() => gate.assertFresh('master-a'), /Re-authenticate/)
  })
})

describe('CC02 main-process contracts (source)', () => {
  it('admin:exists returns the versioned status and maps failure to unknown, never false', () => {
    const start = indexSrc.indexOf("ipcMain.handle('admin:exists'")
    const handler = indexSrc.slice(start, indexSrc.indexOf("ipcMain.handle('admin:getCommandCentralReauthStatus'", start))
    assert.match(handler, /getMasterAdminBootstrapStatus/)
    assert.match(handler, /status: 'unknown'/)
    assert.doesNotMatch(handler, /catch\(\(\) => false\)/)
  })

  it('createMasterAdmin rechecks status inside the serialised lock and refuses unknown', () => {
    const start = adminDomainSrc.indexOf('export async function createMasterAdmin')
    const body = adminDomainSrc.slice(start, adminDomainSrc.indexOf('// ─── ADMIN: All Companies', start))
    assert.match(body, /masterBootstrapRunner\.run/)
    assert.match(body, /status\.status === 'present'/)
    assert.match(body, /status\.status !== 'available'/)
    assert.match(body, /master_admin_bootstrapped/)
    assert.doesNotMatch(body, /count \|\| 0/)
    // CC02 cross-process: insert only via the advisory-locked authority RPC,
    // with no racy direct-insert fallback when the RPC is absent.
    assert.match(body, /rpc\('bootstrap_master_admin'/)
    assert.doesNotMatch(body, /from\('master_admins'\)\.insert/)
    assert.match(body, /Master admin already exists/)
    assert.match(body, /Setup stays closed/)
  })

  it('hosted bootstrap RPC is advisory-locked, empty-table only, and service-role only (source only)', () => {
    const sql = readFileSync(new URL('../supabase/migrations/20261215120000_master_admin_bootstrap_singleton.sql', import.meta.url), 'utf8')
    assert.match(sql, /pg_advisory_xact_lock\(20261215\)/)
    assert.match(sql, /if exists \(select 1 from public\.master_admins\)/)
    assert.match(sql, /master admin already exists/)
    assert.match(sql, /security definer/)
    assert.match(sql, /set search_path = public/)
    assert.match(sql, /revoke all on function public\.bootstrap_master_admin\(text, text, text\) from public/)
    assert.match(sql, /grant execute on function public\.bootstrap_master_admin\(text, text, text\) to service_role/)
    assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated)/)
    assert.match(sql, /not deployed/i)
  })

  it('regular business sign-in and session restore clear elevation', () => {
    const loginStart = indexSrc.indexOf('// Regular user login')
    const loginSlice = indexSrc.slice(loginStart, loginStart + 1200)
    assert.match(loginSlice, /commandCentralElevation\.clear\(\)/)
    const restoreStart = indexSrc.indexOf("ipcMain.handle('auth:restoreCurrentSession'")
    const restoreSlice = indexSrc.slice(restoreStart, restoreStart + 600)
    assert.match(restoreSlice, /commandCentralElevation\.clear\(\)/)
  })

  it('assignCommercialSubscription: no fabricated UUID, exact target, session actor, recheck before write', () => {
    const start = indexSrc.indexOf("ipcMain.handle('admin:assignCommercialSubscription'")
    const handler = indexSrc.slice(start, indexSrc.indexOf("ipcMain.handle('admin:issueSubscriptionContract'", start))
    assert.doesNotMatch(handler, /crypto\.randomUUID\(\)/)
    assert.match(handler, /assertCommandCentralTarget\(payload\?\.lodge_id\)/)
    assert.match(handler, /stable operation ID/)
    assert.match(handler, /actor_id: admin\.id/)
    assert.match(handler, /actor_email: admin\.email/)
    // Fresh-auth recheck appears after the capability await and before the db call.
    const capabilityAt = handler.indexOf("requireCapability('command_central.licensing.manage')")
    const recheckAt = handler.indexOf('requireFreshCommandCentralReauth()', capabilityAt + 10)
    const writeAt = handler.indexOf('db.assignCommercialSubscription')
    assert.ok(capabilityAt !== -1 && recheckAt > capabilityAt && writeAt > recheckAt, 'recheck must sit between capability check and write')
  })

  it('runTestDataReset and commercial billing writes carry capability checks in main', () => {
    const slice = (channel, next) => {
      const s = indexSrc.indexOf(`ipcMain.handle('${channel}'`)
      return indexSrc.slice(s, indexSrc.indexOf(`ipcMain.handle('${next}'`, s))
    }
    const reset = slice('admin:runTestDataReset', 'admin:getTestDataResetAudit')
    assert.match(reset, /command_central\.destructive\.manage/)
    assert.match(reset, /assertCommandCentralTarget\(lodgeId\)/)
    const invoice = slice('admin:generateCommercialInvoice', 'admin:recordCommercialPayment')
    assert.match(invoice, /command_central\.billing\.manage/)
    assert.match(invoice, /assertCommandCentralTarget\(payload\?\.lodge_id\)/)
    const payment = slice('admin:recordCommercialPayment', 'admin:getCommercialInvoices')
    assert.match(payment, /command_central\.billing\.manage/)
  })
})

describe('CC02 renderer contracts (source)', () => {
  it('MasterSetup decodes present/available/unknown and keeps setup closed on unknown', () => {
    assert.match(masterSetupSrc, /decodeBootstrapStatus/)
    assert.match(masterSetupSrc, /bootstrapStatus === 'unknown'/)
    assert.match(masterSetupSrc, /Cannot Verify Master Admin Setup/)
    assert.match(masterSetupSrc, /Check Again/)
    assert.doesNotMatch(masterSetupSrc, /setAlreadyExists/)
    assert.doesNotMatch(masterSetupSrc, /catch\(\(\) => setChecking\(false\)\)/)
  })

  it('AdminCentral shows remaining elevation time on the unlock control', () => {
    assert.match(adminCentralSrc, /min left/)
    assert.match(adminCentralSrc, /reauthMinutesLeft/)
  })
})
