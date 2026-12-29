import test from 'node:test'
import assert from 'node:assert/strict'
import { allocateRecipeSaleCents } from './allocate-cents.mjs'

const id = n => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`
function fixture() {
  const scope = { business_id: id(1), outlet_id: id(2), journal_id: id(3), sale_id: id(4), operation_id: id(5) }
  const posted = { ...scope, posted_cost: '1.00', posted_revenue: '30.00' }
  const evidence = { ...scope, basis: 'verified_recipe_sale_raw_v1', rows: [1, 2, 3].map(n => ({
    product_id: id(n + 10), name: `Product ${n}`, revenue: '10.00', raw_cost: '0.3333000000'
  })) }
  return { posted, evidence }
}

test('fractional product costs conserve posted cents with stable UUID ties', () => {
  const { posted, evidence } = fixture()
  const original = structuredClone(evidence)
  const result = allocateRecipeSaleCents(evidence, posted)
  assert.deepEqual(result.rows.map(row => row.cost), ['0.34', '0.33', '0.33'])
  assert.deepEqual(evidence, original)
  assert.deepEqual(allocateRecipeSaleCents({ ...evidence, rows: [...evidence.rows].reverse() }, posted), result)
})

test('largest remainder wins before UUID order and exact-cent products receive no extra', () => {
  const { posted, evidence } = fixture()
  posted.posted_cost = '3.01'
  evidence.rows[0].raw_cost = '1.0000'
  evidence.rows[1].raw_cost = '1.0040'
  evidence.rows[2].raw_cost = '1.0050'
  assert.deepEqual(allocateRecipeSaleCents(evidence, posted).rows.map(row => row.cost), ['1.00', '1.00', '1.01'])
})

test('scope, journal totals, identity and malformed amounts fail closed', () => {
  for (const change of [
    x => { x.evidence.outlet_id = id(99) }, x => { x.posted.journal_id = id(99) },
    x => { x.evidence.operation_id = id(99) }, x => { x.posted.posted_cost = '1.01' },
    x => { x.posted.posted_revenue = '29.99' }, x => { x.evidence.rows[1].product_id = x.evidence.rows[0].product_id },
    x => { x.evidence.rows[0].raw_cost = '-0.33' }, x => { x.evidence.rows[0].raw_cost = 'NaN' },
    x => { x.evidence.rows[0].revenue = '10.001' }, x => { x.evidence.rows[0].name = '\u0001' },
    x => { x.evidence.rows = [] }, x => { x.posted.posted_cost = '90071992547410.00' }
  ]) {
    const f = fixture(); change(f)
    assert.throws(() => allocateRecipeSaleCents(f.evidence, f.posted))
  }
})
