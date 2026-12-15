import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

const caps = ['pos.view','pos.manage','pos.cashup','staff.manage']
test('named operator approval binds a blind delegated handover and replay to the exact count', async (t) => {
  const h=await createHarness(t,{managerCapabilities:caps})
  const shift=await h.openShift('25.00')
  const list=await h.query('cashup.delegated_candidates', {}, {tokenHash:h.managerTokenHash})
  assert.equal(list.data.length,1);assert.equal(list.data[0].staff_id,h.ownerStaffId);assert.equal(list.data[0].shift_version,1)
  assert.doesNotMatch(JSON.stringify(list.data),/expected_cash|variance|counted_cash/)
  const payload={shift_id:shift,expected_shift_version:1,counted_cash:'24.00',notes:'Physical count'}
  const hash=sha256Json(payload)
  const wrong=await h.approve('pos.cashup',hash,{approverStaffId:h.managerStaffId})
  const denied=await h.call('cmd_cashup_delegated_handover',h.envelope('cashup.delegated_handover',{...payload,approval_id:wrong}),{tokenHash:h.managerTokenHash,approvalHash:hash})
  assert.equal(denied.error.code,'APPROVAL_INVALID')
  assert.equal((await h.query('cashup.mine')).data.shift.status,'open')
  const proof=await h.approve('pos.cashup',hash,{approverStaffId:h.ownerStaffId})
  const env=h.envelope('cashup.delegated_handover',{...payload,approval_id:proof})
  const submitted=await h.call('cmd_cashup_delegated_handover',env,{tokenHash:h.managerTokenHash,approvalHash:hash})
  assert.equal(submitted.ok,true,JSON.stringify(submitted.error));assert.doesNotMatch(JSON.stringify(submitted.result),/expected_cash|variance/)
  const again=await h.call('cmd_cashup_delegated_handover',env,{tokenHash:h.managerTokenHash,approvalHash:hash})
  assert.equal(again.replayed,true);assert.deepEqual(again.receipt,submitted.receipt)
  const record=await h.migrator.query('SELECT submitted_by,expected_cash,variance FROM bar_local.cashups WHERE shift_id=$1',[shift])
  assert.equal(record.rows[0].submitted_by,h.ownerStaffId);assert.equal(record.rows[0].expected_cash,'25.00');assert.equal(record.rows[0].variance,'-1.00')
  const audit=await h.migrator.query("SELECT actor_staff_id,after FROM bar_local.audit_log WHERE action='cashup.submitted' AND operation_id=$1",[env.operation_id])
  assert.equal(audit.rows[0].actor_staff_id,h.managerStaffId);assert.equal(audit.rows[0].after.counted_by_staff_id,h.ownerStaffId)
  await assert.rejects(h.call('cmd_cashup_delegated_handover',{...env,payload:{...env.payload,counted_cash:'23.00'}},{tokenHash:h.managerTokenHash,approvalHash:hash}),/different content|different payload|idempotency/i)
})
test('delegated count refuses open tabs, foreign scopes and unauthorised assistants', async (t) => {
  const h=await createHarness(t,{managerCapabilities:caps});const shift=await h.openShift('0.00')
  const tab=await h.call('cmd_tab_open',h.envelope('tab.open',{table_label:'Open tab'}));assert.equal(tab.ok,true)
  const payload={shift_id:shift,expected_shift_version:1,counted_cash:'0.00',notes:null};const hash=sha256Json(payload)
  const proof=await h.approve('pos.cashup',hash,{approverStaffId:h.ownerStaffId})
  const foreign=h.envelope('cashup.delegated_handover',{...payload,approval_id:proof})
  foreign.outlet_id=randomUUID()
  await assert.rejects(h.call('cmd_cashup_delegated_handover',foreign,{tokenHash:h.managerTokenHash,approvalHash:hash}),/scope|outlet|session/i)
  const denied=await h.call('cmd_cashup_delegated_handover',h.envelope('cashup.delegated_handover',{...payload,approval_id:proof}),{tokenHash:h.managerTokenHash,approvalHash:hash})
  assert.equal(denied.error.code,'TAB_NOT_OPEN');assert.equal((await h.query('cashup.mine')).data.shift.status,'open')
  const staff=await h.insertStaff('Limited','cashier',['pos.view','pos.cashup']);const token=sha256Text('limited-delegated')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)',[staff,h.deviceId,h.outletId,token])
  await assert.rejects(h.query('cashup.delegated_candidates',{}, {tokenHash:token}),/capability|authori/i)
  await assert.rejects(h.call('cmd_cashup_delegated_handover',h.envelope('cashup.delegated_handover',{...payload,approval_id:proof}),{tokenHash:token,approvalHash:hash}),/capability|authori/i)
})
