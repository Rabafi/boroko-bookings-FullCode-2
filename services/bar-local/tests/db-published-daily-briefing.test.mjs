import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json } from './harness.mjs'

test('owner consent publishes one scoped immutable summary through the committed outbox', async t => {
  const h = await createHarness(t, { managerCapabilities: ['pos.reports'] })
  const day = (await h.migrator.query('SELECT (bar_local.current_business_date()-1)::text AS day')).rows[0].day
  const payload = { business_date: day, comparison_dates: [], consent: true, calculation_version: 1 }
  const publish = (env, options) => h.call('cmd_briefing_publish', env, options)
  assert.equal((await h.query('briefing.snapshot', { business_date: day })).data, null)
  const disabled = await publish(h.envelope('briefing.publish', payload))
  assert.equal(disabled.ok, false)
  await h.migrator.query("UPDATE bar_local.settings SET version=2 WHERE key IN ('currency','timezone')")
  await h.migrator.query('UPDATE bar_local.cloud_sync_config SET enabled=true,business_id=$1 WHERE singleton', [h.businessId])
  await assert.rejects(publish(h.envelope('briefing.publish', payload), { tokenHash: h.managerTokenHash }))
  const env = h.envelope('briefing.publish', payload)
  const committed = await publish(env)
  assert.equal(committed.ok, true, JSON.stringify(committed.error))
  assert.equal((await publish(env)).replayed, true)
  const snapshot = (await h.query('briefing.snapshot', { business_date: day })).data
  assert.equal(snapshot.business_date, day)
  assert.equal(snapshot.business_id, h.businessId)
  assert.equal(snapshot.outlet_id, h.outletId)
  assert.equal(snapshot.authority_id, h.authorityId)
  assert.equal(snapshot.revision, 1)
  assert.equal(snapshot.count, 0)
  assert.equal(snapshot.average_cents, null)
  assert.equal(snapshot.comparison, null)
  const outbox = await h.migrator.query("SELECT payload->'snapshot' AS snapshot FROM bar_local.outbox WHERE operation_id=$1 AND event_type='briefing.published'", [env.operation_id])
  assert.equal(outbox.rowCount, 1)
  assert.deepEqual(outbox.rows[0].snapshot, snapshot)
  const rejected = await publish(h.envelope('briefing.publish', { ...payload, business_date: '2000-01-01' }))
  assert.equal(rejected.ok, false)
  const noConsent = await publish(h.envelope('briefing.publish', { ...payload, consent: false }))
  assert.equal(noConsent.ok, false)
  assert.equal((await h.query('briefing.snapshot', { business_date: day }, { tokenHash: h.managerTokenHash })).data.revision, 1)
})

test('published briefing derives nonzero sales, returns and four closed comparable weekdays', async t => {
  const h = await createHarness(t)
  await h.migrator.query("UPDATE bar_local.settings SET version=2 WHERE key IN ('currency','timezone')")
  await h.migrator.query('UPDATE bar_local.cloud_sync_config SET enabled=true,business_id=$1 WHERE singleton', [h.businessId])
  const days = (await h.migrator.query(`SELECT (bar_local.current_business_date()-1-7*i)::text AS day
    FROM generate_series(0,4) AS i ORDER BY i`)).rows.map(row => row.day)
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'BRIEFING-FIXTURE', name: 'Synthetic briefing item', price: '10.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const shifts = []
  for (let i = 0; i < days.length; i++) {
    const shift = await h.openShift('0.00')
    shifts.push(shift)
    const quantity = i === 0 ? 5 : i
    const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
      shift_id: shift, items: [{ product_id: product.result.product_id, quantity: String(quantity) }],
      tenders: [{ method: 'cash', amount: `${quantity * 10}.00`, tendered: `${quantity * 10}.00` }]
    }))
    assert.equal(sale.ok, true, JSON.stringify(sale.error))
    if (i === 0) {
      const detail = (await h.query('sale.get', { sale_id: sale.result.sale_id })).data
      const payload = { sale_id: sale.result.sale_id,
        lines: [{ sale_line_id: detail.lines[0].sale_line_id, quantity: '1' }],
        reason: 'Synthetic partial return', disposition: 'restock' }
      const hash = sha256Json(payload)
      const approval = await h.approve('pos.void', hash)
      const returned = await h.call('cmd_sale_return', h.envelope('sale.return', { ...payload, approval_id: approval }), { approvalHash: hash })
      assert.equal(returned.ok, true, JSON.stringify(returned.error))
      assert.equal(Number(returned.result.total), -10)
      const voidedSale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
        shift_id: shift, items: [{ product_id: product.result.product_id, quantity: '2' }],
        tenders: [{ method: 'cash', amount: '20.00', tendered: '20.00' }]
      }))
      assert.equal(voidedSale.ok, true, JSON.stringify(voidedSale.error))
      const voidPayload = { sale_id: voidedSale.result.sale_id, reason: 'Synthetic full void' }
      const voidHash = sha256Json(voidPayload)
      const voidApproval = await h.approve('pos.void', voidHash)
      const voided = await h.call('cmd_sale_void', h.envelope('sale.void', {
        ...voidPayload, approval_id: voidApproval
      }), { approvalHash: voidHash })
      assert.equal(voided.ok, true, JSON.stringify(voided.error))
    }
    const counted = i === 0 ? 40 : quantity * 10
    const closed = await h.call('cmd_shift_close', h.envelope('shift.close', { shift_id: shift, counted_cash: `${counted}.00` }))
    assert.equal(closed.ok, true, JSON.stringify(closed.error))
    // Backdate only this isolated fixture's date fields after exercising the
    // authoritative sale, return and close commands. Each day has the same
    // closed local-time coverage window.
    await h.migrator.query('UPDATE bar_local.sales SET business_date=$1::date WHERE shift_id=$2', [days[i], shift])
    await h.migrator.query(`UPDATE bar_local.shifts SET business_date=$1::date,
      opened_at=($1::date::timestamp+interval '10 hours') AT TIME ZONE 'Africa/Gaborone',
      closed_at=($1::date::timestamp+interval '18 hours') AT TIME ZONE 'Africa/Gaborone' WHERE id=$2`, [days[i], shift])
  }
  const payload = { business_date: days[0], comparison_dates: days.slice(1), consent: true, calculation_version: 1 }
  const report = (await h.query('reports.sales_controls', { from: days[0], to: days[0] })).data
  assert.equal(report.completed_sale_count, 1)
  assert.equal(report.return_count, 1)
  assert.equal(report.void_count, 1)
  assert.equal(report.failed_manual_review_count, 0)
  assert.equal(report.tender_complete, true)
  assert.equal(Number(report.tender_totals.cash), 40)
  const env = h.envelope('briefing.publish', payload)
  const published = await h.call('cmd_briefing_publish', env)
  assert.equal(published.ok, true, JSON.stringify(published.error))
  const snapshot = (await h.query('briefing.snapshot', { business_date: days[0] })).data
  assert.equal(snapshot.count, 1)
  assert.equal(snapshot.average_cents, 5000)
  assert.deepEqual(snapshot.amounts, { gross_sales: 5000, returns: 1000, net_recorded_sales: 4000, tax: 0, tips: 0 })
  assert.deepEqual(snapshot.comparison, {
    days: days.slice(1).map((date, i) => ({ date, netCents: (i + 1) * 1000 })),
    medianCents: 2500, deltaCents: 1500, percentBps: 6000
  })
  assert.equal(snapshot.coverage.closed_shift_windows, true)
  assert.equal(snapshot.coverage.comparable_weekdays, 4)
  const outbox = await h.migrator.query("SELECT payload->'snapshot' AS snapshot FROM bar_local.outbox WHERE operation_id=$1 AND event_type='briefing.published'", [env.operation_id])
  assert.deepEqual(outbox.rows[0].snapshot, snapshot)
  // A changed comparison window must fail closed and leave the first revision intact.
  await h.migrator.query("UPDATE bar_local.shifts SET closed_at=closed_at+interval '1 minute' WHERE id=$1", [shifts[1]])
  const changed = await h.call('cmd_briefing_publish', h.envelope('briefing.publish', payload))
  assert.equal(changed.ok, false)
  assert.equal(changed.error.code, 'BRIEFING_COVERAGE_MISSING')
  assert.equal((await h.call('cmd_briefing_publish', env)).replayed, true)
  assert.deepEqual((await h.query('briefing.snapshot', { business_date: days[0] })).data, snapshot)
})
