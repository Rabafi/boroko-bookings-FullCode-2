import { build } from 'esbuild'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import { chromium } from 'playwright'

const entry = `
import React from 'react'; import {createRoot} from 'react-dom/client';
import CataloguePurchaseReview from './src/renderer/src/components/hospitality-pos/bar-local/CataloguePurchaseReview.jsx';
import CatalogueSlowMoverReview from './src/renderer/src/components/hospitality-pos/bar-local/CatalogueSlowMoverReview.jsx';
const scope={business_id:'business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device'};
const row={purchase_order_id:'po',po_number:'SAMPLE-104',supplier_id:'supplier',outlet_id:'outlet',status:'partially_received',version:2,line_count:1};
const order={...row,supplier:{supplier_id:'supplier'},lines:[{purchase_order_line_id:'line',product_id:'water',name_snapshot:'Sample Ginger Beer',quantity_ordered:'12',quantity_received:'4'}]};
window.api={barLocal:{query:async(name,filters)=>({complete:true,unavailable:[],scope,snapshot_watermark:12,
 as_of:new Date().toISOString(),days:filters.days,pagination:{has_more:false},data:name==='reports.slow_movers'?
 [{product_id:'water',name:'Sample Ginger Beer',on_hand:'8',last_sold_at:new Date(Date.now()-40*86400000).toISOString()}]:
 name==='purchase_order.get'?order:filters.status===row.status?[row]:[]})}};
createRoot(document.getElementById('root')).render(<><CataloguePurchaseReview businessId="business" outletId="outlet" actorStaffId="staff"/>
 <CatalogueSlowMoverReview businessId="business" outletId="outlet" actorStaffId="staff"/></>);
`
const bundle = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true, write: false, jsx: 'automatic' })
const styles = readFileSync('src/renderer/src/index.css', 'utf8') + '\n' + readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
const css = await postcss([tailwindcss(), autoprefixer()]).process(styles, { from: 'src/renderer/src/index.css' })
const server = createServer((req, res) => {
  if (req.url === '/fixture.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(bundle.outputFiles[0].contents); return }
  if (req.url === '/fixture.css') { res.writeHead(200, { 'content-type': 'text/css' }); res.end(css.css); return }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body style="font:16px Arial;color:#49303a;background:#fffaf7"><main id="root" style="padding:12px 20px 20px;max-width:720px;line-height:1.5"></main><script src="/fixture.js"></script></body></html>')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || undefined })
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByRole('button', { name: 'Review open purchasing' }).click()
  await page.getByText(/Sample Ginger Beer · SAMPLE-104/).waitFor()
  mkdirSync('docs/bar-manual/assets/screenshots/raw', { recursive: true })
  await page.getByRole('region', { name: 'Open purchasing review' }).screenshot({ path: 'docs/bar-manual/assets/screenshots/raw/41-catalogue-purchasing.png' })
  await page.getByRole('button', { name: 'Review slow-moving stock' }).click()
  await page.getByText(/Sample Ginger Beer · Last recorded sale/).waitFor()
  await page.getByRole('region', { name: 'Slow-moving catalogue review' }).screenshot({ path: 'docs/bar-manual/assets/screenshots/raw/42-catalogue-slow-movers.png' })
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
}
