import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const cache = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : ''
const executable = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || (() => {
  if (existsSync(chromium.executablePath())) return chromium.executablePath()
  if (!cache || !existsSync(cache)) return ''
  for (const name of readdirSync(cache).filter(x => /^chromium_headless_shell-\d+$/.test(x)).sort().reverse()) {
    const candidate = join(cache, name, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
    if (existsSync(candidate)) return candidate
  }
  return ''
})()

test('payroll comparison renders verified component deltas and withholds incompatible evidence', {
  timeout: 60000, skip: !executable && 'No installed Chromium found; this smoke never downloads a browser.'
}, async (t) => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import Panel from './src/renderer/src/components/restaurant-accounting/PayrollComparisonPanel.jsx';
    const staff='11111111-1111-4111-8111-111111111111', hash='a'.repeat(64);
    const line=(gross,tax,net)=>({staff_id:staff,staff_name:'Example employee',gross,tax,net,social_security:'0.00',pension:'0.00',health_fixed:'0.00',deductions:tax});
    const run=(id,start,end,gross,tax,net)=>({id,period_start:start,period_end:end,status:'finalised',calculation_version:'local-payroll-v1',snapshot_hash:hash,currency:'BWP',roster_complete:true,roster:[{staff_id:staff,disposition:'included'}],lines:[line(gross,tax,net)],gross_total:gross,deductions_total:tax,net_total:net});
    const prior=run('prior','2024-02-01','2024-02-29','100.00','10.00','90.00');
    const current=run('current','2024-03-01','2024-03-31','110.00','11.00','99.00');
    const api={async getRun(){return {...prior,currency:location.search?'USD':'BWP'}}};
    createRoot(document.getElementById('root')).render(<Panel api={api} current={current} runs={[prior]} watermark={1}/>);
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' } })
  const browser = await chromium.launch({ headless: true, executablePath: executable })
  t.after(() => browser.close())
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const page = await browser.newPage(), url = `http://127.0.0.1:${server.address().port}`
  await page.goto(url)
  await page.getByText('Compared with 2024-02-01–2024-02-29.', { exact: false }).waitFor()
  assert.match(await page.locator('section').innerText(), /Example employee/)
  assert.match(await page.locator('section').innerText(), /10\.00/)
  await page.goto(url + '?incompatible=1')
  await page.getByText('The prior snapshot could not be verified or compared.', { exact: false }).waitFor()
  assert.equal(await page.getByRole('table').count(), 0)
})
