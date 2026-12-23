import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import postcss from 'postcss'
import tailwind from 'tailwindcss'

// Local component fixture only. No service, account, recovery key or customer data.
const dir = resolve('.tmp/bar-replacement-escrow-capture')
mkdirSync(dir, { recursive: true })
const component = 'src/renderer/src/components/hospitality-pos/BarReplacementRestoreWizard.jsx'
const entry = `
  import React from 'react'; import {createRoot} from 'react-dom/client';
  import Wizard from './${component}';
  window.api={barLocal:{
    cloudRecoverySignIn:async()=>{}, serverSetupCreateTillFreshnessChallenge:async()=>{},
    serverSetupStatus:async()=>({workflow:'replacement_restore',phase:'installed',available:true,
      replacement_recovery_kit_selected:true,replacement_escrow_session:'unavailable',replacement_import_started:true}),
    cloudRecoveryPreparedReplacementStatus:async()=>({prepared:false}),
    serverSetupReplacementImportStatus:async()=>({state:'saved',message:'The saved request remains isolated.'})
  }};
  createRoot(document.getElementById('root')).render(<Wizard onClose={()=>{}}/>);
`
const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
const css = await postcss([tailwind({ config: resolve('tailwind.config.js'),
  content: [{ raw: readFileSync(component, 'utf8'), extension: 'jsx' }] })])
  .process('@tailwind base; @tailwind components; @tailwind utilities;', { from: undefined })
const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css">
  <style>body{margin:0;background:#f1f3ee;font-family:'Segoe UI',Arial,sans-serif}#root{width:760px;margin-left:48px}
  #notes{display:none;position:absolute;width:258px;left:838px;background:#f1f3ee;color:#24362c;font:14px/1.45 'Segoe UI',Arial,sans-serif}
  #notes h2{font-size:18px;font-weight:700;margin-bottom:14px}#notes p{margin:0 0 14px}#notes b{color:#125d48}
  .marker{display:none;position:absolute;left:12px;width:24px;height:24px;border-radius:50%;background:#125d48;color:white;font-weight:700;text-align:center;line-height:24px}
  .marker:after{content:'';position:absolute;left:24px;top:11px;width:13px;height:2px;background:#125d48}
  body.annotated #notes,body.annotated .marker{display:block}</style></head><body><div id="root"></div>
  <aside id="notes"><h2>Recovery guide</h2><p><b>1.</b> Preserve the saved candidate and request.</p>
  <p><b>2.</b> Contact support. Do not start another restore.</p></aside>
  <i class="marker" id="m1">1</i><i class="marker" id="m2">2</i><script src="/app.js"></script></body></html>`
const server = createServer((req, res) => {
  if (req.url === '/app.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].text)
  else if (req.url === '/app.css') res.writeHead(200, { 'content-type': 'text/css' }).end(css.css)
  else if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html' }).end(html)
  else res.writeHead(404).end()
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
    .find(candidate => candidate && existsSync(candidate))
  browser = await chromium.launch({ headless: true, executablePath })
  const page = await browser.newPage({ viewport: { width: 1150, height: 1100 }, deviceScaleFactor: 1 })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  await page.goto(origin + '/')
  const warning = page.getByRole('alert').filter({ hasText: 'The saved escrow key is unavailable' })
  const action = page.getByRole('button', { name: 'Start isolated import' })
  await warning.waitFor()
  if (!await action.isDisabled()) throw Error('Import must be disabled for a missing escrow key')
  await page.evaluate(() => document.fonts.ready)
  const warningBox = await warning.boundingBox(), actionBox = await action.boundingBox()
  const top = Math.floor(warningBox.y - 8), bottom = Math.ceil(actionBox.y + actionBox.height + 18)
  const clip = { x: 48, y: top, width: 760, height: bottom - top }
  await page.screenshot({ path: join(dir, 'replacement-escrow-raw.png'), clip, captureBeyondViewport: true })
  await page.evaluate(({ warningBox, actionBox, top }) => {
    document.body.classList.add('annotated')
    document.querySelector('#notes').style.top = `${top + 12}px`
    document.querySelector('#m1').style.top = `${warningBox.y + 6}px`
    document.querySelector('#m2').style.top = `${actionBox.y + 3}px`
  }, { warningBox, actionBox, top })
  await page.screenshot({ path: join(dir, 'replacement-escrow-annotated.png'),
    clip: { x: 0, y: top, width: 1110, height: bottom - top }, captureBeyondViewport: true })
  console.log(JSON.stringify({ raw: clip, annotated: { width: 1110, height: bottom - top }, warningBox, actionBox }))
} finally {
  if (browser) await browser.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
