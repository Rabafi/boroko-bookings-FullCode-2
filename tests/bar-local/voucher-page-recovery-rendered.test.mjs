import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const root = process.cwd()
const cache = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : ''
const browserExecutable = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || (() => {
  if (existsSync(chromium.executablePath())) return chromium.executablePath()
  if (!cache || !existsSync(cache)) return ''
  for (const name of readdirSync(cache).filter(name => /^chromium_headless_shell-\d+$/.test(name)).sort((a, b) => Number(b.split('-').at(-1)) - Number(a.split('-').at(-1)))) {
    const candidate = join(cache, name, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
    if (existsSync(candidate)) return candidate
  }
  return ''
})()

const entry = `
import React from 'react';import{createRoot}from'react-dom/client';import{AccessContext,SettingsContext}from'./src/renderer/src/app-context.jsx';import Page from'./src/renderer/src/components/restaurant/RestaurantGrowthControls.jsx';
const load=()=>JSON.parse(sessionStorage.getItem('voucher-fixture')||'{}');const save=value=>sessionStorage.setItem('voucher-fixture',JSON.stringify(value));const fixture={queries:[],commands:[],approvals:[],retries:[],cloud:[],open:[],rows:[],failQuery:false,...load()};save(fixture);window.__voucher=fixture;
const bridge={async query(name){fixture.queries.push(name);save(fixture);if(fixture.failQuery)throw Error('synthetic local voucher read failure');return{complete:true,data:fixture.rows,pagination:{has_more:false,next_cursor:null},snapshot_watermark:7,scope:{business_id:'biz-1',outlet_id:'out-1',actor_staff_id:'staff-1'}}},async getOpenIntents(){return fixture.open},async requestApprovalForCommand(request){fixture.approvals.push(request);save(fixture);return{approval_id:'123e4567-e89b-42d3-a456-426614174001'}},async command(request){fixture.commands.push(request);fixture.open=[{operation_id:request.operation_id,command:request.command}];save(fixture);return{outcome:'unknown'}},async retryOperation(id){fixture.retries.push(id);fixture.open=[];fixture.rows=[{voucher_id:'123e4567-e89b-42d3-a456-426614174099',code:'REVIEW-ONE',initial_amount:'25.00',balance:'25.00',status:'active',version:1,expires_on:'2027-01-31'}];save(fixture);return{outcome:'committed_local',result:{voucher_id:fixture.rows[0].voucher_id}}}};
window.api={barLocal:bridge,pos:{createGiftCard(){fixture.cloud.push('createGiftCard');throw Error('cloud voucher path used')}}};const access={user:{id:'staff-1',role:'manager'}};const settings={id:'biz-1',outlet_id:'out-1',authority_mode:'bar_local'};createRoot(document.getElementById('root')).render(<SettingsContext.Provider value={{settings}}><AccessContext.Provider value={access}><Page tabKey="customer-funds" localAuthority/></AccessContext.Provider></SettingsContext.Provider>);`

test('original voucher page recovers the exact saved operation and distinguishes unavailable from empty', {
  timeout: 60000,
  skip: !browserExecutable && 'No installed Chromium found; this test never downloads a browser.'
}, async (t) => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' } })
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByText('No local Bar vouchers have been issued for this outlet.').waitFor()
  await page.getByLabel('Code').fill('REVIEW-ONE')
  await page.getByLabel('Value').fill('25.00')
  await page.getByLabel('Expiry (optional)').fill('2027-01-31')
  await page.getByLabel('Approving manager PIN').fill('123456')
  await page.getByRole('button', { name: 'Issue gift card' }).click()
  await page.getByText('Saved voucher operation needs recovery').waitFor()
  const savedBeforeReload = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(value => value.startsWith('hpos:bar-local:voucher.issue:'))
    return key ? JSON.parse(localStorage.getItem(key)) : null
  })
  assert.ok(savedBeforeReload)
  assert.equal(savedBeforeReload.payload.code, 'REVIEW-ONE')
  assert.equal(savedBeforeReload.payload.amount, '25.00')
  assert.equal(savedBeforeReload.payload.expires_on, '2027-01-31')
  assert.equal(JSON.stringify(savedBeforeReload).includes('123456'), false, 'manager PIN is never persisted')
  assert.equal(savedBeforeReload.payload.approval_id, '123e4567-e89b-42d3-a456-426614174001')

  await page.reload()
  await page.getByText('Saved voucher operation needs recovery').waitFor()
  assert.equal(await page.getByLabel('Code').inputValue(), 'REVIEW-ONE')
  assert.equal(await page.getByLabel('Value').inputValue(), '25.00')
  assert.equal(await page.getByLabel('Expiry (optional)').inputValue(), '2027-01-31')
  assert.equal(await page.getByRole('button', { name: 'Retry saved voucher operation' }).count(), 1)
  await page.getByRole('button', { name: 'Retry saved voucher operation' }).click()
  await page.getByText('The local authority confirmed the saved voucher operation.').waitFor()
  await page.getByText('REVIEW-ONE', { exact: true }).waitFor()

  const recovered = await page.evaluate(() => ({
    fixture: JSON.parse(sessionStorage.getItem('voucher-fixture')),
    pendingKeys: Object.keys(localStorage).filter(key => key.startsWith('hpos:bar-local:voucher.issue:'))
  }))
  assert.equal(recovered.fixture.commands.length, 1)
  assert.equal(recovered.fixture.approvals.length, 1)
  assert.deepEqual(recovered.fixture.retries, [savedBeforeReload.operation_id])
  assert.equal(recovered.pendingKeys.length, 0)
  assert.deepEqual(recovered.fixture.cloud, [])

  await page.evaluate(() => { window.__voucher.failQuery = true; sessionStorage.setItem('voucher-fixture', JSON.stringify(window.__voucher)) })
  await page.getByRole('button', { name: 'Refresh' }).click()
  await page.getByText(/The local voucher list could not be verified/).waitFor()
  assert.equal(await page.getByText('No local Bar vouchers have been issued for this outlet.', { exact: true }).count(), 0)
  await page.evaluate(() => { window.__voucher.failQuery = false; sessionStorage.setItem('voucher-fixture', JSON.stringify(window.__voucher)) })
  await page.getByRole('button', { name: 'Retry voucher list' }).click()
  await page.getByText('REVIEW-ONE', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
