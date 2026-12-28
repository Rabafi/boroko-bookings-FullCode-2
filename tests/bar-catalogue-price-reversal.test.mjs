import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import { isPriceBatchId, isPriceReversalConfirmed, verifiedPriceReversalPreview } from '../src/renderer/src/components/hospitality-pos/bar-local/cataloguePriceReversal.js'

const sourceId = '11111111-1111-4111-8111-111111111111'
const productId = '22222222-2222-4222-8222-222222222222'
const operationId = '33333333-3333-4333-8333-333333333333'
const scope = { businessId: 'business', outletId: 'outlet', staffId: 'owner', sourceId }
const response = () => ({ complete: true, scope: { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'owner' },
  data: { source_operation_id: sourceId, scope: 'business_wide', effective_date: '2026-12-22', preview_hash: 'a'.repeat(64),
    rows: [{ product_id: productId, name: 'Water', expected_version: 3, old_price: '19.80', new_price: '18.00' }] } })

test('reversal preview requires the original batch and current complete scoped prices', () => {
  assert.equal(verifiedPriceReversalPreview(response(), scope).rows[0].product_id, productId)
  assert.equal(isPriceBatchId('not-an-operation'), false)
  for (const field of ['business_id', 'outlet_id', 'actor_staff_id']) {
    const r = response(); r.scope[field] = 'other'
    assert.throws(() => verifiedPriceReversalPreview(r, scope))
  }
  for (const change of [r => { r.complete = false }, r => { r.data.source_operation_id = operationId },
    r => { r.data.preview_hash = 'bad' }, r => { r.data.rows.push(r.data.rows[0]) },
    r => { r.data.rows[0].expected_version = 0 }, r => { r.data.rows[0].old_price = 'NaN' },
    r => { r.data.rows[0].excluded = true }]) {
    const r = response(); change(r); assert.throws(() => verifiedPriceReversalPreview(r, scope))
  }
  const confirmed = { outcome: 'committed_local', receipt: { operation_id: operationId }, result: { source_operation_id: sourceId, rows: [{}] } }
  assert.equal(isPriceReversalConfirmed(confirmed, operationId, sourceId), true)
  assert.equal(isPriceReversalConfirmed(confirmed, sourceId, sourceId), false)
  assert.equal(isPriceReversalConfirmed(confirmed, operationId, operationId), false)
})

const executablePath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()
test('reversal review requires approval and recovers the original operation after a lost reply', {
  timeout: 60000, skip: !existsSync(executablePath) && 'No installed browser; no download is permitted.'
}, async (t) => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import CataloguePriceBatch from './src/renderer/src/components/hospitality-pos/bar-local/CataloguePriceBatch.jsx';
    const f=window.fixture, sourceId='${sourceId}', productId='${productId}';
    const bridge={getOpenIntents:async()=>f.pending,
      query:async(name,input)=>{f.queries.push({name,input});if(name==='audit.search')return {complete:true,unavailable:[],snapshot_watermark:1,pagination:{has_more:false},scope:{business_id:'business',outlet_id:'outlet',actor_staff_id:'owner'},data:[{action:'catalogue.price.batch',operation_id:sourceId,created_at:'2026-12-22T10:00:00Z',after:{effective_date:'2026-12-22',reason:'Water',rows:[{product_id:productId,price:'19.80',version:3}]}}]};return {complete:true,scope:{business_id:'business',outlet_id:'outlet',actor_staff_id:'owner'},data:{source_operation_id:sourceId,scope:'business_wide',effective_date:'2026-12-22',preview_hash:'a'.repeat(64),rows:[{product_id:productId,name:'Water',expected_version:3,old_price:'19.80',new_price:'18.00'}]}}},
      requestApprovalForCommand:async req=>{f.approvals.push(req);return {approval_id:'approval'}},
      command:async req=>{f.commands.push(req);f.pending=[{operation_id:req.operation_id,command:req.command,scope:{business_id:'business',outlet_id:'outlet',actor_staff_id:'owner'}}];return {outcome:'unknown'}},
      retryOperation:async id=>{f.retries.push(id);f.pending=[];return {outcome:'committed_local',receipt:{operation_id:id},result:{source_operation_id:sourceId,rows:[{product_id:productId,price:'18.00',version:4}]}}}};
    createRoot(document.getElementById('root')).render(<CataloguePriceBatch bridge={bridge} items={[]} businessId="business" outletId="outlet" staffId="owner" catalogueVerified={true} onApplied={async()=>{f.applied++}}/>);`
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(
    `<!doctype html><div id="root"></div><script>window.fixture={pending:[],queries:[],approvals:[],commands:[],retries:[],applied:0}</script><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ executablePath, headless: true }); t.after(() => browser.close())
  const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByLabel('Confirmed price batch').selectOption(sourceId)
  await page.getByRole('button', { name: 'Review reversal' }).click()
  await page.getByText('19.80 → 18.00', { exact: false }).waitFor()
  assert.equal(await page.evaluate(() => window.fixture.commands.length), 0)
  await page.getByLabel('Reason').fill('Correct the approved batch')
  await page.getByLabel('Different manager’s PIN').fill('5678')
  await page.getByRole('button', { name: 'Approve and reverse' }).click()
  await page.getByRole('button', { name: 'Check original reversal' }).click()
  const f = await page.evaluate(() => window.fixture)
  assert.deepEqual(f.queries.find(query => query.name === 'catalogue.price_reversal_preview'), { name: 'catalogue.price_reversal_preview', input: { source_operation_id: sourceId } })
  assert.equal(f.approvals.length, 1); assert.equal(f.commands.length, 1)
  assert.deepEqual(f.approvals[0].payload, { source_operation_id: sourceId, preview_hash: 'a'.repeat(64), reason: 'Correct the approved batch' })
  assert.equal(f.commands[0].payload.approval_id, 'approval')
  assert.deepEqual(f.retries, [f.commands[0].operation_id]); assert.equal(f.applied, 1)
})

test('late reversal reads and approvals cannot cross a scope switch and return', {
  timeout: 60000, skip: !existsSync(executablePath) && 'No installed browser; no download is permitted.'
}, async (t) => {
  const entry = `
    import React, {useState} from 'react'; import {createRoot} from 'react-dom/client';
    import CataloguePriceBatch from './src/renderer/src/components/hospitality-pos/bar-local/CataloguePriceBatch.jsx';
    const f=window.fixture;
    const response=()=>({complete:true,scope:{business_id:'business',outlet_id:'outlet',actor_staff_id:'owner'},
      data:{source_operation_id:'${sourceId}',scope:'business_wide',effective_date:'2026-12-22',preview_hash:'a'.repeat(64),
        rows:[{product_id:'${productId}',name:'Water',expected_version:3,old_price:'19.80',new_price:'18.00'}]}});
    const bridge={getOpenIntents:async()=>[],query:async(name)=>{if(name==='audit.search')return {complete:true,unavailable:[],snapshot_watermark:1,pagination:{has_more:false},scope:{business_id:'business',outlet_id:'outlet',actor_staff_id:'owner'},data:[]};if (!f.delayed) {f.delayed=true;return new Promise(resolve=>{window.resolveQuery=()=>resolve(response())})} return response()},
      requestApprovalForCommand:async()=>new Promise(resolve=>{window.resolveApproval=()=>resolve({approval_id:'approval'})}),
      command:async()=>{f.commands++;return {outcome:'unknown'}}};
    function App(){const [staff,setStaff]=useState('owner');window.switchStaff=setStaff;return <>
      <span data-testid="staff">{staff}</span><CataloguePriceBatch bridge={bridge} items={[]} businessId="business" outletId="outlet" staffId={staff} catalogueVerified={true} onApplied={async()=>{}}/>
    </>};createRoot(document.getElementById('root')).render(<App/>);`
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(
    `<!doctype html><div id="root"></div><script>window.fixture={commands:0}</script><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ executablePath, headless: true }); t.after(() => browser.close())
  const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`)
  const changeStaff = async staff => {
    await page.evaluate(value => window.switchStaff(value), staff)
    await page.getByTestId('staff').getByText(staff, { exact: true }).waitFor()
  }
  await page.getByText('Find an older batch by reference').click()
  await page.getByLabel('Original batch operation ID').fill(sourceId)
  await page.getByRole('button', { name: 'Review reversal' }).click()
  await page.waitForFunction(() => typeof window.resolveQuery === 'function')
  await changeStaff('other'); await changeStaff('owner')
  await page.evaluate(() => window.resolveQuery())
  await page.waitForTimeout(100)
  assert.equal(await page.getByText('Review restoration for 2026-12-22').count(), 0)
  await page.getByLabel('Original batch operation ID').fill(sourceId)
  await page.getByRole('button', { name: 'Review reversal' }).click()
  await page.getByText('19.80 → 18.00', { exact: false }).waitFor()
  await page.getByLabel('Reason').fill('Correct the batch')
  await page.getByLabel('Different manager’s PIN').fill('5678')
  await page.getByRole('button', { name: 'Approve and reverse' }).click()
  await page.waitForFunction(() => typeof window.resolveApproval === 'function')
  await changeStaff('other'); await changeStaff('owner')
  await page.evaluate(() => window.resolveApproval())
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => window.fixture.commands), 0)
  assert.equal(await page.getByText('Review restoration for 2026-12-22').count(), 0)
})
