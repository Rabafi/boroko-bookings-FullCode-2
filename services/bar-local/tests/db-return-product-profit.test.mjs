import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

test('direct returns and voids require exact posted line and lot evidence', async t => {
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro', 'bar_accounting_workforce'], managerCapabilities:['accounting.read','pos.void'] })
  const migration = '0295_posted_direct_return_product_profit_evidence.sql'
  const sql = readFileSync(new URL('../db/migrations/' + migration, import.meta.url), 'utf8')
  const applied = await h.migrator.query('SELECT checksum FROM bar_local.schema_migrations WHERE version=$1', [migration])
  assert.equal(applied.rows[0]?.checksum, sha256Text(sql), 'migration installed through normal migration chain')
  await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES ('1000','Cash','asset'),('1200','Inventory','asset'),('4000','Sales','revenue'),('5000','COGS','expense')")
  const products = []
  for (const [sku, price, cost] of [['RETURN-A','10.00','3.00'],['RETURN-B','20.00','7.00']]) {
    const p = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku, name: sku, category:'Stock', price, tax_rate:'0', track_stock:true
    }))
    assert.equal(p.ok, true, JSON.stringify(p.error))
    products.push(p.result.product_id)
    const received = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
      product_id:p.result.product_id, quantity:'5', unit_cost:cost, lot_code:sku
    }))
    assert.equal(received.ok, true, JSON.stringify(received.error))
  }
  const shift = await h.openShift()
  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id:shift, items:products.map(product_id => ({ product_id, quantity:'1' })),
    tenders:[{ method:'cash', amount:'30.00', tendered:'30.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const line = (await h.migrator.query('SELECT id AS sale_line_id FROM bar_local.sale_lines WHERE sale_id=$1 AND product_id=$2',[sale.result.sale_id,products[0]])).rows[0]
  assert.ok(line)
  const payload = { sale_id:sale.result.sale_id, lines:[{ sale_line_id:line.sale_line_id, quantity:'1' }],
    reason:'Return one item', disposition:'restock' }
  const hash = sha256Json(payload), approval = await h.approve('pos.void', hash, { targetType:'sale', targetId:payload.sale_id })
  const returned = await h.callWith(h.runtime, 'cmd_sale_return', h.envelope('sale.return', { ...payload, approval_id:approval }),
    { hash, approvalHash:hash })
  assert.equal(returned.ok, true, JSON.stringify(returned.error))
  const journals = await h.query('accounting.journal_entries', { product_profit_evidence:true })
  const entry = journals.data.find(j => j.source_type === 'sale.return' && j.source_id === returned.result.sale_id)
  assert.ok(entry)
  assert.equal(entry.product_profit_evidence?.basis, 'posted_direct_return_lot_cost_v1')
  assert.equal(entry.product_profit_evidence.rows.length, 1)
  assert.equal(entry.product_profit_evidence.rows[0].product_id, products[0])
  assert.equal(Number(entry.product_profit_evidence.rows[0].revenue), -10)
  assert.equal(Number(entry.product_profit_evidence.rows[0].cost), -3)
  const plain = await h.query('accounting.journal_entries', { product_profit_evidence:true }, { tokenHash:h.managerTokenHash })
  assert.equal(plain.data.find(j=>j.id===entry.id)?.product_profit_evidence,undefined,'accounting-only cannot read enrichment')
  const staff=await h.insertStaff('Reports only','manager',['pos.reports'])
  const token=sha256Text('reports-'+randomUUID())
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)',[staff,h.deviceId,h.outletId,token])
  await assert.rejects(h.query('accounting.journal_entries',{product_profit_evidence:true},{tokenHash:token}))
  const wrongScope = await h.migrator.query('SELECT bar_local.posted_direct_return_product_profit_evidence($1,$2,$3) AS evidence',
    [h.businessId, '00000000-0000-4000-8000-000000000000', entry.id])
  assert.equal(wrongScope.rows[0].evidence, null)
  await assert.rejects(h.runtime.query('SELECT bar_local.posted_direct_return_product_profit_evidence($1,$2,$3)',
    [h.businessId,h.outletId,entry.id]), e => e.code === '42501')
  await h.migrator.query('BEGIN')
  try {
    const changed = await h.migrator.query([
      "UPDATE bar_local.stock_lot_events SET linked_lot_id=NULL",
      "WHERE id=(SELECT e.id FROM bar_local.stock_lot_events e JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id",
      "JOIN bar_local.sales s ON s.operation_id=m.operation_id AND s.business_id=m.business_id",
      "WHERE s.id=$1 AND m.outlet_id=$2 AND e.event_kind IN ('return_restore','return_quarantine') LIMIT 1)"
    ].join(' '),
      [returned.result.sale_id, h.outletId])
    assert.equal(changed.rowCount, 1)
    const broken = await h.migrator.query('SELECT bar_local.posted_direct_return_product_profit_evidence($1,$2,$3) AS evidence',
      [h.businessId,h.outletId,entry.id])
    assert.equal(broken.rows[0].evidence, null)
  } finally { await h.migrator.query('ROLLBACK') }

  const voidPayload = { sale_id:sale.result.sale_id, reason:'Void remaining item' }
  const voidHash = sha256Json(voidPayload)
  const voidApproval = await h.approve('pos.void', voidHash, { targetType:'sale', targetId:voidPayload.sale_id })
  const voided = await h.callWith(h.runtime, 'cmd_sale_void', h.envelope('sale.void', { ...voidPayload, approval_id:voidApproval }),
    { hash:voidHash, approvalHash:voidHash })
  assert.equal(voided.ok, true, JSON.stringify(voided.error))
  const after = await h.query('accounting.journal_entries', { product_profit_evidence:true })
  const voidEntry = after.data.find(j => j.source_type === 'sale.void' && j.source_id === voided.result.sale_id)
  assert.equal(voidEntry?.product_profit_evidence?.basis, 'posted_direct_return_lot_cost_v1')
  assert.equal(Number(voidEntry.product_profit_evidence.rows[0].revenue), -20)
  assert.equal(Number(voidEntry.product_profit_evidence.rows[0].cost), -7)
})
