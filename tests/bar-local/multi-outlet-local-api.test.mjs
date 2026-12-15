import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createBarLocalMultiOutletApi } from '../../src/renderer/src/components/restaurant/barLocalMultiOutletApi.js'

const scope = Object.freeze({ businessId: randomUUID(), outletId: randomUUID(), staffId: randomUUID() })
const destinationId = randomUUID()
const productId = randomUUID()
const operationId = randomUUID()

function result(data, { outletId = scope.outletId, watermark = 7, pagination = { has_more: false, next_cursor: null } } = {}) {
  return {
    complete: true,
    unavailable: [],
    snapshot_watermark: watermark,
    scope: { business_id: scope.businessId, outlet_id: outletId, actor_staff_id: scope.staffId },
    pagination,
    data
  }
}

function overview() {
  return result({
    sales_basis: 'net_receipts_including_tax_and_tips',
    period: { from: '2026-11-01', to: '2026-11-15' },
    outlet_count: 2,
    outlets: [
      { id: scope.outletId, name: 'Main Bar', code: 'MAIN', active: true, is_current: true, net_sales: '10.00', transaction_count: 1 },
      { id: destinationId, name: 'Garden Bar', code: 'GARDEN', active: true, is_current: false, net_sales: '0.00', transaction_count: 0 }
    ]
  })
}

function stock() {
  return result([{ product_id: productId, name: 'Water', track_stock: true, active: true, quantity: '5', unit: 'bottle' }], {
    watermark: 8, pagination: { has_more: false, next_cursor: null }
  })
}

test('outlet overview rejects incomplete, duplicated, or wrong-session data', async () => {
  const changedScope = overview()
  changedScope.scope = { business_id: randomUUID(), outlet_id: scope.outletId, actor_staff_id: scope.staffId }
  const wrongScope = createBarLocalMultiOutletApi({
    query: async () => changedScope,
    command: async () => ({ outcome: 'committed_local' }),
    getOpenIntents: async () => [],
    retryOperation: async () => ({ outcome: 'committed_local' })
  }, scope)
  await assert.rejects(() => wrongScope.loadOverview({ from: '2026-11-01', to: '2026-11-15' }), /different business, outlet, or staff scope/i)

  const duplicate = overview()
  duplicate.data.outlets.push({ ...duplicate.data.outlets[0] })
  duplicate.data.outlet_count = 3
  const duplicateApi = createBarLocalMultiOutletApi({
    query: async () => duplicate,
    command: async () => ({ outcome: 'committed_local' }),
    getOpenIntents: async () => [],
    retryOperation: async () => ({ outcome: 'committed_local' })
  }, scope)
  await assert.rejects(() => duplicateApi.loadOverview({ from: '2026-11-01', to: '2026-11-15' }), /invalid or duplicated outlet/i)
})

test('stock transfer sends one scoped atomic command using the original operation ID', async () => {
  let open = []
  let commandArgs = null
  let retryId = null
  let commandCount = 0
  const bridge = {
    query: async (name) => name === 'outlets.overview' ? overview() : name === 'stock.list' ? stock() : null,
    getOpenIntents: async () => open,
    command: async (request) => {
      commandCount += 1
      commandArgs = request
      open = [{ operation_id: request.operation_id, command: request.command }]
      throw new Error('reply lost')
    },
    retryOperation: async (id) => {
      retryId = id
      open = []
      return { outcome: 'committed_local', result: { transfer_id: randomUUID() } }
    }
  }
  const api = createBarLocalMultiOutletApi(bridge, scope)
  const outlets = (await api.loadOverview({ from: '2026-11-01', to: '2026-11-15' })).outlets
  await assert.rejects(() => api.transfer({ outlets, productId, destinationOutletId: destinationId,
    quantity: '2', reason: 'Shift stock', operationId }), (error) => error.operationId === operationId)
  assert.equal(commandCount, 1)
  assert.equal(commandArgs.operation_id, operationId)
  assert.deepEqual(commandArgs.payload, { product_id: productId, to_outlet_id: destinationId, quantity: '2', reason: 'Shift stock' })

  await api.retryTransfer(operationId)
  assert.equal(retryId, operationId)
  assert.equal(commandCount, 1)
})

test('stock transfer refuses wrong destinations, insufficient source stock, and pre-existing pending work', async () => {
  let commandCount = 0
  let open = []
  const bridge = {
    query: async (name) => name === 'outlets.overview' ? overview() : stock(),
    getOpenIntents: async () => open,
    command: async () => { commandCount += 1; return { outcome: 'committed_local' } },
    retryOperation: async () => ({ outcome: 'committed_local' })
  }
  const api = createBarLocalMultiOutletApi(bridge, scope)
  const outlets = (await api.loadOverview({ from: '2026-11-01', to: '2026-11-15' })).outlets
  await assert.rejects(() => api.transfer({ outlets, productId, destinationOutletId: scope.outletId, quantity: '1', reason: 'x', operationId }), /different active outlet/i)
  await assert.rejects(() => api.transfer({ outlets, productId, destinationOutletId: destinationId, quantity: '6', reason: 'x', operationId }), /does not have enough/i)
  open = [{ operation_id: randomUUID(), command: 'sale.commit' }]
  await assert.rejects(() => api.transfer({ outlets, productId, destinationOutletId: destinationId, quantity: '1', reason: 'x', operationId }), /Resolve the saved local operation/i)
  assert.equal(commandCount, 0)
})
