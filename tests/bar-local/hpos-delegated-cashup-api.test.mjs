import test from 'node:test'
import assert from 'node:assert/strict'
import { createDelegatedCashupApi } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposDelegatedCashupApi.js'

const businessId = '11111111-1111-4111-8111-111111111111'
const outletId = '22222222-2222-4222-8222-222222222222'
const actorId = '33333333-3333-4333-8333-333333333333'
const targetId = '44444444-4444-4444-8444-444444444444'
const shiftId = '55555555-5555-4555-8555-555555555555'
const approvalId = '66666666-6666-4666-8666-666666666666'

function harness({ candidates, commandResult } = {}) {
  let record = null
  let open = []
  let rows = candidates || [{ shift_id: shiftId, staff_id: targetId, shift_version: 4, display_name: 'Cashier One' }]
  const calls = []
  const bridge = {
    async query(name, filters) {
      calls.push(['query', name, filters])
      return {
        data: rows, complete: true, snapshot_watermark: 17,
        scope: { business_id: businessId, outlet_id: outletId, actor_staff_id: actorId, device_id: '77777777-7777-4777-8777-777777777777' },
        pagination: { has_more: false, next_cursor: null },
      }
    },
    async getControlRecovery(key) { calls.push(['get', key]); return record },
    async setControlRecovery(request) {
      calls.push(['save', request])
      record = request.record
      return { saved: true }
    },
    async clearControlRecovery(request) {
      calls.push(['clear', request])
      if (record?.operation_id !== request.operation_id) throw new Error('recovery record changed')
      record = null
      return { cleared: true }
    },
    async getOpenIntents() { calls.push(['open']); return open },
    async requestApprovalForCommand(request) {
      calls.push(['approval', request])
      assert.ok(record, 'the exact count is durably saved before requesting the PIN approval')
      assert.equal(JSON.stringify(record).includes(String(request.pin)), false, 'the staff PIN is not part of the saved record')
      return { approval_id: approvalId }
    },
    async command(request) {
      calls.push(['command', request])
      if (commandResult?.outcome === 'unknown') open = [{ operation_id: request.operation_id, command: request.command, state: 'uncertain' }]
      return commandResult || { ok: true, outcome: 'committed_local', result: { status: 'submitted' } }
    },
    async retryOperation(operationId) {
      calls.push(['retry', operationId])
      open = []
      return { ok: true, outcome: 'committed_local', result: { status: 'submitted' } }
    },
  }
  return { api: createDelegatedCashupApi(bridge, { businessId, outletId, actorId }), bridge, calls, get record() { return record }, set record(value) { record = value }, set rows(value) { rows = value }, set openIntents(value) { open = value } }
}

test('delegated handover binds a fresh scoped shift, saves the count before named PIN approval and clears only on confirmation', async () => {
  const h = harness()
  const [candidate] = await h.api.candidates()
  const saved = await h.api.prepare(candidate, '42.10')
  assert.equal(h.record.operation_id, saved.operation_id)
  const result = await h.api.submit('1234')
  assert.equal(result.outcome, 'committed_local')
  const approval = h.calls.find(([kind]) => kind === 'approval')[1]
  const command = h.calls.find(([kind]) => kind === 'command')[1]
  assert.equal(approval.command, 'cashup.delegated_handover')
  assert.equal(approval.operation_id, saved.operation_id)
  assert.equal(approval.approver_staff_id, targetId)
  assert.equal(command.operation_id, saved.operation_id)
  assert.deepEqual(command.payload, { shift_id: shiftId, expected_shift_version: 4, counted_cash: '42.10', notes: null, approval_id: approvalId })
  assert.equal(JSON.stringify(h.calls.find(([kind]) => kind === 'save')[1]).includes('1234'), false)
  assert.equal(h.record, null)
})

test('an uncertain reply retries the same saved operation without another PIN approval or changed count', async () => {
  const h = harness({ commandResult: { ok: false, outcome: 'unknown', error: { message: 'The reply was lost.' } } })
  const [candidate] = await h.api.candidates()
  const saved = await h.api.prepare(candidate, '18.25')
  await assert.rejects(h.api.submit('5678'), /reply was lost/i)
  const exactCount = h.record.payload.counted_cash
  const result = await h.api.submit('9999')
  assert.equal(result.outcome, 'committed_local')
  assert.equal(exactCount, '18.25')
  assert.equal(h.calls.filter(([kind]) => kind === 'approval').length, 1)
  assert.equal(h.calls.filter(([kind]) => kind === 'command').length, 1)
  assert.deepEqual(h.calls.at(-2), ['retry', saved.operation_id])
  assert.equal(h.record, null)
})

test('handover fails closed on actor, scope and stale shift changes', async () => {
  const self = harness({ candidates: [{ shift_id: shiftId, staff_id: actorId, shift_version: 4, display_name: 'Manager' }] })
  await assert.rejects(self.api.candidates(), /incomplete or duplicated/)

  const foreign = harness()
  foreign.bridge.query = async () => ({ data: [], complete: true, snapshot_watermark: 1, pagination: { has_more: false }, scope: { business_id: businessId, outlet_id: '88888888-8888-4888-8888-888888888888', actor_staff_id: actorId } })
  await assert.rejects(foreign.api.candidates(), /another session or outlet/)

  const changed = harness()
  const [candidate] = await changed.api.candidates()
  changed.rows = [{ ...candidate, shift_version: 5 }]
  await assert.rejects(changed.api.prepare(candidate, '1.00'), /changed or is no longer open/)
  assert.equal(changed.record, null)
})

test('journal recovery requires the saved staff approval and never creates a replacement operation', async () => {
  const h = harness()
  const saved = {
    kind: 'operation', operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', command: 'cashup.delegated_handover', target_staff_id: targetId,
    payload: { shift_id: shiftId, expected_shift_version: 4, counted_cash: '42.10', notes: null },
  }
  h.record = saved
  h.openIntents = [{ operation_id: saved.operation_id, command: saved.command, state: 'uncertain' }]
  await assert.rejects(h.api.submit('1234'), /no matching staff approval/)
  assert.equal(h.calls.some(([kind]) => kind === 'approval'), false)
  assert.equal(h.calls.some(([kind]) => kind === 'command'), false)
})


test('clock-out is part of the exact saved PIN approval and requires a matching authoritative receipt', async () => {
  const attendanceId = '99999999-9999-4999-8999-999999999999'
  const candidate = { shift_id: shiftId, staff_id: targetId, shift_version: 4, display_name: 'Cashier', attendance_id: attendanceId }
  const h = harness({ candidates: [candidate], commandResult: { ok: true, outcome: 'committed_local', result: { status: 'submitted', attendance_id: attendanceId, attendance_status: 'closed' } } })
  const saved = await h.api.prepare(candidate, '25.00', { clockOut: true })
  assert.equal(saved.payload.attendance_id, attendanceId)
  await h.api.submit('1234')
  assert.equal(h.calls.find(([kind]) => kind === 'approval')[1].payload.attendance_id, attendanceId)
  assert.equal(h.calls.find(([kind]) => kind === 'command')[1].operation_id, saved.operation_id)
  assert.equal(h.record, null)
})

test('missing attendance confirmation preserves the exact count and refuses a replacement', async () => {
  const attendanceId = '99999999-9999-4999-8999-999999999999'
  const candidate = { shift_id: shiftId, staff_id: targetId, shift_version: 4, display_name: 'Cashier', attendance_id: attendanceId }
  const h = harness({ candidates: [candidate] })
  const saved = await h.api.prepare(candidate, '25.00', { clockOut: true })
  await assert.rejects(h.api.submit('1234'), /did not confirm.*attendance/)
  assert.equal(h.record.operation_id, saved.operation_id)
  assert.equal(h.record.payload.attendance_id, attendanceId)
  await assert.rejects(h.api.prepare(candidate, '24.00', { clockOut: true }), /already saved/)
})
