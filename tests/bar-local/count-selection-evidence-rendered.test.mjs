import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import sharp from 'sharp'

test('saved count evidence appears only after counting and never enters the blind sheet', { timeout: 60000 }, async t => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import Sheet from './src/renderer/src/components/hospitality-pos/bar-local/DailyCountSheet.jsx';
    import Review from './src/renderer/src/components/hospitality-pos/bar-local/DailyCountShortlist.jsx';
    const id='11111111-1111-4111-8111-111111111111';
    const scope={business_id:'fixture-business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device',role:'manager'};
    const evidence={version:1,business_date:'2026-12-22',source_revision:'12',time_zone:'Africa/Gaborone',
      captured_at:'2026-12-22T08:30:00Z',currency:'BWP',balance_quantity:'10.000000',balance_version:4,
      unit_cost:'4.0000',recorded_value:'40.0000000000',cost_movement_id:id,cost_operation_id:id,
      variance_days:0,usage_operations:0,last_count_date:null,variance_sources:[],usage_sources:[]};
    window.counted=false; window.calls=[];
    window.api={barLocal:{query:async name=>{
      window.calls.push(name);
      const data=name==='stock.daily_count_sheet'
        ? {date:'2026-12-22',available:true,items:[{product_id:id,name:'Fictional tonic',unit:'bottle',expected_stock_version:4}]}
        : {date:'2026-12-22',available:true,source_revision:'12',item_limit:10,configured_limit:10,setting_version:1,
          items:[{product_id:id,name:'Fictional tonic',unit:'bottle',reason:window.counted?'current-value':null,
            status:window.counted?'pending':'open',...(window.counted?{count_id:id,selection_evidence:evidence}:{})}]};
      return {scope,complete:true,unavailable:[],pagination:{has_more:false},snapshot_watermark:12,data};
    },command:()=>{throw Error('No fixture mutation permitted')}}};
    createRoot(document.getElementById('root')).render(<><Sheet outletId="outlet" actorStaffId="staff"/>
      <Review outletId="outlet" actorStaffId="staff"/></>);
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
    .find(candidate => candidate && existsSync(candidate))
  const browser = await chromium.launch({ headless: true, executablePath, args: ['--disable-background-networking'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 960, height: 1050 }, deviceScaleFactor: 1 })
  await page.route('**/*', route => route.abort())
  await page.setContent(`<html><style>body{font:16px Arial;background:#f6f3ef;color:#33232b;max-width:760px;margin:24px auto}
    section{background:white}button,input{font:inherit;margin:4px;padding:8px}summary{cursor:pointer}</style>
    <div id="root"></div></html>`)
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const blind = page.getByRole('region', { name: 'Daily blind count sheet' })
  const review = page.getByRole('region', { name: 'Daily count shortlist' })
  await blind.getByRole('button', { name: 'Fictional tonic · bottle' }).waitFor()
  await review.getByText('Awaiting count').waitFor()
  assert.equal(await page.getByText('Original selection evidence').count(), 0)
  assert.equal(await page.getByText(/Recorded balance|Unit cost|Higher value using recorded unit cost/).count(), 0)
  // Switch only the mocked read response to the post-count state.
  await page.evaluate(() => { window.counted = true })
  await review.getByRole('button', { name: 'Refresh shortlist' }).click()
  await review.getByText('Awaiting variance review').waitFor()
  await review.getByText('Original selection evidence').click()
  await review.getByText(/Recorded balance 10.000000/).waitFor()
  assert.equal(await blind.getByText(/Recorded balance|Unit cost|Higher value|Original selection evidence/).count(), 0)
  assert.ok((await page.evaluate(() => window.calls)).every(name => name.startsWith('stock.daily_count_')))
  if (process.env.BAR_COUNT_SELECTION_CAPTURE) {
    const raw = process.env.BAR_COUNT_SELECTION_CAPTURE
    const box = await review.boundingBox()
    const heading = await review.getByRole('heading', { name: 'Daily count shortlist' }).boundingBox()
    const details = await review.getByText('Original selection evidence').boundingBox()
    const balance = await review.getByText(/Recorded balance 10.000000/).boundingBox()
    assert.ok(box && heading && details && balance)
    await review.screenshot({ path: raw })
    if (process.env.BAR_COUNT_SELECTION_ANNOTATED) {
      const { width, height } = await sharp(raw).metadata()
      const marks = [heading, details, balance].map(rect => Math.round(rect.y - box.y + rect.height / 2))
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 48}" height="${height + 24}">${marks.map((y,i) =>
        `<line x1="20" y1="${y}" x2="48" y2="${y}" stroke="#a65132" stroke-width="2"/>
        <circle cx="20" cy="${y}" r="11" fill="#a65132"/><text x="20" y="${y+5}" text-anchor="middle" font-family="Arial" font-size="14" font-weight="bold" fill="white">${i+1}</text>`).join('')}</svg>`
      const padded = await sharp(raw).extend({ left: 48, right: 0, top: 0, bottom: 24, background: '#fff8ef' }).toBuffer()
      await sharp(padded).composite([{ input: Buffer.from(svg) }]).png().toFile(process.env.BAR_COUNT_SELECTION_ANNOTATED)
    }
  }
})
