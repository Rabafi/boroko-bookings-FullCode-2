import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Mount the real Till with a synthetic adapter. No customer, payment provider,
// database or public network is contacted.
const fixture = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router'
import {AccessContext, AuthContext, SettingsContext} from './src/renderer/src/app-context.jsx'
import HposTerminal from './src/renderer/src/components/hospitality-pos/HposTerminal.jsx'
const bar=window.__mode==='bar'
const outlet={id:'outlet-fixture',name:'Fixture Bar',active:true,is_active:true,cash_model:'personal_bank'}
const items=[{id:'11111111-1111-4111-8111-111111111111',name:'Fixture Lemonade',category:'Drinks',price:18,tax_rate:0,
  unit:'each',is_available:true,available:true,stock_method:'non_stock',depletion_qty:1}]
window.__orders=[]
const pos={
 getMenuItems:async()=>items,getMenuStockReadiness:async()=>({success:true,rows:items.map(item=>({menu_item_id:item.id,readiness:'non_stock'}))}),
 getModifierGroups:async()=>[],getRecipes:async()=>[],getStaff:async()=>[],getTabs:async()=>[],
 getCurrentShift:async()=>({id:'shift-fixture',status:'open'}),getUnconfirmedPosUsage:async()=>({usage:{},orderCount:0}),
 getHardwareSettings:async()=>({}),getPaymentTerminalSettings:async()=>({}),getPendingComp:async()=>null,
 getPendingPosSubmitAttempt:async()=>({success:true,resolved:false}),getOpenIntents:async()=>[],updateCustomerDisplay:async()=>{},
 quoteSale:async({items})=>({complete:true,data:{shift_id:'shift-fixture',quote_hash:'a'.repeat(64),totalCents:items.reduce((sum,item)=>sum+item.quantity*1800,0)}}),
 createOrder:async payload=>{window.__orders.push(payload.submit_intent_id);if(window.__orders.length===1)
   return new Promise((_resolve,reject)=>{window.__rejectPayment=()=>reject(new Error('Fixture response lost'))});
   return {success:false,error:'Fixture definitive refusal'};}
}
const outlets={getAll:async()=>[outlet]}
window.__tillApi={pos,inventory:{},outlets}
window.api={barLocal:{query:async()=>({complete:false}),getOpenIntents:async()=>[]},pos,inventory:{},outlets}
createRoot(document.getElementById('root')).render(<MemoryRouter>
 <AuthContext.Provider value={{user:{id:'staff-fixture',name:'Fixture staff',role:'owner',lodge_id:'business-fixture',localAuthority:bar}}}>
 <SettingsContext.Provider value={{settings:{id:'business-fixture',lodge_id:'business-fixture',outlet_id:'outlet-fixture',device_id:'device-fixture',authority_mode:bar?'bar_local':'cloud',hospitality_mode:bar?'bar_only':'restaurant_bar',currency:'BWP'}}}>
 <AccessContext.Provider value={{capabilities:{},allowedOutletIds:null,entitlement:{product_id:'hospitality-pos',commercial_package_key:'bar_pos',enterprise_addons:[],lodge_id:'business-fixture'}}}>
 <HposTerminal/></AccessContext.Provider></SettingsContext.Provider></AuthContext.Provider></MemoryRouter>)`

test('Bar keeps uncertain payments open and retries the original operation', { timeout: 90000 }, async () => {
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(p => p && existsSync(p))
  assert.ok(executablePath, 'An installed browser is required. No browser download is permitted.')
  const bundle = await build({ stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic', logLevel: 'silent', plugins: [{ name: 'synthetic-till', setup(b) {
      b.onResolve({ filter: /\.\/bar-local\/nativeTillApi\.js$/ }, () => ({ path: 'fixture', namespace: 'fixture' }))
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const createLocalHposTillApi=()=>window.__tillApi', loader: 'js' }))
    } }] })
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  try {
    for (const mode of ['bar', 'restaurant']) {
      const context = await browser.newContext({ serviceWorkers: 'block' })
      try {
        await context.route('**/*', route => route.request().url() === 'http://127.0.0.1:41777/'
          ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html data-product="hospitality-pos"><body><div id="root"></div></body></html>' })
          : route.abort())
        const page = await context.newPage(), errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.goto('http://127.0.0.1:41777/')
        await page.evaluate(value => { window.__mode = value }, mode)
        await page.addScriptTag({ content: bundle.outputFiles[0].text })
        await page.getByRole('button', { name: 'Add Fixture Lemonade to order' }).press('Enter')
        await page.getByRole('button', { name: 'Cash', exact: true }).first().press('Enter')
        const back = page.getByRole('button', { name: 'Back', exact: true })
        await back.waitFor()
        assert.equal(await back.isEnabled(), true)
        if (mode === 'restaurant') {
          await back.click()
          await back.waitFor({ state: 'hidden' })
          assert.deepEqual(errors, [])
          continue
        }
        await page.getByRole('button', { name: 'Exact', exact: true }).click()
        await page.getByRole('button', { name: 'Take payment', exact: true }).click()
        try { await page.waitForFunction(() => typeof window.__rejectPayment === 'function', null, { timeout: 5000 }) }
        catch (error) { throw new Error(`Payment did not dispatch. ${errors.join('; ')} ${String(await page.locator('body').innerText()).slice(-4500)} ${error.message}`) }
        assert.equal(await back.isDisabled(), true)
        await page.keyboard.press('Escape')
        assert.equal(await back.isVisible(), true)
        await page.evaluate(() => window.__rejectPayment())
        await page.getByRole('button', { name: 'Retry this exact attempt' }).waitFor()
        assert.equal(await back.isDisabled(), true)
        await page.keyboard.press('Escape')
        assert.equal(await back.isVisible(), true)
        await page.getByRole('button', { name: 'Retry this exact attempt' }).click()
        await page.waitForFunction(() => window.__orders.length === 2)
        await back.waitFor({ state: 'visible' })
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Back' && !button.disabled))
        const ids = await page.evaluate(() => window.__orders)
        assert.ok(ids[0]); assert.equal(ids[0], ids[1])
        await back.click()
        await back.waitFor({ state: 'hidden' })
        assert.deepEqual(errors, [])
      } finally { await context.close() }
    }
  } finally { await browser.close() }
})
