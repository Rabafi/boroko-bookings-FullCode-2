import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// F38: behavioural coverage replaces the stale source-pattern assertions.
// The Bar owner client must only ever call the owner-receiver endpoints
// (/v1/owner/bars...), never legacy cloud POS/stock endpoints, and an
// incomplete projection must withhold totals instead of presenting them.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUSINESS = '11111111-1111-4111-8111-111111111111'
const OUTLET = '22222222-2222-4222-8222-222222222222'
const AUTHORITY = '33333333-3333-4333-8333-333333333333'
const ISO = '2026-12-13T08:00:00.000Z'

let server
let api
const seenPaths = []
let salesComplete = true

before(async () => {
  server = createServer((req, res) => {
    seenPaths.push(new URL(req.url, 'http://127.0.0.1').pathname)
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url.startsWith('/v1/owner/bars?') || req.url === '/v1/owner/bars') {
      res.end(JSON.stringify({ ok: true, bars: [{
        key_id: 'bar-link-1', authority_id: AUTHORITY, business_id: BUSINESS,
        business_name: 'Boundary Test Bar', active: true, revoked: false, stale: false,
        last_ingested_at: ISO, max_ingested_sequence: '42'
      }] }))
      return
    }
    if (req.url.includes('/sales')) {
      res.end(JSON.stringify(salesComplete
        ? { ok: true, complete: true, stale: false,
            bar: { key_id: 'bar-link-1', business_id: BUSINESS, outlet_id: OUTLET },
            period: { from: '2026-12-01', to: '2026-12-13' },
            totals: { gross_sales: '100.00', returns: '0.00', voids: '0.00', other_corrections_signed: '0.00', net_sales: '100.00', tax: '14.00', tips: '0.00', committed_sales: 3 },
            by_day: [], transactions: [], last_ingested_at: ISO, max_ingested_sequence: '42', received_at: ISO }
        : { ok: true, complete: false, stale: true,
            bar: { key_id: 'bar-link-1', business_id: BUSINESS, outlet_id: OUTLET },
            period: { from: '2026-12-01', to: '2026-12-13' },
            totals: null, by_day: [], transactions: [], last_ingested_at: ISO, max_ingested_sequence: '42', received_at: ISO }))
      return
    }
    if (req.url.includes('/operations')) {
      res.end(JSON.stringify({ ok: true, complete: true, truncated: false, stale: false,
        bar: { key_id: 'bar-link-1', business_id: BUSINESS, outlet_id: OUTLET },
        period: { from: '2026-12-01', to: '2026-12-13' },
        summary: { stock_movement_count: 0, cashup_count: 0, submitted_variance_total: '0.00' },
        stock_movements: [], stock_lot_events: [], cashups: [],
        last_ingested_at: ISO, max_ingested_sequence: '42', received_at: ISO }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ ok: false, message: 'unexpected path' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  globalThis.__barOwnerTestUrl = `http://127.0.0.1:${server.address().port}`
  const source = readFileSync(path.join(root, 'manager-pwa/src/lib/barOwner.js'), 'utf8')
    .replace('import.meta.env.VITE_BAR_OWNER_API_URL?.trim()', 'globalThis.__barOwnerTestUrl')
  assert.notEqual(source, readFileSync(path.join(root, 'manager-pwa/src/lib/barOwner.js'), 'utf8'))
  api = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
})

after(async () => {
  server?.closeAllConnections()
  await new Promise((resolve) => server?.close(resolve))
  delete globalThis.__barOwnerTestUrl
})

test('Bar owner client only requests owner-receiver endpoints and parses projections', async () => {
  const token = 'test-token'
  const bars = await api.getBarOwnerBars(token)
  assert.equal(bars[0].business_name, 'Boundary Test Bar')
  const sales = await api.getBarOwnerSales(token, 'bar-link-1', '2026-12-01', '2026-12-13')
  assert.equal(sales.totals.net_sales, '100.00')
  assert.equal(sales.totals.committed_sales, 3)
  const operations = await api.getBarOwnerOperations(token, 'bar-link-1', '2026-12-01', '2026-12-13')
  assert.equal(operations.summary.cashup_count, 0)
  assert.ok(seenPaths.length >= 3)
  assert.ok(seenPaths.every((p) => p === '/v1/owner/bars' || p.startsWith('/v1/owner/bars/')),
    `unexpected request paths: ${seenPaths.join(', ')}`)
})

test('incomplete Bar sales projection withholds totals instead of presenting them', async () => {
  salesComplete = false
  try {
    await assert.rejects(
      api.getBarOwnerSales('test-token', 'bar-link-1', '2026-12-01', '2026-12-13'),
      /withheld/)
  } finally {
    salesComplete = true
  }
})

test('projection boundary keeps local Bar users off hosted children (narrow source invariant)', () => {
  const boundary = readFileSync(path.join(root, 'manager-pwa/src/components/BarLocalProjectionBoundary.jsx'), 'utf8')
  assert.match(boundary, /user\?\.product_family === 'hospitality_pos'/)
  assert.match(boundary, /if \(!isLocalBar\) return children/)
  assert.match(boundary, /no older cloud POS or stock records are shown/i)
})

test('/bar-owner route is wired behind the product route guard', () => {
  const app = readFileSync(path.join(root, 'manager-pwa/src/App.jsx'), 'utf8')
  assert.match(app, /<Route path="\/bar-owner" element=\{<ProductRouteGuard path="\/bar-owner"/)
  assert.match(app, /BarOwnerProjection/)
  const shell = readFileSync(path.join(root, 'manager-pwa/src/lib/productShell.js'), 'utf8')
  assert.match(shell, /RESTAURANT_ONLY_ROUTES = new Set\(\[[^\]]*'\/bar-owner'/)
})
