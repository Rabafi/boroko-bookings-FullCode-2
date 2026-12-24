import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSalesSuggestions, compatibleSalesAlternatives, decodeSalesSuggestions, freezeBasketSuggestions, isEligibleSalesSuggestion, visibleFrozenBasketSuggestions, visibleSalesSuggestions } from '../../src/renderer/src/components/hospitality-pos/bar-local/salesSuggestions.js'

const scope = { business: 'b', outlet: 'o', catalogueVersion: 'v1', bucket: 'friday-evening' }
const line = (id, returnedQuantity = 0) => ({ id, quantity: 1, returnedQuantity })
const sale = (id, lines) => ({ id, scope, status: 'completed', isTest: false, valid: true, lines })
const coverage = { scope, complete: true, revision: '42', finalBusinessDate: '2026-12-18' }

test('basket suggestions retain their original identities until the next basket and fail closed on scope or evidence changes', () => {
  const aggregate = { scope, revision: '42', validUntil: 200, candidates: new Map([['a', ['c', 'd']], ['b', ['e']]]) }
  const frozen = freezeBasketSuggestions(aggregate, 'a', 'terminal:staff')
  const catalogue = ['c', 'd', 'e'].map(id => ({ id, available: true, stockVerified: true, restricted: false, priceCents: 100 }))
  const show = (overrides = {}) => visibleFrozenBasketSuggestions({ frozen, scopeKey: 'terminal:staff', aggregate, catalogue, selected: ['b'], now: 100, ...overrides })
  assert.deepEqual(show().map(row => row.id), ['c', 'd']) // Removing a cannot switch to b's candidates.
  assert.deepEqual(show({ selected: ['c'] }).map(row => row.id), ['d'])
  assert.deepEqual(show({ catalogue: catalogue.map(row => row.id === 'c' ? { ...row, stockVerified: false } : row) }).map(row => row.id), ['d'])
  assert.deepEqual(show({ scopeKey: 'terminal:other' }), [])
  assert.deepEqual(show({ aggregate: { ...aggregate, revision: '43' } }), [])
  assert.deepEqual(show({ aggregate: { ...aggregate, scope: { ...scope, outlet: 'other' } } }), [])
  assert.deepEqual(show({ now: 200 }), [])
  assert.deepEqual(visibleFrozenBasketSuggestions({ frozen: freezeBasketSuggestions(aggregate, 'b', 'terminal:staff'),
    scopeKey: 'terminal:staff', aggregate, catalogue, selected: [], now: 100 }).map(row => row.id), ['e'])
})

test('period favourites use the same eligibility guard as basket suggestions', () => {
  const item = { id: 'b', available: true, stockVerified: true, restricted: false, archived: false, priceCents: 1250 }
  assert.equal(isEligibleSalesSuggestion(item), true)
  for (const change of [{ restricted: true }, { restricted: undefined }, { archived: true }, { available: false },
    { stockVerified: false }, { priceCents: null }, { priceCents: 0 }]) {
    assert.equal(isEligibleSalesSuggestion({ ...item, ...change }), false)
  }
  assert.equal(isEligibleSalesSuggestion(null), false)
})

test('counts distinct products per basket, excludes returns and tests, and retains only derived IDs', () => {
  const sales = Array.from({ length: 20 }, (_, i) => sale(String(i),
    i < 5 ? [line('a'), line('a'), line('b')] : [line('a')]))
  sales.push({ ...sale('test', [line('a'), line('c')]), isTest: true },
    sale('returned', [line('a', 1), line('c', 1)]))
  const aggregate = buildSalesSuggestions({ scope, coverage, sales })
  assert.equal(aggregate.baskets, 20)
  assert.deepEqual(aggregate.candidates.get('a'), ['b'])
  assert.equal(JSON.stringify([...aggregate.candidates]).includes('returned'), false)
  const catalogue = [{ id: 'b', available: true, stockVerified: true, restricted: false, priceCents: 1250 }]
  assert.deepEqual(visibleSalesSuggestions({ aggregate, scope, revision: '42', anchor: 'a', selected: ['a'], catalogue }),
    [{ id: 'b', priceCents: 1250, reason: 'Often sold together' }])
  assert.deepEqual(visibleSalesSuggestions({ aggregate, scope, revision: '43', anchor: 'a', catalogue }), [])
  assert.deepEqual(visibleSalesSuggestions({ aggregate, scope, revision: '42', anchor: 'a', selected: ['b'], catalogue }), [])
})
test('cold, incomplete, foreign and duplicate sources fail closed', () => {
  const one = sale('one', [line('a'), line('b')])
  assert.equal(buildSalesSuggestions({ scope, coverage: { ...coverage, complete: false }, sales: [one] }), null)
  assert.equal(buildSalesSuggestions({ scope, coverage, sales: [one, one] }), null)
  assert.equal(buildSalesSuggestions({ scope, coverage, sales: [{ ...one, scope: { ...scope, outlet: 'other' } }] }), null)
  assert.equal(buildSalesSuggestions({ scope, coverage, sales: [one] }).candidates.size, 0)
})

test('authority projection requires matching complete scope, watermark and live period', () => {
  const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'device' }
  const snapshot = { complete: true, scope, snapshot_watermark: 7 }
  const product = '11111111-1111-4111-8111-111111111111'
  const other = '22222222-2222-4222-8222-222222222222'
  const result = { complete: true, scope, snapshot_watermark: 7, unavailable: [], pagination: { has_more: false },
    data: { available: true, catalogue_version: '3', bucket: '1', valid_until: '2026-12-22T12:00:00Z',
      candidates: { [product]: [other] }, period_favourites: [product] } }
  const expected = { businessId: 'business', outletId: 'outlet', staffId: 'staff', deviceId: 'device' }
  const now = Date.parse('2026-12-22T10:00:00Z')
  assert.deepEqual(decodeSalesSuggestions(result, snapshot, expected, now).candidates.get(product), [other])
  assert.equal(decodeSalesSuggestions(result, { ...snapshot, snapshot_watermark: 8 }, expected, now), null)
  assert.equal(decodeSalesSuggestions(result, snapshot, { ...expected, staffId: 'other' }, now), null)
  assert.equal(decodeSalesSuggestions(result, snapshot, { ...expected, deviceId: 'other-device' }, now), null)
  assert.equal(decodeSalesSuggestions(result, snapshot, { ...expected, deviceId: undefined }, now), null)
  assert.equal(decodeSalesSuggestions(result, snapshot, expected, now + 7200000), null)
  assert.equal(decodeSalesSuggestions({ ...result, data: { ...result.data, candidates: { [product]: ['bad'] } } }, snapshot, expected, now), null)
})

test('alternatives require matching type, unit, pack and verified availability', () => {
  const source = { id: 'a', template_kind: 'bar_pack', template_pack_size: 6, category: 'Drinks', unit: 'pack', priceCents: 1000 }
  const candidate = { ...source, id: 'b', priceCents: 1100, available: true, stockVerified: true, restricted: false }
  assert.deepEqual(compatibleSalesAlternatives(source, [candidate, { ...candidate, id: 'c', unit: 'each' },
    { ...candidate, id: 'd', priceCents: 1300 }, { ...candidate, id: 'e', restricted: true },
    { ...candidate, id: 'f', template_pack_size: 12 }]),
  [{ id: 'b', priceCents: 1100, reason: 'Similar type, unit and price' }])
  assert.deepEqual(compatibleSalesAlternatives({ ...source, template_kind: null }, [candidate]), [])
})
