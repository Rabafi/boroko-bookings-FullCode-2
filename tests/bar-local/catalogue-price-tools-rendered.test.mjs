import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import * as esbuild from 'esbuild'
import { captureSyntheticReview } from './fixtures/capture-synthetic-review.mjs'

test('Products price history selects a verified batch and approves its exact reversal', { timeout: 90000 }, async (t) => {
  const entry = `import React from 'react'; import {createRoot} from 'react-dom/client';
import { PriceToolsDialog } from './src/renderer/src/components/hospitality-pos/HposMenu.jsx';
import CataloguePriceBatch from './src/renderer/src/components/hospitality-pos/bar-local/CataloguePriceBatch.jsx';
const f=window.fixture={business:'11111111-1111-4111-8111-111111111111',outlet:'22222222-2222-4222-8222-222222222222',actor:'33333333-3333-4333-8333-333333333333',product:'44444444-4444-4444-8444-444444444444',source:'55555555-5555-4555-8555-555555555555',approval:'66666666-6666-4666-8666-666666666666',commands:[],approvals:[],applied:0};
const scope={business_id:f.business,outlet_id:f.outlet,actor_staff_id:f.actor};
const bridge={getOpenIntents:async()=>[],query:async(name,filters)=>{
  if(name==='audit.search') return {complete:true,unavailable:[],scope,snapshot_watermark:1,pagination:{has_more:false},data:[{action:'catalogue.price.batch',operation_id:f.source,created_at:'2026-12-26T10:00:00Z',after:{effective_date:'2026-12-26',reason:'Supplier cost',rows:[{product_id:f.product,price:'12.00',version:2}]}}]};
  if(name==='catalogue.price_reversal_preview') return {complete:true,scope,data:{scope:'business_wide',source_operation_id:filters.source_operation_id,effective_date:'2026-12-26',preview_hash:'a'.repeat(64),rows:[{product_id:f.product,name:'Demo drink',old_price:'12.00',new_price:'10.00',expected_version:2}]}};
  throw Error('Unexpected query '+name);
},requestApprovalForCommand:async request=>{f.approvals.push(request);return {approval_id:f.approval}},command:async request=>{f.commands.push(request);return {outcome:'committed_local',receipt:{operation_id:request.operation_id},result:{source_operation_id:f.source,rows:[{product_id:f.product}]}}}};
createRoot(document.getElementById('root')).render(<PriceToolsDialog busy={false} onDismiss={()=>{}}><CataloguePriceBatch bridge={bridge} items={[]} businessId={f.business} outletId={f.outlet} staffId={f.actor} catalogueVerified={true} onApplied={async()=>{f.applied++}}/></PriceToolsDialog>);`;
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, outfile: 'price-fixture.js', bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.png': 'dataurl', '.svg': 'dataurl' } })
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).contents
  const styles = bundle.outputFiles.find(file => file.path.endsWith('.css')).contents
  const baseStyles = readFileSync('src/renderer/src/styles/hospitality-pos.css')
  const server = createServer((req, res) => {
    if (req.url === '/fixture.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(script)
    if (req.url === '/fixture.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(styles)
    if (req.url === '/base.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(baseStyles)
    return res.writeHead(200, { 'content-type': 'text/html' }).end('<html data-product="hospitality-pos"><link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('combobox', { name: /Confirmed price batch/ }).selectOption('55555555-5555-4555-8555-555555555555')
  await captureSyntheticReview(page, 'products-price-history-1366')
  await page.getByRole('button', { name: 'Review reversal' }).click()
  await page.getByText('Demo drink', { exact: false }).waitFor()
  await page.getByLabel('Reason', { exact: true }).fill('Correct supplier price')
  await page.getByLabel('Different manager’s PIN').fill('2468')
  await page.getByRole('button', { name: 'Approve and reverse' }).click()
  await page.getByText('Reversal confirmed locally.', { exact: false }).waitFor()
  const result = await page.evaluate(() => ({ commands: window.fixture.commands, approvals: window.fixture.approvals, applied: window.fixture.applied }))
  assert.equal(result.commands.length, 1)
  assert.equal(result.approvals.length, 1)
  assert.equal(result.commands[0].command, 'catalogue.price.reverse')
  assert.equal(result.commands[0].payload.source_operation_id, '55555555-5555-4555-8555-555555555555')
  assert.equal(result.commands[0].operation_id, result.approvals[0].operation_id)
  assert.equal(result.commands[0].payload.approval_id, '66666666-6666-4666-8666-666666666666')
  assert.equal(result.applied, 1)
  assert.deepEqual(errors, [])
  for (const width of [900, 768]) {
    await page.setViewportSize({ width, height: 700 })
    await page.evaluate(() => { document.documentElement.style.zoom = '1.25' })
    const bounds = await page.locator('dialog').boundingBox()
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1
      && bounds.y + bounds.height <= 701, `Price tools must fit at ${width}px and 125% zoom: ${JSON.stringify(bounds)}`)
    await page.getByRole('button', { name: 'Close price tools' }).focus()
    assert.equal(await page.getByRole('button', { name: 'Close price tools' }).evaluate(el => el === document.activeElement), true)
  }
})
