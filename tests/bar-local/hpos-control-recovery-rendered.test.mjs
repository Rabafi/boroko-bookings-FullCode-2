import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = process.cwd()
const require = createRequire(resolve(root, 'package.json'))
const { chromium } = require('playwright')
const esbuild = require('esbuild')

test('incident recovery keeps edited details separate through close, reopen, and exact retry', async () => {
  const fixture = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router'
import {AccessContext,AuthContext,SettingsContext} from './src/renderer/src/app-context.jsx'
import HposControl from './src/renderer/src/components/hospitality-pos/HposControl.jsx'
const f=window.fixture={commands:[],retries:[],cloudCalls:0,records:new Map(),open:[]};
const copy=value=>value==null?value:JSON.parse(JSON.stringify(value));
const scope={business_id:'business-1',outlet_id:'outlet-1',actor_staff_id:'manager-1',device_id:'device-1',role:'manager'};
window.api={barLocal:{
 query:async()=>({data:[],complete:true,scope,snapshot_watermark:1,pagination:{has_more:false,next_cursor:null}}),
 getOpenIntents:async()=>copy(f.open),
 getControlRecovery:async key=>copy(f.records.get(key)??null),
 setControlRecovery:async({key,record})=>{f.records.set(key,copy(record));return{saved:true}},
 clearControlRecovery:async({key,operation_id=null})=>{const current=f.records.get(key);if(operation_id&&current?.operation_id!==operation_id)throw Error('operation marker changed');f.records.delete(key);return{cleared:true}},
 command:async request=>{f.commands.push(copy(request));if(f.commands.length===1){f.open.push({operation_id:request.operation_id,command:request.command,state:'unknown'});return{ok:false,outcome:'unknown',operation_id:request.operation_id}}return{ok:true,outcome:'committed_local',result:{id:'incident-b',created_at:'2026-11-14T10:00:00Z',title:'Unattended fire',incident_type:'security',description:'Door left open',severity:'critical',status:'open',version:1}}},
 retryOperation:async id=>{f.retries.push(id);f.open=f.open.filter(row=>row.operation_id!==id);return{ok:true,outcome:'committed_local',result:{id:'incident-a',created_at:'2026-11-14T09:00:00Z',title:'Broken glass',incident_type:'safety',description:'Glass near the bar',severity:'high',status:'open',version:1}}}
},pos:new Proxy({},{get(){f.cloudCalls++;throw Error('Cloud call')}})};
const access={capabilities:{'pos.manage':true,'incident_log.view':true,'incident_log.manage':true},effectiveCapabilities:{'pos.manage':true,'incident_log.view':true,'incident_log.manage':true}};
createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:'manager-1',role:'manager',localAuthority:true}}}><SettingsContext.Provider value={{settings:{authority_mode:'bar_local',hospitality_mode:'bar_only',lodge_id:'business-1',outlet_id:'outlet-1'}}}><AccessContext.Provider value={access}><HposControl/></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider></MemoryRouter>);
`
  const bundle = await esbuild.build({
    stdin: { contents: fixture, resolveDir: root, loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
  })
  const server = createServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(`<div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  let browser
  try {
    const executable = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || process.env.LUNA_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()
    browser = await chromium.launch({ headless: true, executablePath: executable })
    const page = await browser.newPage()
    page.setDefaultTimeout(15000)
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.address().port}`)

    await page.getByRole('tab', { name: /Incidents/ }).click()
    await page.getByRole('button', { name: 'Log incident', exact: true }).click()
    await page.getByLabel('Title', { exact: true }).fill('Broken glass')
    await page.locator('.hpos-control-modal textarea').fill('Glass near the bar')
    await page.locator('form').getByRole('button', { name: 'Log incident', exact: true }).click()
    await page.getByLabel('Saved incident awaiting confirmation').waitFor()
    const operationId = await page.evaluate(() => window.fixture.commands[0].operation_id)

    await page.getByLabel('Title', { exact: true }).fill('Unattended fire')
    await page.locator('.hpos-control-modal > label').nth(1).locator('select').selectOption('security')
    await page.locator('.hpos-control-modal > label').nth(2).locator('select').selectOption('critical')
    await page.locator('.hpos-control-modal textarea').fill('Door left open')
    await page.getByRole('button', { name: 'Save draft & close' }).click()
    await page.getByRole('heading', { name: 'Log incident', exact: true }).waitFor({ state: 'detached' })

    await page.getByRole('button', { name: 'Log incident', exact: true }).click()
    await page.getByLabel('Saved incident awaiting confirmation').getByText('Broken glass\nGlass near the bar').waitFor()
    assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), 'Unattended fire')

    await page.getByRole('button', { name: 'Retry saved incident' }).click()
    await page.getByText(/saved incident was confirmed\. Your separately edited incident is still protected as a draft/i).waitFor()
    assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), 'Unattended fire')
    assert.equal(await page.locator('form').getByRole('button', { name: 'Log incident', exact: true }).isEnabled(), true)
    let calls = await page.evaluate(() => ({ commands: window.fixture.commands, retries: window.fixture.retries, cloudCalls: window.fixture.cloudCalls }))
    assert.equal(calls.commands.length, 1)
    assert.equal(calls.commands[0].payload.description, 'Broken glass\nGlass near the bar')
    assert.deepEqual(calls.retries, [operationId])
    assert.equal(calls.cloudCalls, 0)

    await page.locator('form').getByRole('button', { name: 'Log incident', exact: true }).click()
    await page.getByRole('heading', { name: 'Log incident', exact: true }).waitFor({ state: 'detached' })
    calls = await page.evaluate(() => ({ commands: window.fixture.commands, retries: window.fixture.retries, cloudCalls: window.fixture.cloudCalls }))
    assert.equal(calls.commands.length, 2)
    assert.equal(calls.commands[1].payload.description, 'Unattended fire\nDoor left open')
    assert.equal(calls.commands[1].payload.category, 'security')
    assert.equal(calls.commands[1].payload.severity, 'critical')
    assert.deepEqual(calls.retries, [operationId])
    assert.equal(calls.cloudCalls, 0)
    assert.deepEqual(pageErrors, [])
  } finally {
    if (browser) await browser.close()
    server.closeAllConnections()
    await new Promise((resolveClose) => server.close(resolveClose))
  }
})
