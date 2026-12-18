import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'
import { hashPin } from '../dist/pin.js'
import { createModernBarLocalAdapter } from '../../../src/main/bar-local/index.js'

test('period close parity: prepare, checklist, independently approved close and reopen', async (t) => {
  const h = await createApiHarness(t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bar-period-close-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Period Close Bar', outlet_name: 'Main Bar',
    owner_name: 'Local Owner', pin: '1234', device_name: 'Test Till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const s = { ...setup.body, device_token: setup.stagedDeviceToken }
  const login = await h.request('/v1/sessions', { deviceToken: s.device_token,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: s.device_id }

  const verifier = hashPin('5678', 100000)
  await h.migrator.query(
    `INSERT INTO bar_local.staff(business_id, display_name, role, capabilities, pin_hash, pin_salt, pin_iterations)
     VALUES($1,'Accounting approver','manager',ARRAY['accounting.manage','accounting.approve','pos.view'],$2,$3,$4)`,
    [s.business_id, verifier.pin_hash, verifier.pin_salt, verifier.pin_iterations])

  const adapter = createModernBarLocalAdapter({ authority_config: {
    authority_mode: 'bar_local', product: 'hospitality-pos', business_id: s.business_id,
    outlet_ids: [s.outlet_id], active_outlet_id: s.outlet_id,
    authority_id: s.authority_id, authority_epoch: s.authority_epoch,
    commissioning_id: 'isolated', base_url: h.baseUrl
  }, journal_options: { filePath: path.join(dir, 'modern.jsonl') }, device_credential: { device_id: s.device_id, device_token: s.device_token } })
  t.after(() => adapter.close())
  const modern = adapter.requireClient()
  await modern.login({ email: 'owner@example.test', password: 'test owner password 123' })
  await modern.command({ command: 'catalogue.upsert', payload: { sku: 'PERIOD-CLOSE-ITEM', name: 'Synthetic item', price: '10.00', tax_rate: '0', track_stock: false } })
  await modern.healthReady()

  const period = '2026-11'

  // Business-wide close: an open manual draft in a SECOND outlet blocks close
  // even though this session belongs to the first outlet.
  const outlet2Id = randomUUID()
  await h.migrator.query("INSERT INTO bar_local.outlets (id, business_id, name, code) VALUES ($1,$2,'Second Bar','BAR2')", [outlet2Id, s.business_id])
  const fixtureOperationId = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.operations (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id, actor_staff_id, command, payload_hash, payload, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'accounting.manual.submit', encode(sha256(convert_to('fixture-draft','UTF8')),'hex'), '{}'::jsonb, 'committed')`,
    [fixtureOperationId, s.authority_id, s.authority_epoch, s.business_id, outlet2Id, s.device_id, login.body.staff.staff_id || login.body.staff.id])
  await h.migrator.query(
    `INSERT INTO bar_local.manual_journal_drafts (business_id, outlet_id, payload, payload_hash, status, created_by, create_operation_id)
     VALUES ($1,$2,'{"entry_date":"2026-11-10","description":"Other outlet draft","evidence_ref":"fixture","lines":[]}'::jsonb, encode(sha256(convert_to('fixture-draft-payload','UTF8')),'hex'), 'submitted', $3, $4)`,
    [s.business_id, outlet2Id, login.body.staff.staff_id || login.body.staff.id, fixtureOperationId])

  const blockedPrepare = await modern.command({ command: 'accounting.period_close.prepare', payload: { period } })
  assert.equal(blockedPrepare.outcome, 'committed_local', JSON.stringify(blockedPrepare))
  assert.equal(blockedPrepare.result.ready, false)
  assert.ok(blockedPrepare.result.checklist.blockers.includes('open_manual_journals'))

  await h.migrator.query('DELETE FROM bar_local.manual_journal_drafts WHERE create_operation_id = $1', [fixtureOperationId])

  const prepared = await modern.command({ command: 'accounting.period_close.prepare', payload: { period } })
  assert.equal(prepared.outcome, 'committed_local', JSON.stringify(prepared))
  assert.match(prepared.result.checklist_hash, /^[a-f0-9]{64}$/)
  assert.equal(prepared.result.ready, true)
  assert.notEqual(prepared.result.checklist_hash, blockedPrepare.result.checklist_hash)
  const preparedVersion = prepared.result.version

  const query = (filters) => h.request('/v1/queries/accounting.period_close.checklist', { ...auth, body: {
    contract_version: 1, authority_id: s.authority_id, authority_epoch: s.authority_epoch, filters
  } })
  const checklist = await query({ period })
  assert.equal(checklist.status, 200, JSON.stringify(checklist.body))
  assert.equal(checklist.body.data.period, period)
  assert.equal(checklist.body.data.status, 'prepared')
  assert.equal(checklist.body.data.version, preparedVersion)
  assert.equal(checklist.body.data.current_assessment.checklist_hash, prepared.result.checklist_hash)
  assert.equal(checklist.body.data.checklist.checklist_hash, prepared.result.checklist_hash)

  const closePayload = { period, expected_version: preparedVersion, checklist_hash: prepared.result.checklist_hash }
  const close = async (payload) => {
    const operationId = randomUUID()
    const proof = await modern.requestApprovalForCommand({ command: 'accounting.period_close.close', payload, pin: '5678', operation_id: operationId })
    return modern.command({ command: 'accounting.period_close.close', payload: { ...payload, approval_id: proof.approval_id }, operation_id: operationId })
  }

  // Stale version is refused even with valid independent approval.
  const stale = await close({ ...closePayload, expected_version: preparedVersion + 5 })
  assert.notEqual(stale.outcome, 'committed_local', JSON.stringify(stale))
  assert.equal((await h.migrator.query("SELECT status FROM bar_local.accounting_periods WHERE period=$1", [period])).rows[0].status, 'open')

  const closed = await close(closePayload)
  assert.equal(closed.outcome, 'committed_local', JSON.stringify(closed))
  assert.equal((await h.migrator.query("SELECT status FROM bar_local.accounting_periods WHERE period=$1", [period])).rows[0].status, 'closed')
  const closedVersion = closed.result.version

  const afterClose = await query({ period })
  assert.equal(afterClose.body.data.status, 'closed')

  // 0274: parity close syncs every outlet's closures row, and the scoped
  // journal fence refuses postings into the closed period.
  const closures = await h.migrator.query(
    "SELECT outlet_id, status FROM bar_local.accounting_period_closures WHERE period=$1 ORDER BY outlet_id", [period])
  assert.equal(closures.rows.length, 2, JSON.stringify(closures.rows))
  assert.ok(closures.rows.every((row) => row.status === 'closed'), JSON.stringify(closures.rows))

  const fenceOperationId = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.operations (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id, actor_staff_id, command, payload_hash, payload, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'accounting.manual.post', encode(sha256(convert_to('fence-probe','UTF8')),'hex'), '{}'::jsonb, 'committed')`,
    [fenceOperationId, s.authority_id, s.authority_epoch, s.business_id, s.outlet_id, s.device_id, login.body.staff.staff_id || login.body.staff.id])
  await assert.rejects(
    h.migrator.query(
      `INSERT INTO bar_local.journal_entries (business_id, entry_date, period, memo, source_type, operation_id)
       VALUES ($1,'2026-11-10',$2,'Fence probe','period_close_fence',$3)`,
      [s.business_id, period, fenceOperationId]),
    (error) => /PERIOD_LOCKED/.test(error.detail || error.message || ''))

  // Reopen with approval, exact version and an audited reason.
  const reopenPayload = { period, expected_version: closedVersion, reason: 'Synthetic correction window' }
  const reopenOperationId = randomUUID()
  const reopenProof = await modern.requestApprovalForCommand({ command: 'accounting.period_close.reopen', payload: reopenPayload, pin: '5678', operation_id: reopenOperationId })
  const reopened = await modern.command({ command: 'accounting.period_close.reopen', payload: { ...reopenPayload, approval_id: reopenProof.approval_id }, operation_id: reopenOperationId })
  assert.equal(reopened.outcome, 'committed_local', JSON.stringify(reopened))
  const row = (await h.migrator.query("SELECT status, checklist FROM bar_local.accounting_periods WHERE period=$1", [period])).rows[0]
  assert.equal(row.status, 'open')
  assert.equal(row.checklist, null)

  // 0274: reopen releases the fence for every outlet again.
  const closuresAfter = await h.migrator.query(
    "SELECT status FROM bar_local.accounting_period_closures WHERE period=$1", [period])
  assert.ok(closuresAfter.rows.length > 0 && closuresAfter.rows.every((entry) => entry.status === 'open'), JSON.stringify(closuresAfter.rows))
  const reopenFenceOperationId = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.operations (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id, actor_staff_id, command, payload_hash, payload, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'accounting.manual.post', encode(sha256(convert_to('fence-probe-reopened','UTF8')),'hex'), '{}'::jsonb, 'committed')`,
    [reopenFenceOperationId, s.authority_id, s.authority_epoch, s.business_id, s.outlet_id, s.device_id, login.body.staff.staff_id || login.body.staff.id])
  await h.migrator.query(
    `INSERT INTO bar_local.journal_entries (business_id, entry_date, period, memo, source_type, operation_id)
     VALUES ($1,'2026-11-10',$2,'Fence probe after reopen','period_close_fence',$3)`,
    [s.business_id, period, reopenFenceOperationId])
  const audit = await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.audit_log WHERE action IN ('accounting.period_close.prepared','accounting.period_close.closed','accounting.period_close.reopened')")
  assert.ok(audit.rows[0].n >= 3, `expected period-close audit rows, got ${audit.rows[0].n}`)
})
