import { mkdir, readFile, copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import sharp from 'sharp'

// Isolated fictional renderer fixture. No application service or remote page is contacted.
const browserPath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()
if (!existsSync(browserPath)) throw new Error('Set BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH to an installed Chromium executable.')
const root = 'docs/bar-manual/assets/screenshots'
const sourceId = '11111111-1111-4111-8111-111111111111'
const productId = '22222222-2222-4222-8222-222222222222'
const entry = `
import React from 'react'; import {createRoot} from 'react-dom/client';
import CataloguePriceBatch from './src/renderer/src/components/hospitality-pos/bar-local/CataloguePriceBatch.jsx';
const bridge={getOpenIntents:async()=>[],query:async()=>({complete:true,
  scope:{business_id:'fictional-business',outlet_id:'fictional-outlet',actor_staff_id:'fictional-owner'},
  data:{source_operation_id:'${sourceId}',scope:'business_wide',effective_date:'2026-12-22',preview_hash:'a'.repeat(64),
    rows:[{product_id:'${productId}',name:'House tonic 330 ml',expected_version:3,old_price:'19.80',new_price:'18.00'}]}})};
createRoot(document.getElementById('root')).render(<CataloguePriceBatch bridge={bridge} items={[]}
  businessId="fictional-business" outletId="fictional-outlet" staffId="fictional-owner" onApplied={async()=>{}}/>);`
const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'jsx', resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
const css = await readFile('src/renderer/src/styles/hospitality-pos.css', 'utf8')
const browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ['--disable-background-networking'] })
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 }, deviceScaleFactor: 1 })
  await page.route('**/*', route => route.abort())
  await page.setContent(`<html data-product="hospitality-pos"><head><style>${css}</style></head><body><div id="root"></div></body></html>`)
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.getByText('Bulk price review').click()
  await page.getByLabel('Original batch operation ID').fill(sourceId)
  await page.getByRole('button', { name: 'Review reversal' }).click()
  await page.getByText('19.80 → 18.00', { exact: false }).waitFor()
  await page.getByLabel('Reason').fill('Correct the approved batch')
  await mkdir(`${root}/raw`, { recursive: true }); await mkdir(`${root}/annotated`, { recursive: true })
  const section = page.getByRole('region', { name: 'Reverse a confirmed price batch' })
  const raw = `${root}/raw/44-price-reversal-review.png`
  const box = await section.boundingBox()
  const heading = await section.getByRole('heading', { name: 'Review restoration for 2026-12-22' }).boundingBox()
  const approval = await section.getByRole('button', { name: 'Approve and reverse' }).boundingBox()
  const source = await section.getByLabel('Original batch operation ID').boundingBox()
  if (!box || !heading || !approval || !source) throw new Error('Rendered review controls were not found.')
  await section.screenshot({ path: raw })
  const { width, height } = await sharp(raw).metadata()
  const marks = [source, heading, approval].map(rect => [Math.round(rect.y - box.y + rect.height / 2)])
  const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 48}" height="${height + 72}">${marks.map(([y],i) =>
    `<line x1="20" y1="${y+48}" x2="55" y2="${y+48}" stroke="#a65132" stroke-width="2"/><circle cx="20" cy="${y+48}" r="12" fill="#a65132" stroke="#fff8ef" stroke-width="2"/><text x="20" y="${y+53}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="#fff8ef">${i+1}</text>`).join('')}</svg>`
  const padded = await sharp(raw).extend({ left: 48, right: 0, top: 48, bottom: 24, background: '#fff8ef' }).toBuffer()
  await sharp(padded).composite([{ input: Buffer.from(overlay) }]).png().toFile(`${root}/annotated/44-price-reversal-review-annotated.png`)
  const engineering = 'docs/engineering/bar-master-2026-12-22/guide-captures/raw'
  await mkdir(engineering, { recursive: true }); await copyFile(raw, `${engineering}/price-reversal-review.png`)
} finally { await browser.close() }
