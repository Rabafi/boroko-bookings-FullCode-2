import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'

const executablePath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()
test('posted expense explanations show the scoped baseline and open the source journal', {
  timeout: 60000, skip: !existsSync(executablePath) && 'No installed browser; no download is permitted.'
}, async t => {
  const entry = `
    import React from 'react';import {createRoot} from 'react-dom/client';import {MemoryRouter,useLocation} from 'react-router';
    import {AuthContext,SettingsContext,AccessContext} from './src/renderer/src/app-context.jsx';
    import Hub from './src/renderer/src/components/hospitality-pos/HposManageHub.jsx';
    const scope={business_id:'business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device',role:'manager'};
    window.api={barLocal:{dailyBriefing:async()=>({scope,businessDate:'2025-12-31',currency:'BWP',timezone:'Africa/Gaborone',
      count:2,averageCents:14000,amounts:{net_recorded_sales:28000,returns:0,tax:0,tips:0},
      comparison:{medianCents:40000,deltaCents:-12000,percentBps:-3000,days:['2025-12-24','2025-12-17','2025-12-10','2025-12-03'].map(date=>({date,netCents:40000}))},
      expenses:[{code:'6100',name:'Utilities',active:false,currentCents:28000,meanCents:40000,deltaCents:-12000,percentBps:-3000,
        sources:[{date:'2025-12-31',journalId:'11111111-1111-4111-8111-111111111111',amountCents:28000}]}],grossProfit:null}),
      query:async()=>({complete:false}),getStatus:async()=>null,getOpenIntents:async()=>[]}};
    function Probe(){const l=useLocation();return <output data-testid="route">{l.pathname+l.search}</output>}
    createRoot(document.getElementById('root')).render(<MemoryRouter><AuthContext.Provider value={{user:{id:'staff',localAuthority:true}}}>
      <SettingsContext.Provider value={{settings:{authority_mode:'bar_local',property_type:'bar',lodge_id:'business',outlet_id:'outlet'}}}>
        <AccessContext.Provider value={{capabilities:{'pos.reports':true,'accounting.read':true}}}><Hub/></AccessContext.Provider>
      </SettingsContext.Provider></AuthContext.Provider><Probe/></MemoryRouter>);`
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, outfile: 'briefing-fixture.js', platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.png': 'dataurl', '.svg': 'dataurl' } })
  const base = await postcss([tailwindcss(), autoprefixer()]).process(readFileSync('src/renderer/src/index.css', 'utf8'), { from: 'src/renderer/src/index.css' })
  const pos = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(
    `<!doctype html><html data-product="hospitality-pos"><style>${base.css}\n${pos}\n${bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text || ''}</style><div id="root"></div><script>${bundle.outputFiles.find(file => file.path.endsWith('.js')).text}</script></html>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } })
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByText('Previous-day briefing', { exact: true }).click()
  await page.getByText('Posted expense documents · Largest account changes').click()
  await page.getByText(/Four-day mean BWP 400.00 · Change BWP -120.00/).waitFor()
  await page.getByText('6100 · Utilities · Inactive account').waitFor()
  await page.getByText(/−30.00%/).waitFor()
  if (process.env.BAR_EXPENSE_BRIEFING_CAPTURE) {
    await page.locator('details').filter({ hasText: 'Posted expense documents · Largest account changes' })
      .screenshot({ path: process.env.BAR_EXPENSE_BRIEFING_CAPTURE })
  }
  await page.getByRole('button', { name: '2025-12-31 · BWP 280.00 · Review journal 11111111' }).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="route"]')?.textContent.includes('journal=11111111-1111-4111-8111-111111111111'))
  assert.match(await page.getByTestId('route').textContent(), /account=6100/)
})
