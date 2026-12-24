// Run only through the project's isolated PostgreSQL runner after registering
// this entry point. createHarness independently verifies the disposable cluster.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createHarness } from '../../tests/harness.mjs'

test('prospective stock evidence reconciles and fails closed without exact till proof', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  const db = h.migrator
  const today = (await db.query("SELECT ((clock_timestamp() AT TIME ZONE 'UTC')::date)::text AS d")).rows[0].d
  const future = new Date(Date.parse(today) + 7 * 86400000).toISOString().slice(0, 10)
  const calendar = await h.call('cmd_trading_calendar_set', h.envelope('settings.trading_calendar.set', {
    expected_version: 0, effective_from: future, time_zone: 'UTC', boundary_minute: 0,
    weekly: Array.from({ length: 7 }, () => [{ start: 0, end: 1440 }]), exceptions: [], reason: 'Fixture calendar'
  }))
  assert.equal(calendar.ok, true, JSON.stringify(calendar.error))
  // Disposable fixture only. Production cannot backdate calendar revisions.
  await db.query('UPDATE bar_local.trading_calendar_versions SET effective_from=$1 WHERE business_id=$2 AND outlet_id=$3 AND version=1',
    [today, h.businessId, h.outletId])
  await db.query(await readFile(new URL('./candidate.sql', import.meta.url), 'utf8'))
  // Unused catalogue items can be removed. Preserve their observation identity
  // without introducing a foreign key that prevents the existing deletion.
  const disposable = (await db.query(`INSERT INTO bar_local.products
    (business_id,sku,name,price,unit) VALUES($1,'OBS-DELETE','Disposable observation item',1,'unit') RETURNING id`,
    [h.businessId])).rows[0].id
  const empty = (await db.query('SELECT bar_local.capture_stock_observation_boundary($1,$2,$3,$4,1,1,$5,$6) AS id',
    [h.businessId, h.outletId, disposable, today, 'open', randomUUID()])).rows[0].id
  assert.equal((await db.query('SELECT balance::text AS balance,lots FROM bar_local.stock_observation_boundaries WHERE id=$1',
    [empty])).rows[0].balance, '0.000000', 'a missing balance represents zero stock')
  await db.query('UPDATE bar_local.products SET unit=$1 WHERE id=$2', ['case', disposable])
  await db.query('DELETE FROM bar_local.products WHERE id=$1', [disposable])
  const revisions = (await db.query(`SELECT revision,unit_name FROM bar_local.stock_observation_units
    WHERE business_id=$1 AND product_id=$2 ORDER BY revision`, [h.businessId, disposable])).rows
  assert.deepEqual(revisions, [{ revision: 1, unit_name: 'unit' }, { revision: 2, unit_name: 'case' }])
  const created = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'OBS-1', name: 'Observation fixture', category: 'Stock', price: '10.00', tax_rate: '0', track_stock: true
  }))
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const product = created.result.product_id
  const scope = [h.businessId, h.outletId, product]
  const read = () => db.query('SELECT bar_local.read_stock_observation_day($1,$2,$3,$4) AS r', [...scope, today]).then(r => r.rows[0].r)
  const boundary = (n, kind) => db.query(
    'SELECT bar_local.capture_stock_observation_boundary($1,$2,$3,$4,1,$5,$6,$7) AS id',
    [...scope, today, n, kind, randomUUID()]).then(r => r.rows[0].id)
  await db.query('INSERT INTO bar_local.stock_balances(business_id,outlet_id,product_id,quantity) VALUES($1,$2,$3,8) ON CONFLICT (business_id,outlet_id,product_id) DO UPDATE SET quantity=8', scope)
  await db.query("INSERT INTO bar_local.stock_lots (business_id,outlet_id,product_id,received_quantity,remaining_quantity,source_kind,sale_eligible,provenance) VALUES($1,$2,$3,8,8,'legacy_unallocated',true,'fixture only')", scope)
  assert.equal((await read()).status, 'unknown', 'no synthetic history')
  await assert.rejects(db.query('SELECT bar_local.capture_stock_observation_boundary($1,$2,$3,$4,1,1,$5,$6)',
    [h.businessId, randomUUID(), product, today, 'open', randomUUID()]))
  const opening = await boundary(1, 'open')
  await db.query('BEGIN')
  try {
    await db.query('UPDATE bar_local.stock_balances SET quantity=quantity-2 WHERE business_id=$1 AND outlet_id=$2 AND product_id=$3', scope)
    await db.query("INSERT INTO bar_local.stock_movements(business_id,outlet_id,product_id,delta,reason,operation_id,business_date) VALUES($1,$2,$3,-2,'sale.depletion',$4,$5)", [...scope, randomUUID(), today])
    await db.query('COMMIT')
  } catch (error) { await db.query('ROLLBACK'); throw error }
  const closing = await boundary(1, 'close')
  assert.equal((await read()).status, 'unknown', 'a closed interval does not prove till catch-up')
  const fingerprint = 'a'.repeat(64), digest = 'b'.repeat(64)
  await db.query('UPDATE bar_local.devices SET journal_public_key=$1,journal_public_key_fingerprint=$2 WHERE id=$3',
    ['fixture-only-not-a-real-key', fingerprint, h.deviceId])
  const attest = proofs => db.query("INSERT INTO bar_local.stock_observation_attestations (business_id,outlet_id,product_id,authority_id,authority_epoch,business_date,boundary_ids,till_proofs,evidence_sha256) VALUES($1,$2,$3,$4,1,$5,$6,$7::jsonb,$8)",
    [...scope, h.authorityId, today, [opening, closing], JSON.stringify(proofs), digest])
  const proof = { device_id: h.deviceId, closing_id: closing, journal_key_fingerprint: fingerprint,
    last_sequence: '3', reconciled_sequence: '3', proof_sha256: digest }
  // Synthetic trust-boundary fixtures do not verify signatures.
  await db.query('BEGIN')
  try {
    await attest([{ ...proof, reconciled_sequence: '2' }])
    assert.equal((await read()).status, 'unknown', 'unreconciled till is unknown')
  } finally { await db.query('ROLLBACK') }
  await attest([proof])
  const evidence = await read()
  assert.equal(evidence.status, 'evidence')
  assert.equal(evidence.scope.product_id, product)
  assert.equal(evidence.intervals.length, 1)
  assert.ok(evidence.events.some(e => e.kind === 'movement' && e.movement_reason === 'sale.depletion' && e.movement_delta === '-2.000000'))
  await assert.rejects(db.query('UPDATE bar_local.stock_observation_events SET kind=kind'))
  await assert.rejects(h.runtime.query('SELECT * FROM bar_local.stock_observation_events'))
  await assert.rejects(h.runtime.query('SELECT bar_local.read_stock_observation_day($1,$2,$3,$4)', [...scope, today]))
  const cross = await db.query('SELECT bar_local.read_stock_observation_day($1,$2,$3,$4) AS r',
    [h.businessId, randomUUID(), product, today])
  assert.equal(cross.rows[0].r.status, 'unknown')
  // A later posting attributed to the closed day invalidates the old evidence.
  await db.query('BEGIN')
  try {
    await db.query('UPDATE bar_local.stock_balances SET quantity=quantity-1 WHERE business_id=$1 AND outlet_id=$2 AND product_id=$3', scope)
    await db.query("INSERT INTO bar_local.stock_movements(business_id,outlet_id,product_id,delta,reason,operation_id,business_date) VALUES($1,$2,$3,-1,'sale.depletion',$4,$5)", [...scope, randomUUID(), today])
    await db.query('COMMIT')
  } catch (error) { await db.query('ROLLBACK'); throw error }
  assert.equal((await read()).status, 'unknown', 'late sale invalidates the previous day')
})
