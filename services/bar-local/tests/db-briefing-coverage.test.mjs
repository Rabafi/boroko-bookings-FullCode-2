import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness } from './harness.mjs'

test('briefing coverage uses closed scoped shift unions and preserves sales controls', async t => {
  const h = await createHarness(t, { managerCapabilities: ['pos.view'] })
  const dateResult = await h.migrator.query("SELECT (bar_local.current_business_date()-1)::text AS day")
  const day = dateResult.rows[0].day
  const shift = async (start, end, status = 'closed') => h.migrator.query(
    `INSERT INTO bar_local.shifts
      (business_id,outlet_id,staff_id,status,business_date,opened_at,closed_at,operation_id)
      VALUES ($1,$2,$3,$4,$5,($5::date+$6::time) AT TIME ZONE 'UTC',
        CASE WHEN $7::text IS NULL THEN NULL ELSE ($5::date+$7::time) AT TIME ZONE 'UTC' END,$8)`,
    [h.businessId, h.outletId, h.ownerStaffId, status, day, start, end, randomUUID()])
  const empty = await h.query('reports.sales_controls', { from: day, to: day })
  assert.equal(empty.data.comparison_coverage.closed, false)
  await shift('08:00', '12:00')
  await shift('10:00', '16:00')
  const complete = await h.query('reports.sales_controls', { from: day, to: day })
  assert.equal(complete.data.dataset_complete, true)
  assert.deepEqual(complete.data.comparison_coverage, {
    version: 1, closed: true, shift_count: 2, timezone: 'Africa/Gaborone',
    elapsed_microseconds: '28800000000', windows: [['36000000000', '64800000000']]
  })
  await shift('16:00', null, 'open')
  const open = await h.query('reports.sales_controls', { from: day, to: day })
  assert.equal(open.data.comparison_coverage.closed, false)
  assert.equal(open.data.comparison_coverage.shift_count, 3)
  const denied = h.query('reports.sales_controls', { from: day, to: day }, { tokenHash: h.managerTokenHash })
  await assert.rejects(denied)
  const multi = await h.query('reports.sales_controls', { from: day, to: '2099-01-01' })
  assert.equal(multi.data.comparison_coverage, undefined)
})
