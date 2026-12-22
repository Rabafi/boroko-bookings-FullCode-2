import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalHposTillApi } from '../../src/renderer/src/components/hospitality-pos/bar-local/nativeTillApi.js'

const tabId = '11111111-1111-4111-8111-111111111111'
const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff' }
const unused = async () => { throw new Error('Unexpected operation') }
const bridgeMethods = { query: unused, command: unused, getOpenIntents: unused, retryOperation: unused }

test('a repeat refuses a tab changed since preview before dispatching a command', async () => {
  let commands = 0
  const bridge = {
    ...bridgeMethods,
    getCatalogueSnapshot: async () => ({ complete: true, scope }),
    query: async (name) => {
      assert.equal(name, 'tab.get')
      return { complete: true, scope, pagination: { has_more: false }, unavailable: [],
        snapshot_watermark: 2, data: { tab_id: tabId, version: 5, status: 'open', lines: [] } }
    },
    command: async () => { commands++; throw new Error('Unexpected command') }
  }
  const api = createLocalHposTillApi(bridge, { id: 'staff' })
  const preview = { tabId, expectedVersion: 4, items: [{ tabLineId: 'line', selectable: true, expectedUnitPriceCents: 100 }] }
  await assert.rejects(api.pos.repeatTabRound(preview, ['line']), /changed after the round was previewed/)
  assert.equal(commands, 0)
})

test('a blocked repeat line cannot be selected by the caller', async () => {
  const api = createLocalHposTillApi(bridgeMethods, {})
  await assert.rejects(api.pos.repeatTabRound({ tabId, expectedVersion: 4,
    items: [{ tabLineId: 'line', selectable: false, expectedUnitPriceCents: 100 }] }, ['line']), /Choose at least one/)
})

test('a lost repeat reply recovers the original operation after the tab version advanced', async () => {
  const operationId = '22222222-2222-4222-8222-222222222222'
  const productId = '33333333-3333-4333-8333-333333333333'
  const prefix = 'hpos:bar-local:tabs:business:outlet:staff'
  const values = new Map([
    [prefix + ':pending-hold', JSON.stringify({ schema: 1, stage: 'adding', fingerprint: 'original',
      openOperationId: operationId, openPayload: {}, tabId, expectedVersion: 4, addOperationId: operationId,
      addPayload: { tab_id: tabId, expected_version: 4, items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }], expected_unit_prices: ['1.00'] } })],
    [prefix + `:tab-add:${tabId}:4:${operationId}`, JSON.stringify({ command: 'tab.add', operation_id: operationId,
      payload: { tab_id: tabId, expected_version: 4, items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }], expected_unit_prices: ['1.00'] } })]
  ])
  const previous = globalThis.localStorage
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) }
  try {
    let retries = 0
    const api = createLocalHposTillApi({ ...bridgeMethods,
      getCatalogueSnapshot: async () => ({ complete: true, scope }),
      query: async () => ({ complete: true, scope, pagination: { has_more: false }, unavailable: [], snapshot_watermark: 3,
        data: { tab_id: tabId, version: 5, status: 'open', lines: [] } }),
      getOpenIntents: async () => [{ operation_id: operationId, command: 'tab.add' }],
      retryOperation: async (id) => { assert.equal(id, operationId); retries++; return { outcome: 'committed_local' } }
    }, { id: 'staff' })
    const result = await api.pos.repeatTabRound({ tabId, expectedVersion: 4,
      items: [{ tabLineId: 'line', productId, quantity: 1, modifiers: [], selectable: true, expectedUnitPriceCents: 100 }] }, ['line'])
    assert.equal(result.success, true)
    assert.equal(retries, 1)
    assert.equal(values.size, 0)
  } finally { globalThis.localStorage = previous }
})

test('saved tab additions can only be dismissed after an authoritative refusal', async () => {
  const operationId = '22222222-2222-4222-8222-222222222222'
  const key = 'hpos:bar-local:tabs:business:outlet:staff:pending-hold'
  const record = { schema: 1, stage: 'adding', fingerprint: 'original', openOperationId: operationId,
    openPayload: {}, tabId, expectedVersion: 4, addOperationId: operationId,
    addPayload: { tab_id: tabId, expected_version: 4, items: [{ product_id: 'product' }] } }
  const values = new Map([[key, JSON.stringify(record)]])
  const previous = globalThis.localStorage
  globalThis.localStorage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k) }
  try {
    const api = createLocalHposTillApi({ ...bridgeMethods, getCatalogueSnapshot: async () => ({ complete: true, scope }) }, { id: 'staff' })
    assert.equal((await api.pos.getPendingTabAdd()).stage, 'adding')
    await assert.rejects(api.pos.resolvePendingTabAdd(operationId, true), /Only a confirmed refused/)
    values.set(key, JSON.stringify({ ...record, stage: 'addition_refused' }))
    assert.equal((await api.pos.resolvePendingTabAdd(operationId, true)).success, true)
    assert.equal(values.has(key), false)
  } finally { globalThis.localStorage = previous }
})
