import test from 'node:test'
import assert from 'node:assert/strict'
import { createBarLocalRestaurantStockApi } from '../../src/renderer/src/components/restaurant/barLocalRestaurantStockApi.js'

const scope = { business_id: '11111111-1111-4111-8111-111111111111', outlet_id: '22222222-2222-4222-8222-222222222222', actor_staff_id: '33333333-3333-4333-8333-333333333333', device_id: '44444444-4444-4444-8444-444444444444' }
const productId = '55555555-5555-4555-8555-555555555555'
const operationId = '66666666-6666-4666-8666-666666666666'
const supplierId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const orderId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const orderLineId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const lotId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const expiredLotId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const approvalId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'

function makeBridge({ watermarkFor = () => 9, wrongOutlet = false, lowStock = false, lotWasteOutcomes = ['committed_local'] } = {}) {
  const calls = []
  const controlRecovery = new Map()
  const item = { id: productId, name: 'Bottled water', category: 'Beverages', unit: 'bottle', current_stock: '12.00', is_active: true, track_stock: true, reorder_level: '5.00', latest_unit_cost: '3.50', product_version: 2, stock_version: 4, updated_at: '4', outlet_id: scope.outlet_id }
  return {
    calls,
    async query(name, filters = {}) {
      calls.push([name, filters])
      let data = []
      if (name === 'stock.list') data = [{ product_id: productId, name: 'Bottled water', category: 'Beverages', unit: 'bottle', track_stock: true, active: true, quantity: lowStock ? '4.00' : '12.00', version: 4, product_version: 2, reorder_level: '5.00', unit_cost: '3.50' }]
      if (name === 'stock.unit_conversions') data = [{ id: productId, product_id: productId, product_name: 'Bottled water', base_unit: 'bottle', product_version: 2, conversion_version: 0, base_per_bottle: null, bottles_per_case: null, base_per_pour: null }]
      if (name === 'stock.lot_balances') data = [
        { lot_id: lotId, product_id: productId, name: 'Bottled water', lot_code: 'LOT-1', expires_on: '2026-11-12', received_quantity: '6.00', allocated_quantity: '2.00', remaining_quantity: '4.00', conversion_version: null, conversion_base_unit: null, base_per_bottle: null, bottles_per_case: null, base_per_pour: null, source_kind: 'purchase.receive', sale_eligible: true, version: 3, provenance: 'Supplier batch', expiry_status: 'expiring_soon' },
        { lot_id: expiredLotId, product_id: productId, name: 'Bottled water', lot_code: 'LOT-OLD', expires_on: '2026-11-04', received_quantity: '2.00', allocated_quantity: '0.00', remaining_quantity: '2.00', conversion_version: null, conversion_base_unit: null, base_per_bottle: null, bottles_per_case: null, base_per_pour: null, source_kind: 'purchase.receive', sale_eligible: true, version: 2, provenance: 'Old batch', expiry_status: 'expired' },
        { lot_id: '99999999-9999-4999-8999-999999999999', product_id: productId, lot_code: 'LOT-FUTURE', expires_on: '2027-02-12', received_quantity: '9.00', allocated_quantity: '0.00', remaining_quantity: '9.00', conversion_version: null, conversion_base_unit: null, base_per_bottle: null, bottles_per_case: null, base_per_pour: null, source_kind: 'purchase.receive', sale_eligible: true, version: 1, expiry_status: 'in_date' },
        { lot_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', product_id: productId, lot_code: null, expires_on: null, received_quantity: '3.00', allocated_quantity: '0.00', remaining_quantity: '3.00', conversion_version: null, conversion_base_unit: null, base_per_bottle: null, bottles_per_case: null, base_per_pour: null, source_kind: 'legacy_unallocated', sale_eligible: true, version: 1, expiry_status: 'no_expiry' }
      ]
      if (name === 'stock.history' && filters.counts_only) data = [{ id: `${operationId}:1`, operation_id: operationId, created_at: '2026-11-05T10:00:00.000Z', item_id: productId, item_name: 'Bottled water', actual_qty: '12.00' }]
      if (name === 'stock.history' && !filters.counts_only) data = [{ id: '77777777-7777-4777-8777-777777777777', item_id: productId, quantity: '2.00', movement_type: 'stock.receive', created_at: '2026-11-05T09:00:00.000Z', notes: 'Delivery' }]
      if (name === 'suppliers.list') data = [{ supplier_id: supplierId, name: 'Local Supplier', contact_name: 'A. Person', phone: '70000000', email: 'supplier@example.test', active: true, version: 3 }]
      if (name === 'purchase_orders.list') data = [{ purchase_order_id: orderId, po_number: 'PO-000001' }]
      if (name === 'purchase_order.get') data = { purchase_order_id: orderId, version: 2, supplier: { supplier_id: supplierId, name: 'Local Supplier', email: 'supplier@example.test' }, status: 'ordered', ordered_on: '2026-11-05', total: '42.00', lines: [{ purchase_order_line_id: orderLineId, product_id: productId, name_snapshot: 'Bottled water', quantity_ordered: '12.00', quantity_received: '0', quantity_remaining: '12.00', unit_cost: '3.50', line_total: '42.00' }] }
      return { data, complete: true, unavailable: [], pagination: { has_more: false, next_cursor: null }, snapshot_watermark: watermarkFor(name, filters), ...(name === 'stock.lot_balances' ? { business_date: '2026-11-05' } : {}), scope: { ...scope, ...(wrongOutlet ? { outlet_id: '99999999-9999-4999-8999-999999999999' } : {}) } }
    },
    async readHposMenu(kind) { assert.equal(kind, 'stock'); return { rows: [item], complete: true, snapshot: `9|${scope.business_id}|${scope.outlet_id}` } },
    async getOpenIntents() { return [] },
    async getControlRecovery(key) { return controlRecovery.get(key) ?? null },
    async setControlRecovery({ key, record }) { controlRecovery.set(key, record); return { saved: true } },
    async clearControlRecovery({ key, operation_id, expected_state }) {
      assert.ok(['committed_local', 'terminal_refusal'].includes(expected_state))
      const record = controlRecovery.get(key)
      if (record?.operation_id === operation_id) controlRecovery.delete(key)
      return { cleared: record?.operation_id === operation_id }
    },
    async command(request) {
      calls.push(['command', request])
      const outcome = request.command === 'stock.lot.waste' ? lotWasteOutcomes.shift() || 'committed_local' : 'committed_local'
      return { outcome, operation_id: request.operation_id, result: { product_id: productId } }
    },
    async requestApprovalForCommand(request) { calls.push(['approval', request]); return { approval_id: approvalId } },
    async retryOperation(operationId) { calls.push(['retry', operationId]); return { outcome: 'committed_local', operation_id: operationId } }
  }
}

const createApi = bridge => createBarLocalRestaurantStockApi(bridge, { businessId: scope.business_id, outletId: scope.outlet_id, staffId: scope.actor_staff_id })

test('original Stock Pro reads a consistent local stock, movement and count-history snapshot', async () => {
  const bridge = makeBridge()
  const api = createApi(bridge)
  const prime = await api.inventory.getItemsWithReadStatus()
  assert.equal(prime.complete, true)
  const snapshot = await api.inventory.getRestaurantStockSnapshot('2026-11-05')
  assert.equal(snapshot.complete, true)
  assert.equal(snapshot.items[0].name, 'Bottled water')
  assert.equal(snapshot.items[0].current_stock, '12.00')
  assert.equal(snapshot.lowStock.length, 0)
  assert.equal(snapshot.movements[0].item_name, 'Bottled water')
  assert.equal(snapshot.movements[0].quantity, '2.00')
  assert.deepEqual(snapshot.stocktakes.map(row => [row.id, row.status]), [[operationId, 'posted']])
  assert.equal(bridge.calls.filter(([name]) => name === 'stock.list').length, 1)
})

test('original Stock Pro refuses a wrong outlet and mixed snapshots', async () => {
  await assert.rejects(createApi(makeBridge({ wrongOutlet: true })).inventory.getRestaurantStockSnapshot('2026-11-05'), /scope/)
  const bridge = makeBridge({ watermarkFor: name => name === 'stock.list' ? 9 : 10 })
  const api = createApi(bridge)
  await api.inventory.getItemsWithReadStatus()
  await assert.rejects(api.inventory.getRestaurantStockSnapshot('2026-11-05'), /changed while reading/)
})

test('original Stock Pro item creation uses the local atomic catalogue command', async () => {
  const bridge = makeBridge()
  const api = createApi(bridge)
  const result = await api.inventory.createItem({ name: 'Glass water', category: 'Beverages', unit: 'bottle', current_stock: 6, reorder_level: 2, unit_cost: 3.5 })
  assert.equal(result.success, true)
  const command = bridge.calls.find(([name]) => name === 'command')?.[1]
  assert.equal(command.command, 'catalogue.stock_item.save')
  assert.equal(command.payload.opening_stock, '6')
  assert.equal(command.payload.unit_cost, '3.5')
})

test('original Lots & Expiry reads scoped local FEFO balances and preserves unknown provenance', async () => {
  const bridge = makeBridge()
  const api = createApi(bridge)
  const snapshot = await api.inventory.getLotExpirySnapshot(14)
  assert.equal(snapshot.complete, true)
  assert.equal(snapshot.rows.length, 2)
  assert.equal(snapshot.business_date, '2026-11-05')
  const lot = snapshot.rows.find(row => row.lot_id === lotId)
  assert.equal(lot.inventory_item_name, 'Bottled water')
  assert.equal(lot.received_quantity, '6.00')
  assert.equal(lot.allocated_quantity, '2.00')
  assert.equal(lot.remaining_quantity, '4.00')
  assert.equal(snapshot.rows.find(row => row.lot_id === expiredLotId).expiry_status, 'expired')
  assert.equal(snapshot.unallocated_stock_lot_count, 1)
  assert.equal(bridge.calls.some(([name]) => name === 'stock.lot_balances'), true)
  assert.equal(bridge.calls.some(([name]) => name === 'stock.lot_expiry'), false)
  await assert.rejects(api.inventory.getLotExpirySnapshot(21), /supported local expiry/)
})

test('local expired-lot write-off uses manager approval and exact lot/version details', async () => {
  const bridge = makeBridge()
  const api = createApi(bridge)
  const values = new Map()
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
  const result = await api.inventory.writeOffLot(storage, {
    lot_id: expiredLotId, product_id: productId, expected_version: 2, quantity: '1.25', reason: 'Expired during count',
    remaining_quantity: '2.00', expires_on: '2026-11-04', business_date: '2026-11-05'
  }, '2468')
  assert.equal(result.outcome, 'committed_local')
  const approval = bridge.calls.find(([name]) => name === 'approval')?.[1]
  const command = bridge.calls.find(([name, request]) => name === 'command' && request.command === 'stock.lot.waste')?.[1]
  assert.equal(approval.command, 'stock.lot.waste')
  assert.equal(approval.operation_id, command.operation_id)
  assert.equal(approval.payload.expected_version, 2)
  assert.equal(command.payload.approval_id, approvalId)
  assert.equal(command.payload.lot_id, expiredLotId)
  assert.equal(command.payload.quantity, '1.25')
  assert.equal(values.size, 0)
})

test('uncertain local lot write-off retains and retries the same approved operation', async () => {
  const bridge = makeBridge({ lotWasteOutcomes: ['unknown_outcome', 'committed_local'] })
  const api = createApi(bridge)
  const values = new Map()
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
  const input = {
    lot_id: expiredLotId, product_id: productId, expected_version: 2, quantity: '1.25', reason: 'Expired during count',
    remaining_quantity: '2.00', expires_on: '2026-11-04', business_date: '2026-11-05'
  }
  await assert.rejects(api.inventory.writeOffLot(storage, input, '2468'), /uncertain/)
  const pending = api.inventory.pendingLotWaste(storage)
  assert.equal(pending.command, 'stock.lot.waste')
  const operationId = pending.operation_id
  await api.inventory.retryLotWaste(storage)
  const commands = bridge.calls.filter(([name, request]) => name === 'command' && request.command === 'stock.lot.waste').map(([, request]) => request)
  assert.equal(commands.length, 2)
  assert.equal(commands[0].operation_id, operationId)
  assert.equal(commands[1].operation_id, operationId)
  assert.deepEqual(commands[1].payload, commands[0].payload)
  assert.equal(bridge.calls.filter(([name]) => name === 'approval').length, 1)
  assert.equal(api.inventory.pendingLotWaste(storage), null)
})

test('local lot write-off refuses over-balance, unexpired and unapproved requests', async () => {
  const bridge = makeBridge()
  const api = createApi(bridge)
  const values = new Map()
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
  const base = { lot_id: expiredLotId, product_id: productId, expected_version: 2, reason: 'Expired during count', remaining_quantity: '2.00', expires_on: '2026-11-04', business_date: '2026-11-05' }
  assert.throws(() => api.inventory.writeOffLot(storage, { ...base, quantity: '2.000001' }, '2468'), /valid quantity/)
  assert.throws(() => api.inventory.writeOffLot(storage, { ...base, quantity: '1', expires_on: '2026-11-05' }, '2468'), /valid quantity/)
  await assert.rejects(api.inventory.writeOffLot(storage, { ...base, quantity: '1' }, ''), /different manager/)
  assert.equal(bridge.calls.some(([name]) => name === 'command'), false)
})

test('original Purchasing Pro reads local suppliers and detailed orders at one watermark', async () => {
  const snapshot = await createApi(makeBridge()).inventory.getPurchasingSnapshot()
  assert.equal(snapshot.complete, true)
  assert.equal(snapshot.suppliers[0].name, 'Local Supplier')
  assert.equal(snapshot.suppliers[0].version, 3)
  assert.equal(snapshot.orders[0].status, 'approved')
  assert.equal(snapshot.orders[0].stock_location_name, 'This Bar outlet')
  assert.equal(snapshot.orders[0].items[0].quantity_remaining, '12.00')
  const bridge = makeBridge({ watermarkFor: name => name === 'purchase_order.get' ? 10 : 9 })
  await assert.rejects(createApi(bridge).inventory.getPurchasingSnapshot(), /changed or are incomplete/)
})

test('original Purchase Suggestions derives an outlet-scoped reorder quantity from local stock', async () => {
  const snapshot = await createApi(makeBridge({ lowStock: true })).inventory.getPurchaseSuggestionsSnapshot()
  assert.equal(snapshot.complete, true)
  assert.equal(snapshot.suggestions.length, 1)
  assert.equal(snapshot.suggestions[0].inventory_item_name, 'Bottled water')
  assert.equal(snapshot.suggestions[0].suggested_quantity, '1')
  assert.equal(snapshot.suggestions[0].supplier_id, null)
})
