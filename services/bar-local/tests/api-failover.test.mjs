import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadWitnessConfig } from '../dist/config.js'
import { startWitnessServer } from '../dist/witnessServer.js'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET_HASH, sha256Text } from './harness.mjs'
import { randomUUID } from 'node:crypto'

const KEY = 'api-failover-shared-key-0123456789abcdef'
const CLUSTER = 'bar-api-failover'

async function waitForGate(h, auth, expected) {
  let last = null
  for (let attempt = 0; attempt < 60; attempt += 1) {
    last = await h.request('/v1/admin/failover', { method: 'GET', ...auth })
    if (last.body?.failover?.gate?.open === expected) return last
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return last
}

test('test-only witness controller gates HTTP trading and exposes an audited fence route', async (t) => {
  const witnessRoot = path.join(os.tmpdir(), `bar-witness-api-${process.pid}-${Date.now()}`)
  mkdirSync(witnessRoot, { recursive: true })
  const witnessConfig = loadWitnessConfig({
    BAR_LOCAL_WITNESS_CLUSTER_ID: CLUSTER,
    BAR_LOCAL_WITNESS_KEY: KEY,
    BAR_LOCAL_WITNESS_STATE_FILE: path.join(witnessRoot, 'state.json'),
    BAR_LOCAL_WITNESS_HTTP_HOST: '127.0.0.1'
  }, { root: witnessRoot })
  const witness = await startWitnessServer({
    config: witnessConfig,
    port: 0,
    logger: { info() {}, error() {} }
  })
  t.after(() => witness.close())
  const witnessPort = witness.server.address().port

  const h = await createApiHarness(t, {
    testOnlyWitnessController: true,
    env: {
      BAR_LOCAL_FAILOVER_MODE: 'witness',
      BAR_LOCAL_FAILOVER_ROLE: 'primary',
      BAR_LOCAL_FAILOVER_CANDIDATE_ID: 'api-standby',
      BAR_LOCAL_FAILOVER_CLUSTER_ID: CLUSTER,
      BAR_LOCAL_FAILOVER_INSTANCE_ID: 'api-primary',
      BAR_LOCAL_FAILOVER_WITNESS_URL: `http://127.0.0.1:${witnessPort}`,
      BAR_LOCAL_FAILOVER_KEY: KEY,
      BAR_LOCAL_FAILOVER_LEASE_TTL_MS: '30000',
      BAR_LOCAL_FAILOVER_RENEW_INTERVAL_MS: '1000',
      BAR_LOCAL_FAILOVER_POLL_INTERVAL_MS: '500'
    }
  })

  // The witness gate starts closed and never opens without a streaming
  // candidate, so HTTP setup itself is refused (503) by design. Commission
  // directly in the DB (the test-only seam already bypasses production
  // witness refusal) and mint the owner session the same way.
  const authorityId = randomUUID()
  const businessId = randomUUID()
  const outletId = randomUUID()
  const deviceId = randomUUID()
  const commission = await h.migrator.query(
    `SELECT bar_local.commission_owner($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result`,
    [authorityId, businessId, outletId, 'Failover API Bar', 'Main Bar', 'Owner Failover',
     sha256Text('1234'), 'test-salt', 100000, TEST_SETUP_SECRET_HASH, 'BWP', 'Africa/Gaborone']
  )
  const ownerStaffId = commission.rows[0].result.owner_staff_id
  await h.migrator.query(
    `INSERT INTO bar_local.devices (id, business_id, outlet_id, name, platform, certificate_fingerprint, token_hash)
     VALUES ($1,$2,$3,'Till Failover','modern','test-fingerprint',$4)`,
    [deviceId, businessId, outletId, sha256Text(`device-${deviceId}`)]
  )
  const sessionToken = `bls_${randomUUID()}`
  await h.migrator.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [
    ownerStaffId, deviceId, outletId, sha256Text(sessionToken)
  ])
  const auth = { token: sessionToken, deviceId }

  // A single-host witness primary without a streaming synchronous
  // candidate never opens the gate (durability unverified) — trading stays
  // refused until a real candidate exists. The fence route below remains
  // available and audited either way.
  let opened = null
  for (let attempt = 0; attempt < 60; attempt += 1) {
    opened = await h.request('/v1/admin/failover', { method: 'GET', ...auth })
    if (opened.body?.failover?.durability?.reported === 'single_host') break
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  assert.equal(opened.status, 200, JSON.stringify(opened.body))
  assert.equal(opened.body.failover.mode, 'witness')
  assert.equal(opened.body.failover.automatic_failover.verified, false)
  assert.equal(opened.body.failover.gate.open, false)
  assert.equal(opened.body.config.cluster_id, CLUSTER)
  assert.equal(opened.body.config.witness_origin, `http://127.0.0.1:${witnessPort}`)

  const adminStatus = await h.request('/v1/admin/status', { method: 'GET', ...auth })
  assert.equal(adminStatus.status, 200, JSON.stringify(adminStatus.body))
  assert.equal(adminStatus.body.status.failover.gate.open, false)
  assert.equal(adminStatus.body.status.network.capabilities.automatic_failover.status, 'unavailable')
  assert.equal(adminStatus.body.status.replication.automatic_failover.verified, false)

  const missingConfirm = await h.request('/v1/admin/failover/fence', {
    ...auth,
    body: { reason: 'API_TEST_FENCE' }
  })
  assert.equal(missingConfirm.status, 400)
  assert.equal(missingConfirm.body.code, 'VALIDATION_FAILED')

  const lowerCaseReason = await h.request('/v1/admin/failover/fence', {
    ...auth,
    body: { confirm: 'FENCE', reason: 'api test fence' }
  })
  assert.equal(lowerCaseReason.status, 400)

  const fenced = await h.request('/v1/admin/failover/fence', {
    ...auth,
    body: { confirm: 'FENCE', reason: 'API_TEST_FENCE' }
  })
  assert.equal(fenced.status, 200, JSON.stringify(fenced.body))
  assert.equal(fenced.body.failover.gate.open, false)
  assert.equal(fenced.body.failover.gate.reason, 'API_TEST_FENCE')
  assert.equal(fenced.body.client_repoint_required, true)
  assert.equal(fenced.body.audit_recorded, true)

  const refused = await h.request('/v1/commands', { ...auth, body: {} })
  assert.equal(refused.status, 503, JSON.stringify(refused.body))
  assert.equal(refused.body.code, 'AUTHORITY_FENCED')

  const readiness = await h.request('/v1/health/ready', { method: 'GET', ...auth })
  assert.equal(readiness.status, 503, JSON.stringify(readiness.body))
  assert.equal(readiness.body.fenced, true)
  assert.equal(readiness.body.blockers.includes('authority_fenced'), true)

  const audit = await h.migrator.query(
    `SELECT action FROM bar_local.audit_log WHERE action LIKE 'admin.failover.%' ORDER BY action`
  )
  assert.deepEqual(audit.rows.map((row) => row.action), [
    'admin.failover.fence',
    'admin.failover.fence_requested'
  ])
})
