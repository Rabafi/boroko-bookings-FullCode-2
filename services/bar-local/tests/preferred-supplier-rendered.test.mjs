import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'

const entry = `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {MemoryRouter} from 'react-router';
import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
import Suggestions from './src/renderer/src/components/restaurant/RestaurantPurchaseSuggestions.jsx';
const scope={business_id:'11111111-1111-4111-8111-111111111111',outlet_id:'22222222-2222-4222-8222-222222222222',actor_staff_id:'33333333-3333-4333-8333-333333333333',device_id:'device',role:'manager'};
const product='55555555-5555-4555-8555-555555555555', supplier='66666666-6666-4666-8666-666666666666';
let saved=null, open=null; window.fixture={commands:[],retries:[]};
window.api={barLocal:{
  readHposMenu:async()=>({rows:[],complete:true}),
  getControlRecovery:async()=>null,setControlRecovery:async()=>{},clearControlRecovery:async()=>{},
  query:async name=>({data:name==='stock.list'?[{product_id:product,name:'Sample Water',track_stock:true,active:true,quantity:'4',reorder_level:'5',unit:'bottle',unit_cost:'2.00',version:4,product_version:2}]
    :name==='suppliers.list'?[{supplier_id:supplier,name:'Sample Supply',version:3,active:true}]
    :name==='supplier_items.list'?(saved?[saved]:[]):[],scope,complete:true,unavailable:[],pagination:{has_more:false},snapshot_watermark:9}),
  getOpenIntents:async()=>open?[{operation_id:open.operation_id}]:[],
  command:async value=>{window.fixture.commands.push(value);open=value;throw Error('lost reply')},
  retryOperation:async id=>{window.fixture.retries.push(id);saved={product_id:product,supplier_id:supplier,supplier_name:'Sample Supply',supplier_active:true,supplier_version:3,product_version:2,version:1,last_unit_cost:'4.2500'};open=null;return {outcome:'committed_local'}}
}};
createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:scope.actor_staff_id,localAuthority:true}}}>
<SettingsContext.Provider value={{settings:{authority_mode:'bar_local',property_type:'bar',lodge_id:scope.business_id,outlet_id:scope.outlet_id,currency:'BWP'}}}>
<AccessContext.Provider value={{capabilities:{'inventory.manage':location.search!=='?denied'}}}><Suggestions/></AccessContext.Provider>
</SettingsContext.Provider></AuthContext.Provider></MemoryRouter>);`

test('local preferred supplier requires explicit cost and retries the original operation', { timeout: 60000 }, async t => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const css = await postcss([tailwindcss(), autoprefixer()]).process(readFileSync('src/renderer/src/index.css', 'utf8'), { from: 'src/renderer/src/index.css' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><style>${css.css}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || undefined })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(8000)
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  const picker = page.getByRole('combobox', { name: 'Preferred supplier for Sample Water' })
  try { await picker.selectOption({ label: 'Sample Supply' }) }
  catch (error) { console.error('Preferred supplier fixture', await page.locator('body').innerText(), errors); throw error }
  const dialog = page.getByRole('dialog', { name: 'Review preferred supplier' })
  await dialog.waitFor()
  assert.equal(await dialog.getByLabel('Confirmed unit cost (BWP)').inputValue(), '')
  await dialog.getByLabel('Confirmed unit cost (BWP)').fill('4.2500')
  if (process.env.BAR_PREFERRED_SUPPLIER_CAPTURE) {
    await dialog.screenshot({ path: process.env.BAR_PREFERRED_SUPPLIER_CAPTURE })
  }
  await dialog.getByRole('button', { name: 'Save preferred supplier' }).click()
  await page.getByRole('button', { name: 'Retry saved operation' }).click()
  await page.getByText('The exact saved purchasing operation was confirmed locally.').waitFor()
  const result = await page.evaluate(() => window.fixture)
  assert.equal(result.commands.length, 1)
  assert.equal(result.commands[0].command, 'supplier_item.set')
  assert.equal(result.commands[0].payload.unit_cost, '4.2500')
  assert.deepEqual(result.retries, [result.commands[0].operation_id])
  await page.goto(origin + '?denied')
  await picker.waitFor()
  assert.equal(await picker.isDisabled(), true)
})
