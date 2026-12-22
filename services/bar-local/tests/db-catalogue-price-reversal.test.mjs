import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Text } from './harness.mjs'

test('price reversal is a new scoped, approved and idempotent revision with no partial stale effects', async (t) => {
  const h = await createHarness(t, { managerCapabilities: ['pos.view', 'pos.menu_manage', 'pos.discount'] })
  const ids = []
  for (const name of ['Reverse one', 'Reverse two', 'Reverse stale']) {
    const row = await h.migrator.query(`INSERT INTO bar_local.products(business_id,sku,name,price,tax_rate,unit_cost,active,sellable)
      VALUES($1,$2,$2,18,0.14,10,true,true) RETURNING id`, [h.businessId, name])
    ids.push(row.rows[0].id)
  }
  const makeBatch = async (selected) => {
    const input = { ids: selected, method: 'percent', amount: '10', effective_date: null, tax_basis: 'exclusive', rounding: 'half_up' }
    const preview = (await h.query('catalogue.price_preview', input)).data
    const payload = { ...input, effective_date: preview.effective_date, tax_version: preview.tax_version,
      preview_hash: preview.preview_hash, reason: 'Original fixture batch',
      rows: preview.rows.map((row) => ({ product_id: row.product_id, expected_version: row.version, old_price: row.old_price, new_price: row.new_price })) }
    const hash = sha256Text('batch-' + selected.join())
    const env = h.envelope('catalogue.price.batch', { ...payload, approval_id: await h.approve('pos.discount', hash) })
    const result = await h.call('cmd_catalogue_price_batch', env, { approvalHash: hash })
    assert.equal(result.ok, true, JSON.stringify(result.error))
    return env.operation_id
  }
  const source = await makeBatch(ids.slice(0, 2))
  const preview = (await h.query('catalogue.price_reversal_preview', { source_operation_id: source })).data
  assert.equal(preview.scope, 'business_wide')
  assert.equal(preview.source_operation_id, source)
  assert.ok(preview.rows.every((row) => Number(row.old_price) === 19.8 && Number(row.new_price) === 18))
  await assert.rejects(h.query('catalogue.price_reversal_preview', { source_operation_id: source }, { tokenHash: h.managerTokenHash }), /owner|capability|permission|authoris/i)
  const makeReverse = async (sourceId, hashValue, extra = {}) => {
    const hash = sha256Text('reverse-' + Math.random())
    return { hash, env: h.envelope('catalogue.price.reverse', { source_operation_id: sourceId, preview_hash: hashValue,
      reason: 'Correct original price', approval_id: await h.approve('pos.discount', hash), ...extra }) }
  }
  const invalid = await makeReverse(source, preview.preview_hash, { new_price: '1.00' })
  const refused = await h.call('cmd_catalogue_price_reverse', invalid.env, { approvalHash: invalid.hash })
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'VALIDATION_FAILED')
  const first = await makeReverse(source, preview.preview_hash)
  const second = await makeReverse(source, preview.preview_hash)
  const other = await h.newRuntimeClient()
  const results = await Promise.all([
    h.call('cmd_catalogue_price_reverse', first.env, { approvalHash: first.hash }),
    h.callWith(other, 'cmd_catalogue_price_reverse', second.env, { approvalHash: second.hash })
  ])
  assert.equal(results.filter((result) => result.ok).length, 1)
  assert.equal(results.filter((result) => result.error?.code === 'STALE_VERSION').length, 1)
  const winner = results[0].ok ? first : second
  const replay = await h.call('cmd_catalogue_price_reverse', winner.env, { approvalHash: winner.hash })
  assert.equal(replay.replayed, true)
  assert.equal(replay.result.source_operation_id, source)
  await assert.rejects(h.query('catalogue.price_reversal_preview', { source_operation_id: source }), /already been reversed/i)
  const prices = (await h.migrator.query('SELECT price,version FROM bar_local.products WHERE id=ANY($1::uuid[])', [ids.slice(0, 2)])).rows
  assert.ok(prices.every((row) => Number(row.price) === 18 && row.version === 3))
  const evidence = (await h.migrator.query(`SELECT
    (SELECT count(*)::int FROM bar_local.catalogue_price_reversals WHERE source_operation_id=$1) AS links,
    (SELECT count(*)::int FROM bar_local.audit_log WHERE operation_id=$2 AND action='catalogue.price.reverse') AS audits,
    (SELECT status FROM bar_local.operations WHERE operation_id=$1) AS original_status`, [source, winner.env.operation_id])).rows[0]
  assert.deepEqual(evidence, { links: 1, audits: 1, original_status: 'committed' })
  const staleSource = await makeBatch([ids[2]])
  const stalePreview = (await h.query('catalogue.price_reversal_preview', { source_operation_id: staleSource })).data
  await h.migrator.query('UPDATE bar_local.products SET price=22,version=version+1 WHERE id=$1', [ids[2]])
  const stale = await makeReverse(staleSource, stalePreview.preview_hash)
  const staleResult = await h.call('cmd_catalogue_price_reverse', stale.env, { approvalHash: stale.hash })
  assert.equal(staleResult.error.code, 'STALE_VERSION')
  assert.equal(Number((await h.migrator.query('SELECT price FROM bar_local.products WHERE id=$1', [ids[2]])).rows[0].price), 22)
})
