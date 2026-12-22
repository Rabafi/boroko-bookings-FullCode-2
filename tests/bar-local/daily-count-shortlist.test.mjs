import test from 'node:test'
import assert from 'node:assert/strict'
import { loadDailyCountShortlist } from '../../src/renderer/src/components/hospitality-pos/bar-local/dailyCountShortlist.js'

function fixture() {
  const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'manager', device_id: 'device', role: 'manager' }
  const stock = Array.from({ length: 12 }, (_, n) => ({ product_id: 'p' + n, name: 'Item ' + n,
    unit: 'bottle', quantity: '10', unit_cost: String(n + 1), active: true, track_stock: true, version: 1 }))
  const counts = [
    { id: 'c1', product_id: 'p0', unit: 'bottle', status: 'applied', baseline_quantity: '10', counted_quantity: '9', created_at: '2026-12-10T12:00:00Z' },
    { id: 'c2', product_id: 'p0', unit: 'bottle', status: 'applied', baseline_quantity: '10', counted_quantity: '8', created_at: '2026-12-15T12:00:00Z' },
    { id: 'c3', product_id: 'p11', unit: 'bottle', status: 'pending', created_at: '2026-12-20T12:00:00Z' }
  ]
  const history = [{ id: 'm1', item_id: 'p1', quantity: '-1', movement_type: 'sale.depletion', operation_id: 'op1', created_at: '2026-12-20T12:00:00Z' }]
  const calls = []
  const query = async (name) => {
    calls.push(name)
    const data = name === 'bootstrap' ? { business: { id: 'business', timezone: 'UTC' }, settings: { timezone: { value: 'UTC' } } }
      : name === 'stock.list' ? stock : name === 'stock.counts' ? counts : name === 'stock.history' ? history : null
    if (data === null) throw new Error('Unexpected query')
    return { data, scope, snapshot_watermark: 3, complete: true, unavailable: [],
      pagination: { has_more: false }, as_of: '2026-12-22T12:00:00Z' }
  }
  const entries = new Map()
  const storage = { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) }
  return { scope, stock, counts, history, calls, query, storage, entries }
}

test('daily shortlist uses scoped evidence, excludes open counts, and retains only IDs and reasons', async () => {
  const f = fixture()
  const result = await loadDailyCountShortlist(f.query, 'outlet', f.storage, 'manager')
  assert.equal(result.date, '2026-12-22')
  assert.equal(result.stable, true)
  assert.equal(result.items.some(row => row.id === 'p11'), false)
  assert.equal(result.items.find(row => row.id === 'p0')?.reason, 'repeated-variance')
  assert.equal(result.items.find(row => row.id === 'p1')?.reason, 'frequent-usage')
  assert.deepEqual(new Set(f.calls), new Set(['bootstrap', 'stock.list', 'stock.counts', 'stock.history']))
  const saved = JSON.parse([...f.entries.values()][0])
  assert.ok(saved.items.every(row => Object.keys(row).sort().join(',') === 'id,reason'))
})

test('saved daily selection remains stable and newly pending counts are removed', async () => {
  const f = fixture()
  const first = await loadDailyCountShortlist(f.query, 'outlet', f.storage, 'manager')
  f.stock.reverse()
  f.stock.find(row => row.product_id === 'p2').unit_cost = '999'
  const second = await loadDailyCountShortlist(f.query, 'outlet', f.storage, 'manager')
  assert.deepEqual(second.items, first.items)
  f.counts.push({ id: 'c4', product_id: 'p0', status: 'conflict' })
  const third = await loadDailyCountShortlist(f.query, 'outlet', f.storage, 'manager')
  assert.equal(third.items.some(row => row.id === 'p0'), false)
})

test('wrong actor, mixed watermark and invalid count evidence fail closed', async () => {
  const f = fixture()
  await assert.rejects(loadDailyCountShortlist(f.query, 'other', f.storage, 'manager'), /scope/)
  await assert.rejects(loadDailyCountShortlist(f.query, 'outlet', f.storage, 'other'), /scope/)
  const changed = async (name, filters) => {
    const result = await f.query(name, filters)
    return name === 'stock.counts' ? { ...result, snapshot_watermark: 4 } : result
  }
  await assert.rejects(loadDailyCountShortlist(changed, 'outlet', f.storage, 'manager'), /changed/)
  f.counts.push({ id: 'bad', product_id: 'p0', status: 'unknown' })
  await assert.rejects(loadDailyCountShortlist(f.query, 'outlet', f.storage, 'manager'), /Count evidence/)
})

test('missing usage, missing cost and unavailable storage remain explicit', async () => {
  const f = fixture()
  f.stock.forEach(row => { row.unit_cost = null })
  const query = async (name, filters) => {
    if (name === 'stock.history') throw new Error('unavailable')
    return f.query(name, filters)
  }
  const result = await loadDailyCountShortlist(query, 'outlet', null, 'manager')
  assert.equal(result.usageKnown, false)
  assert.equal(result.valueKnown, false)
  assert.equal(result.stable, false)
  assert.ok(result.items.every(row => !['current-value', 'frequent-usage'].includes(row.reason)))
})

test('malformed saved shortlist is rejected', async () => {
  const f = fixture()
  await loadDailyCountShortlist(f.query, 'outlet', f.storage, 'manager')
  const key = [...f.entries.keys()][0]
  f.entries.set(key, JSON.stringify({ version: 1, items: [{ id: 'p0', reason: 'untrusted' }] }))
  await assert.rejects(loadDailyCountShortlist(f.query, 'outlet', f.storage, 'manager'), /could not be verified/)
})
