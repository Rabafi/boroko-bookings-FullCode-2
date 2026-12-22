import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from './harness.mjs'

const caps = ['pos.view', 'pos.manage', 'pos.cashup', 'staff.manage']

async function openPeriod(h) {
  const opened = await h.call('cmd_drawer_period_open', h.envelope('drawer.period.open', { opening_float: '100.00' }))
  assert.equal(opened.ok, true, JSON.stringify(opened.error))
  return opened.result.period_id
}

async function submitPeriod(h, periodId, countedCash = '100.00') {
  return h.call('cmd_drawer_period_submit', h.envelope('drawer.period.submit', {
    period_id: periodId, counted_cash: countedCash, notes: null,
  }))
}

async function reviewPeriod(h, periodId, decision, notes = null) {
  const payload = { period_id: periodId, decision, notes }
  const hash = sha256Json(payload)
  const approval = await h.approve('pos.cashup', hash)
  const env = h.envelope('drawer.period.review', { ...payload, approval_id: approval })
  return h.call('cmd_drawer_period_review', env, { tokenHash: h.managerTokenHash, approvalHash: hash })
}

async function handoverShift(h, shiftId) {
  const payload = { shift_id: shiftId, expected_shift_version: 1, counted_cash: '100.00', notes: 'blind count' }
  const hash = sha256Json(payload)
  const approval = await h.approve('pos.view', hash, { approverStaffId: h.ownerStaffId })
  const env = h.envelope('drawer.period.handover', { ...payload, approval_id: approval })
  const result = await h.call('cmd_drawer_period_handover', env, { tokenHash: h.managerTokenHash, approvalHash: hash })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  return result
}

test('open Till shift blocks drawer submit atomically; clean submit and approval then commit (R09)', async (t) => {
  const h = await createHarness(t, { managerCapabilities: caps, entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  const periodId = await openPeriod(h)
  const shiftId = await h.openShift('0.00')

  const blocked = await submitPeriod(h, periodId)
  assert.equal(blocked.ok, false, JSON.stringify(blocked))
  assert.equal(blocked.error?.code, 'DRAWER_CLOSE_OPEN_SHIFTS')
  // Atomic refusal: period still open, no closing count recorded.
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.drawer_periods WHERE id=$1', [periodId])).rows[0].status, 'open')
  assert.equal((await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.drawer_counts WHERE count_type='closing'")).rows[0].n, 0)

  await handoverShift(h, shiftId)

  const submitted = await submitPeriod(h, periodId)
  assert.equal(submitted.ok, true, JSON.stringify(submitted.error))
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.drawer_periods WHERE id=$1', [periodId])).rows[0].status, 'submitted')

  const approved = await reviewPeriod(h, periodId, 'approve')
  assert.equal(approved.ok, true, JSON.stringify(approved.error))
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.drawer_periods WHERE id=$1', [periodId])).rows[0].status, 'approved')
})

test('unresolved intent blocks before open tab; rejection then recount keeps the original boundary (R09)', async (t) => {
  const h = await createHarness(t, { managerCapabilities: caps })
  const periodId = await openPeriod(h)

  const tabId = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.tabs (id, business_id, outlet_id, owner_staff_id, status, operation_id)
     VALUES ($1,$2,$3,$4,'open',$5)`,
    [tabId, h.businessId, h.outletId, h.ownerStaffId, randomUUID()],
  )
  const requestId = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.terminal_intents (business_id, outlet_id, device_id, staff_id, request_id, fingerprint, amount, currency, approval_ref)
     VALUES ($1,$2,$3,$4,$5,'drawer-close-blocker-fixture',10.00,'BWP','approval-ref-1')`,
    [h.businessId, h.outletId, h.deviceId, h.ownerStaffId, requestId],
  )

  const intentBlocked = await submitPeriod(h, periodId)
  assert.equal(intentBlocked.ok, false, JSON.stringify(intentBlocked))
  assert.equal(intentBlocked.error?.code, 'DRAWER_CLOSE_UNRESOLVED_INTENTS')

  // Full ordering chain (0255): with an open Till shift also present, the
  // refusal still names intents first, then tabs, then shifts.
  const openShiftId = await h.openShift('0.00')
  const stillIntentBlocked = await submitPeriod(h, periodId)
  assert.equal(stillIntentBlocked.error?.code, 'DRAWER_CLOSE_UNRESOLVED_INTENTS')

  await h.migrator.query('DELETE FROM bar_local.terminal_intents WHERE business_id=$1 AND request_id=$2', [h.businessId, requestId])
  const tabBlocked = await submitPeriod(h, periodId)
  assert.equal(tabBlocked.ok, false, JSON.stringify(tabBlocked))
  assert.equal(tabBlocked.error?.code, 'DRAWER_CLOSE_OPEN_TABS', 'open tabs outrank the open Till shift')

  await h.migrator.query("UPDATE bar_local.tabs SET status='settled' WHERE id=$1", [tabId])
  const shiftBlocked = await submitPeriod(h, periodId)
  assert.equal(shiftBlocked.ok, false, JSON.stringify(shiftBlocked))
  assert.equal(shiftBlocked.error?.code, 'DRAWER_CLOSE_OPEN_SHIFTS')
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.drawer_periods WHERE id=$1', [periodId])).rows[0].status, 'open')
  await handoverShift(h, openShiftId)
  const submitted = await submitPeriod(h, periodId)
  assert.equal(submitted.ok, true, JSON.stringify(submitted.error))
  const cutoff = (await h.migrator.query('SELECT rejected_recount_cash_cutoff_at FROM bar_local.drawer_periods WHERE id=$1', [periodId])).rows[0].rejected_recount_cash_cutoff_at
  assert.ok(cutoff, 'first submission sets the immutable recount boundary')

  const rejected = await reviewPeriod(h, periodId, 'reject', 'count again please')
  assert.equal(rejected.ok, true, JSON.stringify(rejected.error))
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.drawer_periods WHERE id=$1', [periodId])).rows[0].status, 'rejected')

  const recount = await submitPeriod(h, periodId, '99.00')
  assert.equal(recount.ok, true, JSON.stringify(recount.error))
  const after = (await h.migrator.query('SELECT status, rejected_recount_cash_cutoff_at FROM bar_local.drawer_periods WHERE id=$1', [periodId])).rows[0]
  assert.equal(after.status, 'submitted')
  assert.equal(new Date(after.rejected_recount_cash_cutoff_at).getTime(), new Date(cutoff).getTime())
  assert.equal((await h.migrator.query("SELECT count(*)::int AS n FROM bar_local.drawer_counts WHERE period_id=$1 AND count_type='closing'", [periodId])).rows[0].n, 2)
})
