import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { parsePublishedBriefing, selectPublishedBriefing } from '../src/lib/publishedBriefing.js'
import { loadBarOwnerProjection, saveBarOwnerProjection } from '../src/lib/barOwner.js'

const id = n => '11111111-1111-4111-8111-' + String(n).padStart(12, '0')
const day = '2026-12-21'
function response() {
  return { ok: true, bar: { key_id: 'bar-1', business_id: id(1), outlet_id: id(2) },
    period: { from: day, to: day }, received_at: '2026-12-22T08:01:00Z',
    snapshot: { version: 2, calculation_version: 2, revision: 2, authority_id: id(3), authority_epoch: 1,
      business_id: id(1), outlet_id: id(2), business_date: day, source_watermark: 42, currency: 'BWP',
      timezone: 'Africa/Gaborone', published_at: '2026-12-22T08:00:00Z', count: 2, average_cents: 7500,
      amounts: { gross_sales: 15000, returns: 2000, net_recorded_sales: 13000, tax: 1000, tips: 500 },
      coverage: { closed_shift_windows: true, comparable_weekdays: 0, expense: true, profit: true, product_profit: true },
      expense: { expense_total_cents: 1500, posted_document_count: 2 },
      profit: { revenue_cents: 11500, cost_of_goods_sold_cents: 7000, gross_profit_cents: 4500, products: [
        { product_id: id(4), name: 'Product A', revenue_cents: 7000, cost_of_goods_sold_cents: 4000, gross_profit_cents: 3000 },
        { product_id: id(5), name: 'Product B', revenue_cents: 4500, cost_of_goods_sold_cents: 3000, gross_profit_cents: 1500 }
      ] }, comparison: null } }
}

test('v2 verifies accounting totals and preserves only redacted fields', () => {
  const raw = response()
  raw.snapshot.profit.products[0].private_field = 'not retained'
  raw.snapshot.expense.private_field = 'not retained'
  const parsed = parsePublishedBriefing(raw)
  assert.ok(parsed)
  assert.deepEqual(parsed.snapshot.expense, { expense_total_cents: 1500, posted_document_count: 2 })
  assert.equal(parsed.snapshot.profit.gross_profit_cents, 4500)
  assert.equal(parsed.snapshot.profit.products.length, 2)
  assert.equal('private_field' in parsed.snapshot.profit.products[0], false)
})

test('v2 rejects mismatched scope, unsupported versions, unsafe values and inconsistent coverage', () => {
  for (const mutate of [
    r => { r.bar.authority_id = id(99) },
    r => { r.snapshot.business_id = id(99) },
    r => { r.snapshot.outlet_id = id(99) },
    r => { r.snapshot.business_date = '2026-12-20' },
    r => { r.snapshot.authority_id = null },
    r => { r.snapshot.authority_epoch = 0 },
    r => { r.snapshot.calculation_version = 1 },
    r => { r.snapshot.version = 3 },
    r => { r.snapshot.published_at = 2026 },
    r => { r.snapshot.expense.expense_total_cents = Number.MAX_SAFE_INTEGER + 1 },
    r => { r.snapshot.expense.posted_document_count = -1 },
    r => { r.snapshot.coverage.expense = false },
    r => { r.snapshot.coverage.profit = false },
    r => { r.snapshot.coverage.product_profit = false },
    r => { r.snapshot.profit.revenue_cents++ },
    r => { r.snapshot.profit.gross_profit_cents++ },
    r => { r.snapshot.profit.products[0].gross_profit_cents++ },
    r => { r.snapshot.profit.products[0].product_id = id(5) },
    r => { r.snapshot.profit.products[0].name = 'Bad\nname' },
    r => { r.snapshot.profit.products.pop() },
    r => { r.snapshot.profit.products[0].revenue_cents = 0.5 }
  ]) {
    const raw = response()
    mutate(raw)
    assert.equal(parsePublishedBriefing(raw), null, String(mutate))
  }
})

test('unavailable coverage stays null and signed returns reconcile', () => {
  const raw = response()
  Object.assign(raw.snapshot.coverage, { expense: false, profit: false, product_profit: false })
  raw.snapshot.expense = { expense_total_cents: null, posted_document_count: null }
  raw.snapshot.profit = { revenue_cents: null, cost_of_goods_sold_cents: null, gross_profit_cents: null, products: [] }
  const parsed = parsePublishedBriefing(raw)
  assert.ok(parsed)
  assert.equal(parsed.snapshot.expense.expense_total_cents, null)
  raw.snapshot.expense.expense_total_cents = 0
  assert.equal(parsePublishedBriefing(raw), null)

  const returns = response()
  Object.assign(returns.snapshot, { count: 0, average_cents: null })
  returns.snapshot.amounts = { gross_sales: 0, returns: 1000, net_recorded_sales: -1000, tax: -100, tips: 0 }
  returns.snapshot.expense.expense_total_cents = -200
  returns.snapshot.profit = { revenue_cents: -900, cost_of_goods_sold_cents: -500, gross_profit_cents: -400, products: [
    { product_id: id(4), name: 'Product A', revenue_cents: -900, cost_of_goods_sold_cents: -500, gross_profit_cents: -400 }
  ] }
  assert.ok(parsePublishedBriefing(returns))
})

test('independent coverage permits verified zeroes without inventing product costs', () => {
  const raw = response()
  Object.assign(raw.snapshot, { count: 0, average_cents: null })
  raw.snapshot.amounts = { gross_sales: 0, returns: 0, net_recorded_sales: 0, tax: 0, tips: 0 }
  raw.snapshot.coverage = { closed_shift_windows: true, comparable_weekdays: 0,
    expense: true, profit: true, product_profit: false }
  raw.snapshot.expense = { expense_total_cents: 0, posted_document_count: 0 }
  raw.snapshot.profit = { revenue_cents: 0, cost_of_goods_sold_cents: 0, gross_profit_cents: 0, products: [] }
  assert.ok(parsePublishedBriefing(raw))
  raw.snapshot.profit.products.push({ product_id: id(4), name: 'Product A',
    revenue_cents: 0, cost_of_goods_sold_cents: 0, gross_profit_cents: 0 })
  assert.equal(parsePublishedBriefing(raw), null)
  raw.snapshot.profit.products = []
  raw.snapshot.coverage.profit = false
  assert.equal(parsePublishedBriefing(raw), null)
  raw.snapshot.profit = { revenue_cents: null, cost_of_goods_sold_cents: null, gross_profit_cents: null, products: [] }
  assert.ok(parsePublishedBriefing(raw))
  raw.snapshot.coverage.product_profit = true
  assert.equal(parsePublishedBriefing(raw), null)
})

test('v1 remains sales-only and conflicting v2 revisions cannot replace a verified copy', () => {
  const raw = response()
  raw.snapshot.version = 1; raw.snapshot.calculation_version = 1
  assert.equal(parsePublishedBriefing(raw), null)
  raw.snapshot.coverage = { closed_shift_windows: true, comparable_weekdays: 0, expense: false, profit: false }
  const v1 = parsePublishedBriefing(raw)
  assert.ok(v1)
  assert.equal('expense' in v1.snapshot, false)
  const current = parsePublishedBriefing(response())
  assert.equal(selectPublishedBriefing(current, v1), current)
  const newer = response()
  newer.snapshot.revision++; newer.snapshot.source_watermark++
  assert.equal(selectPublishedBriefing(current, parsePublishedBriefing(newer)).snapshot.revision, 3)
  const store = new Map()
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) }
  const scope = { key_id: 'bar-1', authority_id: id(3), business_id: id(1), outlet_id: id(2), from: day, to: day }
  const input = { accountEmail: 'owner@example.test', purpose: 'briefing', scope }
  saveBarOwnerProjection(storage, { ...input, projection: current })
  saveBarOwnerProjection(storage, { ...input, projection: v1 })
  assert.deepEqual(loadBarOwnerProjection(storage, input).projection, current)
  assert.equal(loadBarOwnerProjection(storage, { ...input, scope: { ...scope, authority_id: id(99) } }), null)
})

test('summary displays verified figures and explicitly unavailable coverage', async () => {
  const [{ build }, React, { renderToStaticMarkup }] = await Promise.all([
    import('esbuild'), import('react'), import('react-dom/server')
  ])
  const bundled = await build({ entryPoints: [fileURLToPath(new URL('../src/components/PublishedBriefingSummary.jsx', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/jsx-runtime'] })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
  const projection = parsePublishedBriefing(response())
  const html = renderToStaticMarkup(React.createElement(module.exports.default, { projection, stale: true }))
  for (const text of ['Posted expenses BWP 15.00', 'Gross profit BWP 45.00', 'Product A', 'Saved copy · Last received']) assert.ok(html.includes(text), text)
  const raw = response()
  Object.assign(raw.snapshot.coverage, { expense: false, profit: false, product_profit: false })
  raw.snapshot.expense = { expense_total_cents: null, posted_document_count: null }
  raw.snapshot.profit = { revenue_cents: null, cost_of_goods_sold_cents: null, gross_profit_cents: null, products: [] }
  const unavailable = renderToStaticMarkup(React.createElement(module.exports.default, { projection: parsePublishedBriefing(raw), stale: false }))
  assert.match(unavailable, /Posted expenses unavailable/)
  assert.match(unavailable, /Gross profit unavailable/)
  assert.doesNotMatch(unavailable, /Gross profit BWP 0.00/)
})
