import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness } from './harness.mjs'

test('shared outlet shifts carry zero float; personal floats unaffected (R06)', async (t) => {
  const h = await createHarness(t)
  await h.seedShiftCatalogue()
  await h.migrator.query("UPDATE bar_local.outlets SET cash_model = 'shared_drawer' WHERE id = $1", [h.outletId])

  const refused = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '10.00' }))
  assert.equal(refused.ok, false, JSON.stringify(refused))
  assert.equal(refused.error?.code, 'SHARED_DRAWER_ZERO_FLOAT')
  assert.equal((await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.shifts WHERE status=$1 AND outlet_id=$2', ['open', h.outletId])).rows[0].n, 0)

  const zero = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '0.00' }))
  assert.equal(zero.ok, true, JSON.stringify(zero.error))
  assert.equal((await h.migrator.query('SELECT opening_float::text AS f FROM bar_local.shifts WHERE id=$1', [zero.result.shift_id])).rows[0].f, '0.00')

  // Negative float refuses in a personal outlet too.
  await h.migrator.query("UPDATE bar_local.shifts SET status='closed' WHERE id=$1", [zero.result.shift_id])
  await h.migrator.query("UPDATE bar_local.outlets SET cash_model = 'personal_bank' WHERE id = $1", [h.outletId])
  const negative = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '-5.00' }))
  assert.equal(negative.ok, false)
  assert.equal(negative.error?.code, 'VALIDATION_FAILED')

  const personal = await h.call('cmd_shift_open', h.envelope('shift.open', { opening_float: '25.00' }))
  assert.equal(personal.ok, true, JSON.stringify(personal.error))
})
