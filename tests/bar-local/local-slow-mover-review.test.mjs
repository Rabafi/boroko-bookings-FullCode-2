import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadLocalSlowMoverReview, projectLocalSlowMoverReview } from '../../src/renderer/src/components/hospitality-pos/bar-local/localSlowMoverReview.js'

const ids = [1, 2, 3].map(n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`)
const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'device' }
const expected = { businessId: 'business', outletId: 'outlet', actorStaffId: 'staff' }
const asOf = '2026-12-23T12:00:00.000Z'
const stock = ids.map((product_id, i) => ({ product_id, name: `Item ${i}`, unit: 'bottles', active: true,
  track_stock: true, version: 1, quantity: '12.500000' }))
const report = ids.map((product_id, i) => ({ product_id, on_hand: 12.5,
  last_sold_at: i === 0 ? null : '2026-10-01T12:00:00+00:00' }))
const envelope = data => ({ complete: true, unavailable: [], snapshot_watermark: 14, scope, as_of: asOf,
  pagination: { has_more: false, next_cursor: null }, data })

test('slow-mover failures use the shared visible error notice', () => {
  const source = readFileSync(new URL('../../src/renderer/src/components/hospitality-pos/bar-local/LocalSlowMoverReview.jsx', import.meta.url), 'utf8')
  assert.match(source, /import \{ ErrorNotice \} from ['"]\.\.\/\.\.\/shared\/ErrorNotice['"]/)
  assert.match(source, /\{error && <ErrorNotice>\{error\}<\/ErrorNotice>\}/)
  assert.match(source, /\.catch\(cause => \{ if \(current\) setError\(cause\?\.message/)
})

test('review joins exact quantities and preserves unknown direct-sale age', () => {
  const result = projectLocalSlowMoverReview(report, stock, asOf, 45)
  assert.equal(result.rows.length, 3)
  assert.equal(result.rows[0].lastDirectRecordAt, null)
  assert.equal(result.rows[0].quantity, '12.5')
  assert.equal(result.rows[0].unit, 'bottles')
  const bad = structuredClone(stock); bad[1].quantity = '12'; bad[2].version = 0
  assert.equal(projectLocalSlowMoverReview(report, bad, asOf, 45).unverified, 2)
  const recent = structuredClone(report); recent[1].last_sold_at = '2026-12-22T12:00:00Z'
  assert.equal(projectLocalSlowMoverReview(recent, stock, asOf, 45).unverified, 1)
  assert.throws(() => projectLocalSlowMoverReview([...report, report[0]], stock, asOf, 45), /identities/)
})

test('loads all scoped pages and rejects changing watermarks, scope or incomplete reports', async () => {
  const calls = []
  const query = async (name, filters) => {
    calls.push([name, filters])
    if (name === 'reports.slow_movers') return { ...envelope(report), days: 45 }
    if (!filters.cursor) return { ...envelope(stock.slice(0, 2)), pagination: { has_more: true, next_cursor: ids[1] } }
    return envelope(stock.slice(2))
  }
  assert.equal((await loadLocalSlowMoverReview(query, expected)).rows.length, 3)
  assert.equal(calls[2][1].cursor, ids[1])
  await assert.rejects(loadLocalSlowMoverReview(async (name, filters) => {
    const value = await query(name, filters)
    return filters.cursor ? { ...value, snapshot_watermark: 15 } : value
  }, expected), /changed/)
  await assert.rejects(loadLocalSlowMoverReview(async () => ({ ...envelope(report), days: 45,
    scope: { ...scope, outlet_id: 'other' } }), expected), /outside/)
  await assert.rejects(loadLocalSlowMoverReview(async () => ({ ...envelope(report), days: 45,
    pagination: { has_more: true } }), expected), /completed/)
})
