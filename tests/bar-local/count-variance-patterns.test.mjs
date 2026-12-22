import test from 'node:test'
import assert from 'node:assert/strict'
import { countVariancePatterns, loadCountReviewSnapshot } from '../../src/renderer/src/components/hospitality-pos/bar-local/countVariancePatterns.js'

const asOf = '2026-12-22T12:00:00Z'
const rows = () => [18, 19, 20, 21, 22].map((day, i) => ({
  id: `count-${i}`, product_id: 'product', product_name: 'Example stock', lot_id: null, unit: 'bottle',
  created_at: `2026-12-${day}T08:00:00Z`, baseline_quantity: '100',
  counted_quantity: i < 3 ? '94' : '100', status: i < 3 ? 'applied' : 'no_variance'
}))

test('repeated count review uses five distinct business dates and includes source evidence', () => {
  const input = rows()
  const before = structuredClone(input)
  const result = countVariancePatterns(input, 'Africa/Gaborone', asOf)
  assert.equal(result.length, 1)
  assert.equal(result[0].materialCount, 3)
  assert.equal(result[0].sources.length, 5)
  assert.deepEqual(result[0].sources.at(-1), { id: 'count-0', date: '2026-12-18', difference: '-6' })
  assert.deepEqual(input, before)
  assert.deepEqual(countVariancePatterns(input.slice(1), 'Africa/Gaborone', asOf), [])
})

test('recounts, different lots, small differences, pending and stale data do not create patterns', () => {
  const repeated = rows().map((row) => ({ ...row, created_at: '2026-12-20T08:00:00Z' }))
  assert.deepEqual(countVariancePatterns(repeated, 'UTC', asOf), [])
  const lots = rows().map((row, i) => ({ ...row, lot_id: `lot-${i}` }))
  assert.deepEqual(countVariancePatterns(lots, 'UTC', asOf), [])
  const small = rows().map((row) => row.status === 'applied' ? { ...row, counted_quantity: '99' } : row)
  assert.deepEqual(countVariancePatterns(small, 'UTC', asOf), [])
  const pending = rows().map((row) => row.status === 'applied' ? { ...row, status: 'pending' } : row)
  assert.deepEqual(countVariancePatterns(pending, 'UTC', asOf), [])
  assert.deepEqual(countVariancePatterns(rows(), 'UTC', '2027-03-01T12:00:00Z'), [])
  assert.equal(countVariancePatterns([...rows(), rows()[0]], 'UTC', asOf), null)
})

test('configured timezone determines distinct dates and malformed evidence is suppressed', () => {
  const input = rows().map((row) => ({ ...row, created_at: row.created_at.replace('08:00', '22:30') }))
  assert.equal(countVariancePatterns(input.slice(0, 4), 'Africa/Gaborone', asOf).length, 0)
  const result = countVariancePatterns(input.slice(0, 4).map((row) => ({ ...row })), 'UTC', asOf)
  assert.deepEqual(result, [])
  const shifted = rows().map((row) => ({ ...row, created_at: row.created_at.replace('08:00', '00:30') }))
  assert.equal(countVariancePatterns(shifted, 'America/New_York', asOf)[0].sources[0].date, '2026-12-21')
  assert.equal(countVariancePatterns(rows(), 'invalid/timezone', asOf), null)
  assert.equal(countVariancePatterns(rows().map((r, i) => i ? r : { ...r, baseline_quantity: null }), 'UTC', asOf), null)
})

test('incomplete or changed authority snapshots keep ordinary reviews but suppress guidance', async () => {
  const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'device', role: 'manager' }
  const meta = { complete: true, scope, snapshot_watermark: 7, pagination: { has_more: false }, unavailable: [] }
  const bootstrap = { ...meta, as_of: asOf, data: { business: { id: 'business', timezone: 'UTC' }, settings: { timezone: { value: 'UTC' } } } }
  const query = async (name) => name === 'bootstrap' ? bootstrap : { ...meta, data: rows() }
  assert.equal((await loadCountReviewSnapshot(query, 'outlet')).patterns.length, 1)
  const changed = await loadCountReviewSnapshot(async (name) => name === 'bootstrap' ? bootstrap : { ...meta, snapshot_watermark: 8, data: rows() }, 'outlet')
  assert.equal(changed.rows.length, 5)
  assert.equal(changed.patterns, null)
  const unavailable = await loadCountReviewSnapshot(async (name) => {
    if (name === 'bootstrap') throw new Error('unavailable')
    return { ...meta, data: rows() }
  }, 'outlet')
  assert.equal(unavailable.rows.length, 5)
  assert.equal(unavailable.patterns, null)
})
