// Guarded synthetic PostgreSQL qualification only. Never install the test
// fence or create synthetic evidence on an application database.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Json } from '../../tests/harness.mjs'

test('owner-confirmed forecast draft is scoped, versioned and has no order or stock effects', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  const db = h.migrator
  for (const file of ['../next35-stock-observations/candidate.sql', '../next35-observation-authority/candidate.sql',
    '../next35-forecast-integration/candidate.sql', './candidate.sql']) {
    await db.query(await readFile(new URL(file, import.meta.url), 'utf8'))
  }
  const day = (await db.query("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day")).rows[0].day
  const syntheticOperation = async () => {
    const id = randomUUID()
    await db.query(`INSERT INTO bar_local.operations(operation_id,authority_id,authority_epoch,business_id,
      outlet_id,device_id,actor_staff_id,command,payload_hash,payload,status)
      VALUES($1,$2,1,$3,$4,$5,$6,'fixture',$7,'{}','committed')`,
    [id,h.authorityId,h.businessId,h.outletId,h.deviceId,h.ownerStaffId,'a'.repeat(64)])
    return id
  }
  const calendarOp = await syntheticOperation()
  await db.query(`INSERT INTO bar_local.trading_calendar_versions(business_id,outlet_id,version,effective_from,
    time_zone,boundary_minute,weekly,exceptions,reason,operation_id,actor_id)
    VALUES($1,$2,1,$3,'UTC',0,'[[],[],[],[],[],[],[]]','[]','Synthetic fixture',$4,$5)`,
  [h.businessId,h.outletId,day,calendarOp,h.ownerStaffId])
  const product = (await db.query(`INSERT INTO bar_local.products(business_id,sku,name,price,unit,track_stock)
    VALUES($1,'DRAFT-FIXTURE','Synthetic item',1,'unit',true) RETURNING id`, [h.businessId])).rows[0].id
  const supplier = (await db.query(`INSERT INTO bar_local.suppliers(business_id,name,created_by,updated_by,
    created_operation_id,updated_operation_id) VALUES($1,'Synthetic supplier',$2,$3,$4,$4) RETURNING id`,
  [h.businessId,h.ownerStaffId,h.ownerStaffId,await syntheticOperation()])).rows[0].id
  await db.query(`INSERT INTO bar_local.supplier_items(business_id,outlet_id,product_id,supplier_id,last_unit_cost,
    created_by,updated_by,created_operation_id,updated_operation_id) VALUES($1,$2,$3,$4,1,$5,$5,$6,$6)`,
  [h.businessId,h.outletId,product,supplier,h.ownerStaffId,await syntheticOperation()])
  const unit = (await db.query(`SELECT unit_id FROM bar_local.stock_observation_units
    WHERE business_id=$1 AND product_id=$2 ORDER BY revision DESC LIMIT 1`, [h.businessId,product])).rows[0].unit_id
  const spec = { product_id: product, supplier_id: supplier, expected_version: 0, lookback_days: 7,
    min_samples_per_weekday: 1, min_positive_days: 0, review_days: 1, safety_stock_micros: '0',
    lead_time_days: 0, pack_micros: '1000000', minimum_order_micros: '0', enabled: true, reason: 'Synthetic fixture' }
  await db.query(`INSERT INTO bar_local.stock_forecast_policy_versions
    (business_id,outlet_id,product_id,supplier_id,unit_id,version,spec,operation_id,actor_staff_id)
    VALUES($1,$2,$3,$4,$5,1,$6::jsonb,$7,$8)`,
  [h.businessId,h.outletId,product,supplier,unit,JSON.stringify(spec),await syntheticOperation(),h.ownerStaffId])
  const stage = async (expected = 0) => {
    const facts = (await db.query('SELECT bar_local.stock_forecast_facts($1,$2,$3,$4,$5) AS f',
      [h.businessId,h.outletId,product,supplier,day])).rows[0].f
    assert.ok(facts)
    const mark = (await db.query('SELECT commit_sequence FROM bar_local.authority_counter WHERE singleton')).rows[0].commit_sequence
    // This fixture stands in for the separately trusted, verified service
    // projector. It does not certify any real history or forecast.
    const lines = [{ product_id: product, ordered_micros: '1000000', facts, explanation: 'synthetic fixture' }]
    return (await db.query(`SELECT bar_local.stage_stock_forecast_review($1,$2,$3,1,$4,$5,$6,$6,$7,$8,$9::jsonb) AS id`,
      [h.ownerTokenHash,h.deviceId,h.authorityId,h.outletId,supplier,day,expected,mark,JSON.stringify(lines)])).rows[0].id
  }
  const save = async (env, token = h.ownerTokenHash) =>
    (await db.query('SELECT bar_local.cmd_stock_forecast_draft_save($1,$2,$3::jsonb,$4,NULL) AS r',
      [token,h.deviceId,JSON.stringify(env),sha256Json(env.payload)])).rows[0].r
  const envelope = (review, confirmed = true) => h.envelope('stock.forecast_draft.save',
    { review_id: review, owner_confirmed: confirmed })
  const missing = await save(envelope(await stage(), false))
  assert.equal(missing.error.code, 'REVIEW_REQUIRED')
  await assert.rejects(save(envelope(await stage()), h.managerTokenHash))
  const noFence = await save(envelope(await stage()))
  assert.equal(noFence.error.code, 'TILL_CATCHUP_REQUIRED')
  assert.equal((await db.query('SELECT count(*)::int AS n FROM bar_local.stock_forecast_drafts')).rows[0].n, 0)
  await assert.rejects(h.runtime.query('SELECT * FROM bar_local.stock_forecast_draft_revisions'))
  await assert.rejects(h.runtime.query('SELECT bar_local.cmd_stock_forecast_draft_save($1,$2,$3::jsonb,$4,NULL)',
    [h.ownerTokenHash,h.deviceId,'{}','a'.repeat(64)]))

  // This transaction-bound test double proves SQL sequencing only. It is
  // deliberately absent from the candidate and cannot authorize a live save.
  await db.query(`CREATE TEMP TABLE synthetic_forecast_fence(review_id uuid,device_id uuid,tx bigint)`)
  await db.query(`CREATE OR REPLACE FUNCTION bar_local.assert_stock_forecast_live_till_fence(review_id uuid,device_id uuid)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
    BEGIN
      IF NOT EXISTS(SELECT 1 FROM pg_temp.synthetic_forecast_fence f WHERE f.review_id=$1
        AND f.device_id=$2 AND f.tx=txid_current()) THEN
        PERFORM bar_local.raise_business('TILL_CATCHUP_REQUIRED','Synthetic fence missing.');
      END IF;
    END $$`)
  const review = await stage()
  const env = envelope(review)
  const counts = async () => (await db.query(`SELECT
    (SELECT count(*)::int FROM bar_local.purchase_orders) AS orders,
    (SELECT count(*)::int FROM bar_local.stock_movements) AS movements,
    (SELECT count(*)::int FROM bar_local.stock_balances) AS balances`)).rows[0]
  const before = await counts()
  await db.query('BEGIN')
  let saved
  try {
    await db.query('INSERT INTO synthetic_forecast_fence VALUES($1,$2,txid_current())', [review,h.deviceId])
    saved = await save(env)
    assert.equal(saved.ok, true, JSON.stringify(saved.error))
    await db.query('COMMIT')
  } catch (error) { await db.query('ROLLBACK'); throw error }
  assert.deepEqual(await counts(), before)
  assert.equal((await save(env)).replayed, true)
  await assert.rejects(save({ ...env, payload: { ...env.payload, owner_confirmed: false } }),
    /different content/i, 'the original operation ID cannot authorize changed content')
  const revisions = (await db.query('SELECT * FROM bar_local.stock_forecast_draft_revisions')).rows
  assert.equal(revisions.length, 1)
  assert.equal(revisions[0].review_id, review)
  assert.equal(revisions[0].operation_id, env.operation_id)
  await assert.rejects(db.query('UPDATE bar_local.stock_forecast_draft_revisions SET version=version'))
  const conflict = await save(envelope(await stage(0)))
  assert.equal(conflict.error.code, 'VERSION_CONFLICT')
  const stale = await stage(1)
  await db.query('UPDATE bar_local.supplier_items SET version=version+1 WHERE business_id=$1 AND outlet_id=$2 AND product_id=$3',
    [h.businessId,h.outletId,product])
  const changed = await save(envelope(stale))
  assert.equal(changed.error.code, 'RECOMMENDATION_STALE')
  assert.deepEqual(await counts(), before)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM bar_local.stock_forecast_draft_revisions')).rows[0].n, 1)
})
