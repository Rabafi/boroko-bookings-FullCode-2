// Synthetic fixture only. Run through a reviewed isolated runner registration.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createHarness } from '../../tests/harness.mjs'

test('explicit outlet transitions bind raw evidence without certifying it', async t => {
  const h = await createHarness(t)
  const db = h.migrator
  await db.query(await readFile(new URL('../next35-stock-observations/candidate.sql', import.meta.url), 'utf8'))
  await db.query(await readFile(new URL('./candidate.sql', import.meta.url), 'utf8'))
  const day = (await db.query("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day")).rows[0].day
  const calendarOp = randomUUID()
  await db.query(`INSERT INTO bar_local.operations (operation_id,authority_id,authority_epoch,business_id,
    outlet_id,device_id,actor_staff_id,command,payload_hash,payload,status)
    VALUES($1,$2,1,$3,$4,$5,$6,'settings.trading_calendar.set',$7,'{}','committed')`,
  [calendarOp, h.authorityId, h.businessId, h.outletId, h.deviceId, h.ownerStaffId, 'a'.repeat(64)])
  await db.query(`INSERT INTO bar_local.trading_calendar_versions (business_id,outlet_id,version,effective_from,
    time_zone,boundary_minute,weekly,exceptions,reason,operation_id,actor_id)
    VALUES($1,$2,1,$3,'UTC',0,'[[],[],[],[],[],[],[]]','[]','Synthetic fixture',$4,$5)`,
  [h.businessId, h.outletId, day, calendarOp, h.ownerStaffId])
  const calendar = { version: 1, day }
  const product = (await db.query(`INSERT INTO bar_local.products (business_id,sku,name,price,unit,track_stock)
    VALUES($1,'AUTH-OBS','Synthetic observation',1,'unit',true) RETURNING id`, [h.businessId])).rows[0].id
  const raw = () => db.query('SELECT bar_local.read_stock_observation_raw($1,$2,$3,$4) AS r',
    [h.businessId, h.outletId, product, calendar.day]).then(r => r.rows[0].r)
  const claim = async kind => {
    const id = randomUUID()
    // The future command claims and finishes this row atomically. This fixture
    // creates synthetic claims through the isolated migrator only.
    await db.query(`INSERT INTO bar_local.operations (operation_id,authority_id,authority_epoch,business_id,
      outlet_id,device_id,actor_staff_id,command,payload_hash,payload,status)
      VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9::jsonb,'executing')`,
    [id, h.authorityId, h.businessId, h.outletId, h.deviceId, h.ownerStaffId, `trading.${kind}`,
      'a'.repeat(64), JSON.stringify({ business_date: calendar.day, calendar_revision: calendar.version })])
    return id
  }
  const record = (id, kind, client = db) => client.query(`SELECT bar_local.record_outlet_trading_observation(
    $1,$2,$3,1,$4,$5,$6,$7) AS id`, [h.ownerTokenHash, h.deviceId, h.authorityId, id, calendar.day, calendar.version, kind])
  assert.equal((await raw()).status, 'unknown')
  await assert.rejects(h.runtime.query('SELECT bar_local.read_stock_observation_raw($1,$2,$3,$4)',
    [h.businessId, h.outletId, product, calendar.day]))
  const open = await claim('open')
  // A cashier's ordinary pos.manage capability does not authorize opening
  // or closing an entire outlet's trading interval.
  const cashier = (await db.query(`INSERT INTO bar_local.staff
    (business_id,display_name,role,capabilities,pin_hash,pin_salt,pin_iterations)
    VALUES($1,'Synthetic cashier','cashier',ARRAY['pos.manage'],repeat('a',64),'fixture',100000) RETURNING id`,
  [h.businessId])).rows[0].id
  const cashierToken = createHash('sha256').update(randomUUID()).digest('hex')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)',
    [cashier, h.deviceId, h.outletId, cashierToken])
  await assert.rejects(db.query(`SELECT bar_local.record_outlet_trading_observation(
    $1,$2,$3,1,$4,$5,$6,'open')`,
  [cashierToken, h.deviceId, h.authorityId, open, calendar.day, calendar.version]),
  /Only an owner or manager may record outlet trading transitions/)
  const opened = (await record(open, 'open')).rows[0].id
  assert.equal((await record(open, 'open')).rows[0].id, opened, 'same operation replays')
  assert.equal((await raw()).status, 'unknown', 'an open interval is incomplete')
  await assert.rejects(record(open, 'close'), 'operation payload cannot change')
  // Model the future command's finish step in this isolated fixture.
  const finish = id => db.query("UPDATE bar_local.operations SET status='committed',committed_at=clock_timestamp() WHERE operation_id=$1", [id])
  await finish(open)
  assert.equal((await record(open, 'open')).rows[0].id, opened, 'committed operation replays')
  const close = await claim('close')
  await record(close, 'close')
  assert.equal((await raw()).status, 'unknown', 'unfinished operations cannot supply evidence')
  await finish(close)
  const result = await raw()
  assert.equal(result.status, 'raw-unverified')
  assert.deepEqual(result.boundaries.map(b => b.kind), ['open', 'close'])
  assert.equal(result.scope.product_id, product)
  assert.equal(result.scope.business_date, calendar.day)
  assert.equal((await db.query('SELECT count(*)::integer AS n FROM bar_local.stock_observation_attestations')).rows[0].n, 0)
  assert.equal((await db.query('SELECT bar_local.read_stock_observation_raw($1,$2,$3,$4) AS r',
    [h.businessId, randomUUID(), product, calendar.day])).rows[0].r.status, 'unknown')
  await assert.rejects(db.query('DELETE FROM bar_local.outlet_trading_observations'))
})
