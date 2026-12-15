import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'

test('recovery tab reads: readiness shape/scope, backup empty-vs-failed, recovery degradation', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Recovery Reads Bar', outlet_name: 'Main Bar',
    owner_name: 'Local Owner', pin: '1234', device_name: 'Test Till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const login = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: setup.body.device_id }

  // Readiness: valid shape, scoped to exactly this authority/business/outlet/epoch.
  const readiness = await h.request('/v1/health/ready', { ...auth, method: 'GET', headers: { connection: 'close' } })
  assert.ok(readiness.status === 200 || readiness.status === 503, JSON.stringify(readiness.body))
  assert.equal(typeof readiness.body.ready, 'boolean')
  assert.ok(Array.isArray(readiness.body.blockers))
  assert.equal(readiness.body.authority_id, setup.body.authority_id)
  assert.equal(readiness.body.business_id, setup.body.business_id)
  assert.equal(readiness.body.outlet_id, setup.body.outlet_id)
  assert.equal(Number(readiness.body.authority_epoch), Number(setup.body.authority_epoch))
  assert.equal(readiness.body.ready, readiness.body.blockers.length === 0)

  // Backup list: a missing destination is a truthful failed read (sanitized
  // code, no filesystem path), distinguishable from a verified empty list.
  const backupDir = h.config.backup.dir
  const dirExisted = existsSync(backupDir)
  if (!dirExisted) {
    const missing = await h.request('/v1/admin/backup', { ...auth, method: 'GET', headers: { connection: 'close' } })
    assert.equal(missing.status, 503, JSON.stringify(missing.body))
    assert.equal(missing.body.code, 'SERVICE_UNAVAILABLE')
    assert.equal(missing.body.details?.reason_code, 'BACKUP_DIRECTORY_UNAVAILABLE')
    assert.ok(!String(missing.body.message || '').includes(backupDir), 'message must not leak the filesystem path')
    mkdirSync(backupDir, { recursive: true })
  }
  const empty = await h.request('/v1/admin/backup', { ...auth, method: 'GET', headers: { connection: 'close' } })
  assert.equal(empty.status, 200, JSON.stringify(empty.body))
  assert.equal(empty.body.ok, true)
  assert.ok(Array.isArray(empty.body.packages), 'verified empty package list stays an array')

  // Recovery status: filesystem evidence returns even when the protected
  // admin connection / backup key are unavailable in this harness; the
  // archive/identity degrade to explicit unknowns instead of failing all.
  const recovery = await h.request('/v1/admin/recovery', { ...auth, method: 'GET', headers: { connection: 'close' } })
  assert.equal(recovery.status, 200, JSON.stringify(recovery.body))
  assert.equal(recovery.body.ok, true)
  assert.ok(Array.isArray(recovery.body.recovery.packages))
  assert.equal(typeof recovery.body.recovery.recovery_copy?.state, 'string')
  assert.ok('available' in recovery.body.recovery.archive || recovery.body.recovery.archive?.enabled !== undefined)

  // RS03: one consolidated protection read with per-fact availability.
  const protection = recovery.body.recovery.protection
  assert.ok(protection && typeof protection === 'object', 'protection read model is present')
  assert.ok(Number.isFinite(Date.parse(protection.generated_at)), 'protection has an observed time')
  assert.equal(recovery.body.recovery.generated_at, protection.generated_at)
  assert.equal(protection.service.status, 'responding')
  assert.equal(protection.service.observed_at, protection.generated_at)
  assert.equal(typeof protection.schedule.daily_base_enabled, 'boolean')
  assert.ok('authority' in protection)
  if (protection.authority !== null) {
    assert.equal(protection.authority.generation, Number(setup.body.authority_epoch))
    assert.equal(protection.authority.authority_id, setup.body.authority_id)
  }
  assert.equal(typeof protection.archive_coverage.available, 'boolean')
  assert.ok('segments_present' in protection.archive_coverage)
  assert.ok('contiguous' in protection.archive_coverage)
  assert.ok('tested_source_id' in protection)
  assert.ok(Array.isArray(protection.active_jobs))
  assert.equal(protection.volumes.length, 2)
  assert.ok('last_successful_base' in protection)

  // Let the harness server/pool handles settle before teardown on Windows
  // (avoids a UV_HANDLE_CLOSING assertion when close races the last reads).
  await new Promise((resolve) => setTimeout(resolve, 500))
})
