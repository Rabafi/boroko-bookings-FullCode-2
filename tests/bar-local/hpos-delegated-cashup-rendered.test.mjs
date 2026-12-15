import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const root = process.cwd()
const require = createRequire(resolve(root, 'package.json'))
const { chromium } = require('playwright')
const esbuild = require('esbuild')

test('original Staff Shift Close screen recovers a blind local handover without cloud calls or a second approval', async () => {
  const fixture = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {AuthContext,SettingsContext} from './src/renderer/src/app-context.jsx'
import HposSharedShiftClose from './src/renderer/src/components/hospitality-pos/HposSharedShiftClose.jsx'
const f=window.fixture={business:'11111111-1111-4111-8111-111111111111',outlet:'22222222-2222-4222-8222-222222222222',actor:'33333333-3333-4333-8333-333333333333',target:'44444444-4444-4444-8444-444444444444',shift:'55555555-5555-4555-8555-555555555555',approval:'66666666-6666-4666-8666-666666666666',record:null,open:[],queries:[],approvals:[],commands:[],retries:[],cloudCalls:0};
const scope={business_id:f.business,outlet_id:f.outlet,actor_staff_id:f.actor,device_id:'77777777-7777-4777-8777-777777777777'};
window.api={barLocal:{query:async(name,filters)=>{f.queries.push([name,filters]);return{data:name==='cashup.delegated_candidates'?[{shift_id:f.shift,staff_id:f.target,shift_version:4,display_name:'Cashier One'}]:[],complete:true,unavailable:[],scope:{...scope,role:'manager'},snapshot_watermark:1,pagination:{has_more:false,next_cursor:null}}},getControlRecovery:async()=>f.record,setControlRecovery:async({record})=>{f.record=structuredClone(record);return{saved:true}},clearControlRecovery:async()=>{f.record=null;return{cleared:true}},getOpenIntents:async()=>structuredClone(f.open),listDrawerRecovery:async()=>[],getStatus:async()=>({authority_mode:'bar_local'}),getCatalogueSnapshot:async()=>({complete:true,scope:{...scope,role:'manager'}}),requestApprovalForCommand:async request=>{f.approvals.push(structuredClone(request));return{approval_id:f.approval}},command:async request=>{f.commands.push(structuredClone(request));f.open=[{operation_id:request.operation_id,command:request.command,state:'uncertain'}];return{ok:false,outcome:'unknown',error:{message:'The reply was lost.'}}},retryOperation:async id=>{f.retries.push(id);f.open=[];return{ok:true,outcome:'committed_local',result:{status:'submitted'}}}},pos:new Proxy({},{get(){f.cloudCalls++;throw Error('Cloud attendance request')}}),outlets:new Proxy({},{get(){f.cloudCalls++;throw Error('Cloud outlet request')}})};
createRoot(document.getElementById('root')).render(<AuthContext.Provider value={{user:{id:f.actor,lodge_id:f.business,name:'Local manager'}}}><SettingsContext.Provider value={{settings:{authority_mode:'bar_local',hospitality_mode:'bar_only',lodge_id:f.business,outlet_id:f.outlet,outlet_name:'Main Bar',device_id:'77777777-7777-4777-8777-777777777777',cash_model:'personal_bank'}}}><HposSharedShiftClose/></SettingsContext.Provider></AuthContext.Provider>);
`
  const bundle = await esbuild.build({
    stdin: { contents: fixture, resolveDir: root, loader: 'jsx' }, bundle: true, write: false,
    platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
  })
  const server = createServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(`<div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise((listen) => server.listen(0, '127.0.0.1', listen))
  let browser
  try {
    const installedChrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    const executablePath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || process.env.LUNA_CHROMIUM_EXECUTABLE_PATH || (existsSync(installedChrome) ? installedChrome : chromium.executablePath())
    browser = await chromium.launch({ headless: true, executablePath })
    const page = await browser.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.address().port}`)
    await page.getByRole('heading', { name: 'Staff shift close', exact: true }).waitFor()
    await page.getByLabel('Staff member with an open Till shift').selectOption('44444444-4444-4444-8444-444444444444')
    await page.getByLabel('Physical cash counted').fill('42.10')
    await page.getByLabel('Staff member’s private PIN').fill('1234')
    await page.getByRole('button', { name: 'Submit blind cash-up' }).click()
    await page.getByRole('button', { name: 'Retry saved handover' }).waitFor()
    assert.equal(await page.locator('input[autocomplete="one-time-code"]').inputValue(), '')
    let captured = await page.evaluate(() => structuredClone(window.fixture))
    assert.equal(captured.record.payload.counted_cash, '42.10')
    assert.equal(captured.record.payload.approval_id, captured.approval)
    assert.equal(JSON.stringify(captured.record).includes('1234'), false)
    assert.equal(captured.approvals.length, 1)
    assert.equal(captured.approvals[0].approver_staff_id, captured.target)
    assert.equal(captured.commands.length, 1)
    assert.equal(captured.cloudCalls, 0)

    const operationId = captured.record.operation_id
    await page.getByRole('button', { name: 'Retry saved handover' }).click()
    await page.getByText(/blind cash count is recorded locally/i).waitFor()
    captured = await page.evaluate(() => structuredClone(window.fixture))
    assert.deepEqual(captured.retries, [operationId])
    assert.equal(captured.commands.length, 1)
    assert.equal(captured.approvals.length, 1)
    assert.equal(captured.record, null)
    assert.equal(captured.cloudCalls, 0)
    assert.deepEqual(errors, [])
  } finally {
    if (browser) await browser.close()
    server.closeAllConnections()
    await new Promise((close) => server.close(close))
  }
})
