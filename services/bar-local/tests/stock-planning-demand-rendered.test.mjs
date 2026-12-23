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

const entry = `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {MemoryRouter} from 'react-router';
import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
import Suggestions from './src/renderer/src/components/restaurant/RestaurantPurchaseSuggestions.jsx';
const scope={business_id:'11111111-1111-4111-8111-111111111111',outlet_id:'22222222-2222-4222-8222-222222222222',actor_staff_id:'33333333-3333-4333-8333-333333333333'};
const product='55555555-5555-4555-8555-555555555555', lot='66666666-6666-4666-8666-666666666666';
window.calls=[];
window.api={barLocal:{readHposMenu:async()=>({rows:[],complete:true}),getControlRecovery:async()=>null,
 setControlRecovery:async()=>{throw Error('Unexpected write')},clearControlRecovery:async()=>{throw Error('Unexpected write')},
 getOpenIntents:async()=>[],retryOperation:async()=>{throw Error('Unexpected retry')},command:async()=>{throw Error('Unexpected write')},
 query:async(name)=>{window.calls.push(name);let data=[];
 if(name==='stock.list')data=[{product_id:product,name:'Sample water',track_stock:true,active:true,quantity:'4',reorder_level:'5',unit:'bottle',version:4,product_version:2}];
 if(name==='stock.lot_balances')data=[{lot_id:lot,product_id:product,remaining_quantity:'4',sale_eligible:true,expires_on:null}];
 if(name==='stock.replenishment')data={rows:[{product_id:product,name:'Sample water',unit:'bottle',on_hand:'4',net_demand_units:'12',inbound_confirmed_units:'0',positive_demand_days:4}],trading_days:4,horizon_days:14,inbound_state:'known',window_start:'2026-11-24',window_end:'2026-12-21',as_of_date:'2026-12-22'};
 return {data,scope,complete:true,unavailable:[],pagination:{has_more:false},snapshot_watermark:9};}}};
createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:scope.actor_staff_id,localAuthority:true}}}>
<SettingsContext.Provider value={{settings:{authority_mode:'bar_local',property_type:'bar',lodge_id:scope.business_id,outlet_id:scope.outlet_id,currency:'BWP'}}}>
<AccessContext.Provider value={{capabilities:{'inventory.manage':true}}}><Suggestions/></AccessContext.Provider>
</SettingsContext.Provider></AuthContext.Provider></MemoryRouter>);`

test('local replenishment shows recorded demand without claiming a forecast', { timeout: 90000 }, async t => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const css = await postcss([tailwindcss(), autoprefixer()]).process(readFileSync('src/renderer/src/index.css', 'utf8'), { from: 'src/renderer/src/index.css' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><style>${css.css}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  const lifecycle = renderedFixtureLifecycle(t, server, { closeTimeoutMs: 15000 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const host = await chromium.launchServer({ host: '127.0.0.1', headless: true, args: ['--disable-background-networking'],
    executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || undefined })
  const close = async () => {
    let timer
    try {
      await Promise.race([host.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Owned browser close timed out')), 5000) })])
    } catch { await host.kill() } finally { clearTimeout(timer) }
  }
  await lifecycle.setBrowser({ close })
  const browser = await chromium.connect(host.wsEndpoint())
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByText(/Recorded net sale depletion 12 bottle · 4 day\(s\) with sale depletion/).waitFor({ timeout: 12000 })
    .catch(async error => { console.error('Planning fixture:', await page.locator('body').innerText(), await page.evaluate(() => window.calls)); throw error })
  await page.getByText(/Forecast unavailable · Open-day and stockout coverage is unverified/).waitFor()
  assert.ok((await page.evaluate(() => window.calls)).includes('stock.replenishment'))
  if (process.env.BAR_STOCK_PLANNING_CAPTURE) {
    await page.getByRole('heading', { name: 'Plan replenishment' }).locator('../..').locator('..')
      .screenshot({ path: process.env.BAR_STOCK_PLANNING_CAPTURE })
  }
  await page.close()
})
