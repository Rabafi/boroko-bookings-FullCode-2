import { build } from 'esbuild'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import { chromium } from 'playwright'

// Local-only capture of the real component with fictional, scoped responses.
const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import SupplierLeadTimeEvidence from './src/renderer/src/components/restaurant/SupplierLeadTimeEvidence.jsx';
const scope = { business_id:'fixture-business', outlet_id:'fixture-outlet', actor_staff_id:'fixture-staff', device_id:'fixture-device', role:'manager' };
const dates = [['01','04'], ['03','07'], ['04','09']];
const orders = dates.map(([ordered, received], i) => ({
  purchase_order_id:'order-'+(i+1), po_number:'PO-10'+(i+1), outlet_id:'fixture-outlet', version:2, status:'received',
  ordered_on:'2026-12-'+ordered, supplier:{ supplier_id:'supplier-1', name:'Sample Beverage Supply' },
  lines:[{ purchase_order_line_id:'line-'+i, product_id:'product-1', quantity_ordered:'5', quantity_received:'5' }],
  receipts:[{ receipt_id:'receipt-'+i, received_on:'2026-12-'+received, lines:[{
    receipt_line_id:'receipt-line-'+i, purchase_order_line_id:'line-'+i, product_id:'product-1', quantity:'5'
  }] }]
}));
window.api = { barLocal: { query: async (name, filters) => {
  const data = name === 'bootstrap' ? { business:{ id:'fixture-business', timezone:'UTC' }, settings:{ timezone:{value:'UTC'} } }
    : name === 'purchase_orders.list' ? orders.map(o => ({...o, supplier_id:o.supplier.supplier_id}))
    : name === 'purchase_order.get' ? orders.find(o => o.purchase_order_id === filters.purchase_order_id) : null;
  return { data, scope, snapshot_watermark:10, complete:true, unavailable:[], pagination:{has_more:false}, as_of:'2026-12-22T12:00:00Z' };
} } };
createRoot(document.getElementById('root')).render(<SupplierLeadTimeEvidence scope={{businessId:'fixture-business', outletId:'fixture-outlet', actorStaffId:'fixture-staff'}} />);
`
const bundle = await build({ stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'jsx' },
  bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
const css = await postcss([tailwindcss(), autoprefixer()]).process(
  await readFile('src/renderer/src/index.css', 'utf8'), { from: 'src/renderer/src/index.css' })
const server = createServer((req, res) => {
  if (req.url === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(bundle.outputFiles[0].contents); return }
  if (req.url === '/fixture.css') { res.setHeader('content-type', 'text/css'); res.end(css.css); return }
  res.setHeader('content-type', 'text/html'); res.end('<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body><main id="root" style="padding:0 20px 20px;max-width:720px"></main><script src="/fixture.js"></script></body></html>')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || undefined })
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('button', { name: 'Observed supplier lead times' }).click()
  await page.getByText('Sample Beverage Supply · 3 order(s) · Median 4 days').click()
  await page.getByText('PO-101', { exact: false }).waitFor({ state: 'visible' })
  const dir = path.resolve('docs/bar-manual/assets/screenshots/raw')
  await mkdir(dir, { recursive: true })
  await page.getByRole('region', { name: 'Observed supplier lead times' }).screenshot({ path: path.join(dir, '37-supplier-lead-times.png') })
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
