import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness } from './harness.mjs'

test('sales.list tuple cursor never skips repeated receipt numbers; controls certify the window (R15)', async (t) => {
  const h = await createHarness(t)
  const shiftId = await h.openShift('0.00')
  const todayRow = await h.migrator.query('SELECT bar_local.current_business_date() AS today')
  const todayRaw = todayRow.rows[0].today
  const today = todayRaw instanceof Date ? todayRaw.toISOString().slice(0, 10) : String(todayRaw).slice(0, 10)
  const day = (offset) => {
    const d = new Date(`${today}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + offset)
    return d.toISOString().slice(0, 10)
  }
  const d0 = day(-1)
  const d1 = today

  const insertSale = async ({ date, series, number, status, subtotal, tax, tip, total, discount = 0 }) => {
    const id = randomUUID()
    await h.migrator.query(
      `INSERT INTO bar_local.sales
         (id, business_id, outlet_id, shift_id, device_id, actor_staff_id, receipt_number, receipt_series, business_date, status, subtotal, discount, tax, tip, total, operation_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [id, h.businessId, h.outletId, shiftId, h.deviceId, h.ownerStaffId, number, series, date, status, subtotal, discount, tax, tip, total, randomUUID()]
    )
    return id
  }
  const tender = async (saleId, method, amount) => {
    await h.migrator.query(
      'INSERT INTO bar_local.sale_tenders (sale_id, method, amount, operation_id) VALUES ($1,$2,$3,$4)',
      [saleId, method, amount, randomUUID()]
    )
  }

  // Repeated receipt number 9201 across series on different dates: the old
  // numeric-only cursor would skip the d0 row after the d1 page.
  const a = await insertSale({ date: d0, series: 'A', number: 9201, status: 'completed', subtotal: '26.32', tax: '3.68', tip: '0', total: '30.00' })
  const b = await insertSale({ date: d1, series: 'B', number: 9201, status: 'completed', subtotal: '87.72', tax: '12.28', tip: '5.00', total: '105.00' })
  const c = await insertSale({ date: d1, series: 'B', number: 9202, status: 'completed', subtotal: '43.86', tax: '6.14', tip: '0', total: '50.00' })
  const voided = await insertSale({ date: d1, series: 'B', number: 9203, status: 'voided', subtotal: '10.00', tax: '0', tip: '0', total: '10.00' })
  const returned = await insertSale({ date: d1, series: 'B', number: 9204, status: 'completed', subtotal: '-17.54', tax: '-2.46', tip: '0', total: '-20.00' })
  // Empty series sorts as '' (after lettered series within the day, 0265);
  // receipt_series is NOT NULL in-schema, so '' is the missing-series
  // representative the COALESCE-normalized tuple must order consistently.
  const nullSeries = await insertSale({ date: d1, series: '', number: 9199, status: 'voided', subtotal: '0', tax: '0', tip: '0', total: '0' })
  await tender(a, 'cash', '30.00')
  await tender(b, 'cash', '55.00')
  await tender(b, 'card', '50.00')
  await tender(c, 'card', '50.00')
  await tender(returned, 'cash', '-20.00')

  // Page through with limit 2 using the tuple cursor.
  const seen = []
  let cursor = null
  for (let page = 0; page < 6; page += 1) {
    const result = await h.query('sales.list', { from: d0, to: d1, limit: 2, ...(cursor ? { cursor } : {}) })
    assert.equal(result.complete, true)
    seen.push(...result.data.map((row) => row.id))
    if (!result.pagination.has_more) break
    cursor = result.pagination.next_cursor
    assert.ok(cursor && cursor.includes('|'), 'tuple cursor expected')
  }
  assert.deepEqual(new Set(seen), new Set([a, b, c, voided, returned, nullSeries]), 'every receipt exactly once across pages')
  assert.deepEqual(seen, [returned, voided, c, b, nullSeries, a], 'exact (business_date, receipt_series, receipt_number, id) DESC tuple order')

  // Legacy numeric cursor still works (documented compat path).
  const legacy = await h.query('sales.list', { from: d0, to: d1, limit: 50, cursor: '9202' })
  assert.ok(legacy.data.every((row) => Number(row.receipt_number) < 9202))
  assert.equal(legacy.data.length, 3)

  // Certified controls over the same window.
  const controls = await h.query('reports.sales_controls', { from: d0, to: d1 })
  assert.equal(controls.complete, true)
  const data = controls.data
  assert.equal(data.dataset_complete, true)
  assert.equal(data.item_complete, false)
  assert.equal(data.tender_complete, true)
  assert.equal(Number(data.gross_sales), 185)
  assert.equal(Number(data.discounts), 0)
  assert.equal(Number(data.tax), 19.64)
  assert.equal(Number(data.tips), 5)
  assert.equal(Number(data.returns), 20)
  assert.equal(Number(data.net_recorded_sales), 165)
  assert.equal(Number(data.completed_sale_count), 3)
  assert.equal(Number(data.return_count), 1)
  assert.equal(Number(data.void_count), 2)
  assert.equal(Number(data.tender_totals.cash), 65)
  assert.equal(Number(data.tender_totals.card), 100)

  // Narrower window excludes the earlier day entirely.
  const todayOnly = await h.query('reports.sales_controls', { from: d1, to: d1 })
  assert.equal(Number(todayOnly.data.gross_sales), 155)
  assert.equal(Number(todayOnly.data.completed_sale_count), 2)
})
