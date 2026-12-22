import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

test('daily count sheets hide reasons from counters and retry the original operation', { timeout: 60000 }, async (t) => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import Sheet from './src/renderer/src/components/hospitality-pos/bar-local/DailyCountSheet.jsx';
    import Review from './src/renderer/src/components/hospitality-pos/bar-local/DailyCountShortlist.jsx';
    const scope={business_id:'business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device',role:'manager'};
    window.requests=[];
    window.api={barLocal:{
      query:async name=>({scope,complete:true,unavailable:[],pagination:{has_more:false},snapshot_watermark:3,
        data:name==='stock.daily_count_sheet'
          ? {date:'2026-12-22',available:true,items:[{product_id:'product',name:'Fictional tonic',unit:'bottle',expected_stock_version:4}]}
          : {date:'2026-12-22',available:true,source_revision:'3',item_limit:10,configured_limit:10,setting_version:1,
            items:[{product_id:'product',name:'Fictional tonic',unit:'bottle',reason:null,status:'open'}]}}),
      command:async request=>{window.requests.push(request);if(window.requests.length===1)throw Error('Interrupted');
        return {ok:true,outcome:'committed_local'}}
    }};
    createRoot(document.getElementById('root')).render(<><Sheet outletId="outlet" actorStaffId="staff"/>
      <Review outletId="outlet" actorStaffId="staff" canManageSettings={true}/></>);
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><html><style>body{font:16px Arial;background:#f6f3ef;color:#33232b;max-width:760px;margin:24px auto}button,input{font:inherit;margin:4px;padding:8px}section{background:white}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script></html>`))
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
  await page.getByRole('heading', { name: 'Daily blind count sheet' }).waitFor()
  await page.getByText('Awaiting count').waitFor()
  assert.equal(await page.getByText(/Current value|Recorded stock|Expected quantity:/i).count(), 0)
  if (process.env.BAR_DAILY_COUNT_CAPTURE) await page.locator('#root').screenshot({ path: process.env.BAR_DAILY_COUNT_CAPTURE })
  await page.getByRole('button', { name: 'Fictional tonic · bottle' }).click()
  await page.getByLabel(/Physical quantity/).fill('8')
  await page.getByRole('button', { name: 'Record physical count' }).click()
  await page.getByRole('button', { name: 'Retry saved count' }).click()
  await page.getByText('Count recorded. Any variance needs separate review.').waitFor()
  const requests = await page.evaluate(() => window.requests)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
  assert.equal(requests[0].payload.lines[0].expected_stock_version, 4)
})
