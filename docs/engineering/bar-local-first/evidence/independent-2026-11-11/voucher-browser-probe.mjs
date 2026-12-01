// Reviewer diagnostic: actual React page, synthetic local bridge, no customer data/DB.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { createServer } from 'node:http'
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const require = createRequire(import.meta.url)
const { build } = require('esbuild')
const { chromium } = require('playwright')
const dir = dirname(fileURLToPath(import.meta.url))
const root = resolve(dir, '../../../../..')
const bundle = await build({
  stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import Page from './src/renderer/src/components/restaurant/RestaurantGrowthControls.jsx'; createRoot(document.getElementById('root')).render(<Page tabKey="customer-funds" localAuthority />);`, resolveDir: root, loader: 'jsx' },
  bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
  plugins: [{ name: 'synthetic-context', setup(b) {
    b.onResolve({ filter: /app-context$/ }, () => ({ path: 'context', namespace: 'probe' }))
    b.onLoad({ filter: /.*/, namespace: 'probe' }, () => ({ contents: `export const useAccess=()=>({user:{id:'staff-1'}}); export const useSettings=()=>({settings:{id:'biz-1',outlet_id:'out-1'}});`, loader: 'js' }))
  } }]
})
const server = createServer((req, res) => {
  if (req.url === '/app.js') res.writeHead(200, {'content-type':'text/javascript'}).end(bundle.outputFiles[0].text)
  else res.writeHead(200, {'content-type':'text/html'}).end('<!doctype html><div id="root"></div><script src="/app.js"></script>')
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch({headless:true, executablePath:process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH})
const observed = []
try {
  const context = await browser.newContext()
  await context.addInitScript(() => {
    window.probeCalls=[]
    window.api={barLocal:{
      query:async()=>{ if(sessionStorage.getItem('failQuery')==='yes') throw Error('synthetic catalogue transport failure'); return {complete:true,data:[],pagination:{has_more:false,next_cursor:null},snapshot_watermark:7,scope:{business_id:'biz-1',outlet_id:'out-1',actor_staff_id:'staff-1'}} },
      getOpenIntents:async()=>JSON.parse(localStorage.getItem('probeOpen')||'[]'),
      requestApprovalForCommand:async()=>({approval_id:'123e4567-e89b-42d3-a456-426614174001'}),
      command:async request=>{window.probeCalls.push(request);localStorage.setItem('probeOpen',JSON.stringify([{operation_id:request.operation_id}]));return {outcome:'unknown'}},
      retryOperation:async id=>{window.probeCalls.push({retry:id});return {outcome:'committed_local'}}
    }}
  })
  const page = await context.newPage()
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(url)
  await page.getByLabel('Code',{exact:true}).fill('REVIEW-ONE')
  await page.getByLabel('Value',{exact:true}).fill('25.00')
  await page.getByLabel('Approving manager PIN').fill('123456')
  await page.getByRole('button',{name:'Issue gift card'}).click()
  await page.getByText('The voucher result is unresolved.',{exact:false}).waitFor()
  const keys=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hpos:bar-local:voucher.issue:')))
  assert.equal(keys.length,1)
  await page.reload()
  await page.getByRole('button',{name:'Issue gift card'}).waitFor()
  assert.equal(await page.getByLabel('Code',{exact:true}).inputValue(),'')
  assert.equal(await page.getByLabel('Value',{exact:true}).inputValue(),'')
  assert.equal(await page.getByRole('button',{name:/retry|recover/i}).count(),0)
  observed.push({finding:'voucher recovery UI lost after reload',savedIntentCount:keys.length,codeAfterReload:'',amountAfterReload:'',recoveryButtons:0})
  await page.getByLabel('Code',{exact:true}).fill('REVIEW-TWO')
  await page.getByLabel('Value',{exact:true}).fill('30.00')
  await page.getByLabel('Approving manager PIN').fill('123456')
  await page.getByRole('button',{name:'Issue gift card'}).click()
  await page.getByText('A different voucher operation is unresolved.',{exact:false}).waitFor()
  assert.equal(await page.evaluate(()=>window.probeCalls.length),0)
  observed.push({finding:'new voucher blocked by hidden saved operation',newCommandCount:0})
  await page.evaluate(()=>sessionStorage.setItem('failQuery','yes'))
  await page.reload()
  await page.getByText('No local Bar vouchers have been issued for this outlet.').waitFor()
  await page.waitForTimeout(100)
  assert.ok(errors.some(e=>e.includes('synthetic catalogue transport failure')))
  assert.equal(await page.getByText('synthetic catalogue transport failure',{exact:false}).count(),0)
  observed.push({finding:'failed voucher read displays confirmed-empty wording',pageErrors:errors.filter(e=>e.includes('synthetic catalogue transport failure')),visibleLoadError:false})
  console.log(JSON.stringify(observed,null,2))
  await writeFile(resolve(dir,'voucher-browser-results.json'),JSON.stringify(observed,null,2)+'\n')
  await context.close()
} finally {
  await browser.close()
  await new Promise(r=>server.close(r))
}
