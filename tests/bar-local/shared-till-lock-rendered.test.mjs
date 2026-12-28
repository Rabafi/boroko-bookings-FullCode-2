import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { renderedFixtureLifecycle } from './fixtures/rendered-fixture-lifecycle.mjs'

const entry = `
import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route } from 'react-router'
import { AuthContext, SettingsContext, AccessContext } from './src/renderer/src/app-context.jsx'
import Layout from './src/renderer/src/components/hospitality-pos/HposLayout.jsx'
import Terminal from './src/renderer/src/components/hospitality-pos/HposTerminal.jsx'
import { localBarServingSessionView } from './src/renderer/src/components/hospitality-pos/bar-local/servingSessionView.js'
const ids={business:'11111111-1111-4111-8111-111111111111',outlet:'22222222-2222-4222-8222-222222222222',
  owner:'33333333-3333-4333-8333-333333333333',cashier:'55555555-5555-4555-8555-555555555555',
  device:'44444444-4444-4444-8444-444444444444'}
const staff=[{id:ids.owner,name:'Fixture owner',role:'owner',has_pin:true},
  {id:ids.cashier,name:'Fixture cashier',role:'cashier',has_pin:true}]
const f=window.fixture={actor:ids.owner,kind:'base',calls:[]}
const caps=id=>id===ids.owner?['pos.view','pos.manage','staff.manage','settings.manage']:['pos.view','pos.manage']
const bridge={
  getServingSession:async()=>f.actor?{kind:f.kind,staff:{staff_id:f.actor,role:f.actor===ids.owner?'owner':'cashier',capabilities:caps(f.actor)},
    business_id:ids.business,outlet_id:ids.outlet,device_id:ids.device,authority_epoch:1,generation:0}:null,
  activateTillOperator:async({staff_id,outlet_id,pin})=>{
    f.calls.push(['activate',staff_id]); if(pin!==(staff_id===ids.owner?'246824682468':'2468')){f.actor=null;throw Error('Incorrect staff PIN')}
    f.actor=staff_id;f.kind='operator';return{staff:staff.find(s=>s.id===staff_id),outlet_id}
  },
  deactivateTillOperator:async()=>{f.actor=null;return{success:true}},
  verifyManagerPin:async({staff_id})=>({success:f.actor===ids.owner&&staff_id===ids.owner,verified:f.actor===ids.owner&&staff_id===ids.owner}),
  query:async(name)=>({complete:true,pagination:{has_more:false},unavailable:[],snapshot_watermark:1,
    scope:{business_id:ids.business,outlet_id:ids.outlet,device_id:ids.device,actor_staff_id:f.actor},
    data:name==='cashup.mine'?{shift:{id:'shift',staff_id:f.actor,status:'open'},submission:null}:[]}),
  getStatus:async()=>({authority_mode:'bar_local',adapter:{authority:{authority_mode:'bar_local',business_id:ids.business,active_outlet_id:ids.outlet}}}),
  getCatalogueSnapshot:async()=>({complete:true}),getOpenIntents:async()=>[],
  toggleFullScreen:async()=>({success:true,fullScreen:false})
}
const outlet={id:ids.outlet,name:'Fixture Bar',active:true,is_active:true,cash_model:'personal_bank'}
const item={id:'77777777-7777-4777-8777-777777777777',name:'Fixture drink',price:18,tax_rate:0,stock_method:'non_stock'}
const pos={getStaff:async()=>staff,getMenuItems:async()=>{if(!f.actor) throw Error('Operator locked');return [item]},getMenuStockReadiness:async()=>({success:true,rows:[]}),
  getModifierGroups:async()=>[],getRecipes:async()=>[],getTabs:async()=>[],
  getCurrentShift:async()=>({id:'shift',status:'open'}),getHardwareSettings:async()=>({}),getPendingComp:async()=>null,
  getPendingPosSubmitAttempt:async()=>({success:true,resolved:false}),getOpenIntents:async()=>[]}
const outlets={getAll:async()=>{if(!f.actor) throw Error('Operator locked');return [outlet]}}
window.__tillApi={pos,inventory:{},outlets};window.api={barLocal:bridge,pos,inventory:{},outlets}
const settings={id:ids.business,lodge_id:ids.business,outlet_id:ids.outlet,device_id:ids.device,
  authority_mode:'bar_local',authority_epoch:1,hospitality_mode:'bar_only',currency:'BWP',cash_model:'personal_bank'}
const base={business_id:ids.business,outlet_id:ids.outlet,device_id:ids.device,authority_epoch:1}
function FixtureShell(){
  const [serving,setServing]=useState(null)
  const [mount,setMount]=useState(0)
  useEffect(()=>{
    const refresh=()=>{void bridge.getServingSession().then(setServing)}
    const lock=()=>setServing(null)
    const remount=()=>setMount(n=>n+1)
    refresh();window.addEventListener('bar-till-operator-activated',refresh)
    window.addEventListener('bar-till-operator-cleared',lock)
    window.addEventListener('fixture-remount',remount)
    return()=>{window.removeEventListener('bar-till-operator-activated',refresh);window.removeEventListener('bar-till-operator-cleared',lock);window.removeEventListener('fixture-remount',remount)}
  },[])
  window.fixture.remount=()=>window.dispatchEvent(new Event('fixture-remount'))
  const session=localBarServingSessionView({...base,staff:{}},serving)
  const user={id:session.staff.staff_id,lodge_id:ids.business,role:session.staff.role,
    name:staff.find(s=>s.id===session.staff.staff_id)?.name||'Till locked',localAuthority:true}
  const access={role:user.role,capabilities:Object.fromEntries(session.staff.capabilities.map(c=>[c,true])),
    entitlement:{product_id:'hospitality-pos',commercial_package_key:'bar_pos',enterprise_addons:[],local_entitlement_status:'verified'}}
  return <AuthContext.Provider value={{user,logout:()=>{}}}>
  <SettingsContext.Provider value={{settings}}><AccessContext.Provider value={access}>
    <MemoryRouter initialEntries={['/hpos/pos']}><Routes><Route element={<Layout/>}>
      <Route path="/hpos/pos" element={<Terminal key={mount}/>}/><Route path="/hpos/manage" element={<p>Owner workspace</p>}/>
    </Route></Routes></MemoryRouter>
  </AccessContext.Provider></SettingsContext.Provider>
</AuthContext.Provider>
}
createRoot(document.getElementById('root')).render(<FixtureShell/>)
`

test('shared Till never reverts to owner after a failed cashier PIN', { timeout: 120000 }, async t => {
  const bundle = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.png': 'dataurl', '.svg': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'synthetic-till', setup(b) {
      b.onResolve({ filter: /\.\/bar-local\/nativeTillApi\.js$/ }, () => ({ path: 'till', namespace: 'synthetic' }))
      b.onLoad({ filter: /.*/, namespace: 'synthetic' }, () => ({ contents: 'export const createLocalHposTillApi=()=>window.__tillApi', loader: 'js' }))
    } }] })
  const css = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
  const server = createServer((req, res) => {
    if (req.url === '/fixture.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].contents)
    return res.writeHead(200, { 'content-type': 'text/html' }).end('<html data-product="hospitality-pos"><style>' + css + '</style><div id="root"></div><script src="/fixture.js"></script></html>')
  })
  const lifecycle = renderedFixtureLifecycle(t, server, { closeTimeoutMs: 15000 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
  await lifecycle.setBrowser(browser)
  const page = await browser.newPage({ viewport: { width: 1366, height: 800 } })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const manage = page.getByRole('button', { name: 'Manage', exact: true })
  await manage.waitFor()
  await page.locator('.hpos-till-operator-trigger').click()
  let dialog = page.getByRole('dialog', { name: 'Who is taking this order?' })
  await dialog.getByRole('button', { name: /Fixture cashier/ }).click()
  await page.keyboard.type('2468')
  await dialog.getByRole('button', { name: 'Unlock Till' }).click()
  await page.getByRole('button', { name: 'Serving as Fixture cashier' }).waitFor()
  assert.equal(await manage.count(), 0)
  await page.getByRole('button', { name: 'Serving as Fixture cashier' }).click()
  dialog = page.getByRole('dialog', { name: 'Who is taking this order?' })
  await dialog.getByRole('button', { name: /Fixture owner/ }).click()
  await page.keyboard.type('0000')
  await dialog.getByRole('button', { name: 'Unlock Till' }).click()
  await dialog.getByRole('alert').getByText('Incorrect staff PIN').waitFor()
  assert.equal(await manage.count(), 0)
  assert.equal(await page.evaluate(() => window.fixture.actor), null)
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'dialog')
  await page.keyboard.type('2468246824689')
  await dialog.getByText('Staff PIN, 12 digits entered').waitFor({ state: 'attached' })
  await dialog.getByRole('button', { name: 'Unlock Till' }).click()
  await page.getByRole('button', { name: 'Serving as Fixture owner' }).waitFor()
  await manage.waitFor()
  await page.getByRole('button', { name: 'Serving as Fixture owner' }).click()
  dialog = page.getByRole('dialog', { name: 'Who is taking this order?' })
  await dialog.getByRole('button', { name: /Fixture cashier/ }).click()
  await page.keyboard.type('0000')
  await dialog.getByRole('button', { name: 'Unlock Till' }).click()
  await dialog.getByRole('alert').getByText('Incorrect staff PIN').waitFor()
  await page.evaluate(() => window.fixture.remount())
  await page.locator('.hpos-till-operator-trigger').click()
  dialog = page.getByRole('dialog', { name: 'Who is taking this order?' })
  await dialog.getByRole('button', { name: /Fixture cashier/ }).click()
  await page.keyboard.type('2468')
  await dialog.getByRole('button', { name: 'Unlock Till' }).click()
  await page.getByRole('button', { name: 'Serving as Fixture cashier' }).waitFor()
  assert.equal(await manage.count(), 0)
  assert.deepEqual(errors, [])
})
