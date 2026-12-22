import { build } from 'esbuild'
import { createServer } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import { chromium } from 'playwright'

const entry = `
import React from 'react'; import {createRoot} from 'react-dom/client';
import StockExpiryExposure from './src/renderer/src/components/hospitality-pos/bar-local/StockExpiryExposure.jsx';
const scope={business_id:'business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device',role:'manager'};
const stock=[{product_id:'a',name:'Sample Ginger Beer',unit:'bottle',quantity:'8',version:2,track_stock:true},
 {product_id:'b',name:'Sample Lime Juice',unit:'litre',quantity:'4',version:2,track_stock:true}];
const lots=[{lot_id:'l1',product_id:'a',lot_code:'Sample A',remaining_quantity:'3',expires_on:'2026-12-20',sale_eligible:false,version:1},
 {lot_id:'l2',product_id:'a',lot_code:'Sample B',remaining_quantity:'5',expires_on:'2027-01-05',sale_eligible:true,version:1},
 {lot_id:'l3',product_id:'b',lot_code:'Sample C',remaining_quantity:'4',expires_on:null,sale_eligible:true,version:1}];
window.api={barLocal:{query:async name=>({data:name==='stock.list'?stock:lots,scope,complete:true,unavailable:[],
 snapshot_watermark:12,business_date:'2026-12-22',pagination:{has_more:false}})}};
createRoot(document.getElementById('root')).render(<StockExpiryExposure businessId="business" outletId="outlet" actorStaffId="staff"/>);
`
const bundle = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true, write: false, jsx: 'automatic' })
const css = await postcss([tailwindcss(), autoprefixer()]).process(readFileSync('src/renderer/src/index.css', 'utf8'), { from: 'src/renderer/src/index.css' })
const server = createServer((req, res) => {
  if (req.url === '/fixture.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(bundle.outputFiles[0].contents); return }
  if (req.url === '/fixture.css') { res.writeHead(200, { 'content-type': 'text/css' }); res.end(css.css); return }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body><main id="root" style="padding:0 20px 20px;max-width:720px"></main><script src="/fixture.js"></script></body></html>')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || undefined })
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByRole('button', { name: 'Review stock expiry exposure' }).click()
  await page.getByText(/Sample Ginger Beer · Sample A/).waitFor()
  mkdirSync('docs/bar-manual/assets/screenshots/raw', { recursive: true })
  await page.getByRole('region', { name: 'Stock expiry exposure' }).screenshot({ path: 'docs/bar-manual/assets/screenshots/raw/39-stock-expiry-exposure.png' })
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
