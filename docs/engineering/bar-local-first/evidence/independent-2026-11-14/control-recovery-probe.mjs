// Diagnostic bug reproducer, not a feature acceptance pass. Synthetic data only.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
const root = process.cwd()
const require = createRequire(resolve(root, 'package.json'))
const { chromium } = require('playwright')
const esbuild = require('esbuild')
const { createLocalHposControlApi } = await import(pathToFileURL(resolve(root, 'src/renderer/src/components/hospitality-pos/bar-local/hposControlApi.js')))

// A known pre-dispatch failure leaves no protected main-process journal entry.
const store = new Map(), calls = { commands: 0, retries: 0 }
const storage = { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k,v), removeItem: k => store.delete(k) }
const bridge = {
  query: async () => { throw new Error('Not used') },
  command: async () => { calls.commands++; throw Object.assign(new Error('Resolve the earlier local operation'), { code: 'UNRESOLVED_OPERATION' }) },
  retryOperation: async () => { calls.retries++; throw Object.assign(new Error('No durable intent exists for this operation id.'), { code: 'OPERATION_NOT_FOUND' }) }
}
const make = () => createLocalHposControlApi({ bridge, storage, businessId: 'synthetic-business', outletId: 'synthetic-outlet', randomUUID: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
await assert.rejects(make().startChecklist('bar.opening'), /earlier local operation/)
assert.equal(store.size, 1)
for (let i = 0; i < 2; i++) await assert.rejects(make().startChecklist('bar.opening'), /No durable intent/)
assert.deepEqual(calls, { commands: 1, retries: 2 })
assert.equal(store.size, 1)
console.log('REPRODUCED C1: pre-journal refusal leaves a persistent phantom operation; retries cannot dispatch after recovery/reload.')

const entry = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router'
import {AccessContext,AuthContext,SettingsContext} from './src/renderer/src/app-context.jsx'
import HposControl from './src/renderer/src/components/hospitality-pos/HposControl.jsx'
const f=window.fixture={commands:[],retries:[],cloudCalls:0};
const scope={business_id:'business-1',outlet_id:'outlet-1',actor_staff_id:'manager-1',device_id:'device-1',role:'manager'};
window.api={barLocal:{
 query:async()=>({data:[],complete:true,scope,snapshot_watermark:1,pagination:{has_more:false,next_cursor:null}}),
 command:async(request)=>{f.commands.push(request);return {ok:false,outcome:'unknown',operation_id:request.operation_id}},
 retryOperation:async(id)=>{f.retries.push(id);return {ok:true,outcome:'committed_local',result:{incident_id:'old-incident'}}}
},pos:new Proxy({},{get(){f.cloudCalls++;throw new Error('Cloud call')}})};
const access={capabilities:{'pos.manage':true,'incident_log.view':true,'incident_log.manage':true},effectiveCapabilities:{'pos.manage':true,'incident_log.view':true,'incident_log.manage':true}};
createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:'manager-1',role:'manager',localAuthority:true}}}><SettingsContext.Provider value={{settings:{authority_mode:'bar_local',hospitality_mode:'bar_only',lodge_id:'business-1',outlet_id:'outlet-1'}}}><AccessContext.Provider value={access}><HposControl/></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider></MemoryRouter>);
`
const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' } })
const server = createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<div id="root"></div><script>'+bundle.outputFiles[0].text+'</script>'))
await new Promise(r=>server.listen(0,'127.0.0.1',r))
let browser
try {
  browser=await chromium.launch({headless:true,executablePath:process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'})
  const page=await browser.newPage()
  page.setDefaultTimeout(15000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto('http://127.0.0.1:'+server.address().port)
  await page.getByRole('tab',{name:/Incidents/}).click()
  await page.getByRole('button',{name:'Log incident',exact:true}).click()
  await page.getByLabel('Title',{exact:true}).fill('Incident A: broken glass')
  await page.locator('form').getByRole('button',{name:'Log incident',exact:true}).click()
  await page.waitForFunction(()=>window.fixture.commands.length===1)
  await page.getByText(/Retry the saved Control operation/).waitFor()
  // The old request is unresolved. The form remains editable without a frozen-request recovery view.
  await page.getByLabel('Title',{exact:true}).fill('Incident B: unattended fire')
  await page.locator('form').getByRole('button',{name:'Log incident',exact:true}).click()
  await page.getByText('Incident logged for manager follow-up.',{exact:true}).waitFor()
  const evidence=await page.evaluate(()=>window.fixture)
  assert.equal(evidence.commands.length,1)
  assert.equal(evidence.commands[0].payload.description,'Incident A: broken glass')
  assert.deepEqual(evidence.retries,[evidence.commands[0].operation_id])
  assert.equal(await page.getByLabel('Title',{exact:true}).count(),0)
  assert.equal(evidence.cloudCalls,0)
  assert.deepEqual(errors,[])
  console.log('REPRODUCED C2: original rendered incident form accepts changed Incident B, retries Incident A, then closes with success; Incident B was never sent.')
  console.log(JSON.stringify({firstDescription:evidence.commands[0].payload.description,commandCount:evidence.commands.length,retryCount:evidence.retries.length,cloudCalls:evidence.cloudCalls,pageErrors:errors}))
} finally {
  if(browser)await browser.close()
  server.closeAllConnections()
  await new Promise(r=>server.close(r))
}
