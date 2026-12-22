import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

test('Open tabs recovers the saved addition with the original operation', { timeout: 60000 }, async (t) => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client'; import {MemoryRouter} from 'react-router';
    import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
    import Checks from './src/renderer/src/components/hospitality-pos/HposOpenChecks.jsx';
    const scope={business_id:'11111111-1111-4111-8111-111111111111',outlet_id:'22222222-2222-4222-8222-222222222222',actor_staff_id:'33333333-3333-4333-8333-333333333333'};
    const tabId='44444444-4444-4444-8444-444444444444', op='55555555-5555-4555-8555-555555555555';
    const prefix='hpos:bar-local:tabs:'+scope.business_id+':'+scope.outlet_id+':'+scope.actor_staff_id;
    const payload={tab_id:tabId,expected_version:4,items:[{product_id:'p',quantity:'1',modifiers:[],notes:null}]};
    localStorage.setItem(prefix+':pending-hold',JSON.stringify({schema:1,stage:'adding',fingerprint:'original',openOperationId:op,openPayload:{},tabId,expectedVersion:4,addOperationId:op,addPayload:payload}));
    localStorage.setItem(prefix+':tab-add:'+tabId+':4:'+op,JSON.stringify({command:'tab.add',operation_id:op,payload}));
    window.retries=[]; window.commands=[];
    window.api={barLocal:{getCatalogueSnapshot:async()=>({complete:true,scope}),
      query:async()=>({complete:true,scope,unavailable:[],snapshot_watermark:5,pagination:{has_more:false},data:[]}),
      getOpenIntents:async()=>[{operation_id:op,command:'tab.add'}],
      retryOperation:async(id)=>{window.retries.push(id);return {outcome:'committed_local'}},
      command:async(req)=>{window.commands.push(req);throw Error('Unexpected command')}}};
    createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:scope.actor_staff_id,role:'manager',localAuthority:true}}}>
      <SettingsContext.Provider value={{settings:{authority_mode:'bar_local',property_type:'bar',lodge_id:scope.business_id,outlet_id:scope.outlet_id}}}>
      <AccessContext.Provider value={{capabilities:{}}}><Checks/></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider></MemoryRouter>);
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByRole('heading', { name: 'Saved tab addition' }).waitFor()
  await page.getByRole('button', { name: 'Check status / retry original' }).click()
  await page.getByRole('heading', { name: 'Saved tab addition' }).waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.retries), ['55555555-5555-4555-8555-555555555555'])
  assert.deepEqual(await page.evaluate(() => window.commands), [])
})
