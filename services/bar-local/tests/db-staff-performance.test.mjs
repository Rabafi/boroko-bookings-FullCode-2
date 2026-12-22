import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

test('staff performance is scoped, capability gated and reconciles signed local sales with closed attendance', async (t) => {
  const h = await createHarness(t, {
    entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'],
    managerCapabilities: ['pos.view', 'pos.manage', 'pos.void', 'pos.cashup', 'pos.reports', 'inventory.view', 'inventory.manage', 'inventory.approve', 'customers.manage', 'vouchers.manage', 'settings.manage', 'staff.manage', 'accounting.read', 'accounting.manage', 'accounting.approve', 'export.manage']
  })
  await h.migrator.query(`INSERT INTO bar_local.accounting_accounts (code,name,type) VALUES
    ('1000','Cash','asset'),('2100','Tax payable','liability'),('2300','Tips payable','liability'),('4000','Sales revenue','revenue')`)
  const date = (await h.migrator.query("SELECT to_char(bar_local.current_business_date(),'YYYY-MM-DD') AS d")).rows[0].d
  const shift = await h.openShift('0.00')
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', { sku: 'PERF', name: 'Item', price: '10.00', tax_rate: '0', track_stock: false }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', { shift_id: shift, items: [{ product_id: product.result.product_id, quantity: '1' }], tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }] }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const detail = await h.query('sale.get', { sale_id: sale.result.sale_id })
  const payload = { sale_id: sale.result.sale_id, lines: [{ sale_line_id: detail.data.lines[0].sale_line_id ?? detail.data.lines[0].id, quantity: '0.25' }], reason: 'Quarter refund', disposition: 'restock' }
  const hash = sha256Json(payload)
  const returned = await h.call('cmd_sale_return', h.envelope('sale.return', { ...payload, approval_id: await h.approve('pos.void', hash) }), { approvalHash: hash })
  assert.equal(returned.ok, true, JSON.stringify(returned.error))
  const ownerClockEnvelope = h.envelope('workforce.clock.in', {})
  const ownerClockHash = sha256Json(ownerClockEnvelope.payload)
  ownerClockEnvelope.payload.approval_id = await h.approve('staff.manage', ownerClockHash, { approverStaffId: h.ownerStaffId })
  const clock = await h.call('cmd_workforce_clock_in', ownerClockEnvelope, { approvalHash: ownerClockHash })
  assert.equal(clock.ok, true, JSON.stringify(clock.error))
  const open = await h.query('workforce.performance', { from: date, to: date })
  const row = open.data.find((entry) => entry.staff_id === h.ownerStaffId)
  assert.equal(row.net_processed, '7.50')
  assert.equal(row.order_count, 1)
  assert.equal(row.shift_count, 1)
  assert.equal(row.open_count, 1)
  assert.equal(Number(row.closed_seconds), 0)
  assert.equal(open.scope.outlet_id, h.outletId)
  const summary = await h.query('reports.sales_summary', { from: date, to: date })
  assert.equal(Number(row.net_processed), Number(summary.data.totals.net_sales))
  // Clock-out requires the Till shift closed first (open Till shift guard);
  // cash-up submission then records the counted cash against the closed shift.
  const shiftClosed = await h.call('cmd_shift_close', h.envelope('shift.close', { shift_id: shift, counted_cash: '7.50' }))
  assert.equal(shiftClosed.ok, true, JSON.stringify(shiftClosed.error))
  const cashup = await h.call('cmd_cashup_submit', h.envelope('cashup.submit', { shift_id: shift, counted_cash: '7.50' }))
  assert.equal(cashup.ok, true, JSON.stringify(cashup.error))
  const clockOutEnvelope = h.envelope('workforce.clock.out', { attendance_id: clock.result.attendance_id })
  const clockOutHash = sha256Json(clockOutEnvelope.payload)
  clockOutEnvelope.payload.approval_id = await h.approve('staff.manage', clockOutHash, { approverStaffId: h.ownerStaffId })
  const closed = await h.call('cmd_workforce_clock_out', clockOutEnvelope, { approvalHash: clockOutHash })
  assert.equal(closed.ok, true, JSON.stringify(closed.error))
  assert.equal((await h.query('workforce.performance', { from: date, to: date })).data[0].open_count, 0)
  const managerClockEnvelope = h.envelope('workforce.clock.in', { staff_id: h.managerStaffId })
  const managerClockHash = sha256Json(managerClockEnvelope.payload)
  managerClockEnvelope.payload.approval_id = await h.approve('staff.manage', managerClockHash, { approverStaffId: h.managerStaffId })
  const managerClock = await h.call('cmd_workforce_clock_in', managerClockEnvelope, { approvalHash: managerClockHash })
  assert.equal(managerClock.ok, true, JSON.stringify(managerClock.error))
  // Restore the manager's baseline capability set (staff.manage was added
  // only so the manager could PIN-approve their own clock-in above); the
  // denial assertions below expect the baseline manager to be refused.
  await h.migrator.query(
    `UPDATE bar_local.staff SET capabilities = array_remove(capabilities, 'staff.manage') WHERE id = $1`,
    [h.managerStaffId]
  )
  const first = await h.query('workforce.performance', { from: date, to: date, limit: 1 })
  assert.equal(first.pagination.has_more, true)
  const second = await h.query('workforce.performance', { from: date, to: date, limit: 1, cursor: first.pagination.next_cursor })
  assert.equal(second.pagination.has_more, false)
  assert.equal(new Set([...first.data, ...second.data].map((item) => item.staff_id)).size, 2)
  await assert.rejects(h.query('workforce.performance', { from: date, to: date, outlet_id: randomUUID() }), /outlet|scope/i)
  await assert.rejects(h.query('workforce.performance', { from: date, to: date }, { tokenHash: h.managerTokenHash }), /capability|authori/i)
  const workerId = await h.insertStaff('Limited', 'cashier', ['pos.view'])
  const workerToken = sha256Text('limited-performance-token')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [workerId, h.deviceId, h.outletId, workerToken])
  await assert.rejects(h.query('workforce.performance', { from: date, to: date }, { tokenHash: workerToken }), /capability|authori/i)
  await assert.rejects(h.query('workforce.performance', { from: '2020-01-01', to: date }), /366 days/i)
  await h.runtime.query('SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)', [h.ownerTokenHash, h.deviceId, h.businessId, 2, [], 'test-key', new Date().toISOString(), null, sha256Text('fixture-entitlement-staff-performance-v2')])
  await assert.rejects(h.query('workforce.performance', { from: date, to: date }), /feature|entitlement|enabled/i)
})
