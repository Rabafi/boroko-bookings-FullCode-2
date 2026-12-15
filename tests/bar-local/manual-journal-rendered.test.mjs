import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import * as esbuild from 'esbuild'

test('original General Ledger submits, displays evidence and invokes local approval/posting without cloud', { timeout: 90000 }, async (t) => {
  const entry = "import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter}from'react-router';import Ledger from './src/renderer/src/components/restaurant-accounting/RestaurantGeneralLedger.jsx';import{AuthContext,SettingsContext,AccessContext}from'./src/renderer/src/app-context.jsx';\nconst f=window.fixture={business:'11111111-1111-4111-8111-111111111111',outlet:'22222222-2222-4222-8222-222222222222',actor:'33333333-3333-4333-8333-333333333333',draft:'44444444-4444-4444-8444-444444444444',maker:'55555555-5555-4555-8555-555555555555',device:'77777777-7777-4777-8777-777777777777',commands:[],cloud:0,status:'submitted',version:1,payload:null};\nconst page=data=>({data,complete:true,unavailable:[],snapshot_watermark:1,scope:{business_id:f.business,outlet_id:f.outlet,actor_staff_id:f.actor,device_id:f.device,role:'manager'},pagination:{has_more:false,next_cursor:null}});\nwindow.api={barLocal:{refreshReadiness:async()=>({ready:true}),getOpenIntents:async()=>[],query:async(name)=>{if(name==='bootstrap')return page({business:{id:f.business},outlet:{id:f.outlet},operator:{staff_id:f.actor}});if(name==='accounting.journal_entries')return page([]);if(name==='accounting.trial_balance')return page([{account_code:'1000',name:'Cash',debit:'0.00',credit:'0.00',balance:'0.00'},{account_code:'4000',name:'Revenue',debit:'0.00',credit:'0.00',balance:'0.00'}]);if(name==='accounting.manual_journal')return page({found:true,id:f.draft,status:f.status,version:f.version,payload:f.payload,created_by:f.maker});if(name==='accounting.manual_journal_drafts')return page([]);if(name==='accounting.accounts.list')return page([{account_code:'1000',name:'Cash',type:'asset',active:true,version:1,balance:'0.00'},{account_code:'4000',name:'Revenue',type:'revenue',active:true,version:1,balance:'0.00'}]);if(name==='accounting.pos_mappings')return page([]);throw Error('Unexpected query '+name)},command:async(request)=>{f.commands.push(request);if(request.command==='accounting.manual.submit')f.payload=request.payload;if(request.command==='accounting.manual.approve'){f.status='approved';f.version=2}if(request.command==='accounting.manual.post'){f.status='posted';f.version=3}return{ok:true,outcome:'committed_local',result:{id:f.draft,status:f.status,version:f.version}}}},accounting:new Proxy({},{get(){f.cloud++;throw Error('Unexpected hosted accounting call')}})};\ncreateRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:f.actor,lodge_id:f.business,localAuthority:true,role:'manager'}}}><SettingsContext.Provider value={{settings:{lodge_id:f.business,outlet_id:f.outlet,device_id:f.device,timezone:'Africa/Gaborone',authority_mode:'bar_local',hospitality_mode:'bar_only'}}}><AccessContext.Provider value={{capabilities:{'accounting.manage':true,'accounting.approve':true}}}><Ledger/></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider></MemoryRouter>);"
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' } })
  const server = createServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(`<div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button',{name:'Submit journal',exact:true}).waitFor()
  await page.getByLabel('Description',{exact:true}).fill('Opening journal')
  await page.getByLabel('Evidence / attachment reference',{exact:true}).fill('fixture-receipt-27')
  const form=page.locator('form').filter({has:page.getByRole('button',{name:'Submit journal',exact:true})})
  await form.locator('select').nth(0).selectOption('1000')
  await form.locator('select').nth(1).selectOption('4000')
  await page.getByLabel('Debit',{exact:true}).nth(0).fill('10.01')
  await page.getByLabel('Credit',{exact:true}).nth(1).fill('10.01')
  await page.getByRole('button',{name:'Submit journal',exact:true}).click()
  await page.getByText('Journal submitted for independent approval.',{exact:false}).waitFor()
  await page.getByPlaceholder('Manual journal draft UUID').fill('44444444-4444-4444-8444-444444444444')
  await page.getByRole('button',{name:'Review draft',exact:true}).click()
  await page.getByText('Evidence: fixture-receipt-27',{exact:false}).waitFor()
  await page.getByRole('button',{name:'Approve',exact:true}).click()
  await page.getByText('approved independently',{exact:false}).waitFor()
  await page.getByRole('button',{name:'Review draft',exact:true}).click()
  await page.getByRole('button',{name:'Post',exact:true}).first().click()
  await page.getByText('posted atomically',{exact:false}).waitFor()
  const result=await page.evaluate(()=>({commands:window.fixture.commands,cloud:window.fixture.cloud}))
  assert.deepEqual(result.commands.map(r=>r.command),['accounting.manual.submit','accounting.manual.approve','accounting.manual.post'])
  assert.equal(result.commands[0].payload.lines[0].debit,'10.01')
  assert.equal(result.commands[0].payload.evidence_ref,'fixture-receipt-27')
  assert.equal(result.commands[1].payload.expected_version,1)
  assert.equal(result.commands[2].payload.expected_version,2)
  assert.equal(result.cloud,0)
  assert.deepEqual(errors, [])
})
