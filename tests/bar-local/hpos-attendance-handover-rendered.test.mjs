import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import * as esbuild from 'esbuild'

test('original Staff shift close binds attendance to the selected PIN-approved blind count', { timeout: 90000 }, async (t) => {
  const entry = `import React from 'react';import {createRoot} from 'react-dom/client';import HposSharedShiftClose from './src/renderer/src/components/hospitality-pos/HposSharedShiftClose.jsx';import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
const f=window.fixture={business:'11111111-1111-4111-8111-111111111111',outlet:'22222222-2222-4222-8222-222222222222',actor:'33333333-3333-4333-8333-333333333333',staff:'44444444-4444-4444-8444-444444444444',shift:'55555555-5555-4555-8555-555555555555',attendance:'66666666-6666-4666-8666-666666666666',approval:'77777777-7777-4777-8777-777777777777',device:'88888888-8888-4888-8888-888888888888',saved:null,commands:[],approvals:[],cloud:0,completed:false};
window.api={barLocal:{query:async(name)=>({data:name==='cashup.delegated_candidates'&&!f.completed?[{shift_id:f.shift,staff_id:f.staff,display_name:'Operator One',shift_version:1,attendance_id:f.attendance}]:[],complete:true,unavailable:[],snapshot_watermark:1,scope:{business_id:f.business,outlet_id:f.outlet,actor_staff_id:f.actor,device_id:f.device,role:'manager'},pagination:{has_more:false,next_cursor:null}}),getControlRecovery:async()=>f.saved,setControlRecovery:async({record})=>{f.saved=structuredClone(record)},clearControlRecovery:async()=>{f.saved=null},getOpenIntents:async()=>[],retryOperation:async()=>({ok:true,outcome:'committed_local',result:{status:'submitted',attendance_id:f.attendance,attendance_status:'closed'}}),listDrawerRecovery:async()=>[],getStatus:async()=>({authority_mode:'bar_local'}),getCatalogueSnapshot:async()=>({complete:true,scope:{business_id:f.business,outlet_id:f.outlet,actor_staff_id:f.actor,device_id:f.device,role:'manager'}}),requestApprovalForCommand:async request=>{f.approvals.push(request);return{approval_id:f.approval}},command:async request=>{f.commands.push(request);f.completed=true;return{ok:true,outcome:'committed_local',result:{status:'submitted',attendance_id:f.attendance,attendance_status:'closed'}}}},pos:new Proxy({},{get(){f.cloud++;throw Error('Unexpected cloud access')}}),outlets:new Proxy({},{get(){f.cloud++;throw Error('Unexpected cloud access')}})};
createRoot(document.getElementById('root')).render(<AuthContext.Provider value={{user:{id:f.actor,lodge_id:f.business}}}><SettingsContext.Provider value={{settings:{authority_mode:'bar_local',hospitality_mode:'bar_only',lodge_id:f.business,outlet_id:f.outlet,device_id:f.device,cash_model:'personal_bank'}}}><AccessContext.Provider value={{capabilities:{'pos.cashup':true,'staff.manage':true},entitlement:{enterprise_addons:['bar_accounting_workforce']}}}><HposSharedShiftClose/></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider>);`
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
  await page.getByLabel('Staff member with an open Till shift').selectOption('44444444-4444-4444-8444-444444444444')
  await page.getByLabel('Staff member’s private PIN').fill('1234')
  await page.getByLabel('Physical cash counted').fill('31.75')
  await page.getByRole('button', { name: 'Hand over & clock out', exact: true }).click()
  await page.getByText('The cash-up, Till shift close and attendance clock-out were confirmed together.', { exact: false }).waitFor()
  const result = await page.evaluate(() => ({ commands: window.fixture.commands, approvals: window.fixture.approvals, saved: window.fixture.saved, cloud: window.fixture.cloud }))
  assert.equal(result.commands.length, 1)
  assert.equal(result.approvals.length, 1)
  assert.equal(result.commands[0].payload.attendance_id, '66666666-6666-4666-8666-666666666666')
  assert.equal(result.approvals[0].payload.attendance_id, result.commands[0].payload.attendance_id)
  assert.equal(result.approvals[0].operation_id, result.commands[0].operation_id)
  assert.equal(result.commands[0].payload.counted_cash, '31.75')
  assert.equal(result.saved, null)
  assert.equal(result.cloud, 0)
  assert.deepEqual(errors, [])
})

test('local Staff shift close fetches the staff roster for authorized clock-in', { timeout: 90000 }, async (t) => {
  const entry = `import React from 'react';import {createRoot} from 'react-dom/client';import HposSharedShiftClose from './src/renderer/src/components/hospitality-pos/HposSharedShiftClose.jsx';import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
const f=window.fixture={business:'11111111-1111-4111-8111-111111111111',outlet:'22222222-2222-4222-8222-222222222222',actor:'33333333-3333-4333-8333-333333333333',staff:'44444444-4444-4444-8444-444444444444',newStaff:'99999999-9999-4999-8999-999999999999',approval:'77777777-7777-4777-8777-777777777777',device:'88888888-8888-4888-8888-888888888888',saved:null,commands:[],approvals:[],cloud:0};
const scope={business_id:f.business,outlet_id:f.outlet,actor_staff_id:f.actor,device_id:f.device,role:'manager'};
window.api={barLocal:{query:async(name)=>({data:name==='staff.list'?[{staff_id:f.staff,display_name:'Existing bartender',role:'cashier',status:'active',version:1},{staff_id:f.newStaff,display_name:'New bartender',role:'cashier',status:'active',version:1}]:[],complete:true,unavailable:[],snapshot_watermark:1,scope,pagination:{has_more:false,next_cursor:null}}),getControlRecovery:async()=>f.saved,setControlRecovery:async({record})=>{f.saved=structuredClone(record)},clearControlRecovery:async()=>{f.saved=null},getOpenIntents:async()=>[],retryOperation:async()=>({ok:true,outcome:'committed_local',result:{}}),listDrawerRecovery:async()=>[],getStatus:async()=>({authority_mode:'bar_local'}),getCatalogueSnapshot:async()=>({complete:true,scope}),requestApprovalForCommand:async request=>{f.approvals.push(request);return{approval_id:f.approval}},command:async request=>{f.commands.push(request);return{ok:true,outcome:'committed_local',result:{attendance_id:'66666666-6666-4666-8666-666666666666'}}}},pos:new Proxy({},{get(){f.cloud++;throw Error('Unexpected cloud access')}}),outlets:new Proxy({},{get(){f.cloud++;throw Error('Unexpected cloud access')}})};
createRoot(document.getElementById('root')).render(<AuthContext.Provider value={{user:{id:f.actor,lodge_id:f.business}}}><SettingsContext.Provider value={{settings:{authority_mode:'bar_local',hospitality_mode:'bar_only',lodge_id:f.business,outlet_id:f.outlet,device_id:f.device,cash_model:'personal_bank'}}}><AccessContext.Provider value={{capabilities:{'pos.cashup':true,'staff.manage':true},entitlement:{enterprise_addons:['bar_accounting_workforce']}}}><HposSharedShiftClose/></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider>);`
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
  await page.getByRole('combobox', { name: 'Staff member', exact: true }).selectOption('99999999-9999-4999-8999-999999999999')
  await page.getByLabel('Private Staff PIN').fill('2468')
  await page.getByRole('button', { name: 'Clock in staff member', exact: true }).click()
  await page.getByText('New bartender is clocked in on this local outlet.', { exact: false }).waitFor()
  const result = await page.evaluate(() => ({ commands: window.fixture.commands, approvals: window.fixture.approvals, saved: window.fixture.saved, cloud: window.fixture.cloud }))
  assert.equal(result.commands.length, 1)
  assert.equal(result.commands[0].command, 'workforce.clock.in')
  assert.equal(result.commands[0].payload.staff_id, '99999999-9999-4999-8999-999999999999')
  assert.equal(result.approvals.length, 1)
  assert.equal(result.approvals[0].operation_id, result.commands[0].operation_id)
  assert.equal(result.approvals[0].approver_staff_id, result.commands[0].payload.staff_id)
  assert.equal(result.approvals[0].pin, '2468')
  assert.equal(result.saved, null)
  assert.equal(result.cloud, 0)
  assert.deepEqual(errors, [])
})
