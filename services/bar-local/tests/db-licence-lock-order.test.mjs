import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness, sha256Text } from './harness.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('licence lock serializes a grant install behind an in-flight sale (F25)', async (t) => {
  const h = await createHarness(t)
  const shiftId = await h.openShift()
  const product = await h.migrator.query(
    `INSERT INTO bar_local.products (business_id, sku, name, price, tax_rate, active, track_stock)
     VALUES ($1, $2, 'Lock Order Item', '10.00', 0, true, false) RETURNING id`,
    [h.businessId, `LOCK-ORDER-${randomUUID()}`]
  )
  const productId = product.rows[0].id
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type) VALUES
       ('1000','Cash','asset'), ('4000','Sales revenue','revenue')
     ON CONFLICT (code) DO NOTHING`
  )

  // Fetch the quote before taking the authority lock (the quote read would
  // otherwise contend with the held lock in this SQL-level emulation).
  const quoted = await h.query('sales.quote', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    tip_amount: '0'
  })
  assert.ok(quoted?.data?.quote_hash, JSON.stringify(quoted))

  // Connection A follows the commands.ts transaction pattern: lock the
  // authority singleton first (service_license_status), then mutate.
  const connA = await h.newRuntimeClient()
  await connA.query('BEGIN')
  await connA.query('SELECT bar_local.service_license_status()')
  const envelope = h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    quote_hash: quoted.data.quote_hash,
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  })
  const sale = await h.callWith(connA, 'cmd_sale_commit', envelope)
  assert.equal(sale.ok, true, JSON.stringify(sale.error))
  const saleId = sale.result.receipt.sale_id

  // Connection B attempts a grant install while A's sale is uncommitted.
  // The authority lock must hold it until A commits — no policy swap in the
  // middle of the sale, and no half-applied outcome on either side.
  const connB = await h.newRuntimeClient()
  let grantFinished = false
  let grantError = null
  const grantPromise = connB.query(
    'SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [h.ownerTokenHash, h.deviceId, h.businessId, 2, [], 'test-key',
     new Date().toISOString(), null, sha256Text('lock-order-grant-v2')]
  ).then(() => { grantFinished = true }).catch((error) => { grantError = error })
  await sleep(750)
  assert.equal(grantFinished, false, 'grant install must wait for the in-flight command transaction')

  await connA.query('COMMIT')
  await grantPromise
  assert.equal(grantError, null, grantError?.message)
  assert.equal(grantFinished, true)

  const sales = await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales WHERE id = $1', [saleId])
  assert.equal(sales.rows[0].n, 1, 'exactly one committed sale effect')
  const version = await h.migrator.query('SELECT entitlement_version FROM bar_local.authority WHERE singleton')
  assert.equal(version.rows[0].entitlement_version, '2', 'grant applies after the sale commits')
})
