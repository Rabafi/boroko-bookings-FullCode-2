import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { build } from 'esbuild'

test('manager access checks remain scoped and cancellable in the mounted shell', { timeout: 90000 }, async (t) => {
  const entry = `import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{MemoryRouter,Routes,Route,useLocation}from'react-router';
import Layout from './src/renderer/src/components/hospitality-pos/HposLayout.jsx';
import{AuthContext,SettingsContext,AccessContext}from'./src/renderer/src/app-context.jsx';
const f=window.fixture={mode:'correct',calls:[],resolve:null,setActor:null,fullScreen:false};
window.api={barLocal:{getServingSession:async()=>f.locked?null:({kind:'base',staff:{staff_id:f.actor,role:'manager',capabilities:['staff.manage','pos.view','pos.manage','settings.manage']},business_id:'11111111-1111-4111-8111-111111111111',outlet_id:'22222222-2222-4222-8222-222222222222',device_id:'44444444-4444-4444-8444-444444444444',generation:0}),toggleFullScreen:async options=>{if(!options?.stateOnly)f.fullScreen=!f.fullScreen;return{success:true,fullScreen:f.fullScreen}},verifyManagerPin:async request=>{f.calls.push(request);if(f.mode==='wrong')return{success:false,error:'Incorrect manager PIN'};if(f.mode==='failed')throw Error('Local service unavailable');if(f.mode==='unverified')return{success:true,verified:false};if(f.mode==='defer')return new Promise(resolve=>{f.resolve=resolve});return{success:true,verified:true}}}};
function RouteProbe(){const l=useLocation();return <output data-testid="route">{l.pathname}{l.search}</output>}
function App(){const [actor,setActor]=useState('33333333-3333-4333-8333-333333333333');f.setActor=setActor;f.actor=actor;
const user={id:actor,name:'Fixture Manager',role:'manager',localAuthority:true,lodge_id:'11111111-1111-4111-8111-111111111111'};
const settings={authority_mode:'bar_local',hospitality_mode:'bar_only',lodge_id:user.lodge_id,outlet_id:'22222222-2222-4222-8222-222222222222',device_id:'44444444-4444-4444-8444-444444444444'};
return <AuthContext.Provider value={{user,logout:()=>{}}}><SettingsContext.Provider value={{settings}}><AccessContext.Provider value={{role:'manager',capabilities:{'settings.manage':true,'settings.view':true,'pos.manage':true,'pos.view':true},entitlement:{product_id:'hospitality-pos',commercial_package_key:'bar_pos'}}}><MemoryRouter initialEntries={[new URLSearchParams(location.search).get('start')||'/hpos/pos']}><RouteProbe/><Routes><Route element={<Layout/>}><Route path="*" element={<p>Workspace content</p>}/></Route></Routes></MemoryRouter></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider>}
createRoot(document.getElementById('root')).render(<App/>);`
  const bundle = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.png': 'dataurl', '.svg': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"development"' } })
  const css = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
  const server = createServer((req, res) => {
    if (req.url === '/fixture.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].contents)
    return res.writeHead(200, { 'content-type': 'text/html' }).end('<html data-product="hospitality-pos"><style>' + css + '</style><div id="root"></div><script src="/fixture.js"></script></html>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' })
  t.after(() => browser.close())
  const page = await browser.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.goto(origin)
  const manage = page.getByRole('button', { name: 'Manage', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Enter manager PIN' })
  const pin = dialog.getByLabel('Manager PIN', { exact: true })
  const unlock = dialog.getByRole('button', { name: 'Unlock Manage' })
  const focused = locator => locator.evaluate(el => document.activeElement === el)
  const header = page.locator('header.hpos-topbar')
  await header.getByRole('button', { name: 'Full screen', exact: true }).click()
  await header.getByRole('button', { name: 'Exit full screen', exact: true }).waitFor()
  await page.evaluate(() => { window.fixture.fullScreen = false; window.dispatchEvent(new Event('resize')) })
  await header.getByRole('button', { name: 'Full screen', exact: true }).waitFor()
  await manage.click()
  await pin.waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute('type') === 'password')
  await page.evaluate(() => { window.fixture.mode = 'wrong' })
  await pin.fill('1234'); await unlock.click()
  await dialog.getByRole('alert').getByText('Incorrect manager PIN').waitFor()
  assert.equal(await pin.inputValue(), '')
  await page.waitForFunction(() => document.activeElement?.getAttribute('type') === 'password')
  await page.evaluate(() => { window.fixture.mode = 'failed' })
  await pin.fill('1234'); await unlock.click()
  await dialog.getByRole('alert').getByText('Local service unavailable').waitFor()
  await page.evaluate(() => { window.fixture.mode = 'unverified' })
  await pin.fill('1234'); await unlock.click()
  await dialog.getByRole('alert').getByText('Invalid PIN or unauthorized staff member').waitFor()
  await page.evaluate(() => { window.fixture.mode = 'defer' })
  await pin.fill('1234'); await unlock.click()
  await page.waitForFunction(() => typeof window.fixture.resolve === 'function')
  await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.textContent?.includes('Manage'))
  assert.equal(await focused(manage), true)
  await page.evaluate(() => window.fixture.resolve({ success: true, verified: true }))
  assert.equal(await page.getByTestId('route').textContent(), '/hpos/pos')
  await manage.click()
  await page.evaluate(() => { window.fixture.mode = 'defer'; window.fixture.resolve = null })
  await pin.fill('1234'); await unlock.click()
  await page.waitForFunction(() => typeof window.fixture.resolve === 'function')
  await page.evaluate(() => window.fixture.setActor('55555555-5555-4555-8555-555555555555'))
  await dialog.waitFor({ state: 'hidden' })
  await page.evaluate(() => window.fixture.resolve({ success: true, verified: true }))
  assert.equal(await page.getByTestId('route').textContent(), '/hpos/pos')
  await manage.click()
  await page.evaluate(() => { window.fixture.mode = 'defer'; window.fixture.resolve = null })
  await pin.fill('1234'); await unlock.click()
  await page.waitForFunction(() => typeof window.fixture.resolve === 'function')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await dialog.waitFor({ state: 'hidden' })
  await page.evaluate(() => window.fixture.resolve({ success: true, verified: true }))
  assert.equal(await page.getByTestId('route').textContent(), '/hpos/pos')
  await manage.click()
  await page.evaluate(() => { window.fixture.mode = 'correct' })
  await pin.fill('123456789012'); await unlock.click()
  await page.waitForFunction(() => document.querySelector('[data-testid="route"]')?.textContent === '/hpos/manage')
  const calls = await page.evaluate(() => window.fixture.calls)
  assert.equal(calls.at(-1).staff_id, '55555555-5555-4555-8555-555555555555')
  assert.equal(calls.at(-1).pin, '123456789012')
  assert.equal(await page.evaluate(() => JSON.stringify(sessionStorage).includes('123456789012')), false)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.getByRole('button', { name: 'Unlock with manager PIN' }).waitFor()
  await dialog.waitFor({ state: 'hidden' })
  await page.goto(`${origin}/?start=/hpos/stock`)
  await dialog.waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Unlock with manager PIN' }).waitFor()
  await page.evaluate(() => { window.fixture.locked = true; window.dispatchEvent(new Event('bar-till-operator-cleared')) })
  await page.getByRole('status', { name: 'Serving session locked' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Unlock with manager PIN' }).count(), 0)
  await page.evaluate(() => { window.fixture.locked = false; window.dispatchEvent(new Event('bar-till-operator-activated')) })
  await page.getByRole('button', { name: 'Unlock with manager PIN' }).waitFor()
  assert.deepEqual(errors, [])
})
