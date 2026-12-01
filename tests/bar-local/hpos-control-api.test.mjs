import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalHposControlApi } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposControlApi.js'

const incidentA = { category: 'safety', severity: 'high', description: 'Broken glass\nGlass by the bar', immediate_action: '' }
const incidentB = { category: 'security', severity: 'critical', description: 'Unattended fire\nDoor left open', immediate_action: '' }
const opId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function fixture() {
  const records = new Map()
  const seen = { queries: [], commands: [], retries: [] }
  const state = { open: [], nextCommand: null, nextRetry: null }
  const bridge = {
    query: async (name, filters) => { seen.queries.push([name, filters]); return { data: [{ id: 'row-1' }], complete: true, scope: { business_id: 'business-1', outlet_id: 'outlet-1', actor_staff_id: 'staff-1', device_id: 'device-1' }, snapshot_watermark: 8, pagination: { has_more: false, next_cursor: null } } },
    getControlRecovery: async (key) => records.get(key) ?? null,
    setControlRecovery: async ({ key, record }) => { records.set(key, structuredClone(record)); return { saved: true } },
    clearControlRecovery: async ({ key, operation_id = null }) => {
      const current = records.get(key)
      if (operation_id && current?.operation_id !== operation_id) throw new Error('operation marker changed')
      records.delete(key); return { cleared: true }
    },
    getOpenIntents: async () => structuredClone(state.open),
    command: async (request) => {
      seen.commands.push(structuredClone(request))
      const result = state.nextCommand || { ok: false, outcome: 'unknown', operation_id: request.operation_id }
      state.nextCommand = null
      if (result.outcome === 'unknown') state.open.push({ operation_id: request.operation_id, command: request.command, state: 'unknown' })
      return structuredClone(result)
    },
    retryOperation: async (id) => {
      seen.retries.push(id)
      const result = state.nextRetry || { ok: true, outcome: 'committed_local', result: { id: 'saved-1' } }
      state.nextRetry = null
      state.open = state.open.filter((intent) => intent.operation_id !== id)
      return structuredClone(result)
    },
  }
  const api = createLocalHposControlApi({ bridge, businessId: 'business-1', outletId: 'outlet-1', randomUUID: () => opId })
  return { records, seen, state, bridge, api }
}

test('original Bar Control local lists require a complete scoped service snapshot', async () => {
  const f = fixture()
  assert.deepEqual(await f.api.listChecklists({ status: 'open' }), [{ id: 'row-1' }])
  assert.equal(f.seen.queries[0][0], 'control.checklists.list')
  assert.equal(f.seen.queries[0][1].status, 'open')
  f.bridge.query = async () => ({ data: [], complete: false })
  await assert.rejects(f.api.listIncidents(), /incomplete or cannot be verified/)
})

test('ambiguous Bar Control command retries the exact journal operation', async () => {
  const f = fixture()
  await assert.rejects(f.api.startChecklist('bar.opening'), /Retry the saved Control operation/)
  assert.equal(await f.api.hasPending('control:checklist:start:bar.opening'), true)
  assert.deepEqual(f.seen.commands, [{ command: 'control.checklist.start', operation_id: opId, payload: { template_key: 'bar.opening' } }])
  const result = await f.api.startChecklist('bar.opening')
  assert.deepEqual(result, { id: 'saved-1' })
  assert.deepEqual(f.seen.retries, [opId])
  assert.equal(f.seen.commands.length, 1)
  assert.equal(await f.api.hasPending('control:checklist:start:bar.opening'), false)
})

test('pre-journal refusal preserves the exact operation and dispatches it after earlier work resolves', async () => {
  const f = fixture()
  f.state.open = [{ operation_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', command: 'control.incident.resolve', state: 'unknown' }]
  await assert.rejects(f.api.startChecklist('bar.opening'), /Resolve the earlier local/)
  const saved = f.records.get('control:checklist:start:bar.opening')
  assert.deepEqual(saved, { kind: 'operation', operation_id: opId, command: 'control.checklist.start', payload: { template_key: 'bar.opening' } })
  assert.equal(f.seen.commands.length, 0)
  assert.equal(f.seen.retries.length, 0)

  f.state.open = []
  f.state.nextCommand = { ok: true, outcome: 'committed_local', result: { checklist_id: 'opening-1' } }
  assert.deepEqual(await f.api.startChecklist('bar.opening'), { checklist_id: 'opening-1' })
  assert.deepEqual(f.seen.commands, [{ command: 'control.checklist.start', operation_id: opId, payload: { template_key: 'bar.opening' } }])
  assert.equal(f.seen.retries.length, 0)
  assert.equal(f.records.has('control:checklist:start:bar.opening'), false)
})

test('changed incident B cannot replace or receive success for uncertain incident A', async () => {
  const f = fixture()
  const draftA = { title: 'Broken glass', incident_type: 'safety', description: 'Glass by the bar', severity: 'high' }
  const draftB = { title: 'Unattended fire', incident_type: 'security', description: 'Door left open', severity: 'critical' }
  await f.api.saveIncidentDraft(draftA)
  await assert.rejects(f.api.logIncident(incidentA), /Retry the saved Control operation/)
  assert.equal(f.records.has('control:incident:draft'), false, 'matching draft is subsumed by protected operation A before dispatch')
  assert.deepEqual(f.records.get('control:incident:log'), { kind: 'operation', operation_id: opId, command: 'control.incident.log', payload: incidentA })

  await f.api.saveIncidentDraft(draftB)
  await assert.rejects(f.api.logIncident(incidentB), /different Control action is already saved/)
  assert.equal(f.seen.commands.length, 1)
  assert.equal(f.seen.retries.length, 0)
  assert.deepEqual(await f.api.getPendingIncident(), { kind: 'operation', operation_id: opId, command: 'control.incident.log', payload: incidentA })

  assert.deepEqual(await f.api.retryIncident(), { id: 'saved-1' })
  assert.deepEqual(f.seen.retries, [opId])
  assert.deepEqual(await f.api.getIncidentDraft(), draftB, 'separate incident B remains protected after A is confirmed')
  assert.equal(f.records.has('control:incident:log'), false)
})

test('storage failure prevents dispatch and leaves the operator with no false success', async () => {
  const f = fixture()
  f.bridge.setControlRecovery = async () => { throw new Error('OS protected storage unavailable') }
  await assert.rejects(f.api.startChecklist('bar.opening'), /OS protected storage unavailable/)
  assert.equal(f.seen.commands.length, 0)
  assert.equal(f.seen.retries.length, 0)
})

test('Control mutations send versioned local contracts and clear confirmed operation IDs', async () => {
  const f = fixture()
  f.state.nextCommand = { ok: true, outcome: 'committed_local', result: { id: 'saved-1' } }
  await f.api.setChecklistItem({ checklist_id: 'check-1', item_id: 'item-1', expected_version: 4 })
  f.state.nextCommand = { ok: true, outcome: 'committed_local', result: { id: 'incident-1' } }
  await f.api.logIncident({ category: 'safety', severity: 'high', description: 'Glass broken', immediate_action: '' })
  f.state.nextCommand = { ok: true, outcome: 'committed_local', result: { id: 'resolved-1' } }
  await f.api.resolveIncident({ incident_id: 'incident-1', expected_version: 2, resolution: 'Area cleared' })
  assert.deepEqual(f.seen.commands.map(({ command, payload }) => [command, payload]), [
    ['control.checklist.item.set', { checklist_id: 'check-1', item_id: 'item-1', completed: true, expected_version: 4, note: null }],
    ['control.incident.log', { category: 'safety', severity: 'high', description: 'Glass broken', immediate_action: '' }],
    ['control.incident.resolve', { incident_id: 'incident-1', expected_version: 2, resolution: 'Area cleared' }]
  ])
  assert.equal(f.records.size, 0)
})
