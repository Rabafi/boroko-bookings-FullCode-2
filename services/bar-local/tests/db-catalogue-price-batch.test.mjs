import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Text } from './harness.mjs'

test('business-wide price preview requires exact approved revisions and applies atomically once', async (t) => {
  const h = await createHarness(t, { managerCapabilities: ['pos.view', 'pos.menu_manage', 'pos.discount'] })
  const ids = []
  for (const name of ['Price one', 'Price two']) {
    const row = await h.migrator.query(`INSERT INTO bar_local.products(business_id,sku,name,price,tax_rate,unit_cost,active,sellable)
      VALUES($1,$2,$3,18,0.14,10,true,true) RETURNING id`, [h.businessId, name, name])
    ids.push(row.rows[0].id)
  }
  const input = { ids, method: 'percent', amount: '10', effective_date: null, tax_basis: 'exclusive', rounding: 'half_up' }
  const preview = (await h.query('catalogue.price_preview', input)).data
  assert.equal(preview.scope, 'business_wide')
  assert.equal(preview.rows.every((row) => Number(row.new_price) === 19.8), true)
  await assert.rejects(h.query('catalogue.price_preview', input, { tokenHash: h.managerTokenHash }), /owner|permission|authoris|capability/i)
  const payload = { ...input, effective_date: preview.effective_date, tax_version: preview.tax_version, preview_hash: preview.preview_hash,
    reason: 'Reviewed change', rows: preview.rows.map((row) => ({ product_id: row.product_id, expected_version: row.version,
      old_price: row.old_price, new_price: row.new_price })) }
  const hash = sha256Text('price-' + ids[0])
  const env = h.envelope('catalogue.price.batch', { ...payload, approval_id: await h.approve('pos.discount', hash) })
  const result = await h.call('cmd_catalogue_price_batch', env, { approvalHash: hash })
  assert.equal(result.ok, true, JSON.stringify(result.error))
  assert.equal((await h.call('cmd_catalogue_price_batch', env, { approvalHash: hash })).replayed, true)
  const prices = async () => (await h.migrator.query('SELECT price,version FROM bar_local.products WHERE id=ANY($1::uuid[]) ORDER BY id', [ids])).rows
  assert.equal((await prices()).every((row) => Number(row.price) === 19.8), true)
  const second = (await h.query('catalogue.price_preview', input)).data
  await h.migrator.query('UPDATE bar_local.products SET price=21,version=version+1 WHERE id=$1', [ids[1]])
  const staleHash = sha256Text('stale-price-' + ids[0])
  const stale = h.envelope('catalogue.price.batch', { ...input, effective_date: second.effective_date, tax_version: second.tax_version,
    preview_hash: second.preview_hash, reason: 'Stale review', approval_id: await h.approve('pos.discount', staleHash),
    rows: second.rows.map((row) => ({ product_id: row.product_id, expected_version: row.version, old_price: row.old_price, new_price: row.new_price })) })
  const refused = await h.call('cmd_catalogue_price_batch', stale, { approvalHash: staleHash })
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'STALE_VERSION')
  const current = (await h.migrator.query('SELECT price FROM bar_local.products WHERE id=$1', [ids[0]])).rows[0]
  assert.equal(Number(current.price), 19.8, 'no partial update')
})
