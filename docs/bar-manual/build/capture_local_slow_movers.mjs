import { createServer } from 'node:http'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

// Captures remain candidates until reviewed and copied into the guide assets.
const dir = resolve(process.cwd(), '.tmp/bar-slow-mover-capture')
mkdirSync(dir, { recursive: true })
const entry = `
  import React from 'react'; import {createRoot} from 'react-dom/client';
  import Review from './src/renderer/src/components/hospitality-pos/bar-local/LocalSlowMoverReview.jsx';
  const ids=['12345678-1234-4234-8234-123456789012','12345678-1234-4234-8234-123456789013','12345678-1234-4234-8234-123456789014'];
  const names=['Citrus soda','Ginger soda','Sparkling water'];
  window.api={barLocal:{query:async (name, filters)=>{
    const common={scope:{business_id:'business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device'},
      complete:true,unavailable:[],pagination:{has_more:false},snapshot_watermark:7};
    if(name==='reports.slow_movers') return {...common,as_of:new Date().toISOString(),days:filters.days,
      data:ids.map((id,i)=>({product_id:id,on_hand:String([12,8,6][i]),last_sold_at:new Date(Date.now()-(60+i*8)*86400000).toISOString()}))};
    if(name==='stock.list') return {...common,data:ids.map((id,i)=>({product_id:id,name:names[i],quantity:String([12,8,6][i]),
      unit:'bottle',active:true,track_stock:true,version:2}))};
    throw Error('Unexpected query');
  }}};
  createRoot(document.getElementById('root')).render(<section className="hpos-insight-card" id="raw-card">
    <h2>Slow movers</h2><Review businessId="business" outletId="outlet" actorStaffId="staff"/>
  </section>);
`
const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
const css = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
const frame = `
  *{box-sizing:border-box}body{margin:0;background:#f1f3ee;color:#24362c;font-family:'Segoe UI',Arial,sans-serif;font-size:14px}
  #frame{position:relative;display:flex;align-items:flex-start;gap:28px;padding:24px 24px 24px 48px;width:1080px;background:#f1f3ee}
  #root{width:700px;flex:none}#raw-card{width:700px}button,select{font:inherit;color:#24362c;border:1px solid #b9c6ba;border-radius:6px;background:#fff;padding:5px 9px}
  .hpos-insight-card p{line-height:1.45}.hpos-insight-card select,.hpos-insight-card button{min-height:32px}
  #notes{display:none;width:280px;color:#24362c;padding:12px 0}#notes h2{font-size:18px;margin:0 0 14px}
  #notes p{font-size:14px;line-height:1.45;margin:0 0 14px}#notes b{color:#125d48}
  .marker{display:none;position:absolute;left:12px;width:24px;height:24px;border-radius:50%;background:#125d48;color:white;font-weight:700;text-align:center;line-height:24px}
  .marker:after{content:'';position:absolute;left:24px;top:11px;width:13px;height:2px;background:#125d48}
  body.annotated #notes,body.annotated .marker{display:block}
`
const html = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>' + frame +
  '</style></head><body><main id="frame"><div id="root"></div><aside id="notes"><h2>Review guide</h2>' +
  '<p><b>1.</b> Choose the review window.</p><p><b>2.</b> Refresh to check the local records again.</p>' +
  '<p><b>3.</b> Read the evidence limits and recorded quantities before acting.</p></aside>' +
  '<i class="marker" id="m1">1</i><i class="marker" id="m2">2</i><i class="marker" id="m3">3</i></main>' +
  '<script src="/app.js"></script></body></html>'
const server = createServer((req, res) => {
  if (req.url === '/app.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].text)
  else if (req.url === '/app.css') res.writeHead(200, { 'content-type': 'text/css' }).end(css)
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
  const page = await browser.newPage({ viewport: { width: 1150, height: 800 }, deviceScaleFactor: 1 })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  await page.goto(origin + '/')
  await page.getByText('Citrus soda').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.locator('#raw-card').screenshot({ path: join(dir, 'slow-mover-raw.png') })
  await page.evaluate(() => {
    document.body.classList.add('annotated')
    const frame = document.querySelector('#frame').getBoundingClientRect()
    const card = document.querySelector('#raw-card')
    const targets = [card.querySelector('select'), card.querySelector('button'), card.querySelector('p')]
    targets.forEach((target, i) => {
      const rect = target.getBoundingClientRect()
      const offset = i === 0 ? -13 : i === 1 ? 13 : 0
      document.querySelector('#m' + (i + 1)).style.top = `${rect.top - frame.top + Math.max(0, (rect.height - 24) / 2) + offset}px`
    })
  })
  await page.locator('#frame').screenshot({ path: join(dir, 'slow-mover-annotated.png') })
  console.log(JSON.stringify({ raw: await page.locator('#raw-card').boundingBox(), annotated: await page.locator('#frame').boundingBox() }))
} finally {
  if (browser) await browser.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
