import test from 'node:test'
import assert from 'node:assert/strict'
import { projectStockExpiryExposure, loadStockExpiryExposure } from '../../src/renderer/src/components/hospitality-pos/bar-local/stockExpiryExposure.js'

const product = (id, quantity, version = 1) => ({ product_id: id, name: `Item ${id}`, unit: 'bottle',
  quantity, version, track_stock: true, active: true })
const lot = (id, productId, quantity, expiry, eligible = true) => ({ lot_id: id, product_id: productId,
  remaining_quantity: quantity, expires_on: expiry, sale_eligible: eligible, version: 1, lot_code: id })
const scope = { business_id: 'b', outlet_id: 'o', actor_staff_id: 's', device_id: 'd', role: 'manager' }
const expected = { businessId: 'b', outletId: 'o', actorStaffId: 's' }
const envelope = data => ({ data, scope, complete: true, unavailable: [], snapshot_watermark: 42,
  business_date: '2026-12-22', pagination: { has_more: false } })

test('exposure reconciles all lots and distinguishes expired, quarantined and undated stock', () => {
  const result = projectStockExpiryExposure([product('a', '8'), product('b', '4'), product('c', '3')], [
    lot('1', 'a', '2', '2026-12-20', false), lot('2', 'a', '3', '2027-01-21'),
    lot('3', 'a', '3', null), lot('4', 'b', '2', '2026-12-23'), lot('5', 'c', '3', '2027-01-22')
  ], '2026-12-22')
  assert.deepEqual(result.exposures.map(x => [x.lotId, x.expired, x.quarantined]), [['1', true, true], ['2', false, false]])
  assert.deepEqual(result.unverified.map(x => x.productId), ['b'])
  assert.deepEqual(result.undated.map(x => x.lotId), ['3'])
})

test('invalid lot dates and missing balances are withheld; duplicate identities fail closed', () => {
  const result = projectStockExpiryExposure([product('a', '2'), product('b', '0', 0)],
    [lot('1', 'a', '2', '2026-02-30')], '2026-12-22')
  assert.equal(result.exposures.length, 0)
  assert.equal(result.unverified.length, 2)
  assert.throws(() => projectStockExpiryExposure([product('a', '2')], [lot('1', 'a', '1', null), lot('1', 'a', '1', null)], '2026-12-22'), /identities/)
})

test('loader binds every page to the authorized scope, watermark and business date', async () => {
  const query = async (name, filters) => {
    assert.equal(filters.outlet_id, 'o')
    if (name === 'stock.list') return envelope([product('a', '2')])
    if (!filters.cursor) return { ...envelope([lot('1', 'a', '1', '2026-12-23')]), pagination: { has_more: true, next_cursor: '1' } }
    return envelope([lot('2', 'a', '1', '2026-12-24')])
  }
  assert.equal((await loadStockExpiryExposure(query, expected)).exposures.length, 2)
  await assert.rejects(loadStockExpiryExposure(query, { ...expected, actorStaffId: 'other' }), /scope/)
  const changed = async (name, filters) => ({ ...await query(name, filters), ...(filters.cursor ? { snapshot_watermark: 43 } : {}) })
  await assert.rejects(loadStockExpiryExposure(changed, expected), /changed/)
  const missingDate = async (name, filters) => ({ ...await query(name, filters), ...(name === 'stock.lot_balances' ? { business_date: null } : {}) })
  await assert.rejects(loadStockExpiryExposure(missingDate, expected), /business date/)
})

test('accepts the older SQL stock projection without role or unit and with untracked products', async () => {
  const oldScope = { business_id: 'b', outlet_id: 'o', actor_staff_id: 's', device_id: 'd' }
  const oldStock = [{ product_id: 'a', name: 'Tracked', track_stock: true, active: false, quantity: '2', version: 1 },
    { product_id: 'b', name: 'Untracked', track_stock: false, active: true, quantity: '0', version: 0 }]
  const query = async name => name === 'stock.list' ? { ...envelope(oldStock), scope: oldScope } : envelope([lot('1', 'a', '2', '2026-12-23')])
  const result = await loadStockExpiryExposure(query, expected)
  assert.deepEqual(result.unverified.map(x => x.productId), ['a'])
  assert.equal(result.exposures.length, 0)
  const changedRole = async name => name === 'stock.list' ? envelope([product('a', '2')])
    : { ...envelope([lot('1', 'a', '2', '2026-12-23')]), scope: { ...scope, role: 'cashier' } }
  await assert.rejects(loadStockExpiryExposure(changedRole, expected), /changed/)
})
