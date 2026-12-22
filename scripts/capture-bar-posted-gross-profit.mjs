import { createServer } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'

// Capture the real Today panel using fictional local responses only.
const entry = `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {MemoryRouter} from 'react-router';
import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
import Hub from './src/renderer/src/components/hospitality-pos/HposManageHub.jsx';
const scope={business_id:'business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device',role:'manager'};
window.api={barLocal:{
  query:async(name,filters={})=>({data:name==='bootstrap'?{business:{id:'business',currency:'BWP',timezone:'Africa/Gaborone'},settings:{timezone:{value:'Africa/Gaborone',version:2},currency:{value:'BWP',version:2}}}:[],scope,complete:true,unavailable:[],pagination:{has_more:false},snapshot_watermark:12,as_of:'2026-01-01T12:00:00Z'}),
  getStatus:async()=>({adapter:{authority:{business_id:'business',active_outlet_id:'outlet',authority_id:'11111111-1111-4111-8111-111111111111',authority_epoch:1}},session:{staff:{id:'staff'}}}),
  getOpenIntents:async()=>[],
  dailyBriefing:async()=>({scope,businessDate:'2025-12-31',currency:'BWP',timezone:'Africa/Gaborone',asOf:'2026-01-01T12:00:00Z',count:2,averageCents:14000,
    amounts:{net_recorded_sales:28000,returns:0,tax:2000,tips:0},
    grossProfit:{currentRevenue:26000,currentCost:10000,currentProfit:16000,baselineProfit:14000,revenueDelta:3000,costDelta:1000,profitDelta:2000,
      days:['2025-12-24','2025-12-17','2025-12-10','2025-12-03'].map((date,i)=>({date,journals:[{id:'sample0'+(i+1),account:'4000'}]}))}})
}};
createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:'staff',localAuthority:true}}}>
<SettingsContext.Provider value={{settings:{authority_mode:'bar_local',property_type:'bar',lodge_id:'business',outlet_id:'outlet'}}}>
<AccessContext.Provider value={{capabilities:{'pos.reports':true,'accounting.read':true}}}><Hub/></AccessContext.Provider>
</SettingsContext.Provider></AuthContext.Provider></MemoryRouter>);
`
const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
const css = await postcss([tailwindcss(), autoprefixer()]).process(readFileSync('src/renderer/src/index.css', 'utf8'), { from: 'src/renderer/src/index.css' })
const posCss = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
const server = createServer((req, res) => {
  if (req.url === '/fixture.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(bundle.outputFiles[0].contents); return }
  if (req.url === '/fixture.css') { res.writeHead(200, { 'content-type': 'text/css' }); res.end(`${css.css}\n${posCss}`); return }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><html data-product="hospitality-pos"><head><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || undefined })
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByText('Posted POS gross profit · BWP 160.00').click()
  await page.getByRole('button', { name: 'Review journal sample01' }).waitFor()
  mkdirSync('docs/bar-manual/assets/screenshots/raw', { recursive: true })
  await page.locator('.hpos-manage-readiness').filter({ hasText: 'Posted POS gross profit' })
    .screenshot({ path: 'docs/bar-manual/assets/screenshots/raw/38-posted-gross-profit.png' })
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
