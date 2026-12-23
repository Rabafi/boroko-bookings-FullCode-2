import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

test('local slow-mover review respects scope, window and refresh', { timeout: 60000 }, async t => {
  const entry = `
    import React, {useState} from 'react'; import {createRoot} from 'react-dom/client';
    import Review from './src/renderer/src/components/hospitality-pos/bar-local/LocalSlowMoverReview.jsx';
    const product = '12345678-1234-4234-8234-123456789012';
    window.calls=[]; window.scenario='normal';
    window.api={barLocal:{query:async (name, filters)=>{
      const outlet=filters.outlet_id; const mode=window.scenario;
      window.calls.push({name,filters:{...filters}});
      if(mode==='delay' && name==='reports.slow_movers') await new Promise(resolve=>{window.releaseOld=resolve});
      const scope={business_id:'business',outlet_id:outlet,actor_staff_id:'staff',device_id:'device'};
      if(mode==='wrong-scope' && name==='stock.list') scope.outlet_id='other';
      const asOf=new Date().toISOString();
      const common={scope,complete:true,unavailable:[],pagination:{has_more:false},
        snapshot_watermark:mode==='stale' && name==='stock.list' ? 8 : 7};
      if(name==='reports.slow_movers') return {...common,as_of:asOf,days:filters.days,
        data:[{product_id:product,on_hand:'4',last_sold_at:new Date(Date.now()-100*86400000).toISOString()}]};
      if(name==='stock.list') return {...common,data:[{product_id:product,name:'Candidate '+outlet,
        quantity:'4',unit:'bottle',active:true,track_stock:true,version:2}]};
      throw Error('Unexpected query');
    }}};
    function App(){const [outlet,setOutlet]=useState('north'); return <>
      <button onClick={()=>setOutlet('south')}>Switch outlet</button>
      <Review businessId="business" outletId={outlet} actorStaffId="staff"/>
    </>}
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
  const page = await browser.newPage({ viewport: { width: 900, height: 760 } })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByText('Candidate north').waitFor()
  assert.match(await page.getByText(/4 bottle/).innerText(), /last direct sale\/return record/)
  await page.getByLabel('Review window').selectOption('90')
  await page.getByText('Candidate north').waitFor()
  assert.equal((await page.evaluate(() => window.calls.filter(x => x.name === 'reports.slow_movers').at(-1))).filters.days, 90)
  await page.evaluate(() => { window.scenario = 'stale' })
  await page.getByRole('button', { name: 'Refresh review' }).click()
  await page.getByRole('alert').getByText(/Stock changed during the review/).waitFor()
  assert.equal(await page.getByText('Candidate north').count(), 0)
  await page.evaluate(() => { window.scenario = 'wrong-scope' })
  await page.getByRole('button', { name: 'Refresh review' }).click()
  await page.getByRole('alert').getByText(/incomplete or outside this session/).waitFor()
  await page.evaluate(() => { window.scenario = 'normal' })
  await page.getByRole('button', { name: 'Refresh review' }).click()
  await page.getByText('Candidate north').waitFor()
  await page.evaluate(() => { window.scenario = 'delay' })
  await page.getByRole('button', { name: 'Refresh review' }).click()
  await page.waitForFunction(() => typeof window.releaseOld === 'function')
  const priorNorthReads = await page.evaluate(() => window.calls.filter(x => x.name === 'stock.list' && x.filters.outlet_id === 'north').length)
  await page.evaluate(() => { window.scenario = 'normal' })
  await page.getByRole('button', { name: 'Switch outlet' }).click()
  await page.getByText('Candidate south').waitFor()
  await page.evaluate(() => window.releaseOld())
  await page.waitForFunction(previous => window.calls.filter(x => x.name === 'stock.list' && x.filters.outlet_id === 'north').length > previous, priorNorthReads)
  assert.equal(await page.getByText('Candidate north').count(), 0)
  assert.equal(await page.getByText('Candidate south').count(), 1)
})
