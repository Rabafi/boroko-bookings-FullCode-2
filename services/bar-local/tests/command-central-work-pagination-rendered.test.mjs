import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const entry = `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AuthContext } from './src/renderer/src/app-context.jsx'
import AdminToday from './src/renderer/src/components/AdminToday.jsx'
let active = 'A', release
window.api = { admin: {
  getAdminToday: async () => {
    const actor = active
    if (actor === 'B') await new Promise(resolve => { release = resolve })
    return { urgent_tickets: Array.from({ length: 60 }, (_, i) => ({
      id: actor + '-' + i, title: 'Case ' + actor + '-' + i, status: 'open', priority: 'normal'
    })), failed_devices: [], overdue_bookings: [], lead_followups: [], trials_ending: [] }
  },
  getWorkItemStates: async () => ({ ok: true, states: [] })
} }
function Fixture() {
  const [actor, setActor] = useState('A')
  return <><button onClick={() => { active = 'B'; setActor('B') }}>Switch operator</button>
    <button onClick={() => release?.()}>Complete read</button>
    <AuthContext.Provider value={{ user: { id: actor, email: actor + '@example.invalid', role: 'admin' },
      authRuntimeStatus: { status: 'authenticated', generation: actor } }}>
      <AdminToday />
    </AuthContext.Provider></>
}
createRoot(document.getElementById('root')).render(<Fixture />)
`

test('large Command Central work lists page and clear on operator change', { timeout: 60000 }, async (t) => {
  const executablePath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH ?? process.env.LUNA_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath()
  assert.ok(existsSync(executablePath), 'An installed Chromium is required for this gate.')
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'jsx', resolveDir: process.cwd() },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const server = createServer((request, response) => {
    if (request.url === '/app.js') { response.writeHead(200, { 'content-type': 'text/javascript' }); response.end(bundle.outputFiles[0].text); return }
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end('<!doctype html><html lang="en"><body><div id="root"></div><script src="/app.js"></script></body></html>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true, executablePath })
  t.after(async () => { await browser.close(); await new Promise((resolve) => server.close(resolve)) })
  const page = await browser.newPage()
  const errors = []
  const origin = 'http://127.0.0.1:' + server.address().port
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto(origin)
  const rows = page.getByRole('list', { name: 'Ranked work list' }).getByRole('listitem')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 50)
  await page.getByRole('button', { name: /Show more work/ }).click()
  assert.equal(await rows.count(), 60)
  await page.getByRole('button', { name: 'Switch operator' }).click()
  await page.getByText(/Case A-/).first().waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Complete read' }).click()
  await page.getByText(/Case B-/).first().waitFor()
  assert.equal(await rows.count(), 50)
  assert.equal(await page.getByText(/Case A-/).count(), 0)
  assert.deepEqual(errors, [])
})
