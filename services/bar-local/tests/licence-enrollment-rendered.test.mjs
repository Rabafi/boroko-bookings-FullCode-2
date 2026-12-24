import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import { renderedFixtureLifecycle } from '../../../tests/bar-local/fixtures/rendered-fixture-lifecycle.mjs'

test('owner licence connection requires consent and retains the linked retry after refresh failure', { timeout: 90000 }, async t => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import Task from './src/renderer/src/components/hospitality-pos/BarCloudSyncSetupTask.jsx';
    const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
    window.calls=[]; window.owner=5; window.api={barLocal:{
      getStatus:async()=>({authority_mode:'bar_local',session_active:true,
        adapter:{authority:{business_id:id(1),authority_id:id(2),authority_epoch:3}},
        session:{business_id:id(1),authority_epoch:3,device_id:id(4),staff:{staff_id:id(window.owner),role:'owner'}}}),
      adminEntitlement:async()=>({ok:true,entitlement:{business_id:id(1),version:0}}),
      licenceEnrollmentStatus:async()=>({available:true}),
      getEntitlementDeliveryStatus:async()=>null,
      enrollLicence:async input=>{window.calls.push(input);if(window.defer) return new Promise(resolve=>{window.finish=resolve});
        return {ok:true,licence_enrollment:{status:'verified'},refresh:{status:'pending'}}},
      refreshEntitlement:async()=>{window.calls.push('retry');throw Error('Refresh unavailable')}}};
    const root=createRoot(document.getElementById('root'));
    window.renderOwner=()=>root.render(<Task businessName="Sample Bar" businessId={id(1)} ownerId={id(window.owner)} networkPolicy="licence_only" ownerAuthorized/>);
    window.renderOwner();`
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const css = await postcss([tailwindcss(), autoprefixer()]).process(readFileSync('src/renderer/src/index.css', 'utf8'), { from: 'src/renderer/src/index.css' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><style>${css.css}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  const lifecycle = renderedFixtureLifecycle(t, server, { closeTimeoutMs: 30000 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const host = await chromium.launchServer({ host: '127.0.0.1', headless: true, args: ['--disable-background-networking'],
    executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || undefined })
  const close = async () => {
    let timer
    try {
      await Promise.race([host.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Owned browser close timed out')), 5000) })])
    } catch { await host.kill() } finally { clearTimeout(timer) }
  }
  await lifecycle.setBrowser({ close })
  const browser = await chromium.connect(host.wsEndpoint())
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  try {
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button', { name: 'Create account / Sign in' }).click()
  const confirm = page.getByRole('button', { name: 'Confirm licence connection' })
  assert.equal(await confirm.isDisabled(), true)
  if (process.env.BAR_LICENCE_CAPTURE) await page.getByRole('region', { name: 'Set up your licence and purchased add-ons' })
    .screenshot({ path: process.env.BAR_LICENCE_CAPTURE })
  await page.getByLabel('Email', { exact: true }).fill('owner@example.com')
  await page.getByLabel('Password', { exact: true }).fill('fixture-password')
  await page.getByRole('checkbox', { name: /I consent/ }).check()
  await confirm.click()
  await page.getByText(/Account linked. Licence refresh is pending/).waitFor()
  await page.getByRole('button', { name: 'Retry licence refresh' }).click()
  await page.getByText('Refresh unavailable').waitFor()
  const calls = await page.evaluate(() => window.calls)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].consent, true)
  assert.equal(calls[1], 'retry')
  const saved = await page.evaluate(() => JSON.stringify(localStorage))
  assert.equal(saved.includes('fixture-password'), false)
  assert.equal(saved.includes('owner@example.com'), false)
  await page.getByRole('button', { name: 'Create account / Sign in' }).click()
  await page.getByLabel('Email', { exact: true }).fill('owner@example.com')
  await page.getByLabel('Password', { exact: true }).fill('fixture-password')
  await page.getByRole('checkbox', { name: /I consent/ }).check()
  await page.evaluate(() => { window.defer = true })
  await page.getByRole('button', { name: 'Confirm licence connection' }).click()
  await page.waitForFunction(() => typeof window.finish === 'function')
  await page.evaluate(() => { window.owner = 6; window.renderOwner() })
  await page.getByRole('button', { name: 'Confirm licence connection' }).waitFor({ state: 'hidden' })
  await page.evaluate(() => window.finish({ ok: true, licence_enrollment: { status: 'verified' }, refresh: { status: 'pending' } }))
  await page.getByRole('button', { name: 'Create account / Sign in' }).click()
  assert.equal(await page.getByLabel('Email', { exact: true }).inputValue(), '')
  assert.equal(await page.getByLabel('Password', { exact: true }).inputValue(), '')
  assert.equal(await page.getByText(/Account linked. Licence refresh is pending/).count(), 0)
  } catch (error) {
    console.error('Licence fixture:', await page.locator('body').innerText().catch(() => ''), error)
    throw error
  } finally { await page.close().catch(() => {}) }
})
