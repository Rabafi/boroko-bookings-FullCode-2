import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const business = '11111111-1111-4111-8111-111111111111'
const authority = '22222222-2222-4222-8222-222222222222'
const outlet = '33333333-3333-4333-8333-333333333333'
const link = { key_id: 'bar-1', authority_id: authority, business_id: business, business_name: 'Fictional Bar',
  active: true, revoked: false, stale: false, last_ingested_at: '2026-12-22T08:01:00Z', max_ingested_sequence: '42' }
function publication(day, revision) {
  return { ok: true, bar: { key_id: link.key_id, business_id: business, outlet_id: outlet },
    period: { from: day, to: day }, received_at: '2026-12-22T08:01:00Z', snapshot: {
      version: 1, calculation_version: 1, revision, authority_id: authority, authority_epoch: 1,
      business_id: business, outlet_id: outlet, business_date: day, source_watermark: 40 + revision,
      currency: 'BWP', timezone: 'Africa/Gaborone', published_at: '2026-12-22T08:00:00Z', count: 2, average_cents: 7500,
      amounts: { gross_sales: 15000, returns: 2000, net_recorded_sales: 13000, tax: 0, tips: 0 },
      coverage: { closed_shift_windows: true, comparable_weekdays: 0, expense: false, profit: false }, comparison: null } }
}

test('briefing refresh and reconnect retain verified data and cancel obsolete scopes', { timeout: 120000 }, async t => {
  let executablePath
  for (const candidate of [process.env.PWA_TEST_CHROMIUM_PATH, chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].filter(Boolean)) {
    try { await access(candidate); executablePath = candidate; break } catch { /* next installed browser */ }
  }
  if (!executablePath) { t.skip('A local Chromium browser is required.'); return }
  let mode = 'initial', count = 0, salesCount = 0, operationsCount = 0, heldResponse, browser
  const api = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('access-control-allow-headers', 'authorization,content-type')
    res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS')
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><div id="root"></div>'); return }
    const send = (body, status = 200) => { if (!res.destroyed) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) } }
    if (url.pathname.endsWith('/v1/login')) return send({ ok: true, token: 'fixture-token-'.repeat(5), email: 'owner@example.test' })
    if (url.pathname.endsWith('/v1/owner/bars')) return send({ ok: true, bars: [mode === 'relink'
      ? { ...link, business_id: '44444444-4444-4444-8444-444444444444', authority_id: '55555555-5555-4555-8555-555555555555', business_name: 'Rebound Bar' } : link] })
    if (url.pathname.endsWith('/sales') || url.pathname.endsWith('/operations')) {
      const sales = url.pathname.endsWith('/sales')
      if (sales) salesCount++; else operationsCount++
      if (mode === 'relink') return send({ ok: false, error: 'Fixture unavailable' }, 503)
      const period = { from: url.searchParams.get('from'), to: url.searchParams.get('to') }
      const bar = { key_id: link.key_id, business_id: business, outlet_id: outlet }
      const common = { ok: true, complete: true, stale: false, bar, period, received_at: '2026-12-22T08:01:00Z',
        last_ingested_at: '2026-12-22T08:01:00Z', max_ingested_sequence: '42' }
      return send(sales ? { ...common, totals: { gross_sales: '111.00', returns: '0.00', voids: '0.00',
        other_corrections_signed: '0.00', net_sales: '111.00', committed_sales: 1, tax: '0.00', tips: '0.00' },
        by_day: [{ business_date: period.to, gross_sales: '111.00', signed_adjustments: '0.00', net_sales: '111.00', committed_sales: 1 }], transactions: [] }
        : { ...common, truncated: false, summary: { stock_movement_count: 0, cashup_count: 0, submitted_variance_total: '0.00' },
          stock_movements: [], stock_lot_events: [], cashups: [] })
    }
    if (url.pathname.endsWith('/briefing')) {
      count++
      const day = url.searchParams.get('date')
      if (mode === 'hold') { heldResponse = () => send(publication(day, 9)); return }
      if (mode === 'fail' || mode === 'relink') return send({ ok: false, error: 'Fixture unavailable' }, 503)
      return send(publication(day, mode === 'new' ? 3 : mode === 'old' ? 1 : 2))
    }
    send({ ok: false, error: 'Fixture unavailable' }, 503)
  })
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${api.address().port}`
  try {
    const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
      import View from './src/components/BarOwnerProjection.jsx'; createRoot(document.getElementById('root')).render(<View/>);`,
      loader: 'jsx', resolveDir: root }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
      define: { 'import.meta.env.VITE_BAR_OWNER_API_URL': JSON.stringify(origin),
        __BOROKO_APP_VERSION__: '"1.5.8"', __BOROKO_APP_BUILD_ID__: '"fixture"' }, logLevel: 'silent' })
    browser = await chromium.launch({ executablePath, headless: true,
      args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'] })
    const page = await browser.newPage()
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await page.goto(origin)
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const form = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Owner sign-in' }) })
    await form.getByLabel('Email').fill('owner@example.test')
    await form.getByLabel('Password').fill('fixture-password-123')
    await form.getByRole('button', { name: 'Sign in', exact: true }).click()
    const section = page.locator('section[aria-labelledby="published-briefing-title"]')
    await section.getByText('Revision 2', { exact: false }).waitFor()
    await page.getByText('111.00', { exact: false }).first().waitFor()
    const refresh = section.getByRole('button', { name: 'Refresh briefing' })
    mode = 'new'; await refresh.click()
    await section.getByText('Revision 3', { exact: false }).waitFor()
    mode = 'fail'; await refresh.click()
    await section.getByRole('status').getByText('The briefing could not be refreshed.', { exact: false }).waitFor()
    await section.getByText('Revision 3', { exact: false }).waitFor()
    await section.getByText('Saved copy · Last received', { exact: false }).waitFor()
    const beforeOnline = count
    mode = 'old'; await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await section.getByRole('status').getByText('An older or conflicting briefing was ignored.', { exact: false }).waitFor()
    assert.equal(count, beforeOnline + 1)
    await section.getByText('Revision 3', { exact: false }).waitFor()
    mode = 'hold'; await refresh.click()
    await page.waitForFunction(() => !!document.querySelector('button[disabled]'))
    for (let i = 0; !heldResponse && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.ok(heldResponse, 'the old scope request started')
    mode = 'initial'
    await page.getByLabel('To', { exact: true }).fill('2026-12-21')
    await section.getByText('Revision 2', { exact: false }).waitFor()
    heldResponse()
    await page.waitForTimeout(150)
    assert.equal(await section.getByText('Revision 9', { exact: false }).count(), 0)
    await section.getByText('Revision 2', { exact: false }).waitFor()
    const beforeSales = salesCount, beforeOperations = operationsCount
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await page.getByText('Showing the last verified sales report', { exact: false }).waitFor()
    await page.getByText('Showing the last verified stock and cash-up report', { exact: false }).waitFor()
    await section.getByText('Saved copy · Last received', { exact: false }).waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.getByText('Showing the last verified sales report', { exact: false }).waitFor({ state: 'hidden' })
    assert.ok(salesCount > beforeSales && operationsCount > beforeOperations, 'reconnect rechecks both reports')
    mode = 'relink'
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.getByText('Rebound Bar', { exact: true }).first().waitFor()
    await page.getByText('Stock and cash-up report unavailable:', { exact: false }).waitFor()
    assert.equal(await page.getByText('111.00', { exact: false }).count(), 0, 'reused link cannot expose old business figures')
  } finally {
    if (browser) await browser.close()
    api.closeAllConnections()
    await new Promise(resolve => api.close(resolve))
  }
})
