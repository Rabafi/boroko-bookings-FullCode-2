import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const chrome = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH ||
  (existsSync(chromium.executablePath()) ? chromium.executablePath() : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')

// Mount the actual Till. Only its local authority adapter is replaced with an
// isolated fixture, so no customer data, payment or network service is used.
const entry = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router'
import {AccessContext, AuthContext, SettingsContext} from './src/renderer/src/app-context.jsx'
import HposTerminal from './src/renderer/src/components/hospitality-pos/HposTerminal.jsx'
const outlet = {id:'outlet-fixture',name:'Fixture Bar',active:true,is_active:true,cash_model:'personal_bank'}
const ids = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444']
const items = ['Fixture Lemonade', ...(window.__suggestionFixture ? ['Fixture Water','Fixture Tonic','Fixture Juice'] : [])]
  .map((name,i)=>({id:ids[i],name,category:'Drinks',price:18,tax_rate:0,unit:'each',
    is_available:true,available:true,stock_method:'non_stock',depletion_qty:1}))
const pos = {
  getMenuItems:async()=>items, getMenuStockReadiness:async()=>({success:true,rows:items.map(item=>({menu_item_id:item.id,readiness:'non_stock'}))}),
  getModifierGroups:async()=>[],getRecipes:async()=>[],getStaff:async()=>[],getTabs:async()=>[],
  getCurrentShift:async()=>({id:'shift-fixture',status:'open'}),getUnconfirmedPosUsage:async()=>({usage:{},orderCount:0}),
  getHardwareSettings:async()=>({}),getPaymentTerminalSettings:async()=>({}),getPendingComp:async()=>null,
  getPendingPosSubmitAttempt:async()=>({success:true,resolved:false}),getOpenIntents:async()=>[],
  updateCustomerDisplay:async()=>{},quoteSale:async({items})=>({complete:true,data:{shift_id:'shift-fixture',quote_hash:'a'.repeat(64),totalCents:items.reduce((sum,item)=>sum+item.quantity*1800,0)}}),
}
window.__tillApi={pos,inventory:{},outlets:{getAll:async()=>[outlet]}}
const scope={business_id:'business-fixture',outlet_id:'outlet-fixture',actor_staff_id:'staff-fixture',device_id:'device-fixture'}
window.api={barLocal:{
  query:async()=>({complete:true,scope,snapshot_watermark:7,unavailable:[],pagination:{has_more:false},
    data:{available:true,catalogue_version:'3',bucket:'1',valid_until:new Date(Date.now()+600000).toISOString(),
      candidates:{[ids[0]]:[ids[2]],[ids[1]]:[ids[3]]},period_favourites:[ids[0]]}}),
  getCatalogueSnapshot:async()=>({snapshot:{complete:true,scope,snapshot_watermark:7}})
},pos:new Proxy({}, {get(){throw Error('Cloud access denied')}})}
if(window.__suggestionFixture) localStorage.setItem('hpos:suggestions:business-fixture:outlet-fixture','enabled')
createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:'staff-fixture',name:'Fixture staff',role:'owner',lodge_id:'business-fixture',localAuthority:true}}}>
  <SettingsContext.Provider value={{settings:{id:'business-fixture',lodge_id:'business-fixture',outlet_id:'outlet-fixture',device_id:'device-fixture',authority_mode:'bar_local',hospitality_mode:'bar_only',currency:'BWP'}}}>
    <AccessContext.Provider value={{capabilities:{},allowedOutletIds:null,entitlement:{product_id:'hospitality-pos',commercial_package_key:'bar_pos',enterprise_addons:[],lodge_id:'business-fixture'}}}><HposTerminal/></AccessContext.Provider>
  </SettingsContext.Provider></AuthContext.Provider></MemoryRouter>)
`

async function startTill(t, suggestions=false) {
  assert.ok(existsSync(chrome), 'Set BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH to an installed browser')
  const bundle = await esbuild.build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,
    platform:'browser',format:'iife',jsx:'automatic',plugins:[{name:'isolated-till-adapter',setup(build){
      build.onResolve({filter:/\.\/bar-local\/nativeTillApi\.js$/},()=>({path:'fixture',namespace:'fixture'}))
      build.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const createLocalHposTillApi=()=>window.__tillApi',loader:'js'}))
    }}]})
  const css=readFileSync('src/renderer/src/styles/hospitality-pos.css','utf8')
  const server=createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(
    `<!doctype html><html data-product="hospitality-pos"><style>${css}</style><div id="root"></div><script>window.__suggestionFixture=${suggestions}</script><script>${bundle.outputFiles[0].text}</script></html>`))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve))})
  const browser=await chromium.launch({headless:true,executablePath:chrome})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  const origin=`http://127.0.0.1:${server.address().port}`
  await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort())
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(8000)
  await page.goto(origin)
  return {page,errors}
}

test('real Till undoes quantity and removal, then clears history when payment opens', {timeout:60000}, async t => {
  const {page,errors}=await startTill(t)
  try { await page.getByRole('button',{name:'Add Fixture Lemonade to order'}).press('Enter') }
  catch (error) { throw Error(`Till fixture did not load. Page errors: ${errors.join('; ')}. ${error.message}`) }
  await page.getByRole('button',{name:'Increase Fixture Lemonade quantity'}).press('Enter')
  await page.getByRole('button',{name:'Undo last edit'}).press('Enter')
  await page.getByRole('button',{name:'Remove Fixture Lemonade'}).press('Enter')
  if(process.env.BAR_GUIDE_CAPTURE_DIR) {
    await page.getByText('Remove item',{exact:true}).waitFor()
    await page.screenshot({path:`${process.env.BAR_GUIDE_CAPTURE_DIR}/43-basket-history.png`})
  }
  await page.getByRole('button',{name:'Undo last edit'}).press('Enter')
  await page.getByRole('button',{name:'Remove Fixture Lemonade'}).waitFor()
  const undo=page.getByRole('button',{name:'Undo last edit'})
  await page.getByRole('button',{name:'Cash',exact:true}).first().press('Enter')
  await undo.waitFor({state:'hidden'})
  assert.deepEqual(errors,[])
})

test('real Till keeps the first suggestion anchor until the basket is empty', {timeout:60000}, async t => {
  const {page,errors}=await startTill(t,true)
  const strip=page.getByLabel('Sales suggestions')
  await strip.getByText('Popular in this period').waitFor()
  const card=(name)=>page.getByRole('button',{name:`Add ${name} to order`})
  await card('Fixture Lemonade').press('Enter')
  await strip.getByRole('button',{name:/Fixture Tonic/}).waitFor()
  await card('Fixture Water').press('Enter')
  await page.getByRole('button',{name:'Remove Fixture Lemonade'}).press('Enter')
  await strip.getByRole('button',{name:/Fixture Tonic/}).waitFor()
  assert.equal(await strip.getByRole('button',{name:/Fixture Juice/}).count(),0)
  await page.getByRole('button',{name:'Remove Fixture Water'}).press('Enter')
  await card('Fixture Water').press('Enter')
  await strip.getByRole('button',{name:/Fixture Juice/}).waitFor()
  assert.equal(await strip.getByRole('button',{name:/Fixture Tonic/}).count(),0)
  assert.deepEqual(errors,[])
})
