import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const entry = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router'
import HposNav from './src/renderer/src/components/hospitality-pos/HposNav.jsx'
window.calls=[]; window.refuse=true
window.api={barLocal:{showWorkspaceChooser:async()=>{window.calls.push('chooser');if(window.refuse)throw new Error('Resolve saved Bar work first');return {workspace:'chooser',switched:true}},
  selectCloudWorkspace:async()=>{window.calls.push('cloud');throw new Error('Cloud must not start')}}}
createRoot(document.getElementById('root')).render(<MemoryRouter><HposNav localAuthority barOnly settings={{can_switch_business:true,outlet_name:'Main Bar'}} user={{name:'Brian',role:'owner'}} /></MemoryRouter>)
`

test('original Bar profile menu returns to the neutral chooser and reports a refused switch', { timeout: 60000 }, async (t) => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true, write: false,
    platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.png': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"development"', __TSA_BONNO_PRODUCT__: '"hospitality-pos"' } })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<div id="root"></div><script>' + bundle.outputFiles[0].text + '</script>'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button', { name: /Brian/ }).click()
  await page.getByRole('button', { name: 'Switch business' }).click()
  await page.getByRole('alert').getByText('Resolve saved Bar work first').waitFor()
  await page.evaluate(() => { window.refuse = false })
  await page.getByRole('button', { name: 'Switch business' }).click()
  await page.waitForFunction(() => window.calls.length === 2)
  assert.deepEqual(await page.evaluate(() => window.calls), ['chooser', 'chooser'])
})
