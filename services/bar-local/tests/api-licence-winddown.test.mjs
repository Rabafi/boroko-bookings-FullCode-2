import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'

test('expired licence: committed sale replay resolves, new work refuses, wind-down list is exact (F25)', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', {
    body: {
      setup_secret: TEST_SETUP_SECRET,
      business_name: 'Wind-down Bar',
      outlet_name: 'Main Bar',
      owner_name: 'Owner Wind',
      pin: '1234',
      device_name: 'Till Wind'
    }
  })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const deviceId = setup.body.device_id
  const login = await h.request('/v1/sessions', {
    deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' }
  })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId }
  const scope = {
    authority_id: setup.body.authority_id,
    authority_epoch: setup.body.authority_epoch,
    business_id: setup.body.business_id,
    outlet_id: setup.body.outlet_id,
    device_id: deviceId
  }
  const envelope = (command, payload, operationId = randomUUID()) => ({
    contract_version: 1,
    operation_id: operationId,
    command,
    ...scope,
    payload
  })
  const command = (env) => h.request('/v1/commands', { ...auth, body: env })

  const product = await command(envelope('catalogue.upsert', {
    sku: 'WIND-ITEM', name: 'Wind Item', price: '10.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(product.body.ok, true, JSON.stringify(product.body))
  const productId = product.body.result.product_id
  const shift = await command(envelope('shift.open', { opening_float: '100.00' }))
  assert.equal(shift.body.ok, true, JSON.stringify(shift.body))
  const shiftId = shift.body.result.shift_id

  const quote = async () => {
    const response = await h.request('/v1/queries/sales.quote', {
      ...auth,
      body: {
        contract_version: 1, authority_id: scope.authority_id, authority_epoch: scope.authority_epoch,
        filters: { shift_id: shiftId, items: [{ product_id: productId, quantity: '1' }], tip_amount: '0.00' }
      }
    })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.data.quote_hash
  }

  const saleEnvelope = envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    quote_hash: await quote(),
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  })
  const sale = await command(saleEnvelope)
  assert.equal(sale.body.ok, true, JSON.stringify(sale.body))
  const saleId = sale.body.result.receipt.sale_id

  // Init trial fields, then expire the trial with no paid licence live.
  const license = await h.request('/v1/admin/license', { method: 'GET', ...auth })
  assert.equal(license.status, 200, JSON.stringify(license.body))
  await h.migrator.query(
    `UPDATE bar_local.authority
        SET trial_expires_at = clock_timestamp() - interval '1 day',
            license_expires_at = NULL,
            entitlement_version = 0,
            entitlement_features = '{}'
      WHERE singleton`
  )
  const locked = (await h.migrator.query('SELECT bar_local.service_license_status() AS status')).rows[0].status
  assert.equal(locked.locked, true, JSON.stringify(locked))

  // Exact replay of the committed sale resolves its original receipt even
  // though the licence is now expired (replay-first policy).
  const replay = await command(JSON.parse(JSON.stringify(saleEnvelope)))
  assert.equal(replay.body.ok, true, JSON.stringify(replay.body))
  assert.equal(replay.body.replayed, true)
  assert.equal(replay.body.result.receipt.sale_id, saleId)

  // New trading work is refused inside the transaction and rolls back:
  // no second sale row appears.
  const freshEnvelope = envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    quote_hash: await quote(),
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  })
  const refused = await command(freshEnvelope)
  assert.equal(refused.body.ok, false, JSON.stringify(refused.body))
  assert.match(JSON.stringify(refused.body), /LICENSE_REQUIRED/, JSON.stringify(refused.body))
  const saleCount = Number((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')).rows[0].n)
  assert.equal(saleCount, 1, 'refused new sale must roll back completely')

  // Prefix lookalikes are NOT wind-down commands any more: opening a new
  // drawer period is new work and is refused while expired.
  const drawerOpen = await command(envelope('drawer.period.open', { opening_float: '0.00' }))
  assert.equal(drawerOpen.body.ok, false, JSON.stringify(drawerOpen.body))
  assert.match(JSON.stringify(drawerOpen.body), /LICENSE_REQUIRED/, JSON.stringify(drawerOpen.body))

  // An explicitly listed wind-down command passes the licence gate: it may
  // still refuse for ordinary business reasons, but never LICENSE_REQUIRED.
  const shiftClose = await command(envelope('shift.close', { shift_id: shiftId, counted_cash: '110.00' }))
  assert.equal(JSON.stringify(shiftClose.body).includes('LICENSE_REQUIRED'), false, JSON.stringify(shiftClose.body))
})
