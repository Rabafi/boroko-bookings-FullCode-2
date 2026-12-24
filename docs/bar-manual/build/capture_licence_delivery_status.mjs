import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// New isolated output only. Existing captures and approved evidence are untouched.
const scratch = resolve('.tmp')
const dir = resolve(process.argv[2] || '.tmp/bar-licence-delivery-capture-v1')
if (!existsSync(scratch) || lstatSync(scratch).isSymbolicLink() || dirname(dir) !== scratch
  || !/^bar-licence-delivery-capture-[a-z0-9-]+$/.test(basename(dir)) || existsSync(dir)) {
  throw new Error('Choose a new named bar-licence-delivery-capture directory directly under .tmp.')
}
mkdirSync(dir)
mkdirSync(join(dir, 'raw'))
mkdirSync(join(dir, 'annotated'))
const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex')
const entry = `import React from 'react'; import {createRoot} from 'react-dom/client';
  import Task from './src/renderer/src/components/hospitality-pos/BarCloudSyncSetupTask.jsx';
  const business='11111111-1111-4111-8111-111111111111', authority='22222222-2222-4222-8222-222222222222',
    owner='33333333-3333-4333-8333-333333333333', device='44444444-4444-4444-8444-444444444444';
  const unexpected=()=>{throw Error('No network or writes in the capture')};
  window.api={barLocal:{getStatus:async()=>({authority_mode:'bar_local',training:false,session_active:true,
    adapter:{authority:{business_id:business,authority_id:authority,authority_epoch:2}},
    session:{business_id:business,authority_epoch:2,device_id:device,staff:{id:owner,role:'owner'}}}),
    licenceEnrollmentStatus:async()=>({available:true}),adminEntitlement:async()=>({ok:true,
      entitlement:{business_id:business,version:5,digest:'a'.repeat(64),signer_key_id:'fixture'}}),
    getEntitlementDeliveryStatus:async()=>({last_outcome:'failed',last_verified_success_at:'2026-12-22T09:00:00Z',
      last_attempt_at:'2026-12-23T09:00:00Z',next_eligible_attempt_at:'2026-12-23T10:00:00Z'}),
    refreshEntitlement:unexpected,enrollLicence:unexpected}};
  createRoot(document.getElementById('root')).render(<Task businessName="Example Bar" businessId={business}
    ownerId={owner} ownerAuthorized networkPolicy="licence_only"/>);`
const bundle = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true,
  write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find(p => p && existsSync(p))
if (!executablePath) throw new Error('An installed browser is required. No download is permitted.')
const browser = await chromium.launch({ headless: true, executablePath, args: ['--disable-background-networking'] })
try {
  const context = await browser.newContext({ viewport: { width: 1100, height: 1200 }, offline: true, serviceWorkers: 'block' })
  try {
    await context.route('**/*', route => route.abort())
    const page = await context.newPage(), errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.setContent('<!doctype html><html><body><main id="frame"><div id="root"></div><aside id="markers"></aside></main></body></html>')
    await page.addStyleTag({ content: `*{box-sizing:border-box}body{margin:0;background:#f1f3ee;color:#302a2f;font:15px 'Segoe UI',Arial,sans-serif}
      #frame{position:relative;width:850px;padding:24px 24px 24px 48px}section{background:#fffaf5;border:1px solid #ead7c7;border-radius:12px;padding:20px}
      p,ol{margin:8px 0}li{padding:4px}button{font:inherit;margin:6px;padding:6px;color:#743a2b;border:1px solid #c95635;border-radius:5px;background:white}
      .marker{position:absolute;left:12px;width:24px;height:24px;border-radius:50%;background:#125d48;color:white;font-weight:700;text-align:center;line-height:24px}
      .marker:after{content:'';position:absolute;left:24px;top:11px;width:12px;height:2px;background:#125d48}` })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const status = page.getByLabel('Licence delivery status')
    await status.getByText(/Last attempt.*failed/).waitFor()
    await page.getByRole('button', { name: 'Refresh an existing licence link' }).waitFor()
    const raw = join(dir, 'raw', '57-licence-delivery-status.png')
    const annotated = join(dir, 'annotated', '57-licence-delivery-status-annotated.png')
    await page.locator('section[aria-labelledby="bar-cloud-sync-task-title"]').screenshot({ path: raw })
    const notes = ['Last verified installation and the latest attempt are separate.',
      'Review the connection after a failed attempt. Existing access remains subject to validity.',
      'Refresh the existing link when ready.']
    await page.evaluate(() => {
      const top = document.querySelector('#frame').getBoundingClientRect().top
      const targets = ['[aria-label="Licence delivery status"] p:first-child',
        '[aria-label="Licence delivery status"] p:last-child', 'section[aria-labelledby="bar-cloud-sync-task-title"] > button']
      targets.forEach((selector, i) => {
        const target = document.querySelector(selector)
        if (!target) throw new Error('Missing annotation target ' + selector)
        const marker = document.createElement('i')
        marker.className = 'marker'; marker.textContent = String(i + 1)
        marker.style.top = (target.getBoundingClientRect().top - top + 2) + 'px'
        document.querySelector('#markers').append(marker)
      })
    })
    await page.locator('#frame').screenshot({ path: annotated })
    if (errors.length) throw new Error(errors.join('; '))
    const sources = ['src/renderer/src/components/hospitality-pos/BarCloudSyncSetupTask.jsx', 'src/shared/cloudSyncIntent.js']
    writeFileSync(join(dir, 'capture.json'), JSON.stringify({ scope: 'Fictional isolated licence status. No live dispatch or approval.',
      source_sha256_lf: Object.fromEntries(sources.map(p => [p, createHash('sha256').update(readFileSync(p, 'utf8').replaceAll('\r\n', '\n')).digest('hex')])),
      results: [{ name: '57-licence-delivery-status', raw: 'raw/57-licence-delivery-status.png', raw_sha256: sha(raw),
        annotated: 'annotated/57-licence-delivery-status-annotated.png', annotated_sha256: sha(annotated), notes }]
    }, null, 2) + '\n')
    console.log(dir)
  } finally { await context.close() }
} finally { await browser.close() }
