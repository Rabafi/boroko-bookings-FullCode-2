import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

test('reloaded Stock recovers the original daily count before allowing another', { timeout: 90000 }, async t => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client'; import {MemoryRouter} from 'react-router';
    import {AuthContext, SettingsContext, AccessContext} from './src/renderer/src/app-context.jsx';
    import Stock from './src/renderer/src/components/hospitality-pos/HposStock.jsx';
    const business='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', outlet='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const owner='cccccccc-cccc-4ccc-8ccc-cccccccccccc', other='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const actor=sessionStorage.getItem('other')==='yes'?other:owner;
    const scope={business_id:business,outlet_id:outlet,actor_staff_id:actor,device_id:'device',role:'manager'};
    const log=(entry)=>{const a=JSON.parse(sessionStorage.getItem('calls')||'[]');a.push(entry);sessionStorage.setItem('calls',JSON.stringify(a))};
    window.api={barLocal:{
      readHposMenu:async kind=>({complete:true,rows:kind==='outlets'?[{id:outlet,name:'Fixture outlet'}]:[]}),
      query:async name=>({complete:true,scope,snapshot_watermark:3,unavailable:[],pagination:{has_more:false},
        data:name==='stock.daily_count_sheet'?{date:'2026-12-23',available:true,
          items:[{product_id:'12345678-1234-4234-8234-123456789012',name:'Fictional tonic',unit:'bottle',expected_stock_version:4}]}:[]}),
      getOpenIntents:async()=>{const op=JSON.parse(sessionStorage.getItem('pending')||'null');return op?[op]:[]},
      command:async request=>{log({kind:'command',request});sessionStorage.setItem('pending',JSON.stringify({
        operation_id:request.operation_id,command:request.command,state:'outcome_unknown',created_at:new Date().toISOString(),
        scope:{actor_staff_id:owner,outlet_id:outlet,business_id:business},payload_hash:'a'.repeat(64),mode:'count'}));
        return {outcome:'unknown',operation_id:request.operation_id}},
      retryOperation:async id=>{log({kind:'retry',id});const op=JSON.parse(sessionStorage.getItem('pending')||'null');
        if(!op||id!==op.operation_id||actor!==owner)throw Error('Wrong scope');
        sessionStorage.removeItem('pending');return {outcome:'committed_local',receipt:{operation_id:id}}}
    }};
    const settings={authority_mode:'bar_local',property_type:'bar',hospitality_mode:'bar_only',business_id:business,lodge_id:business,outlet_id:outlet,currency:'BWP'};
    const access={capabilities:{'inventory.manage':true,'inventory.approve':true,'inventory.view':true},allowedOutletIds:null,role:'manager'};
    createRoot(document.getElementById('root')).render(<AuthContext.Provider value={{user:{id:actor,name:'Fixture manager',role:'manager',lodge_id:business}}}>
      <SettingsContext.Provider value={{settings}}><AccessContext.Provider value={access}><MemoryRouter>
        <Stock/>
      </MemoryRouter></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider>);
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
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByRole('button', { name: 'Daily blind count sheet' }).click()
  await page.getByRole('button', { name: 'Fictional tonic · bottle' }).click()
  await page.getByLabel(/Physical quantity/).fill('8')
  await page.getByRole('button', { name: 'Record physical count' }).click()
  await page.getByText(/count outcome is unknown/i).waitFor()
  const calls = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('calls') || '[]'))
  const original = (await calls())[0].request.operation_id
  await page.evaluate(() => sessionStorage.setItem('other', 'yes'))
  await page.reload()
  await page.getByText(/Sign in as the original operator/).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Check saved count' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Daily blind count sheet' }).isDisabled(), true)
  await page.evaluate(() => sessionStorage.removeItem('other'))
  await page.reload()
  await page.getByRole('button', { name: 'Check saved count' }).click()
  await page.getByText(/No duplicate count was recorded/).waitFor()
  const recorded = await calls()
  assert.deepEqual(recorded.map(x => x.kind), ['command', 'retry'])
  assert.equal(recorded[1].id, original)
})
