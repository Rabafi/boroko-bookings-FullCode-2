import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const managerRoot = fileURLToPath(new URL('../manager-pwa/', import.meta.url))
const rooms = [{ id: 1, room_number: 'A1' }, { id: 2, room_number: 'A2' }]

function stay(id, guest, room, checkIn, checkOut, status = 'confirmed') {
  return {
    id, guest_name: guest, room_id: room, check_in: checkIn, check_out: checkOut,
    status, payment_status: 'unpaid', source: status === 'pending' ? 'online' : 'desk'
  }
}

const bookings = [
  stay('carry-in', 'Ada Early', '1', '2026-11-29', '2026-12-04'),
  stay('turnover', 'Bela Turnover', 1, '2026-12-04', '2026-12-06'),
  stay('pending', 'Casey Online', 1, '2026-12-05', '2026-12-07', 'pending'),
  stay('cancelled', 'Dina Cancelled', 1, '2026-12-02', '2026-12-03', 'cancelled'),
  stay('unassigned', 'Eli No Room', null, '2026-12-06', '2026-12-08'),
  stay('next', 'Farah Next', 1, '2026-12-10', '2026-12-12'),
  stay('departure', 'Grace Departs', 2, '2026-12-01', '2026-12-02')
]

test('Manager Bookings defaults to the room calendar and keeps filtered dashboard links usable', { timeout: 60000 }, async (t) => {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client'
        import { HashRouter } from 'react-router'
        import Bookings from './src/pages/Bookings.jsx'
        createRoot(document.getElementById('root')).render(<HashRouter><Bookings /></HashRouter>)
      `,
      resolveDir: managerRoot,
      loader: 'jsx'
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    plugins: [{
      name: 'manager-calendar-fixture',
      setup(build) {
        build.onResolve({ filter: /^\.\.\/(contexts\/AuthContext|lib\/(api|runtime))$/ }, ({ path }) => ({ path, namespace: 'fixture' }))
        build.onLoad({ filter: /AuthContext$/, namespace: 'fixture' }, () => ({
          contents: 'export const useAuth = () => ({ user: { lodge_id: "fixture-lodge" } })'
        }))
        build.onLoad({ filter: /runtime$/, namespace: 'fixture' }, () => ({
          contents: 'export const readCacheEntry = () => ({ updatedAt: "2026-12-01T22:25:00Z" })'
        }))
        build.onLoad({ filter: /api$/, namespace: 'fixture' }, () => ({
          contents: `
            export const FRONT_DESK_ONLY_MESSAGE = 'Front desk manages bookings.'
            window.calendarReads = []
            function read(kind, lodge, options, rows) {
              window.calendarReads.push({ kind, lodge, forceFresh: options.forceFresh })
              if (new URLSearchParams(window.location.search).get('fail') === kind) throw Error('Unavailable')
              return rows
            }
            export const listBookings = async (lodge, options) => read('bookings', lodge, options, ${JSON.stringify(bookings)})
            export const listRooms = async (lodge, options) => read('rooms', lodge, options, ${JSON.stringify(rooms)})
          `
        }))
      }
    }]
  })

  const server = createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].text)
    } else {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<div id="root"></div><script src="/fixture.js"></script>')
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({
    ...(existsSync(chromium.executablePath()) ? {} : existsSync(chrome) ? { executablePath: chrome } : { channel: 'chrome' }),
    args: ['--in-process-gpu', '--disable-gpu'],
    timeout: 15000
  })
  t.after(() => browser.close())

  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Toronto' })
  page.setDefaultTimeout(8000)
  await page.clock.setFixedTime(new Date('2026-12-01T22:30:00Z'))
  const rootUrl = `http://127.0.0.1:${server.address().port}/`
  await page.goto(`${rootUrl}#/bookings`)
  const calendar = page.getByRole('region', { name: 'Room booking calendar' })
  const calendarToggle = page.getByRole('button', { name: 'Calendar', exact: true })
  const listToggle = page.getByRole('button', { name: 'List', exact: true })
  const ada = calendar.getByRole('button', { name: /^Ada Early, room A1/ })
  await ada.waitFor()
  assert.equal(await calendarToggle.getAttribute('aria-pressed'), 'true')
  await calendar.getByRole('button', { name: 'Wed 2' }).click()
  await calendar.getByRole('region', { name: 'Selected day agenda' }).getByText('Grace Departs').waitFor()
  await calendar.getByRole('button', { name: 'Wed 2' }).click()
  await calendar.getByLabel('Jump to date').fill('2026-12-30')
  await calendar.getByRole('heading', { name: '30 Dec 2026 – 5 Jan 2027' }).waitFor()
  await calendar.getByRole('button', { name: 'Today', exact: true }).click()
  assert.equal(await calendar.locator('[aria-current="date"]').textContent(), 'Wed 2')
  assert.equal(await ada.evaluate((button) => button.style.gridColumn), '2 / 4')
  assert.equal(await calendar.getByRole('button', { name: /^Bela Turnover, room A1/ }).evaluate((button) => button.style.gridColumn), '4 / 6')
  assert.equal(await calendar.getByRole('button', { name: /^Casey Online, room A1/ }).evaluate((button) => button.style.gridRow), '2')
  assert.equal(await calendar.getByText('Dina Cancelled').count(), 0)
  assert.equal(await calendar.getByText('Grace Departs').count(), 0)
  await calendar.getByRole('region', { name: 'Bookings outside the room grid' }).getByText('Eli No Room').waitFor()

  await page.getByRole('searchbox', { name: 'Search guest name' }).fill('ada')
  await calendar.getByText('1 match this week.', { exact: false }).waitFor()
  assert.match(await ada.getAttribute('class'), /ring-emerald-300/)
  await calendar.getByText('Bela Turnover').waitFor()
  await ada.press('Enter')
  await page.getByRole('heading', { name: 'Ada Early' }).waitFor()
  await page.getByRole('button', { name: 'Close booking details' }).click()

  await calendar.getByRole('button', { name: 'Next week' }).click()
  await calendar.getByText('Farah Next').waitFor()
  assert.equal(await ada.count(), 0)
  await calendar.getByRole('button', { name: 'Previous week' }).click()
  await ada.waitFor()
  await calendar.getByRole('button', { name: 'Previous week' }).click()
  await calendar.getByText('25 Nov – 1 Dec 2026').waitFor()
  await calendar.getByRole('button', { name: 'Today', exact: true }).click()
  await ada.waitFor()

  await page.getByRole('button', { name: 'Refresh bookings' }).click()
  await ada.waitFor()
  assert.deepEqual(await page.evaluate(() => window.calendarReads.slice(-2)), [
    { kind: 'bookings', lodge: 'fixture-lodge', forceFresh: true },
    { kind: 'rooms', lodge: 'fixture-lodge', forceFresh: true }
  ])
  await listToggle.click()
  assert.equal(await listToggle.getAttribute('aria-pressed'), 'true')
  await page.getByRole('searchbox', { name: 'Search guest name' }).fill('')
  await page.goto(`${rootUrl}#/bookings?filter=departures`)
  await page.getByText('Grace Departs').waitFor()
  assert.equal(await listToggle.getAttribute('aria-pressed'), 'true')
  assert.equal(await calendar.count(), 0)

  await page.goto(`${rootUrl}?fail=rooms#/bookings`)
  await page.getByRole('alert').getByText('Calendar rooms could not load.', { exact: false }).waitFor()
  assert.equal(await calendar.count(), 0)
  await listToggle.click()
  await page.getByText('Grace Departs').waitFor()
})
