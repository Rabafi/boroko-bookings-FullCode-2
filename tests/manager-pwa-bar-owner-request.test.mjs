import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { parsePublishedBriefing } from '../manager-pwa/src/lib/publishedBriefing.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let server
let baseUrl
let api
let mode = 'ok'
let requestCount = 0

test('published briefing shows comparable dates, signed percentage and saved freshness', async () => {
  const [{ build }, React, { renderToStaticMarkup }] = await Promise.all([
    import('esbuild'), import('react'), import('react-dom/server')
  ])
  const bundled = await build({ entryPoints: [path.join(root, 'manager-pwa/src/components/PublishedBriefingSummary.jsx')],
    bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/jsx-runtime'] })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
  const bar = { key_id: 'bar-1', business_id: '11111111-1111-4111-8111-111111111111', outlet_id: '33333333-3333-4333-8333-333333333333' }
  const day = '2026-12-21'
  const response = { ok: true, bar, period: { from: day, to: day }, received_at: '2026-12-22T08:01:00Z', snapshot: {
    version: 1, calculation_version: 1, revision: 2, business_date: day, authority_id: '22222222-2222-4222-8222-222222222222',
    authority_epoch: 1, business_id: bar.business_id, outlet_id: bar.outlet_id, source_watermark: 42,
    currency: 'BWP', timezone: 'Africa/Gaborone', published_at: '2026-12-22T08:00:00Z', count: 2, average_cents: 14000,
    amounts: { gross_sales: 28000, returns: 1000, net_recorded_sales: 27000, tax: 3000, tips: 500 },
    coverage: { closed_shift_windows: true, comparable_weekdays: 4, expense: false, profit: false },
    comparison: { days: ['2026-12-14', '2026-12-07', '2026-11-30', '2026-11-23'].map(date => ({ date, netCents: 30000 })),
      medianCents: 30000, deltaCents: -3000, percentBps: -1000 }
  } }
  const projection = parsePublishedBriefing(response)
  assert.ok(projection)
  const html = renderToStaticMarkup(React.createElement(module.exports.default, { projection, stale: true }))
  for (const expected of ['-10.00%', '2026-12-14', '2026-11-23', 'BWP 300.00', 'Average completed sale (gross)', 'Saved copy · Last received']) {
    assert.ok(html.includes(expected), expected)
  }
  const smallBaseline = parsePublishedBriefing({ ...response, snapshot: { ...response.snapshot, comparison: {
    days: response.snapshot.comparison.days.map(day => ({ ...day, netCents: 50 })), medianCents: 50, deltaCents: 26950, percentBps: null
  } } })
  assert.ok(smallBaseline)
  assert.match(renderToStaticMarkup(React.createElement(module.exports.default, { projection: smallBaseline, stale: false })), /Percentage unavailable/)
})

before(async () => {
  server = createServer((req, res) => {
    requestCount += 1
    if (mode === 'stall-headers') {
      const timer = setTimeout(() => { if (!res.destroyed) res.end(JSON.stringify({ ok: true, bars: [] })) }, 5000)
      res.on('close', () => clearTimeout(timer))
      return
    }
    if (mode === 'stall-body') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"ok":true,')
      return
    }
    if (mode === 'oversized') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(`{"ok":true,"bars":[]} ${' '.repeat(1_000_001)}`)
      return
    }
    if (mode === 'stall-body') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"ok":true,')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, bars: [] }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  globalThis.__barOwnerTestUrl = baseUrl
  let source = await readFile(path.join(root, 'manager-pwa/src/lib/barOwner.js'), 'utf8')
  source = source.replace("'./publishedBriefing.js'", JSON.stringify(pathToFileURL(path.join(root, 'manager-pwa/src/lib/publishedBriefing.js')).href))
  source = source.replace('import.meta.env.VITE_BAR_OWNER_API_URL?.trim()', 'globalThis.__barOwnerTestUrl')
  // Leave time for the real 1 MB response under database/build load.
  source = source.replace('const REQUEST_TIMEOUT_MS = 12_000', 'const REQUEST_TIMEOUT_MS = 1_500')
  assert.notEqual(source, await readFile(path.join(root, 'manager-pwa/src/lib/barOwner.js'), 'utf8'), 'the Vite API URL must be substituted in this Node HTTP test')
  api = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
})

after(async () => {
  server?.closeAllConnections()
  await new Promise((resolve) => server?.close(resolve))
  delete globalThis.__barOwnerTestUrl
})

test('owner request deadline settles stalled response headers independently of fetch abort', async () => {
  mode = 'stall-headers'
  await assert.rejects(api.getBarOwnerBars('test-token'), /timed out/)
  mode = 'ok'
})

test('owner request deadline settles a stalled response body independently of reader cancellation', async () => {
  mode = 'stall-body'
  await assert.rejects(api.getBarOwnerBars('test-token'), /timed out/)
  mode = 'ok'
})

test('already-aborted callers do not start a network request', async () => {
  const beforeCount = requestCount
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(api.getBarOwnerBars('test-token', controller.signal), { name: 'AbortError' })
  assert.equal(requestCount, beforeCount)
})

test('caller cancellation interrupts a stalled body promptly', async () => {
  const controller = new AbortController()
  mode = 'stall-body'
  const pending = api.getBarOwnerBars('test-token', controller.signal)
  setTimeout(() => controller.abort(), 20)
  await assert.rejects(pending, { name: 'AbortError' })
  mode = 'ok'
})

test('oversized owner responses are rejected at the byte bound', async () => {
  mode = 'oversized'
  await assert.rejects(api.getBarOwnerBars('test-token'), /1 MB limit/)
  mode = 'ok'
})

test('a timed-out request does not poison a subsequent request', async () => {
  mode = 'stall-body'
  await assert.rejects(api.getBarOwnerBars('test-token'), /timed out/)
  mode = 'ok'
  assert.deepEqual(await api.getBarOwnerBars('test-token'), [])
})
