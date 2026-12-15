import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness } from './harness.mjs'

async function callOk(h, command, payload) {
  const result = await h.call(`cmd_${command.replaceAll('.', '_')}`, h.envelope(command, payload))
  assert.equal(result.ok, true, `${command}: ${JSON.stringify(result.error)}`)
  return result.result
}

test('outlet overview is scoped and returns net receipt totals from the local authority', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_growth_multi_outlet'] })
  const shiftId = await h.openShift()
  const product = await callOk(h, 'catalogue.upsert', {
    sku: 'OUTLET-OVERVIEW-1', name: 'Overview item', category: 'Food',
    price: '10.00', tax_rate: '0', track_stock: false
  })
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: product.product_id, quantity: '1' }],
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const secondOutletId = randomUUID()
  await h.migrator.query(
    `INSERT INTO bar_local.outlets (id,business_id,name,code) VALUES ($1,$2,'Garden Bar','GARDEN')`,
    [secondOutletId, h.businessId]
  )
  const date = await h.migrator.query('SELECT bar_local.current_business_date()::text AS date')
  const response = await h.query('outlets.overview', { from: date.rows[0].date, to: date.rows[0].date })
  assert.equal(response.complete, true)
  assert.deepEqual(response.scope, {
    business_id: h.businessId, outlet_id: h.outletId, actor_staff_id: h.ownerStaffId,
    role: 'owner', device_id: h.deviceId
  })
  assert.equal(response.data.outlet_count, 2)
  assert.equal(response.data.sales_basis, 'net_receipts_including_tax_and_tips')
  const main = response.data.outlets.find((row) => row.id === h.outletId)
  const garden = response.data.outlets.find((row) => row.id === secondOutletId)
  assert.equal(main.is_current, true)
  assert.equal(main.net_sales, '10.00')
  assert.equal(main.transaction_count, 1)
  assert.equal(garden.is_current, false)
  assert.equal(garden.net_sales, '0')
  assert.equal(garden.transaction_count, 0)
  await assert.rejects(() => h.query('outlets.overview', {
    from: date.rows[0].date, to: '2000-01-01'
  }), /end date cannot be before/i)
})

test('outlet overview is denied when the signed multi-outlet feature is absent', async (t) => {
  const h = await createHarness(t, { entitlementFeatures: [] })
  await assert.rejects(() => h.query('outlets.overview', {}), /bar_growth_multi_outlet/i)
})
