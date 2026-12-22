import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

test('posting waits for concurrent payroll source edits and refuses a changed snapshot', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] })
  await h.migrator.query(`INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES
    ('6000','Payroll expense','expense'),('6100','Payroll payable','liability'),('6200','Deductions','liability')`)
  const employee = await h.insertStaff('Payroll employee', 'cashier', ['pos.view'])
  const date = (await h.migrator.query('SELECT bar_local.current_business_date()::text AS date')).rows[0].date
  const start = date.slice(0, 7) + '-01'
  const end = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10)
  const call = (handler, command, payload) => h.callWith(h.runtime, handler, h.envelope(command, payload), { tokenHash: h.managerTokenHash })
  const approveSource = async (handler, command, id) => {
    const env = h.envelope(command, { record_id: id }), hash = sha256Json(env.payload)
    env.payload.approval_id = await h.approve('accounting.approve', hash, { approverStaffId: h.ownerStaffId })
    const result = await h.callWith(h.runtime, handler, env, { tokenHash: h.managerTokenHash, approvalHash: hash })
    assert.equal(result.ok, true, JSON.stringify(result.error))
  }
  const parity = (command, payload) => call('cmd_accounting_payroll_parity', command, payload)
  const terms = await parity('accounting.payroll.terms.upsert', { staff_id: employee, effective_from: start,
    pay_type: 'hourly', hourly_rate: '10.00', monthly_salary: '0.00', overtime_multiplier: '1.5000', standard_monthly_hours: '160.00' })
  assert.equal(terms.ok, true, JSON.stringify(terms.error))
  await approveSource('cmd_accounting_payroll_parity', 'accounting.payroll.terms.approve', terms.result.id)
  const time = await parity('accounting.payroll.time.upsert', { staff_id: employee, period_start: start, period_end: end,
    regular_hours: '100.00', overtime_hours: '0.00', source_reference: 'Fixture attendance' })
  assert.equal(time.ok, true, JSON.stringify(time.error))
  await approveSource('cmd_accounting_payroll_parity', 'accounting.payroll.time.approve', time.result.id)
  const config = await parity('accounting.payroll.config.upsert', { jurisdiction_code: 'BW', rule_version: 'fixture-v1',
    effective_from: start, currency: 'BWP', tax_brackets: [{ from: '0.00', to: null, rate_percent: '0' }],
    social_security_rate_percent: '0', pension_rate_percent: '0', health_fixed_amount: '0.00',
    source_reference: 'Fixture policy', source_document_hash: sha256Text('fixture policy') })
  assert.equal(config.ok, true, JSON.stringify(config.error))
  await approveSource('cmd_accounting_payroll_parity', 'accounting.payroll.config.approve', config.result.id)
  for (const [staff_id, disposition] of [[h.ownerStaffId, 'excluded'], [h.managerStaffId, 'excluded'], [employee, 'included']]) {
    const roster = await call('cmd_accounting_payroll_roster', 'accounting.payroll.roster.upsert', {
      staff_id, period_start: start, period_end: end, disposition, reason: 'Fixture roster decision' })
    assert.equal(roster.ok, true, JSON.stringify(roster.error))
    await approveSource('cmd_accounting_payroll_roster', 'accounting.payroll.roster.approve', roster.result.id)
  }
  const run = await call('cmd_accounting_payroll_run_calculate', 'accounting.payroll.run.calculate', {
    period_start: start, period_end: end, pay_date: end, expense_account_code: '6000',
    payable_account_code: '6100', deductions_account_code: '6200' })
  assert.equal(run.ok, true, JSON.stringify(run.error))
  const finalise = async () => {
    const env = h.envelope('accounting.payroll.run.finalise', { payroll_run_id: run.result.payroll_run_id, expected_version: 1 })
    const hash = sha256Json(env.payload)
    env.payload.approval_id = await h.approve('accounting.approve', hash, { approverStaffId: h.ownerStaffId })
    return () => h.callWith(h.runtime, 'cmd_payroll_run_finalise', env, { tokenHash: h.managerTokenHash, approvalHash: hash })
  }
  const post = await finalise()
  await h.migrator.query('BEGIN')
  let posting
  try {
    await h.migrator.query('UPDATE bar_local.staff SET display_name=$1 WHERE id=$2', ['Changed employee', employee])
    posting = post()
    let waiting = false
    for (let n = 0; n < 100 && !waiting; n += 1) {
      waiting = (await h.migrator.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted) AS waiting")).rows[0].waiting
      if (!waiting) await delay(20)
    }
    assert.equal(waiting, true, 'finalisation must wait for the source transaction')
    await h.migrator.query('COMMIT')
  } catch (error) {
    await h.migrator.query('ROLLBACK')
    if (posting) await posting.catch(() => {})
    throw error
  }
  const blocked = await posting
  assert.equal(blocked.outcome, 'refused', JSON.stringify(blocked))
  assert.equal(blocked.error.code, 'PAYROLL_SOURCE_CHANGED')
  const unchanged = (await h.migrator.query('SELECT status,journal_entry_id FROM bar_local.payroll_runs WHERE id=$1', [run.result.payroll_run_id])).rows[0]
  assert.equal(unchanged.status, 'prepared')
  assert.equal(unchanged.journal_entry_id, null)
  await h.migrator.query('UPDATE bar_local.staff SET display_name=$1 WHERE id=$2', ['Payroll employee', employee])
  const correctedTime = await parity('accounting.payroll.time.upsert', { staff_id: employee,
    period_start: start, period_end: end, regular_hours: '101.00', overtime_hours: '0.00', source_reference: 'Corrected fixture attendance' })
  assert.equal(correctedTime.ok, true, JSON.stringify(correctedTime.error))
  await approveSource('cmd_accounting_payroll_parity', 'accounting.payroll.time.approve', correctedTime.result.id)
  const changedHours = await (await finalise())()
  assert.equal(changedHours.outcome, 'refused', JSON.stringify(changedHours))
  assert.equal(changedHours.error.code, 'PAYROLL_SOURCE_CHANGED')
  const journals = (await h.migrator.query(`SELECT count(*)::int AS n FROM bar_local.journal_entries
    WHERE source_type='payroll_run' AND source_id=$1`, [run.result.payroll_run_id])).rows[0]
  assert.equal(journals.n, 0)
  const supersedeCommand = 'accounting.payroll.run.supersede'
  const replacementRequest = { payroll_run_id: run.result.payroll_run_id, expected_version: 1, reason: 'Correct approved attendance hours' }
  const unapproved = await call('cmd_accounting_payroll_supersede', supersedeCommand, replacementRequest)
  assert.equal(unapproved.outcome, 'refused')
  const env = h.envelope(supersedeCommand, replacementRequest), hash = sha256Json(env.payload)
  env.payload.approval_id = await h.approve('accounting.approve', hash, { approverStaffId: h.ownerStaffId })
  const supersede = () => h.callWith(h.runtime, 'cmd_accounting_payroll_supersede', env, { tokenHash: h.managerTokenHash, approvalHash: hash })
  const replaced = await supersede()
  assert.equal(replaced.ok, true, JSON.stringify(replaced.error))
  assert.equal((await supersede()).replayed, true)
  const old = (await h.migrator.query('SELECT status,snapshot_hash,journal_entry_id FROM bar_local.payroll_runs WHERE id=$1', [run.result.payroll_run_id])).rows[0]
  assert.equal(old.status, 'superseded'); assert.equal(old.snapshot_hash, run.result.snapshot_hash); assert.equal(old.journal_entry_id, null)
  const roster = await call('cmd_accounting_payroll_roster', 'accounting.payroll.roster.upsert', {
    staff_id: employee, period_start: start, period_end: end, disposition: 'included', reason: 'Corrected fixture source' })
  assert.equal(roster.ok, true, JSON.stringify(roster.error))
  await approveSource('cmd_accounting_payroll_roster', 'accounting.payroll.roster.approve', roster.result.id)
  const fresh = await call('cmd_accounting_payroll_run_calculate', 'accounting.payroll.run.calculate', {
    period_start: start, period_end: end, pay_date: end, expense_account_code: '6000', payable_account_code: '6100', deductions_account_code: '6200' })
  assert.equal(fresh.ok, true, JSON.stringify(fresh.error))
  assert.notEqual(fresh.result.snapshot_hash, run.result.snapshot_hash)
  const link = (await h.migrator.query('SELECT supersedes_run_id FROM bar_local.payroll_runs WHERE id=$1', [fresh.result.payroll_run_id])).rows[0]
  assert.equal(link.supersedes_run_id, run.result.payroll_run_id)
  const stale = await (await finalise())()
  assert.equal(stale.outcome, 'refused')
  const postEnv = h.envelope('accounting.payroll_run.finalise', { payroll_run_id: fresh.result.payroll_run_id, expected_version: 1 })
  const postHash = sha256Json(postEnv.payload)
  postEnv.payload.approval_id = await h.approve('accounting.approve', postHash, { approverStaffId: h.ownerStaffId })
  const postFresh = () => h.callWith(h.runtime, 'cmd_payroll_run_finalise', postEnv, { tokenHash: h.managerTokenHash, approvalHash: postHash })
  const competing = h.envelope(supersedeCommand, { payroll_run_id: fresh.result.payroll_run_id,
    expected_version: 1, reason: 'Concurrent correction request' })
  const competingHash = sha256Json(competing.payload)
  competing.payload.approval_id = await h.approve('accounting.approve', competingHash, { approverStaffId: h.ownerStaffId })
  const second = await h.newRuntimeClient()
  await h.migrator.query('BEGIN')
  let postingFresh, superseding
  try {
    await h.migrator.query("SELECT pg_advisory_xact_lock(hashtextextended('bar-payroll-source:' || $1::uuid::text,0))", [h.businessId])
    postingFresh = postFresh()
    let waiting = false
    for (let n = 0; n < 100 && !waiting; n++) {
      waiting = (await h.migrator.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted) AS waiting")).rows[0].waiting
      if (!waiting) await delay(20)
    }
    assert.equal(waiting, true, 'finalisation must reach the source fence while holding its run lock')
    superseding = h.callWith(second, 'cmd_accounting_payroll_supersede', competing, { tokenHash: h.managerTokenHash, approvalHash: competingHash })
    await delay(50)
    await h.migrator.query('COMMIT')
  } catch (error) {
    await h.migrator.query('ROLLBACK')
    await Promise.allSettled([postingFresh, superseding].filter(Boolean))
    throw error
  }
  const [postedFresh, refusedCorrection] = await Promise.all([postingFresh, superseding])
  assert.equal(postedFresh.ok, true, JSON.stringify(postedFresh.error))
  assert.equal(refusedCorrection.outcome, 'refused', JSON.stringify(refusedCorrection))
  assert.equal((await postFresh()).replayed, true)
  const finalJournal = (await h.migrator.query(`SELECT count(*)::int AS n FROM bar_local.journal_entries
    WHERE source_type='payroll_run' AND source_id IN ($1,$2)`, [run.result.payroll_run_id, fresh.result.payroll_run_id])).rows[0]
  assert.equal(finalJournal.n, 1)
})
