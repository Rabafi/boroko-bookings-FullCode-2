import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createBarLocalWorkforceAttendanceApi } from '../../src/renderer/src/components/restaurant/barLocalWorkforceAttendanceApi.js'

const business = '11111111-1111-4111-8111-111111111111'
const outlet = '22222222-2222-4222-8222-222222222222'
const actor = '33333333-3333-4333-8333-333333333333'
const attendance = '66666666-6666-4666-8666-666666666666'
const approval = '77777777-7777-4777-8777-777777777777'
const scope = { business_id: business, outlet_id: outlet, actor_staff_id: actor }
const expected = { businessId: business, outletId: outlet, staffId: actor }

function fixture() {
  const calls = { approvals: [], commands: [], reads: [] }
  let saved = null
  const data = new Map()
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }
  const bridge = {
    query: async name => { calls.reads.push(name); return { scope, complete: true, data: [], unavailable: [], snapshot_watermark: 1, pagination: { has_more: false } } },
    getControlRecovery: async () => saved,
    setControlRecovery: async ({ record }) => { saved = record },
    clearControlRecovery: async () => { saved = null },
    getOpenIntents: async () => [],
    retryOperation: async () => { throw Error('unexpected retry') },
    requestApprovalForCommand: async request => { calls.approvals.push(request); return { approval_id: approval } },
    command: async request => { calls.commands.push(request); return { outcome: 'committed_local', result: { attendance_id: attendance } } },
  }
  return { bridge, calls, storage, api: createBarLocalWorkforceAttendanceApi(bridge, expected) }
}

test('signed-in attendance reads only self and binds a full-length private PIN to its own operation', async () => {
  const f = fixture()
  await f.api.loadSelf(f.storage)
  assert.deepEqual(f.calls.reads, ['workforce.attendance.self'])
  await f.api.clockInSelf(f.storage, { pin: '123456789012' })
  assert.equal(f.calls.approvals[0].approver_staff_id, actor)
  assert.equal(f.calls.approvals[0].operation_id, f.calls.commands[0].operation_id)
  assert.equal(f.calls.commands[0].command, 'workforce.attendance.self.clock.in')
  assert.deepEqual(f.calls.commands[0].payload, { approval_id: approval })
  assert.equal(f.storage.getItem('123456789012'), null)
})

test('signed-in clock-out binds the original attendance and rejects invalid PINs before sending', async () => {
  const f = fixture()
  assert.throws(() => f.api.clockInSelf(f.storage, { pin: '123' }), /4–12/)
  await f.api.clockOutSelf(f.storage, attendance, { pin: '2468' })
  assert.equal(f.calls.commands[0].command, 'workforce.attendance.self.clock.out')
  assert.deepEqual(f.calls.commands[0].payload, { attendance_id: attendance, approval_id: approval })
  assert.equal(f.calls.approvals[0].approver_staff_id, actor)
})

test('self attendance rejects another outlet and the UI keeps manager actions gated separately', async () => {
  const f = fixture()
  f.bridge.query = async () => ({ scope: { ...scope, outlet_id: actor }, complete: true, data: [], unavailable: [], snapshot_watermark: 1, pagination: { has_more: false } })
  await assert.rejects(f.api.loadSelf(f.storage), /different outlet session/)
  const source = readFileSync('src/renderer/src/components/hospitality-pos/HposSharedShiftClose.jsx', 'utf8')
  assert.ok(source.includes("const canSelfAttendance = localAuthority && canAccessCapability(access, 'pos.view')"))
  assert.ok(source.includes('canManageAttendance && clockInCard'))
  assert.ok(source.includes('localAttendanceApi.clockInSelf'))
  assert.ok(source.includes('localAttendanceApi.clockOutSelf'))
})
