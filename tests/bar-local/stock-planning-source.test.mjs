import test from 'node:test'
import assert from 'node:assert/strict'
import { createBarLocalRestaurantStockApi } from '../../src/renderer/src/components/restaurant/barLocalRestaurantStockApi.js'

const scope = { business_id: '11111111-1111-4111-8111-111111111111', outlet_id: '22222222-2222-4222-8222-222222222222', actor_staff_id: '33333333-3333-4333-8333-333333333333' }
const product = '55555555-5555-4555-8555-555555555555'
const order = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const lot = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

function fixture({ changed = '', wrongScope = '' } = {}) {
  const rows = [{ product_id: product, unit: 'bottle', on_hand: '10', net_demand_units: '0', inbound_confirmed_units: '2', positive_demand_days: 0 }]
  const bridge = {
    async query(name) {
      const data = {
        'stock.replenishment': { rows, trading_days: 0, horizon_days: 14, inbound_state: 'known', window_start: '2026-11-24', window_end: '2026-12-21', as_of_date: '2026-12-22' },
        'stock.list': [{ product_id: product, active: true, track_stock: true, version: 1, unit: 'bottle', quantity: '10' }],
        'stock.lot_balances': [{ lot_id: lot, product_id: product, sale_eligible: true, expires_on: '2026-12-21', remaining_quantity: '3' },
          { lot_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', product_id: product, sale_eligible: true, expires_on: null, remaining_quantity: '7' }],
        'purchase_orders.list': [{ purchase_order_id: order, status: 'partially_received', version: 2 }],
        'purchase_order.get': { purchase_order_id: order, status: 'partially_received', version: 2, expected_on: '2026-12-24', lines: [
          { purchase_order_line_id: 'line', product_id: product, base_unit: 'bottle', quantity_ordered: '4', quantity_received: '2', quantity_remaining: '2' }
        ] }
      }[name]
      assert.ok(data, name)
      return { data, complete: true, unavailable: [], pagination: { has_more: false },
        scope: { ...scope, ...(wrongScope === name ? { outlet_id: 'other' } : {}) }, snapshot_watermark: changed === name ? 10 : 9 }
    },
    async readHposMenu() {}, async command() {}, async getControlRecovery() { return null },
    async setControlRecovery() {}, async clearControlRecovery() {}, async getOpenIntents() { return [] }, async retryOperation() {}
  }
  return createBarLocalRestaurantStockApi(bridge, { businessId: scope.business_id, outletId: scope.outlet_id, staffId: scope.actor_staff_id }).inventory
}

test('scoped planning uses reconciled lots and remaining dated order quantities', async () => {
  const api = fixture()
  const snapshot = await api.getReplenishmentSnapshot(14)
  const balance = (await api.getPlanningBalances(snapshot)).get(product)
  assert.equal(balance.usable, 7000000n)
  assert.equal(balance.inbound, 2000000n)
})

test('planning refuses changed sources and cross-outlet order details', async () => {
  for (const options of [{ changed: 'stock.list' }, { changed: 'stock.lot_balances' },
    { changed: 'purchase_order.get' }, { wrongScope: 'purchase_order.get' }]) {
    const api = fixture(options)
    const snapshot = await api.getReplenishmentSnapshot(14)
    await assert.rejects(api.getPlanningBalances(snapshot), /changed|incomplete/i)
  }
})

function pagedFixture(change = () => {}) {
  const calls = []
  const id = n => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`
  const rows = Array.from({ length: 501 }, (_, i) => ({
    product_id: id(i + 1), unit: 'bottle', on_hand: '10', net_demand_units: '0',
    inbound_confirmed_units: '0', positive_demand_days: 0
  }))
  const bridge = {
    async readHposMenu() {}, async command() {},
    async getControlRecovery() { return null }, async setControlRecovery() {},
    async clearControlRecovery() {}, async getOpenIntents() { return [] }, async retryOperation() {},
    async query(name, filters) {
      assert.equal(name, 'stock.replenishment')
      calls.push(filters)
      const start = filters.cursor ? rows.findIndex(row => row.product_id === filters.cursor) + 1 : 0
      const page = rows.slice(start, start + filters.limit)
      const more = start + page.length < rows.length
      const result = {
        data: { rows: page, trading_days: 0, horizon_days: 14, inbound_state: 'known',
          window_start: '2026-11-24', window_end: '2026-12-21', as_of_date: '2026-12-22' },
        complete: true, unavailable: [], scope: { ...scope }, snapshot_watermark: 9,
        pagination: { has_more: more, next_cursor: more ? page.at(-1).product_id : null }
      }
      change(result, calls.length)
      return result
    }
  }
  return { calls, rows, api: createBarLocalRestaurantStockApi(bridge, {
    businessId: scope.business_id, outletId: scope.outlet_id, staffId: scope.actor_staff_id
  }).inventory }
}

test('replenishment reads every scoped page with the last product as cursor', async () => {
  const { api, calls, rows } = pagedFixture()
  const result = await api.getReplenishmentSnapshot(14)
  assert.deepEqual(result.rows, rows)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].cursor, undefined)
  assert.equal(calls[1].cursor, rows[499].product_id)
})

test('replenishment refuses mixed revisions, changed windows, duplicate rows and invalid cursors', async () => {
  for (const change of [
    (r, n) => { if (n === 2) r.snapshot_watermark++ },
    (r, n) => { if (n === 2) r.scope.actor_staff_id = 'another' },
    (r, n) => { if (n === 2) r.data.as_of_date = '2026-12-23' },
    (r, n) => { if (n === 2) r.data.rows = [{ ...r.data.rows[0], product_id: '55555555-5555-4555-8555-000000000001' }] },
    (r, n) => { if (n === 1) r.pagination.next_cursor = 'invalid' }
  ]) {
    await assert.rejects(pagedFixture(change).api.getReplenishmentSnapshot(14), /refresh|invalid/i)
  }
})
