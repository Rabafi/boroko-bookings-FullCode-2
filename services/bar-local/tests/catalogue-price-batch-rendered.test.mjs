import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const executablePath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()
const entry = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import CataloguePriceBatch from './src/renderer/src/components/hospitality-pos/bar-local/CataloguePriceBatch.jsx'
const f=window.fixture
const bridge={
  getOpenIntents: async()=>f.pending,
  query: async(name,input)=>{f.queries.push({name,input});return {complete:true,scope:{actor_staff_id:'owner',outlet_id:'outlet'},data:{scope:'business_wide',tax_version:1,tax_basis:'exclusive',effective_date:f.invalidDate ? null : '2026-12-22',preview_hash:'a'.repeat(64),rows:[{product_id:'one',name:'Water',version:2,old_price:'18.00',new_price:'19.80',tax_rate:'0.14',unit_cost:'10',pack_variants:[]}]}}},
  requestApprovalForCommand: async(request)=>{f.approvals.push(request);return {approval_id:'approval'}},
  command: async(request)=>{f.commands.push(request);f.pending=[{operation_id:request.operation_id,command:request.command,scope:{actor_staff_id:'owner',outlet_id:'outlet'}}];return {outcome:'unknown'}},
  retryOperation: async(id)=>{f.retries.push(id);f.pending=[];return {outcome:'committed_local',receipt:{operation_id:id}}}
}
createRoot(document.getElementById('root')).render(<CataloguePriceBatch bridge={bridge} items={[{id:'one',name:'Water'},{id:'two',name:'Juice'}]} staffId='owner' outletId='outlet' onApplied={async()=>{f.applied++}} />)
`

test('bulk price preview is read-only and unknown application recovers the same operation', {
  timeout: 60000, skip: !existsSync(executablePath) && 'No installed browser; no download is permitted.'
}, async (t) => {
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(
    `<!doctype html><div id="root"></div><script>window.fixture={pending:[],queries:[],approvals:[],commands:[],retries:[],applied:0}</script><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const browser = await chromium.launch({ executablePath, headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByText('Bulk price review').click()
  await page.getByText('Future dates cannot be scheduled here.', { exact: false }).waitFor()
  assert.equal(await page.locator('input[type="date"]').count(), 0)
  await page.getByLabel('Water').check()
  await page.getByLabel('Amount, positive or negative').fill('10')
  await page.evaluate(() => { window.fixture.invalidDate = true })
  await page.getByRole('button', { name: 'Preview selected prices' }).click()
  await page.getByText('The price preview could not be verified.').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Approve and apply batch' }).count(), 0)
  await page.evaluate(() => { window.fixture.invalidDate = false })
  await page.getByRole('button', { name: 'Preview selected prices' }).click()
  await page.getByText('18.00 → 19.80', { exact: false }).waitFor()
  assert.equal(await page.evaluate(() => window.fixture.commands.length), 0)
  await page.getByLabel('Reason').fill('Reviewed prices')
  await page.getByLabel('Different manager’s PIN').fill('5678')
  await page.getByRole('button', { name: 'Approve and apply batch' }).click()
  await page.getByRole('button', { name: 'Check saved price batch' }).click()
  const result = await page.evaluate(() => window.fixture)
  assert.equal(result.commands.length, 1)
  assert.equal(result.approvals.length, 1)
  assert.equal(result.queries.length, 2)
  assert.ok(result.queries.every(query => query.name === 'catalogue.price_preview' && query.input.effective_date === null))
  assert.equal(result.commands[0].payload.effective_date, '2026-12-22')
  assert.deepEqual(result.retries, [result.commands[0].operation_id])
  assert.equal(result.applied, 1)
})
