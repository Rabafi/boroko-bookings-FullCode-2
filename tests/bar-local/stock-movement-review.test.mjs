import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { loadLargeStockMovements, projectLargeStockMovements } from '../../src/renderer/src/components/hospitality-pos/bar-local/stockMovementReview.js'

const end = '2026-12-22T12:00:00Z'
const day = 86400000
const rows = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, item_id: 'p', operation_id: `op${i}`,
  movement_type: 'sale.depletion', quantity: '-1', created_at: new Date(Date.parse(end) - (20 - i) * day).toISOString() }))
const large = { id: 'large', item_id: 'p', operation_id: 'large-op', movement_type: 'sale.depletion', quantity: '-4', created_at: end }

test('movement evidence failures use the shared visible error notice', () => {
  const source = readFileSync(new URL('../../src/renderer/src/components/hospitality-pos/bar-local/StockMovementReview.jsx', import.meta.url), 'utf8')
  assert.match(source, /import \{ ErrorNotice \} from ['"]\.\.\/\.\.\/shared\/ErrorNotice['"]/)
  assert.match(source, /\{error && <ErrorNotice>\{error\}<\/ErrorNotice>\}/)
  assert.match(source, /catch \(cause\) \{ setError\(cause\?\.message/)
})

test('compares distinct prior operations on multiple dates and excludes legitimate receipts and conversions', () => {
  const signals = projectLargeStockMovements([...rows, large, { ...large, id: 'receipt', movement_type: 'purchase.receive', quantity: '100' },
    { ...large, id: 'conversion', movement_type: 'stock.convert', quantity: '-100' }], 'p', 'bottle', 'Africa/Gaborone', end)
  assert.equal(signals.length, 1)
  assert.deepEqual(signals[0], { operationId: 'large-op', reason: 'sale.depletion', date: '2026-12-22', quantity: '4',
    median: '1', sample: 20, days: 20, movementIds: ['large'], unit: 'bottle' })
})

test('groups movement lines for one operation and requires sample and materiality', () => {
  const signals = projectLargeStockMovements([...rows, { ...large, quantity: '-2' }, { ...large, id: 'large-2', quantity: '-2' }], 'p', 'bottle', 'UTC', end)
  assert.equal(signals[0].quantity, '4')
  assert.deepEqual(signals[0].movementIds, ['large', 'large-2'])
  assert.deepEqual(projectLargeStockMovements([...rows.slice(1), large], 'p', 'bottle', 'UTC', end), [])
  assert.deepEqual(projectLargeStockMovements([...rows, { ...large, quantity: '-2.99' }], 'p', 'bottle', 'UTC', end), [])
  assert.equal(projectLargeStockMovements([...rows, large, large], 'p', 'bottle', 'UTC', end), null)
  assert.equal(projectLargeStockMovements([...rows, { ...large, item_id: 'other' }], 'p', 'bottle', 'UTC', end), null)
})

test('requires complete same-scope and same-watermark pages and caps history', async () => {
  const scope = { business_id: 'b', outlet_id: 'o', actor_staff_id: 'a', device_id: 'd' }
  const envelope = data => ({ complete: true, unavailable: [], snapshot_watermark: 7, scope, as_of: end,
    pagination: { has_more: false }, data })
  const expected = { businessId: 'b', outletId: 'o', actorStaffId: 'a', productId: 'p' }
  const query = async (name, filters) => name === 'bootstrap'
    ? envelope({ business: { id: 'b', timezone: 'UTC' }, settings: { timezone: { value: 'UTC' } } })
    : name === 'stock.list' ? envelope([{ product_id: 'p', unit: 'bottle' }])
    : filters.cursor ? envelope([large]) : { ...envelope(rows), pagination: { has_more: true, next_cursor: 'next' } }
  assert.equal((await loadLargeStockMovements(query, expected))[0].operationId, 'large-op')
  await assert.rejects(loadLargeStockMovements(async (name, filters) => {
    const result = await query(name, filters)
    return name === 'stock.history' && filters.cursor ? { ...result, snapshot_watermark: 8 } : result
  }, expected), /changed/)
  await assert.rejects(loadLargeStockMovements(async (name, filters) => {
    const result = await query(name, filters)
    return name === 'stock.history' ? { ...result, pagination: { has_more: true, next_cursor: String(Number(filters.cursor || 0) + 1) } } : result
  }, expected), /bounded review history/)
  await assert.rejects(loadLargeStockMovements(query, { ...expected, actorStaffId: 'other' }), /scope/)
})
