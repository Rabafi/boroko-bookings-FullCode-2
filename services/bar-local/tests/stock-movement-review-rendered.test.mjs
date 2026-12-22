import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const entry = `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {MemoryRouter} from 'react-router';
import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
import HposStock from './src/renderer/src/components/hospitality-pos/HposStock.jsx';
const outletId='22222222-2222-4222-8222-222222222222';
const scope={business_id:'business',outlet_id:outletId,actor_staff_id:'staff',device_id:'device'};
const end='2026-12-22T12:00:00Z';
const rows=Array.from({length:20},(_,i)=>({id:'movement-'+i,item_id:'product',operation_id:'sale-'+i,
  movement_type:'sale.depletion',quantity:'-1',created_at:new Date(Date.parse(end)-(20-i)*86400000).toISOString()}));
rows.push({id:'large',item_id:'product',operation_id:'large-sale',movement_type:'sale.depletion',quantity:'-4',created_at:end});
const product={id:'product',product_id:'product',name:'Fixture Water',category:'Drinks',unit:'bottle',track_stock:true,active:true,
  current_stock:'20',quantity:'20',stock_version:2,product_version:1,version:2,outlet_id:outletId};
const outlet={id:outletId,name:'Main Bar',type:'beverage',is_active:true};
const bridge={readHposMenu:async kind=>({complete:true,rows:kind==='stock'?[product]:kind==='outlets'?[outlet]:[],groups:[]}),
 getOpenIntents:async()=>[],query:async name=>({scope,complete:true,unavailable:[],snapshot_watermark:4,as_of:end,pagination:{has_more:false},
 data:name==='bootstrap'?{business:{id:'business',timezone:'UTC'},settings:{timezone:{value:'UTC'}}}:
 name==='stock.list'?[product]:name==='stock.history'?rows:[]}),command:()=>{throw Error('Mutation forbidden')}};
window.api={barLocal:bridge};
createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:'staff',localAuthority:true}}}>
 <SettingsContext.Provider value={{settings:{id:'business',lodge_id:'business',outlet_id:outletId,authority_mode:'bar_local',hospitality_mode:'bar_only',currency:'BWP'}}}>
 <AccessContext.Provider value={{capabilities:{'inventory.view':true,'inventory.manage':true},allowedOutletIds:null}}><HposStock/></AccessContext.Provider>
 </SettingsContext.Provider></AuthContext.Provider></MemoryRouter>);
`

test('read-only stock movement review shows the baseline and source evidence', { timeout: 60000 }, async t => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const css = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><html data-product="hospitality-pos"><style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script></html>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || undefined })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByLabel('Read-only movement history').selectOption('product')
  await page.getByRole('dialog', { name: 'Movement history' }).waitFor()
  await page.getByRole('button', { name: 'Review movement evidence' }).click()
  await page.getByText('Earlier median 1 bottle across 20 operations on 20 posting dates.').waitFor()
  assert.match(await page.locator('body').innerText(), /large-sale/)
  if (process.env.BAR_MOVEMENT_REVIEW_CAPTURE) await page.getByRole('dialog', { name: 'Movement history' })
    .screenshot({ path: process.env.BAR_MOVEMENT_REVIEW_CAPTURE })
})
