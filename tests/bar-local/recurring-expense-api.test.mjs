import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRecurringExpenseApi } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposRecurringExpenseApi.js'

const scope = { businessId: randomUUID(), outletId: randomUUID(), staffId: randomUUID() }
const authorityScope = { business_id: scope.businessId, outlet_id: scope.outletId, actor_staff_id: scope.staffId }
function memoryStorage() {
  const items = new Map()
  return { getItem: k => items.get(k) ?? null, setItem: (k, v) => items.set(k, v), removeItem: k => items.delete(k) }
}
function page(data, more = false, cursor = null) {
  return { complete: true, unavailable: [], scope: authorityScope, snapshot_watermark: 7,
    data, pagination: { has_more: more, next_cursor: cursor } }
}

test('recurring reads reject incomplete, changed and duplicate snapshots', async () => {
  const id = randomUUID(), cursor = randomUUID()
  let response = page([{ id }], true, cursor)
  const bridge = { query: async () => response, command() {}, getOpenIntents() {}, retryOperation() {} }
  const api = createRecurringExpenseApi(bridge, scope, memoryStorage())
  await assert.rejects(api.read('templates'), /duplicate/)
  response = { ...page([]), scope: { ...authorityScope, outlet_id: randomUUID() } }
  await assert.rejects(api.read('templates'), /another session/)
  response = { ...page([]), complete: false }
  await assert.rejects(api.read('templates'), /incomplete/)
})

test('an uncertain recurring action retains the original operation and rejects another session', async () => {
  const storage = memoryStorage(), calls = []
  let open = [], uncertain = true
  const bridge = {
    query: async () => page([]), getOpenIntents: async () => open,
    command: async request => {
      calls.push(request)
      if (uncertain) { open = [{ operation_id: request.operation_id, command: request.command, scope: authorityScope }]; return { outcome: 'unknown' } }
      return { outcome: 'committed_local' }
    },
    retryOperation: async id => { calls.push(id); return { outcome: 'committed_local' } }
  }
  const api = createRecurringExpenseApi(bridge, scope, storage)
  await assert.rejects(api.submit({ action: 'generate', template_id: randomUUID() }), /uncertain/)
  const saved = api.pending()
  await assert.rejects(api.submit({ action: 'generate' }), /saved/)
  open[0].scope = { ...authorityScope, actor_staff_id: randomUUID() }
  await assert.rejects(api.retry(), /different command or session/)
  open[0].scope = authorityScope; uncertain = false
  await api.retry()
  assert.equal(calls[1], saved.operation_id)
  assert.equal(api.pending(), null)
})
