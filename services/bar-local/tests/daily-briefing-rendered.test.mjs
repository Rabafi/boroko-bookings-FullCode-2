import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import { renderedFixtureLifecycle } from '../../../tests/bar-local/fixtures/rendered-fixture-lifecycle.mjs'

test('Today displays scoped sales controls only for authorized report users', { timeout: 120000 }, async (t) => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client'; import {MemoryRouter,useLocation} from 'react-router';
    import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
    import Hub from './src/renderer/src/components/hospitality-pos/HposManageHub.jsx';
    const scope={business_id:'business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device',role:'manager'};
    const allowed=location.search!=='?denied'; const critical=location.search==='?critical'; window.calls=[];
    window.api={barLocal:{query:async(name,filters={})=>{window.calls.push(name);let data;
    if(name==='bootstrap')data={business:{id:'business',currency:'BWP',timezone:'Africa/Gaborone'},settings:{timezone:{value:'Africa/Gaborone',version:2},currency:{value:'BWP',version:2}}};
      else if(name==='reports.sales_controls')data=filters.from?{dataset_complete:true,from:filters.from,to:filters.to,gross_sales:30,returns:5,net_recorded_sales:25,tax:2,tips:1,completed_sale_count:2}:{dataset_complete:true,to:'2026-01-01'};
      else if(name==='reports.cashup')data={close_of_night:{projection_complete:true,business_id:'business',outlet_id:'outlet',
        business_date:'2025-12-31',snapshot_watermark:12,report_state:'manager_reviews_complete',cash_model:'personal',
        counts:{pending_manager_reviews:0,missing_personal_cashups:0,open_shifts:0,unattributed_shared_cash:0,cashups:1},
        cashups:[{cashup_id:'count',status:'approved',independent_review:true,counted_cash:'9.50',expected_cash:'10.00',variance:'-0.50'}]}};
      else data=[];
      return {data,scope,complete:true,unavailable:[],pagination:{has_more:false},snapshot_watermark:12,as_of:'2026-01-01T12:00:00Z'};
    },getStatus:async()=>({adapter:{authority:{business_id:'business',active_outlet_id:'outlet',
      authority_id:'11111111-1111-4111-8111-111111111111',authority_epoch:1}},session:{staff:{id:'staff'}}}),
      getOpenIntents:async()=>critical?[{command:'sale.commit',operation_id:'fixture-op'}]:[]}};
    if(location.search==='?comparison')window.api.barLocal.dailyBriefing=async()=>({
      scope,businessDate:'2025-12-31',currency:'BWP',timezone:'Africa/Gaborone',count:2,averageCents:14000,
      amounts:{net_recorded_sales:28000,returns:0,tax:0,tips:0},
      comparison:{medianCents:40000,deltaCents:-12000,percentBps:-3000,
        days:['2025-12-24','2025-12-17','2025-12-10','2025-12-03'].map(date=>({date,netCents:40000}))}
    });
    function RouteProbe(){const location=useLocation();return <output data-testid="route">{location.pathname+location.search}</output>}
    createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:'staff',localAuthority:true}}}>
      <SettingsContext.Provider value={{settings:{authority_mode:'bar_local',property_type:'bar',lodge_id:'business',outlet_id:'outlet'}}}>
      <AccessContext.Provider value={{capabilities:{'pos.reports':allowed,'pos.cashup':location.search==='?cash'}}}><Hub/></AccessContext.Provider>
      </SettingsContext.Provider></AuthContext.Provider><RouteProbe/></MemoryRouter>);
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const baseCss = await postcss([tailwindcss(), autoprefixer()]).process(readFileSync('src/renderer/src/index.css', 'utf8'), { from: 'src/renderer/src/index.css' })
  const posCss = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><html data-product="hospitality-pos"><style>${baseCss.css}\n${posCss}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script></html>`))
  const lifecycle = renderedFixtureLifecycle(t, server, { closeTimeoutMs: 15000 })
  t.signal.throwIfAborted()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.signal.throwIfAborted()
  // Own the browser process so a hung Chrome shutdown can be terminated
  // without touching any other browser or masking the test assertions.
  const browserHost = await chromium.launchServer({ host: '127.0.0.1', headless: true, timeout: 15000,
    args: ['--disable-background-networking'], executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  const closeBrowser = async () => {
    let timer
    try {
      await Promise.race([browserHost.close(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Owned browser close timed out')), 5000)
      })])
    } catch { await browserHost.kill() }
    finally { clearTimeout(timer) }
  }
  let browser
  try { browser = await chromium.connect(browserHost.wsEndpoint(), { timeout: 15000 }) }
  catch (error) { await browserHost.kill(); throw error }
  await lifecycle.setBrowser({ close: closeBrowser })
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(10000)
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  try {
  await page.goto(origin)
  try { await page.getByText('Sales briefing · 2025-12-31').waitFor({ timeout: 8000 }) }
  catch (error) {
    console.error('Briefing fixture diagnostics', await page.locator('body').innerText(), await page.evaluate(() => window.calls), pageErrors)
    throw error
  }
  await page.getByText(/Recorded sales after returns BWP 25.00/).waitFor()
  if (process.env.BAR_GUIDE_CAPTURE_DIR) {
    await page.locator('[aria-label="Today"]').screenshot({ path: `${process.env.BAR_GUIDE_CAPTURE_DIR}/today-sales-briefing.png` })
  }
  await page.getByRole('button', { name: 'Review sales', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Review sales', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="route"]')?.textContent === '/hpos/reports?briefingDate=2025-12-31')
  assert.equal(await page.getByTestId('route').textContent(), '/hpos/reports?briefingDate=2025-12-31')
  await page.goto(origin + '?critical')
  await page.getByRole('heading', { name: 'Unresolved payments' }).waitFor()
  await page.getByText('Sales briefing · 2025-12-31').waitFor()
  assert.equal(await page.evaluate(() => !!(document.querySelector('[aria-label="Unresolved payments"]')
    .compareDocumentPosition([...document.querySelectorAll('strong')].find(e=>e.textContent.includes('Sales briefing'))) & Node.DOCUMENT_POSITION_FOLLOWING)), true)
  await page.goto(origin + '?denied')
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor()
  assert.equal(await page.getByText(/Sales briefing ·/).count(), 0)
  assert.equal(await page.evaluate(() => window.calls.includes('reports.sales_controls')), false)
  await page.goto(origin + '?cash')
  await page.getByText('Reviewed cash difference BWP -0.50 · 1 reviewed count(s)').waitFor()
  assert.equal(await page.evaluate(() => window.calls.includes('reports.cashup')), true)
  if (process.env.BAR_CASH_BRIEFING_CAPTURE) {
    await page.locator('[aria-label="Today"]').screenshot({ path: process.env.BAR_CASH_BRIEFING_CAPTURE })
  }
  await page.goto(origin + '?comparison')
  await page.getByText('Four comparable weekdays · Median BWP 400.00').click()
  await page.getByText(/BWP 120.00 below median · 30.00%/).waitFor()
  if (process.env.BAR_BRIEFING_COMPARISON_CAPTURE) {
    await page.locator('[aria-label="Today"]').screenshot({ path: process.env.BAR_BRIEFING_COMPARISON_CAPTURE })
  }
  await page.getByRole('button', { name: '2025-12-17 · BWP 400.00' }).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="route"]')?.textContent === '/hpos/reports?briefingDate=2025-12-17')
  assert.deepEqual(pageErrors, [], 'Briefing must render without browser exceptions')
  } catch (error) {
    console.error('Today briefing assertion failed:', error)
    throw error
  } finally {
    await page.close().catch(() => {})
  }
})
