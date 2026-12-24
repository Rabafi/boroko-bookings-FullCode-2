import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const scratch = resolve('.tmp')
const dir = resolve(process.argv[2] || '.tmp/bar-trading-calendar-capture-20261223')
if (!existsSync(scratch) || lstatSync(scratch).isSymbolicLink() || dirname(dir) !== scratch
  || !/^bar-trading-calendar-capture-[a-z0-9-]+$/.test(basename(dir)) || existsSync(dir)) {
  throw new Error('Choose a new named bar-trading-calendar-capture directory directly under .tmp.')
}
mkdirSync(dir)
mkdirSync(join(dir, 'raw'))
mkdirSync(join(dir, 'annotated'))
const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex')
const entry = `
  import React from 'react'; import {createRoot} from 'react-dom/client';
  import Calendar from './src/renderer/src/components/hospitality-pos/bar-local/TradingCalendarSettings.jsx';
  const business='11111111-1111-4111-8111-111111111111', outlet='22222222-2222-4222-8222-222222222222',
    staff='33333333-3333-4333-8333-333333333333';
  window.api={barLocal:{query:async()=>({complete:true,pagination:{has_more:false},unavailable:[],
    scope:{business_id:business,outlet_id:outlet,actor_staff_id:staff,role:'owner'},
    data:{version:0,latest:null}}),getStatus:async()=>({}),getOpenIntents:async()=>[],
    retryOperation:async()=>{throw Error('No retries in capture')},command:async()=>{throw Error('No writes in capture')}}};
  createRoot(document.getElementById('root')).render(<Calendar businessId={business} outletId={outlet} staffId={staff}/>);
`
const bundle = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' } })
const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
  .end('<!doctype html><html><body><main id="frame"><div id="root"></div><aside id="markers"></aside></main></body></html>'))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ headless: true, executablePath: [
  process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find(p => p && existsSync(p)), args: ['--disable-background-networking'] })
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 1500 } })
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  await page.goto(origin)
  await page.addStyleTag({ content: `
    *{box-sizing:border-box}body{margin:0;background:#f1f3ee;color:#302a2f;font:15px 'Segoe UI',Arial,sans-serif}
    #frame{position:relative;width:900px;padding:24px 24px 24px 48px}
    #root{padding:20px;background:#fffaf7;border:1px solid #ddcfd0;border-radius:18px}
    label{display:block;margin:5px 0}input,textarea,button{font:inherit;padding:5px;margin:2px}
    fieldset{border:1px solid #d7c4ba;border-radius:9px;padding:12px}
    .marker{position:absolute;left:12px;width:24px;height:24px;border-radius:50%;background:#125d48;color:white;
      font-weight:700;text-align:center;line-height:24px}
    .marker:after{content:'';position:absolute;left:24px;top:11px;width:12px;height:2px;background:#125d48}
  ` })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.getByLabel('IANA time zone').fill('Africa/Gaborone')
  await page.getByLabel('Monday', { exact: true }).fill('09:00-17:00, 19:00-02:00')
  await page.getByLabel('Reason for change').fill('Fictional seasonal hours')
  await page.getByRole('button', { name: 'Preview calendar' }).click()
  await page.getByRole('heading', { name: 'Review before saving' }).waitFor()
  await page.evaluate(() => document.fonts.ready)
  const raw = join(dir, 'raw', '56-trading-calendar.png')
  const annotated = join(dir, 'annotated', '56-trading-calendar-annotated.png')
  await page.locator('section[aria-label="Outlet trading calendar"]').screenshot({ path: raw })
  const notes = ['Choose the effective date, time zone and service-day boundary.',
    'Enter planned weekly hours and dated exceptions.', 'Review the preview and reason before saving.']
  await page.evaluate(notes => {
    const frame = document.querySelector('#frame').getBoundingClientRect()
    const targets = ['fieldset label', 'fieldset label:nth-of-type(4)', '[aria-label="Calendar preview"]']
    targets.forEach((selector, i) => {
      const rect = document.querySelector(selector).getBoundingClientRect()
      const mark = document.createElement('i')
      mark.className = 'marker'; mark.textContent = String(i + 1)
      mark.style.top = (rect.top - frame.top + 2) + 'px'
      document.querySelector('#markers').append(mark)
    })
  }, notes)
  await page.locator('#frame').screenshot({ path: annotated })
  const sources = ['src/renderer/src/components/hospitality-pos/bar-local/TradingCalendarSettings.jsx',
    'src/renderer/src/components/hospitality-pos/bar-local/tradingCalendarEditor.js',
    'src/renderer/src/components/hospitality-pos/bar-local/publishedBriefing.js']
  writeFileSync(join(dir, 'capture.json'), JSON.stringify({
    scope: 'Fictional isolated owner editor. No live service, writes or approval.',
    source_sha256_lf: Object.fromEntries(sources.map(p => [p, createHash('sha256')
      .update(readFileSync(p, 'utf8').replaceAll('\r\n', '\n')).digest('hex')])),
    results: [{ name: '56-trading-calendar', raw: 'raw/56-trading-calendar.png', raw_sha256: sha(raw),
      annotated: 'annotated/56-trading-calendar-annotated.png', annotated_sha256: sha(annotated), notes }]
  }, null, 2) + '\n')
  console.log(dir)
} finally {
  await browser.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
