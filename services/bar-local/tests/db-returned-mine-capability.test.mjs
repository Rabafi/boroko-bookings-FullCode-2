import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, sha256Json, sha256Text } from './harness.mjs'

test('default cashier without pos.cashup can read own returned counts only (R07)', async (t) => {
  const h = await createHarness(t)
  await h.seedShiftCatalogue()
  const cashier = await h.insertStaff('Returned Cashier', 'cashier', ['pos.view', 'pos.manage', 'pos.cashup'])
  const token = sha256Text('returned-mine-cashier')
  await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [cashier, h.deviceId, h.outletId, token])

  const opened = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '100.00' }), { tokenHash: token })
  assert.equal(opened.ok, true, JSON.stringify(opened.error))
  const shiftId = opened.result.shift_id

  const submitted = await h.call('cmd_cashup_handover', h.envelope('cashup.handover', {
    shift_id: shiftId, expected_shift_version: 1, counted_cash: '95.00', notes: 'First count'
  }), { tokenHash: token })
  assert.equal(submitted.ok, true, JSON.stringify(submitted.error))

  const review = h.envelope('cashup.review', { cashup_id: submitted.result.cashup_id, decision: 'rejected', reason: 'Recount drawer' })
  const hash = sha256Json(review.payload)
  review.payload.approval_id = await h.approve('pos.cashup', hash, { approverStaffId: h.ownerStaffId })
  const rejected = await h.call('cmd_cashup_review', review, { approvalHash: hash, tokenHash: h.managerTokenHash })
  assert.equal(rejected.ok, true, JSON.stringify(rejected.error))

  // Downgrade to a default cashier: pos.cashup removed.
  await h.migrator.query("UPDATE bar_local.staff SET capabilities = ARRAY['pos.view'] WHERE id = $1", [cashier])

  const returned = await h.query('cashup.returned_mine', {}, { tokenHash: token })
  assert.equal(returned.complete, true)
  assert.deepEqual(returned.data.map((row) => row.shift_id), [shiftId])
  assert.doesNotMatch(JSON.stringify(returned.data), /expected_cash|variance|counted_cash/)
  assert.equal(returned.data[0].review_notes, 'Recount drawer')

  // Elevated review reads stay closed to this cashier.
  await assert.rejects(h.query('cashup.pending', {}, { tokenHash: token }), /authorised owner or manager|capability/i)

  // Own-scope: the manager's own returned list does not leak the cashier's.
  assert.deepEqual((await h.query('cashup.returned_mine', {}, { tokenHash: h.managerTokenHash })).data, [])

  // Blind until review (R07): the same pos.view-only cashier's own-shift
  // projection also hides expected/variance after rejection, while the
  // reviewing manager's summary exposes the stored equation.
  const blindMine = await h.query('cashup.mine', { shift_id: shiftId }, { tokenHash: token })
  assert.equal(blindMine.data.submission.status, 'rejected')
  assert.equal(blindMine.data.submission.review_notes, 'Recount drawer')
  assert.doesNotMatch(JSON.stringify(blindMine.data), /expected_cash|variance/)
  const managerSummary = await h.query('cashup.summary', { shift_id: shiftId }, { tokenHash: h.managerTokenHash })
  assert.equal(Number(managerSummary.data.cashup.expected_cash), 100)
  assert.equal(Number(managerSummary.data.cashup.variance), -5)
  assert.equal(Number(managerSummary.data.cashup.counted_cash), 95)

  // Recount copy path: the blind cashier resubmits their own correction at
  // pos.view (0211 self-service floor) without ever seeing expected/variance;
  // the same cashup row is updated and the returned list empties.
  const correction = await h.call('cmd_cashup_handover', h.envelope('cashup.handover', {
    shift_id: shiftId, expected_shift_version: 2, counted_cash: '100.00', notes: 'Recounted blind'
  }), { tokenHash: token })
  assert.equal(correction.ok, true, JSON.stringify(correction.error))
  assert.equal(correction.result.cashup_id, submitted.result.cashup_id)
  assert.equal(correction.result.shift_version, 3)
  assert.equal(Object.hasOwn(correction.result, 'expected_cash'), false)
  assert.equal(Object.hasOwn(correction.result, 'variance'), false)
  assert.deepEqual((await h.query('cashup.returned_mine', {}, { tokenHash: token })).data, [])
  const storedAfterRecount = await h.migrator.query(
    'SELECT status, counted_cash, expected_cash, variance FROM bar_local.cashups WHERE id=$1', [submitted.result.cashup_id]
  )
  assert.equal(storedAfterRecount.rows[0].status, 'submitted')
  assert.equal(storedAfterRecount.rows[0].expected_cash, '100.00')
  assert.equal(storedAfterRecount.rows[0].variance, '0.00')
  // The recount audit keeps the rejected submission as its before-snapshot.
  const recountAudit = await h.migrator.query(
    "SELECT before FROM bar_local.audit_log WHERE action='cashup.submitted' AND operation_id=$1",
    [correction.receipt.operation_id]
  )
  assert.equal(recountAudit.rows[0].before.cashup.status, 'rejected')
  assert.equal(Number(recountAudit.rows[0].before.cashup.counted_cash), 95)
})

test('returned-count equation: opening + cash sales + paid-in/float - paid-out = expected (R07)', async (t) => {
  const h = await createHarness(t)
  const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
    sku: 'R07-EQ-1', name: 'Equation Beer', category: 'Beer', price: '10.00', tax_rate: '0', track_stock: false
  }))
  assert.equal(product.ok, true, JSON.stringify(product.error))
  const shiftId = await h.openShift('100.00')

  const sale = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: product.result.product_id, quantity: '1' }],
    tenders: [{ method: 'cash', amount: '10.00', tendered: '10.00' }]
  }))
  assert.equal(sale.ok, true, JSON.stringify(sale.error))

  for (const [type, amount] of [['paid_in', '5.00'], ['float', '2.00'], ['paid_out', '7.25']]) {
    const movement = await h.call('cmd_drawer_movement', h.envelope('drawer.movement', {
      shift_id: shiftId, type, amount, reason: `Equation ${type} fixture`
    }))
    assert.equal(movement.ok, true, `${type}: ${JSON.stringify(movement.error)}`)
  }

  // expected_shift_cash (0057): opening + signed cash tenders
  // + paid_in/float/handover movements - paid_out/tip_payout movements.
  const expected = await h.migrator.query('SELECT bar_local.expected_shift_cash($1)::text AS amount', [shiftId])
  assert.equal(expected.rows[0].amount, '109.75')

  const mineBefore = await h.query('cashup.mine', { shift_id: shiftId })
  assert.doesNotMatch(JSON.stringify(mineBefore.data), /expected_cash|variance/)

  const submitted = await h.call('cmd_cashup_handover', h.envelope('cashup.handover', {
    shift_id: shiftId, expected_shift_version: 1, counted_cash: '100.00', notes: 'Equation count'
  }))
  assert.equal(submitted.ok, true, JSON.stringify(submitted.error))
  assert.equal(Object.hasOwn(submitted.result, 'expected_cash'), false, 'blind handover result never carries expected cash')
  assert.equal(Object.hasOwn(submitted.result, 'variance'), false)

  const stored = await h.migrator.query(
    'SELECT counted_cash, expected_cash, variance FROM bar_local.cashups WHERE shift_id=$1', [shiftId]
  )
  assert.equal(stored.rows[0].expected_cash, '109.75')
  assert.equal(stored.rows[0].variance, '-9.75', 'variance = counted - (opening + movements - payouts)')

  const managerSummary = await h.query('cashup.summary', { shift_id: shiftId }, { tokenHash: h.managerTokenHash })
  assert.equal(Number(managerSummary.data.cashup.expected_cash), 109.75)
  assert.equal(Number(managerSummary.data.cashup.variance), -9.75)
})
