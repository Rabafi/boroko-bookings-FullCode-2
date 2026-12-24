// Opt-in only, through the guarded isolated PostgreSQL runner. Direct migrator
// calls stage synthetic plans to test the SQL boundary, not the attestation issuer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from '../../tests/harness.mjs'

test('forecast review drafts bind current facts, scope, version and original operation', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  const db = h.migrator
  const today = (await db.query("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS d")).rows[0].d
  const future = new Date(Date.parse(today) + 7 * 86400000).toISOString().slice(0, 10)
  const calendar = await h.call('cmd_trading_calendar_set', h.envelope('settings.trading_calendar.set', {
    expected_version: 0, effective_from: future, time_zone: 'UTC', boundary_minute: 0,
    weekly: Array.from({ length: 7 }, () => [{ start: 0, end: 1440 }]), exceptions: [], reason: 'Synthetic fixture'
  }))
  assert.equal(calendar.ok, true, JSON.stringify(calendar.error))
  await db.query('UPDATE bar_local.trading_calendar_versions SET effective_from=$1 WHERE business_id=$2 AND outlet_id=$3 AND version=1',
    [today, h.businessId, h.outletId])
  for (const file of ['../next35-stock-observations/candidate.sql', '../next35-observation-authority/candidate.sql', './candidate.sql']) {
    await db.query(await readFile(new URL(file, import.meta.url), 'utf8'))
  }
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'FORECAST-TEST', name: 'Synthetic forecast', category: 'Stock', price: '10.00', tax_rate: '0', track_stock: true
  }))
  const supplier = await h.call('cmd_supplier_upsert', h.envelope('supplier.upsert', { name: 'Synthetic supplier' }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  assert.equal(supplier.ok, true, JSON.stringify(supplier.error))
  const p = product.result.product_id, s = supplier.result.supplier_id
  await db.query(`INSERT INTO bar_local.supplier_items
    (business_id,outlet_id,product_id,supplier_id,last_unit_cost,version,created_by,updated_by,created_operation_id,updated_operation_id)
    VALUES($1,$2,$3,$4,4.5,1,$5,$5,$6,$6)`, [h.businessId, h.outletId, p, s, h.ownerStaffId, randomUUID()])
  await db.query('INSERT INTO bar_local.stock_balances(business_id,outlet_id,product_id,quantity) VALUES($1,$2,$3,8)',
    [h.businessId, h.outletId, p])
  await db.query(`INSERT INTO bar_local.stock_lots
    (business_id,outlet_id,product_id,received_quantity,remaining_quantity,source_kind,sale_eligible,provenance)
    VALUES($1,$2,$3,8,8,'legacy_unallocated',true,'Synthetic fixture')`,
    [h.businessId, h.outletId, p])
  const policy = { product_id: p, supplier_id: s, expected_version: 0, enabled: true,
    lookback_days: 2, min_samples_per_weekday: 1, min_positive_days: 0, review_days: 2,
    safety_stock_micros: '0', lead_time_days: 1, pack_micros: '12000000',
    minimum_order_micros: '0', reason: 'Synthetic reviewed terms' }
  const setPolicy = (spec, options) => h.callWith(db, 'cmd_stock_forecast_policy_set',
    h.envelope('stock.forecast_policy.set', spec), options)
  const set = await setPolicy(policy)
  assert.equal(set.ok, true, JSON.stringify(set.error))
  assert.equal(set.result.version, 1)
  const stalePolicy = await setPolicy(policy)
  assert.equal(stalePolicy.ok, false)
  assert.equal(stalePolicy.error.code, 'VERSION_CONFLICT')
  await assert.rejects(h.callWith(db, 'cmd_stock_forecast_policy_set',
    h.envelope('stock.forecast_draft.save', policy)))
  await assert.rejects(h.callWith(db, 'cmd_stock_forecast_draft_save',
    h.envelope('stock.forecast_policy.set', policy)))
  await assert.rejects(db.query('UPDATE bar_local.stock_forecast_policy_versions SET spec=spec'))
  const args = [h.ownerTokenHash, h.deviceId, h.authorityId, 1]
  const read = () => db.query('SELECT bar_local.query_stock_forecast_evidence($1,$2,$3,$4,$5::jsonb) AS r',
    [...args, JSON.stringify({ outlet_id: h.outletId, product_id: p, supplier_id: s })]).then(q => q.rows[0].r)
  const evidence = await read()
  assert.equal(evidence.status, 'unqualified-evidence')
  assert.equal(evidence.facts.usable, '8.000000')
  assert.equal(evidence.facts.policy_version, 1)
  assert.equal(evidence.facts.policy.pack_micros, '12000000')
  assert.equal(evidence.history.length, 2)
  assert.ok(evidence.history.every(x => x.raw.status === 'unknown' && x.attestation === null))
  await assert.rejects(h.runtime.query('SELECT bar_local.stock_forecast_facts($1,$2,$3,$4,$5)',
    [h.businessId, h.outletId, p, s, today]))
  await assert.rejects(db.query('SELECT bar_local.query_stock_forecast_evidence($1,$2,$3,$4,$5::jsonb)',
    [...args, JSON.stringify({ outlet_id: randomUUID(), product_id: p, supplier_id: s, lookback_days: 2 })]))
  await assert.rejects(db.query('SELECT bar_local.query_stock_forecast_evidence($1,$2,$3,$4,$5::jsonb)',
    [...args, JSON.stringify({ product_id: p, supplier_id: s, lookback_days: 91 })]))
  // The private staging call models a trusted service after verification.
  // This fixture deliberately does not certify the missing historical days.
  const plan = [{ product_id: p, ordered_micros: '24000000', facts: evidence.facts }]
  const stage = (version, mark = evidence.watermark) => db.query(
    'SELECT bar_local.stage_stock_forecast_review($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10::jsonb) AS id',
    [...args, h.outletId, s, today, version, mark, JSON.stringify(plan)]).then(q => q.rows[0].id)
  await assert.rejects(stage(0, evidence.watermark + 1))
  const review = await stage(0)
  const deviceBinding = (await db.query('SELECT device_id FROM bar_local.stock_forecast_reviews WHERE id=$1', [review])).rows[0]
  assert.equal(deviceBinding.device_id, h.deviceId)
  // A different paired device with the same owner identity cannot save this review.
  const otherDevice = randomUUID(), otherToken = createHash('sha256').update(randomUUID()).digest('hex')
  await db.query(`INSERT INTO bar_local.devices (id,business_id,outlet_id,name,platform,certificate_fingerprint,token_hash)
    VALUES($1,$2,$3,'Synthetic second till','modern','fixture-second',$4)`, [otherDevice, h.businessId, h.outletId, randomUUID()])
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)',
    [h.ownerStaffId, otherDevice, h.outletId, otherToken])
  const otherEnv = h.envelope('stock.forecast_draft.save', { review_id: review })
  otherEnv.device_id = otherDevice
  const other = (await db.query('SELECT bar_local.cmd_stock_forecast_draft_save($1,$2,$3::jsonb,$4) AS r',
    [otherToken, otherDevice, JSON.stringify(otherEnv), sha256Json(otherEnv.payload)])).rows[0].r
  assert.equal(other.ok, false)
  assert.equal(other.error.code, 'RECOMMENDATION_STALE')
  const afterOtherDevice = await read()
  const sameDeviceReview = await stage(0, afterOtherDevice.watermark)
  const env = h.envelope('stock.forecast_draft.save', { review_id: sameDeviceReview })
  const save = e => h.callWith(db, 'cmd_stock_forecast_draft_save', e)
  const blocked = await save(env)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.code, 'TILL_CATCHUP_REQUIRED', 'a database watermark cannot prove live till tails')
  const replay = await save(env)
  assert.equal(replay.replayed, true)
  assert.equal(replay.error.code, 'TILL_CATCHUP_REQUIRED')
  assert.equal((await db.query('SELECT count(*)::integer AS n FROM bar_local.purchase_orders')).rows[0].n, 0)
  const current = await read()
  const stale = await stage(0, current.watermark)
  const revised = await setPolicy({ ...policy, expected_version: 1, pack_micros: '10000000' })
  assert.equal(revised.ok, true, JSON.stringify(revised.error))
  const changedPolicy = await save(h.envelope('stock.forecast_draft.save', { review_id: stale }))
  assert.equal(changedPolicy.ok, false)
  assert.equal(changedPolicy.error.code, 'RECOMMENDATION_STALE')
  const latest = await read()
  assert.equal(latest.facts.policy_version, 2)
  plan[0].facts = latest.facts
  const staleSupplier = await stage(0, latest.watermark)
  await db.query('UPDATE bar_local.supplier_items SET version=version+1 WHERE business_id=$1 AND outlet_id=$2 AND product_id=$3',
    [h.businessId, h.outletId, p])
  const changed = await save(h.envelope('stock.forecast_draft.save', { review_id: staleSupplier }))
  assert.equal(changed.ok, false)
  assert.equal(changed.error.code, 'RECOMMENDATION_STALE')
  assert.equal((await db.query('SELECT count(*)::integer AS n FROM bar_local.stock_forecast_drafts')).rows[0].n, 0)
})
