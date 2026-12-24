import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const executablePath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()

test('owner licence status distinguishes verified receipt, failed attempt and next check', {
  timeout: 60000, skip: !existsSync(executablePath) && 'No installed browser; no download is permitted.'
}, async t => {
  const entry = `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Task from './src/renderer/src/components/hospitality-pos/BarCloudSyncSetupTask.jsx';
    const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
    const status={authority_mode:'bar_local',training:false,session_active:true,
      adapter:{authority:{business_id:id(1),authority_id:id(2),authority_epoch:3}},
      session:{business_id:id(1),authority_epoch:3,device_id:id(4),staff:{id:id(5),role:'owner'}}};
    window.reads=0;window.api={barLocal:{getStatus:async()=>status,licenceEnrollmentStatus:async()=>({available:true}),
      adminEntitlement:async()=>({ok:true,entitlement:{business_id:id(1),version:1,digest:'a'.repeat(64),signer_key_id:'test'}}),
      getEntitlementDeliveryStatus:async()=>{window.reads++;return {last_verified_success_at:'2026-12-22T10:00:00Z',
        last_attempt_at:'2026-12-23T10:00:00Z',last_outcome:'failed',next_eligible_attempt_at:'2026-12-23T11:00:00Z'}},
      refreshEntitlement:async()=>{throw Error('Synthetic connection failure')}}};
    function App(){const [owner,setOwner]=React.useState(true);window.hideOwner=()=>setOwner(false);
      return <Task businessId={id(1)} ownerId={owner?id(5):id(6)} ownerAuthorized={owner} networkPolicy="licence_only"/>}
    createRoot(document.getElementById('root')).render(<App/>);`
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  await page.setContent('<!doctype html><div id="root"></div>')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const status = page.getByLabel('Licence delivery status')
  await status.getByText(/Last verified installation/).waitFor()
  assert.match(await status.innerText(), /Last attempt.*failed/s)
  assert.match(await status.innerText(), /Next scheduled check eligible after/)
  await page.getByRole('button', { name: 'Refresh an existing licence link' }).click()
  await page.getByRole('status').getByText('Synthetic connection failure').waitFor()
  await page.evaluate(() => window.hideOwner())
  await status.waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('button', { name: /Refresh an existing licence link/ }).count(), 0)
})
