import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const entry = `
import React from 'react'
import {createRoot} from 'react-dom/client'
import App from './src/renderer/src/App.jsx'
const id = '11111111-1111-4111-8111-111111111111'
const fresh = location.search.includes('fresh=1')
const cloud = sessionStorage.getItem('fixture-cloud') === 'yes'
const local = sessionStorage.getItem('fixture-local') === 'yes'
const invalid = location.search.includes('invalid=1')
window.calls = []
const profile = { lodge_id:id, label:'Saved Restaurant', status:'ready', last_used_at:'2026-11-01', active:false }
const hit = (name) => { window.calls.push(name); if (!cloud) throw new Error('Cloud business access in chooser: '+name) }
window.api = {
  settings:{get:async()=>{hit('settings.get');return null}},
  profiles:{list:async()=>{hit('profiles.list');return fresh?[]:[profile]}, getActive:async()=>{hit('profiles.active');return null},
    select:async(value)=>{hit('profiles.select');sessionStorage.setItem('fixture-selected',value);return {success:true,data:profile}},
    createDraft:async()=>{hit('profiles.create');return {success:true,data:profile}},removeDraft:async()=>({success:false})},
  auth:{getRuntimeStatus:async()=>{hit('auth.status');return {status:'sign_in_required',reason:'user_signed_out'}},getStatus:async()=>({online:false}),logout:async()=>{}},
  barLocal:{rendererReady:async()=>true,
    getStatus:async()=>local?{authority_mode:'bar_local',active_workspace:'local_bar',configured:true}:cloud?{authority_mode:'cloud',workspace_choice_required:false}:{authority_mode:'cloud',workspace_choice_required:true},
    getChooserEntry:async()=>fresh?{status:'none',label:null,saved_profiles:{status:'available',profiles:[]}}:{status:'recovery',label:'Rabafi Pub',identity_status:'confirmed',completion_status:'complete',saved_profiles:{status:'available',profiles:[profile]}},
    selectLocalBarWorkspace:async()=>{window.calls.push('select.bar');if(invalid)throw new Error('Saved Bar authority could not be verified. Your records remain saved.');sessionStorage.setItem('fixture-local','yes');return {workspace:'local_bar',switched:true,restart_required:false}},
    showWorkspaceChooser:async()=>{window.calls.push('select.chooser');sessionStorage.removeItem('fixture-cloud');sessionStorage.removeItem('fixture-local');return {workspace:'chooser',switched:true,restart_required:false}},
    selectCloudWorkspace:async()=>{window.calls.push('select.restaurant');sessionStorage.setItem('fixture-cloud','yes');return {workspace:'cloud',switched:true,restart_required:false}}}
}
createRoot(document.getElementById('root')).render(<App />)
`

test('neutral startup uses the original chooser and Welcome, with explicit business switching', { timeout: 120000 }, async (t) => {
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"development"', __TSA_BONNO_PRODUCT__: '"hospitality-pos"' } })
  const script = bundle.outputFiles.find((file) => file.path.endsWith('.js'))?.text || bundle.outputFiles[0].text
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<div id="root"></div><script>' + script + '</script>'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const url = `http://127.0.0.1:${server.address().port}`
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(url)
  await page.getByRole('heading', { name: 'Choose a Restaurant or Bar on This Computer' }).waitFor()
  await page.getByRole('heading', { name: 'Rabafi Pub' }).waitFor()
  await page.getByRole('heading', { name: 'Saved Restaurant' }).waitFor()
  assert.equal(await page.getByText('Recovery needed', { exact: false }).count(), 0)
  assert.deepEqual(await page.evaluate(() => window.calls), [])
  await page.getByRole('button', { name: 'Open Bar' }).click()
  assert.deepEqual(await page.evaluate(() => window.calls), ['select.bar'])

  await page.reload()
  await page.getByTestId('login-email-input').waitFor()
  assert.deepEqual(await page.evaluate(() => window.calls), [])
  await page.getByRole('button', { name: '← Back to Welcome' }).click()
  await page.reload()
  await page.getByRole('button', { name: 'Use Business' }).click()
  assert.deepEqual(await page.evaluate(() => window.calls), ['select.restaurant'])
  await page.reload()
  await page.waitForFunction(() => sessionStorage.getItem('fixture-selected') === '11111111-1111-4111-8111-111111111111')
  await page.waitForFunction(() => location.hash === '#/login')
  assert.deepEqual(errors, [])

  const invalidPage = await browser.newPage()
  await invalidPage.goto(url + '?invalid=1')
  await invalidPage.getByRole('button', { name: 'Open Bar' }).click()
  await invalidPage.getByText('Saved Bar authority could not be verified. Your records remain saved.').waitFor()
  assert.deepEqual(await invalidPage.evaluate(() => window.calls), ['select.bar'])

  const fresh = await browser.newPage()
  await fresh.goto(url + '?fresh=1')
  await fresh.getByRole('button', { name: 'Log in' }).waitFor()
  assert.deepEqual(await fresh.evaluate(() => window.calls), [])
  await fresh.getByRole('button', { name: 'Log in' }).click()
  assert.deepEqual(await fresh.evaluate(() => window.calls), ['select.restaurant'])
  await fresh.reload()
  await fresh.getByTestId('login-email-input').waitFor()
  await fresh.getByRole('button', { name: '← Back to Welcome' }).click()
  assert.ok((await fresh.evaluate(() => window.calls)).includes('select.chooser'))
  await fresh.reload()
  await fresh.getByRole('button', { name: 'Log in' }).waitFor()
})
