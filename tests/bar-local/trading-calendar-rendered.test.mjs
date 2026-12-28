import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import { calendarSpecFromEditor, createCalendarPublisher, formatCalendarIntervals, parseCalendarIntervals } from '../../src/renderer/src/components/hospitality-pos/bar-local/tradingCalendarEditor.js'

test('calendar editor preserves overnight and closed hours and rejects overlap', () => {
  const intervals = parseCalendarIntervals('09:00-17:00, 19:00-02:00', 240)
  assert.equal(formatCalendarIntervals(intervals, 240), '09:00-17:00, 19:00-02:00')
  assert.deepEqual(parseCalendarIntervals('', 240), [])
  assert.deepEqual(parseCalendarIntervals('04:00-04:00', 240), [{ start: 0, end: 1440 }])
  assert.throws(() => parseCalendarIntervals('09:00-17:00, 16:00-18:00', 240))
  assert.throws(() => parseCalendarIntervals('02:00-05:00', 240))
  const editor = { effective: '2026-12-30', zone: 'Africa/Gaborone', boundary: '04:00',
    weekly: Array(7).fill('09:00-17:00'), exceptions: [{ date: '2026-12-31', hours: '' }], reason: 'Reviewed hours' }
  assert.deepEqual(calendarSpecFromEditor(editor, 2).exceptions, [{ date: '2026-12-31', intervals: [] }])
  assert.throws(() => calendarSpecFromEditor({ ...editor, exceptions: [...editor.exceptions, ...editor.exceptions] }, 2))
})

test('an uncertain calendar request cannot be retried against a replacement authority', async () => {
  const business = '11111111-1111-4111-8111-111111111111', outlet = '22222222-2222-4222-8222-222222222222'
  const staff = '33333333-3333-4333-8333-333333333333', authority = '44444444-4444-4444-8444-444444444444'
  let epoch = 1, calls = 0
  const values = new Map()
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
  const bridge = {
    getStatus: async () => ({ adapter: { authority: { business_id: business, active_outlet_id: outlet, authority_id: authority, authority_epoch: epoch } },
      session: { staff: { id: staff, role: 'owner' } } }),
    getOpenIntents: async () => [], retryOperation: async () => { throw Error('unexpected') },
    command: async () => { calls++; throw Error('Interrupted') }
  }
  const publisher = createCalendarPublisher(bridge, { businessId: business, outletId: outlet, staffId: staff }, storage)
  await assert.rejects(publisher.save({ expected_version: 0, weekly: Array(7).fill([]), exceptions: [] }), /Interrupted/)
  epoch = 2
  await assert.rejects(publisher.retry(), /different authority/)
  assert.equal(calls, 1)
  assert.ok(publisher.pending())
})

test('owner reviews calendar and retries the identical operation after interruption', { timeout: 60000 }, async t => {
  const entry = `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import Calendar from './src/renderer/src/components/hospitality-pos/bar-local/TradingCalendarSettings.jsx';
    const business='11111111-1111-4111-8111-111111111111', outlet='22222222-2222-4222-8222-222222222222',
      staff='33333333-3333-4333-8333-333333333333', authority='44444444-4444-4444-8444-444444444444';
    window.requests=[];
    window.api={barLocal:{
      query:async()=>({complete:true,pagination:{has_more:false},unavailable:[],scope:{
        business_id:business,outlet_id:outlet,actor_staff_id:staff,role:'owner'},data:{version:0,latest:null}}),
      getStatus:async()=>({adapter:{authority:{business_id:business,active_outlet_id:outlet,authority_id:authority,authority_epoch:1}},
        session:{staff:{id:staff,role:'owner'}}}),
      getOpenIntents:async()=>[],retryOperation:async()=>{throw Error('unexpected')},
      command:async request=>{window.requests.push(request);if(window.requests.length===1)throw Error('Interrupted');
        return {ok:true,outcome:'committed_local'}}
    }};
    createRoot(document.getElementById('root')).render(<Calendar businessId={business} outletId={outlet} staffId={staff}/>);
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, outfile: 'fixture.js', platform: 'browser', format: 'iife', jsx: 'automatic' })
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text
  const styles = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text || ''
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end('<!doctype html><style>' + styles + '</style><div id="root"></div><script>' + script + '</script>'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
    .find(candidate => candidate && existsSync(candidate))
  const browser = await chromium.launch({ headless: true, executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const origin = 'http://127.0.0.1:' + server.address().port
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByText('Time zone and service-day boundary').click()
  await page.getByLabel('Time zone', { exact: true }).fill('Africa/Gaborone')
  await page.getByRole('checkbox', { name: /Monday/ }).check()
  const monday = page.locator('.bar-hours-row').filter({ has: page.getByRole('checkbox', { name: /Monday/ }) })
  await monday.getByRole('button', { name: 'Add interval' }).click()
  await monday.getByLabel('Opens').nth(1).fill('19:00')
  await monday.getByLabel('Closes').nth(1).fill('02:00')
  await page.getByLabel('Reason for change').fill('Reviewed hours')
  await page.getByRole('button', { name: 'Preview calendar' }).click()
  await page.getByRole('heading', { name: 'Review before saving' }).waitFor()
  await page.getByRole('button', { name: 'Save reviewed calendar' }).click()
  await page.getByRole('button', { name: 'Retry saved calendar request' }).click()
  await page.waitForFunction(() => window.requests.length === 2)
  const requests = await page.evaluate(() => window.requests)
  assert.deepEqual(requests[0], requests[1])
  assert.equal(requests[0].command, 'settings.trading_calendar.set')
  assert.deepEqual(requests[0].payload.weekly[0], [{ start: 300, end: 780 }, { start: 900, end: 1320 }])
})
