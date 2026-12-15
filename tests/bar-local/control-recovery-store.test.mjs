import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createControlRecoveryStore } from '../../src/main/bar-local/controlRecovery.js'

const businessId = '11111111-1111-4111-8111-111111111111'
const outletId = '22222222-2222-4222-8222-222222222222'
const otherOutletId = '33333333-3333-4333-8333-333333333333'
const operationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const targetStaffId = '44444444-4444-4444-8444-444444444444'
const shiftId = '55555555-5555-4555-8555-555555555555'
const approvalId = '66666666-6666-4666-8666-666666666666'

function fixture() {
  const userDataPath = mkdtempSync(join(tmpdir(), 'bar-control-recovery-'))
  let available = true
  const safeStorage = {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`test-safe-storage:${Buffer.from(value, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (value) => {
      const text = value.toString('utf8')
      if (!text.startsWith('test-safe-storage:')) throw new Error('bad ciphertext')
      return Buffer.from(text.slice('test-safe-storage:'.length), 'base64').toString('utf8')
    },
  }
  return { userDataPath, safeStorage, setAvailable: (value) => { available = value }, store: createControlRecoveryStore({ userDataPath, safeStorage }) }
}

test('stores encrypted incident recovery by business and outlet and replaces atomically', (t) => {
  const f = fixture()
  t.after(() => rmSync(f.userDataPath, { recursive: true, force: true }))
  const key = 'control:incident:draft'
  const draft = { title: 'Broken glass', incident_type: 'safety', description: 'Glass near the till', severity: 'high' }
  assert.deepEqual(f.store.set(businessId, outletId, key, { kind: 'draft', payload: draft }), { saved: true })
  assert.deepEqual(f.store.get(businessId, outletId, key), { kind: 'draft', payload: draft })
  const reopenedStore = createControlRecoveryStore({ userDataPath: f.userDataPath, safeStorage: f.safeStorage })
  assert.deepEqual(reopenedStore.get(businessId, outletId, key), { kind: 'draft', payload: draft }, 'a fresh main-process store recovers the protected draft')
  const files = readdirSync(join(f.userDataPath, 'bar-local', 'control-recovery'))
  assert.equal(files.length, 1)
  const ciphertext = readFileSync(join(f.userDataPath, 'bar-local', 'control-recovery', files[0]), 'utf8')
  assert.doesNotMatch(ciphertext, /Broken glass|Glass near the till/)

  const replacement = { ...draft, title: 'Door left open' }
  f.store.set(businessId, outletId, key, { kind: 'draft', payload: replacement })
  assert.deepEqual(f.store.get(businessId, outletId, key), { kind: 'draft', payload: replacement })
  assert.equal(f.store.get(businessId, otherOutletId, key), null)
})

test('operation markers require a matching ID to clear and validate the command key', (t) => {
  const f = fixture()
  t.after(() => rmSync(f.userDataPath, { recursive: true, force: true }))
  const key = 'control:incident:log'
  const operation = { kind: 'operation', operation_id: operationId, command: 'control.incident.log', payload: { category: 'safety', severity: 'high', description: 'Broken glass', immediate_action: '' } }
  f.store.set(businessId, outletId, key, operation)
  assert.throws(() => f.store.clear(businessId, outletId, key, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), /changed/)
  assert.deepEqual(f.store.get(businessId, outletId, key), operation)
  assert.throws(() => f.store.set(businessId, outletId, key, { ...operation, command: 'control.checklist.start' }), /key does not match/)
  assert.deepEqual(f.store.clear(businessId, outletId, key, operationId), { cleared: true })
  assert.equal(f.store.get(businessId, outletId, key), null)
})

test('unavailable OS encryption and invalid draft shape fail closed', (t) => {
  const f = fixture()
  t.after(() => rmSync(f.userDataPath, { recursive: true, force: true }))
  f.setAvailable(false)
  assert.throws(() => f.store.set(businessId, outletId, 'control:incident:log', { kind: 'operation', operation_id: operationId, command: 'control.incident.log', payload: {} }), /storage is unavailable/)
  f.setAvailable(true)
  assert.throws(() => f.store.set(businessId, outletId, 'control:incident:draft', { kind: 'draft', payload: { title: 'x', incident_type: 'other', description: '', severity: 'low' } }), /draft details are invalid/)
  assert.throws(() => f.store.get('not-a-business', outletId, 'control:incident:draft'), /scope or key is invalid/)
})

test('delegated cash-up recovery stores only a fixed count and approval and cannot be replaced by another operation', (t) => {
  const f = fixture()
  t.after(() => rmSync(f.userDataPath, { recursive: true, force: true }))
  const key = `cashup:delegated:${businessId}`
  const operation = {
    kind: 'operation', operation_id: operationId, command: 'cashup.delegated_handover', target_staff_id: targetStaffId,
    payload: { shift_id: shiftId, expected_shift_version: 3, counted_cash: '42.10', notes: null },
  }
  f.store.set(businessId, outletId, key, operation)
  const approved = { ...operation, payload: { ...operation.payload, approval_id: approvalId } }
  f.store.set(businessId, outletId, key, approved)
  assert.deepEqual(f.store.get(businessId, outletId, key), approved)
  assert.throws(() => f.store.set(businessId, outletId, key, { ...approved, payload: { ...approved.payload, pin: '1234' } }), /No PIN may be saved/)
  assert.throws(() => f.store.set(businessId, outletId, key, { ...approved, payload: { ...approved.payload, counted_cash: '43.10' } }), /different staff handover/)
  assert.throws(() => f.store.set(businessId, outletId, key, { ...approved, operation_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }), /different staff handover/)
  assert.throws(() => f.store.clear(businessId, outletId, key, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), /changed/)
  assert.deepEqual(f.store.get(businessId, outletId, key), approved)
  assert.deepEqual(f.store.clear(businessId, outletId, key, operationId), { cleared: true })
})
