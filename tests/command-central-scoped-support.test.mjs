import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCommandCentralSupportPage, transitionCommandCentralSupportCase } from '../src/main/domains/commandCentralSupport.js'
import { readSupportLifecycleIntent, saveSupportLifecycleIntent, clearSupportLifecycleIntent } from '../src/renderer/src/components/command-central/supportLifecycleIntent.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const time = '2026-12-22T10:00:00.123456Z'
const row = { id: id(2), lodge_id: id(1), created_at: time }
const page = { as_of: time, total: 22, open_count: 17, high_count: 3, filtered_total: 22,
  status_counts: { open: 17, resolved: 5 }, has_more: true, rows: [row] }
const intent = { operationId: id(3), lodgeId: id(1), ticketId: id(2), expectedUpdatedAt: time, action: 'archive', reason: 'Duplicate case reviewed' }

test('scoped paging forwards authority cursor and rejects cross-company or partial counts', async () => {
  let request
  const db = { rpc: async (name, args) => { request = { name, args }; return { data: page } } }
  const result = await loadCommandCentralSupportPage(db, id(1), { limit: 1, status: 'active' })
  assert.equal(request.name, 'command_central_support_page')
  assert.equal(request.args.p_lodge_id, id(1))
  assert.deepEqual(result.nextCursor, { id: id(2), createdAt: time, asOf: time })
  await loadCommandCentralSupportPage(db, id(1), { limit: 1, cursor: result.nextCursor })
  assert.equal(request.args.p_after_created_at, time)
  assert.equal(request.args.p_after_id, id(2))
  await assert.rejects(loadCommandCentralSupportPage({ rpc: async () => ({ data: { ...page, rows: [{ ...row, lodge_id: id(9) }] } }) }, id(1)), /verified/)
  await assert.rejects(loadCommandCentralSupportPage({ rpc: async () => ({ data: { ...page, status_counts: {} } }) }, id(1)), /verified/)
  await assert.rejects(loadCommandCentralSupportPage(db, id(1), { status: 'bad' }), /Invalid/)
  await assert.rejects(loadCommandCentralSupportPage(db, id(1), { cursor: { id: id(2) } }), /Invalid/)
})

test('case transition binds actor, scope, revision and operation and rejects ambiguous receipts', async () => {
  let request
  const receipt = { success: true, operation_id: id(3), id: id(2), lodge_id: id(1), status: 'archived', updated_at: time }
  const db = { rpc: async (name, args) => { request = { name, args }; return { data: receipt } } }
  assert.deepEqual(await transitionCommandCentralSupportCase(db, intent, { id: id(4), email: 'operator@example.test' }), receipt)
  assert.equal(request.name, 'command_central_transition_support_case')
  assert.equal(request.args.p_actor_id, id(4))
  assert.equal(request.args.p_expected_updated_at, time)
  await assert.rejects(transitionCommandCentralSupportCase(db, intent, null), /required/)
  await assert.rejects(transitionCommandCentralSupportCase({ rpc: async () => ({ data: { ...receipt, operation_id: id(9) } }) }, intent, { id: id(4) }), /unknown/)
  const changed = { success: false, code: 'CASE_CHANGED', error: 'Refresh' }
  assert.deepEqual(await transitionCommandCentralSupportCase({ rpc: async () => ({ data: changed }) }, intent, { id: id(4) }), changed)
})

test('case intent survives restart, cannot be replaced and clears only its own receipt', () => {
  const values = new Map()
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) }
  saveSupportLifecycleIntent(storage, 'key', intent)
  assert.deepEqual(readSupportLifecycleIntent(storage, 'key', id(1), id(2)), intent)
  assert.throws(() => saveSupportLifecycleIntent(storage, 'key', { ...intent, operationId: id(9) }), /unknown outcome/)
  clearSupportLifecycleIntent(storage, 'key', { ...intent, operationId: id(9) })
  assert.equal(values.size, 1)
  clearSupportLifecycleIntent(storage, 'key', intent)
  assert.equal(values.size, 0)
  storage.setItem('key', JSON.stringify({ ...intent, lodgeId: id(8) }))
  assert.throws(() => readSupportLifecycleIntent(storage, 'key', id(1), id(2)), /recovery/)
})
