import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Text } from './harness.mjs'

// R04 DB half: on one device session lineage, records are stamped with the
// SERVING principal (the session token actually presented), never the base
// owner session. Operator switch A -> B -> A keeps each sale/tab/cash-up
// attributed to its actor, foreign-shift work is refused, a prior operator
// resumes their own still-open shift, and a wrong authority epoch is
// refused. The Main-client generation guard is proven in
// tests/bar-local/serving-principal-r04.test.mjs; rendered mixed
// Modern/Legacy pairs remain an external gate.
test('serving principal stamps sale, tab and cash-up attribution across A-B-A switches (R04)', async (t) => {
  const h = await createHarness(t)
  const caps = ['pos.view', 'pos.manage', 'pos.cashup']
  const operatorA = await h.insertStaff('Serving A', 'cashier', caps)
  const operatorB = await h.insertStaff('Serving B', 'cashier', caps)
  const tokenA = sha256Text('serving-operator-a')
  const tokenB = sha256Text('serving-operator-b')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [operatorA, h.deviceId, h.outletId, tokenA])
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [operatorB, h.deviceId, h.outletId, tokenB])

  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'R04-ATTR-1', name: 'Attribution Beer', category: 'Beer', price: '10.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const productId = product.result.product_id

  const salePayload = (shiftId) => ({
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  })
  const saleRow = async (saleId) => (await h.migrator.query(
    'SELECT actor_staff_id, shift_id, device_id, tab_id FROM bar_local.sales WHERE id=$1', [saleId]
  )).rows[0]

  // A serves first on the shared device (base owner session untouched).
  const shiftAOpened = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '100.00' }), { tokenHash: tokenA })
  assert.equal(shiftAOpened.ok, true, JSON.stringify(shiftAOpened.error))
  const shiftA = shiftAOpened.result.shift_id
  const shiftARow = (await h.migrator.query('SELECT staff_id FROM bar_local.shifts WHERE id=$1', [shiftA])).rows[0]
  assert.equal(shiftARow.staff_id, operatorA)
  assert.notEqual(shiftARow.staff_id, h.ownerStaffId)

  const saleA1 = await h.call('cmd_sale_commit', h.envelope('sale.commit', salePayload(shiftA)), { tokenHash: tokenA })
  assert.equal(saleA1.ok, true, JSON.stringify(saleA1.error))
  const saleA1Row = await saleRow(saleA1.result.sale_id)
  assert.equal(saleA1Row.actor_staff_id, operatorA)
  assert.equal(saleA1Row.shift_id, shiftA)
  assert.equal(saleA1Row.device_id, h.deviceId)

  // Switch to B on the same device: own shift, own sale.
  const shiftBOpened = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '50.00' }), { tokenHash: tokenB })
  assert.equal(shiftBOpened.ok, true, JSON.stringify(shiftBOpened.error))
  const shiftB = shiftBOpened.result.shift_id
  assert.equal((await h.migrator.query('SELECT staff_id FROM bar_local.shifts WHERE id=$1', [shiftB])).rows[0].staff_id, operatorB)

  // B cannot sell on A's shift: refused, and no sale row is attributed.
  const foreignSale = h.envelope('sale.commit', salePayload(shiftA))
  foreignSale.payload.quote_hash = '0'.repeat(64)
  const foreignSaleResult = await h.call('cmd_sale_commit', foreignSale, { tokenHash: tokenB })
  assert.equal(foreignSaleResult.ok, false, JSON.stringify(foreignSaleResult))
  assert.equal(
    (await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales WHERE shift_id=$1', [shiftA])).rows[0].n,
    1,
    'foreign-shift sale created no attributed sale'
  )

  const saleB = await h.call('cmd_sale_commit', h.envelope('sale.commit', salePayload(shiftB)), { tokenHash: tokenB })
  assert.equal(saleB.ok, true, JSON.stringify(saleB.error))
  assert.equal((await saleRow(saleB.result.sale_id)).actor_staff_id, operatorB)

  // Tab ownership follows the serving principal too.
  const tab = await h.call('cmd_tab_open', h.envelope('tab.open', { table_label: 'R04 table' }), { tokenHash: tokenA })
  assert.equal(tab.ok, true, JSON.stringify(tab.error))
  const tabId = tab.result.tab_id
  assert.equal((await h.migrator.query('SELECT owner_staff_id FROM bar_local.tabs WHERE id=$1', [tabId])).rows[0].owner_staff_id, operatorA)
  const foreignAdd = await h.call('cmd_tab_add', h.envelope('tab.add', {
    tab_id: tabId, expected_version: 1, items: [{ product_id: productId, quantity: '1' }]
  }), { tokenHash: tokenB })
  assert.equal(foreignAdd.ok, false)
  assert.equal(foreignAdd.error.code, 'TAB_NOT_OWNED')

  const addA = await h.call('cmd_tab_add', h.envelope('tab.add', {
    tab_id: tabId, expected_version: 1, items: [{ product_id: productId, quantity: '1' }]
  }), { tokenHash: tokenA })
  assert.equal(addA.ok, true, JSON.stringify(addA.error))
  const settleA = await h.call('cmd_tab_settle', h.envelope('tab.settle', {
    tab_id: tabId, expected_version: 2, discount_amount: '0', tip_amount: '0',
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  }), { tokenHash: tokenA })
  assert.equal(settleA.ok, true, JSON.stringify(settleA.error))
  const settleSaleId = (await h.migrator.query('SELECT settled_sale_id, owner_staff_id FROM bar_local.tabs WHERE id=$1', [tabId])).rows[0]
  assert.equal(settleSaleId.owner_staff_id, operatorA)
  const settleSaleRow = await saleRow(settleSaleId.settled_sale_id)
  assert.equal(settleSaleRow.actor_staff_id, operatorA)
  assert.equal(settleSaleRow.tab_id, tabId)

  // Prior-operator recovery: after B served, A resumes the still-open shift.
  const saleA2 = await h.call('cmd_sale_commit', h.envelope('sale.commit', salePayload(shiftA)), { tokenHash: tokenA })
  assert.equal(saleA2.ok, true, JSON.stringify(saleA2.error))
  assert.equal((await saleRow(saleA2.result.sale_id)).actor_staff_id, operatorA)
  assert.equal((await h.migrator.query('SELECT status FROM bar_local.shifts WHERE id=$1', [shiftA])).rows[0].status, 'open')

  // Each serving principal only ever sees its own sales.
  const mineA = await h.query('sales.mine', {}, { tokenHash: tokenA })
  assert.ok(mineA.data.length >= 2)
  assert.ok(mineA.data.every((row) => row.actor_staff_id === operatorA))
  const mineB = await h.query('sales.mine', {}, { tokenHash: tokenB })
  assert.equal(mineB.data.length, 1)
  assert.equal(mineB.data[0].actor_staff_id, operatorB)

  // Epoch scoping: the same serving token under a wrong authority epoch
  // is refused rather than attributed.
  await assert.rejects(h.query('sales.mine', {}, { tokenHash: tokenA, authorityEpoch: 2 }), /epoch/i)

  // Cash-up attribution stays with the serving principal per shift.
  const versionOf = async (shiftId) => (await h.migrator.query('SELECT version FROM bar_local.shifts WHERE id=$1', [shiftId])).rows[0].version
  const cashupA = await h.call('cmd_cashup_handover', h.envelope('cashup.handover', {
    shift_id: shiftA, expected_shift_version: await versionOf(shiftA), counted_cash: '130.00', notes: 'A count'
  }), { tokenHash: tokenA })
  assert.equal(cashupA.ok, true, JSON.stringify(cashupA.error))
  const cashupB = await h.call('cmd_cashup_handover', h.envelope('cashup.handover', {
    shift_id: shiftB, expected_shift_version: await versionOf(shiftB), counted_cash: '60.00', notes: 'B count'
  }), { tokenHash: tokenB })
  assert.equal(cashupB.ok, true, JSON.stringify(cashupB.error))
  const submittedBy = async (cashupId) => (await h.migrator.query('SELECT submitted_by FROM bar_local.cashups WHERE id=$1', [cashupId])).rows[0].submitted_by
  assert.equal(await submittedBy(cashupA.result.cashup_id), operatorA)
  assert.equal(await submittedBy(cashupB.result.cashup_id), operatorB)
})
