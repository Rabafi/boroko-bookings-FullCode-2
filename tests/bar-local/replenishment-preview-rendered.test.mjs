import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

test('planned replenishment preview rechecks scope, supplier and watermark without ordering', { timeout: 90000 }, async t => {
  const entry = `
    import React, {useState} from 'react'; import {createRoot} from 'react-dom/client';
    import {MemoryRouter} from 'react-router';
    import {AuthContext, SettingsContext, AccessContext} from './src/renderer/src/app-context.jsx';
    import Suggestions from './src/renderer/src/components/restaurant/RestaurantPurchaseSuggestions.jsx';
    const business='11111111-1111-4111-8111-111111111111', north='22222222-2222-4222-8222-222222222222';
    const south='99999999-9999-4999-8999-999999999999', actor='33333333-3333-4333-8333-333333333333';
    const product='55555555-5555-4555-8555-555555555555', supplier='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const lot='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    window.calls=[]; window.mode='normal'; window.outlet=north;
    window.api={barLocal:{
      readHposMenu:async()=>({rows:[]}), command:async request=>{window.calls.push({command:request});throw Error('Unexpected command')},
      getControlRecovery:async()=>null, setControlRecovery:async()=>{}, clearControlRecovery:async()=>{},
      getOpenIntents:async()=>[], retryOperation:async()=>{throw Error('Unexpected retry')},
      query:async (name,filters)=>{
        const mode=window.mode, outlet=window.outlet;
        window.calls.push({name,outlet});
        if(mode==='delay' && name==='stock.replenishment') await new Promise(resolve=>{window.releaseOld=resolve});
        const version=mode==='supplier'?3:2, watermark=mode==='watermark'?10:9;
        const data={
          'stock.replenishment':{rows:[{product_id:product,name:'Fixture drink',unit:'bottle',on_hand:'8',net_demand_units:'0',inbound_confirmed_units:'0',positive_demand_days:0}],
            trading_days:0,horizon_days:14,inbound_state:'known',window_start:'2026-11-24',window_end:'2026-12-21',as_of_date:'2026-12-22'},
          'stock.list':[{product_id:product,name:'Fixture drink',unit:'bottle',active:true,track_stock:true,quantity:'8',reorder_level:'12',version:4,product_version:3}],
          'stock.lot_balances':[{lot_id:lot,product_id:product,sale_eligible:true,expires_on:null,remaining_quantity:'8'}],
          'purchase_orders.list':[],
          'suppliers.list':[{supplier_id:supplier,name:'Fixture supplier',active:true,version}],
          'supplier_items.list':[{product_id:product,supplier_id:supplier,supplier_name:'Fixture supplier',supplier_active:true,
            supplier_version:version,product_version:3,version:4,last_unit_cost:'2.50'}]
        }[name];
        if(!data) throw Error('Unexpected query '+name);
        return {data,complete:true,unavailable:[],pagination:{has_more:false},snapshot_watermark:watermark,
          scope:{business_id:business,outlet_id:outlet,actor_staff_id:actor}};
      }
    }};
    function App(){const [outlet,setOutlet]=useState(north);
      const settings={authority_mode:'bar_local',authority_id:'11111111-1111-4111-8111-111111111111',authority_epoch:1,
        lodge_id:business,outlet_id:outlet,device_id:'44444444-4444-4444-8444-444444444444',currency:'BWP'};
      return <><button onClick={()=>{window.outlet=south;setOutlet(south)}}>Switch outlet</button>
        <AuthContext.Provider value={{user:{id:actor,role:'manager'}}}><SettingsContext.Provider value={{settings}}>
          <AccessContext.Provider value={{capabilities:{'inventory.manage':true},role:'manager'}}>
            <MemoryRouter><Suggestions/></MemoryRouter>
          </AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider></>}
    createRoot(document.getElementById('root')).render(<App/>);
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><html><div id="root"></div><script>${bundle.outputFiles[0].text}</script></html>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
    .find(candidate => candidate && existsSync(candidate))
  const browser = await chromium.launch({ headless: true, executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => process.stderr.write(`Rendered fixture error: ${error.message}\n`))
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  await page.goto(origin)
  const include = page.getByRole('checkbox', { name: 'Include Fixture drink at planned quantity' })
  const select = async () => {
    await page.getByLabel('Target quantity for Fixture drink').fill('36')
    await page.getByLabel('Pack size for Fixture drink').fill('12')
    await include.check()
  }
  const review = page.getByRole('button', { name: 'Review planned quantities' })
  const heading = page.getByRole('heading', { name: 'Review planned purchase draft' })
  try { await select() } catch (error) {
    throw new Error(`Preview fixture did not load: ${(await page.locator('body').innerText()).slice(0, 2000)}`, { cause: error })
  }
  await review.click()
  await heading.waitFor()
  assert.match(await page.getByRole('region', { name: 'Planned purchase draft preview' }).innerText(), /gap 28 bottle/)
  await page.getByRole('button', { name: 'Close preview' }).click()
  for (const mode of ['supplier', 'watermark']) {
    await page.evaluate(value => { window.mode = value }, mode)
    await review.click()
    await page.getByRole('alert').getByText(/changed|refresh/i).waitFor()
    assert.equal(await heading.count(), 0)
    await page.evaluate(() => { window.mode = 'normal' })
  }
  await page.evaluate(() => { window.mode = 'delay' })
  await review.click()
  await page.waitForFunction(() => typeof window.releaseOld === 'function')
  await page.evaluate(() => { window.mode = 'normal' })
  await page.getByRole('button', { name: 'Switch outlet' }).click()
  await page.getByLabel('Target quantity for Fixture drink').waitFor()
  const priorLotReads = await page.evaluate(() => window.calls.filter(call => call.name === 'stock.lot_balances').length)
  await page.evaluate(() => window.releaseOld())
  await page.waitForFunction(previous => window.calls.filter(call => call.name === 'stock.lot_balances').length > previous, priorLotReads)
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)))
  assert.equal(await heading.count(), 0)
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.command).length), 0)
})
