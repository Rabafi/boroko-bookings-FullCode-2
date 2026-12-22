import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness } from './harness.mjs'

test('suggestions use complete scoped committed baskets, exclude returns and expire on catalogue changes', async (t) => {
  const h = await createHarness(t, { managerCapabilities: [] })
  const shift = await h.openShift()
  const product = async (sku) => {
    const result = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category: 'Fixture', price: '10.00', tax_rate: '0', track_stock: false
    }))
    assert.equal(result.ok, true, JSON.stringify(result.error))
    return result.result.product_id
  }
  const a = await product('SUG-A')
  const b = await product('SUG-B')
  const c = await product('SUG-C')
  const insertBasket = async (number, ids) => {
    const operation = randomUUID()
    const sequence = (await h.migrator.query('SELECT commit_sequence FROM bar_local.allocate_sequence()')).rows[0].commit_sequence
    await h.migrator.query(`INSERT INTO bar_local.operations
      (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
       actor_staff_id, command, payload_hash, payload, status, commit_sequence)
      VALUES ($1,$2,1,$3,$4,$5,$6,'sale.commit',repeat('0',64),'{}','committed',$7)`,
    [operation, h.authorityId, h.businessId, h.outletId, h.deviceId, h.ownerStaffId, sequence])
    const sale = (await h.migrator.query(`INSERT INTO bar_local.sales
      (business_id, outlet_id, shift_id, device_id, actor_staff_id, receipt_number, receipt_series,
       business_date, status, subtotal, tax, tip, total, operation_id, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,'SUGGESTION-FIXTURE',(now() AT TIME ZONE 'Africa/Gaborone')::date-1,
       'completed',$7,0,0,$7,$8,now()-interval '1 day') RETURNING id`,
    [h.businessId, h.outletId, shift, h.deviceId, h.ownerStaffId, number, ids.length * 10, operation])).rows[0].id
    for (const [index, id] of ids.entries()) {
      await h.migrator.query(`INSERT INTO bar_local.sale_lines
        (sale_id, line_number, product_id, name_snapshot, sku_snapshot, quantity, unit_price,
         tax_rate, line_subtotal, line_tax, line_total, operation_id)
        VALUES ($1,$2,$3,'Fixture','Fixture',1,10,0,10,0,10,$4)`, [sale, index + 1, id, operation])
    }
    return sale
  }
  let first
  for (let n = 1; n <= 20; n++) {
    const sale = await insertBasket(n, [a, b])
    if (n === 1) first = sale
  }
  for (let n = 21; n <= 24; n++) await insertBasket(n, [a, c])
  const returned = await insertBasket(25, [a, c])
  await h.migrator.query('UPDATE bar_local.sale_lines SET returned_quantity = quantity WHERE sale_id = $1', [returned])
  const historical = await insertBasket(26, [a, c])
  await h.migrator.query('DELETE FROM bar_local.sale_suggestion_context WHERE sale_id = $1', [historical])
  const partial = await insertBasket(27, [a, c])
  await h.migrator.query('UPDATE bar_local.sale_lines SET returned_quantity = quantity WHERE sale_id = $1 AND product_id = $2', [partial, c])
  await h.migrator.query("UPDATE bar_local.sales SET status = 'returned' WHERE id = $1", [partial])
  assert.equal((await h.query('sales.suggestions')).data.available, false)
  assert.equal((await h.runtime.query('SELECT bar_local.service_refresh_sale_suggestions() AS rebuilt')).rows[0].rebuilt, true)
  assert.equal((await h.runtime.query('SELECT bar_local.service_refresh_sale_suggestions() AS rebuilt')).rows[0].rebuilt, false)
  const result = await h.query('sales.suggestions')
  assert.equal(result.complete, true)
  assert.equal(result.data.available, true)
  assert.equal(result.scope.business_id, h.businessId)
  assert.equal(result.scope.outlet_id, h.outletId)
  assert.deepEqual(result.data.candidates[a], [b])
  assert.deepEqual(result.data.candidates[b], [a])
  assert.equal(result.data.candidates[c], undefined)
  await assert.rejects(h.query('sales.suggestions', {}, { tokenHash: h.managerTokenHash }))
  // A committed compensation invalidates the projection in the same transaction.
  await h.migrator.query('BEGIN')
  let returnSequence
  const returnOperation = randomUUID()
  try {
    await h.migrator.query('UPDATE bar_local.sale_lines SET returned_quantity = quantity WHERE sale_id = $1 AND product_id = $2', [first, b])
    await h.migrator.query("UPDATE bar_local.sales SET status = 'returned' WHERE id = $1", [first])
    returnSequence = (await h.migrator.query('SELECT commit_sequence FROM bar_local.allocate_sequence()')).rows[0].commit_sequence
    await h.migrator.query(`INSERT INTO bar_local.operations
      (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
       actor_staff_id, command, payload_hash, payload, status, commit_sequence)
      VALUES ($1,$2,1,$3,$4,$5,$6,'sale.return',repeat('0',64),'{}','committed',$7)`,
    [returnOperation, h.authorityId, h.businessId, h.outletId, h.deviceId, h.ownerStaffId, returnSequence])
    await h.migrator.query('COMMIT')
  } catch (error) { await h.migrator.query('ROLLBACK'); throw error }
  assert.equal((await h.query('sales.suggestions')).data.available, false)
  await h.runtime.query('SELECT bar_local.service_refresh_sale_suggestions()')
  const compensated = await h.query('sales.suggestions')
  assert.equal(compensated.data.source_revision, returnSequence)
  assert.deepEqual(compensated.data.candidates[b], undefined)
  // Reobserving the same committed operation leaves the source revision unchanged.
  await h.migrator.query('UPDATE bar_local.operations SET status = status WHERE operation_id = $1', [returnOperation])
  assert.equal((await h.runtime.query('SELECT bar_local.service_refresh_sale_suggestions() AS rebuilt')).rows[0].rebuilt, false)
  await product('SUG-NEW-VERSION')
  const invalidated = await h.query('sales.suggestions')
  assert.equal(invalidated.data.available, false)
  assert.deepEqual(invalidated.data.candidates, {})
  assert.deepEqual(invalidated.data.period_favourites, [])
  // An absent or invalid timezone cannot establish a comparable period.
  for (const zone of ['', 'Invalid/Fixture_Zone']) {
    await h.migrator.query("UPDATE bar_local.settings SET value = to_jsonb($1::text) WHERE key = 'timezone'", [zone])
    assert.equal((await h.query('sales.suggestions')).data.available, false)
    assert.equal((await h.runtime.query('SELECT bar_local.service_refresh_sale_suggestions() AS rebuilt')).rows[0].rebuilt, false)
    const noContext = await insertBasket(zone ? 29 : 28, [a, b])
    assert.equal((await h.migrator.query('SELECT count(*)::integer AS n FROM bar_local.sale_suggestion_context WHERE sale_id = $1', [noContext])).rows[0].n, 0)
  }
})
