import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const root = path.resolve(import.meta.dirname, '..')
test('owner sees the received, versioned briefing for the selected Bar and date', { timeout: 120000 }, async t => {
  let executablePath
  for (const candidate of [process.env.PWA_TEST_CHROMIUM_PATH, chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].filter(Boolean)) {
    try { await access(candidate); executablePath = candidate; break } catch { /* try next installed browser */ }
  }
  if (!executablePath) { t.skip('A local Chromium browser is required.'); return }
  const temp = await mkdtemp(path.join(tmpdir(), 'tsa-published-briefing-'))
  const out = path.join(temp, 'build')
  const link = { key_id:'bar-1', authority_id:'22222222-2222-4222-8222-222222222222', business_id:'11111111-1111-4111-8111-111111111111',
    business_name:'Fictional Bar', active:true, revoked:false, stale:false, last_ingested_at:'2026-12-22T08:01:00.000Z', max_ingested_sequence:'42' }
  const outlet = '33333333-3333-4333-8333-333333333333', day = '2026-12-21'
  const snapshot = { version:1, calculation_version:1, revision:2, business_date:day, authority_id:link.authority_id,
    authority_epoch:1, business_id:link.business_id, outlet_id:outlet, source_watermark:42, currency:'BWP', timezone:'Africa/Gaborone',
    published_at:'2026-12-22T08:00:00.000Z', count:2, average_cents:14000,
    amounts:{ gross_sales:28000, returns:1000, net_recorded_sales:27000, tax:3000, tips:500 },
    coverage:{ closed_shift_windows:true, comparable_weekdays:4, expense:false, profit:false },
    comparison:{ days:['2026-12-14','2026-12-07','2026-11-30','2026-11-23'].map(date=>({date,netCents:30000})),
      medianCents:30000, deltaCents:-3000, percentBps:-1000 } }
  const external = []
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname.startsWith('/fixture/')) {
        const bar = { key_id:link.key_id, business_id:link.business_id, outlet_id:outlet }
        let body
        if (url.pathname.endsWith('/v1/login')) body = { ok:true, token:'fixture-token-'.repeat(5), email:'owner@example.test' }
        else if (url.pathname.endsWith('/v1/owner/bars')) body = { ok:true, bars:[link] }
        else if (url.pathname.endsWith('/briefing')) {
          const date = url.searchParams.get('date')
          body = { ok:true, bar, period:{from:date,to:date}, snapshot:date===day?snapshot:null, received_at:'2026-12-22T08:01:00.000Z' }
        } else if (url.pathname.endsWith('/sales') || url.pathname.endsWith('/operations')) {
          const period = { from:url.searchParams.get('from'),to:url.searchParams.get('to') }
          const common = { ok:true,complete:true,stale:false,bar,period,received_at:'2026-12-22T08:01:00.000Z',last_ingested_at:link.last_ingested_at,max_ingested_sequence:'42' }
          body = url.pathname.endsWith('/sales') ? { ...common,totals:{ gross_sales:'280',returns:'10',voids:'0',other_corrections_signed:'0',net_sales:'270',committed_sales:2,tax:'30',tips:'5' },by_day:[],transactions:[] }
            : { ...common,truncated:false,summary:{stock_movement_count:0,cashup_count:0,submitted_variance_total:'0'},stock_movements:[],stock_lot_events:[],cashups:[] }
        } else { res.writeHead(404); res.end(); return }
        res.writeHead(200, { 'content-type':'application/json','cache-control':'no-store' }); res.end(JSON.stringify(body)); return
      }
      const file = path.resolve(out, '.' + (url.pathname === '/' ? '/index.html' : url.pathname))
      if (!file.startsWith(out + path.sep)) { res.writeHead(403); res.end(); return }
      const content = await readFile(file)
      const type = { '.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.json':'application/json' }[path.extname(file)] || 'application/octet-stream'
      res.writeHead(200, { 'content-type':type,'content-security-policy':"default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'" }); res.end(content)
    } catch { res.writeHead(404); res.end() }
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  let browser
  try {
    const vite = path.join(root,'manager-pwa','node_modules','vite','bin','vite.js')
    await new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[vite,'build','--outDir',out,'--emptyOutDir'],{ cwd:path.join(root,'manager-pwa'),
        env:{...process.env,VITE_BAR_OWNER_API_URL:origin+'/fixture',VITE_BUILD_ID:'published-briefing-fixture'},stdio:['ignore','pipe','pipe'] })
      let log=''; child.stdout.on('data',b=>{log+=b}); child.stderr.on('data',b=>{log+=b})
      child.on('error',reject); child.on('exit',code=>code===0?resolve():reject(new Error(log)))
    })
    browser = await chromium.launch({executablePath,headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync']})
    const page = await browser.newPage({ viewport:{width:1000,height:800},deviceScaleFactor:1 })
    await page.route('**/*',route=>{
      if(new URL(route.request().url()).origin!==origin){external.push(route.request().url());return route.abort()}
      return route.continue()
    })
    await page.goto(origin+'/#/bar-owner')
    const form=page.locator('form').filter({has:page.getByRole('heading',{name:'Owner sign-in'})})
    await form.getByLabel('Email').fill('owner@example.test'); await form.getByLabel('Password').fill('fixture-password-123')
    await form.getByRole('button',{name:'Sign in',exact:true}).click()
    await page.getByRole('heading',{name:/Published sales briefing/}).waitFor()
    await page.getByLabel('To',{exact:true}).fill(day)
    const section=page.locator('section[aria-labelledby="published-briefing-title"]')
    await section.getByText('BWP 270.00 net recorded sales · 2 completed sales').waitFor()
    await section.getByText('Expenses and profit are excluded.',{exact:false}).waitFor()
    assert.equal(await section.getByText('Revision 2',{exact:false}).count(),1)
    if(process.env.BAR_OWNER_BRIEFING_CAPTURE) await section.screenshot({path:process.env.BAR_OWNER_BRIEFING_CAPTURE})
    assert.deepEqual(external,[])
  } finally {
    if(browser) await browser.close()
    await new Promise(resolve=>server.close(resolve))
    await rm(temp,{recursive:true,force:true})
  }
})
