import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

test('price check closes to the unchanged basket and handles a refused quote', { timeout: 60000 }, async (t) => {
  const entry = `
    import React, {useState, useCallback} from 'react'
    import {createRoot} from 'react-dom/client'
    import PriceCheckDialog from './src/renderer/src/components/hospitality-pos/bar-local/PriceCheckDialog.jsx'
    window.calls = []
    const api = {quoteSale: async (request) => {
      window.calls.push(request)
      if (window.refuse) throw Error('Shift unavailable')
      return {complete: true, as_of: '2026-12-22T10:00:00Z', data: {totalCents: 1250}}
    }}
    const item = {id: 'water', name: 'Water', template_pack_size: 6}
    function App() {
      const [open, setOpen] = useState(false)
      const close = useCallback(() => setOpen(false), [])
      return <><p>Basket: 2</p><button onClick={() => setOpen(true)}>Price check</button>
        {open && <PriceCheckDialog item={item} api={api} currency="P" stockLabel="Stock checked" onClose={close}/>}</>
    }
    createRoot(document.getElementById('root')).render(<App/>)
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic' })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end(`<!doctype html><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const origin = `http://127.0.0.1:${server.address().port}`
  await page.route('**/*', (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await page.goto(origin)
  const trigger = page.getByRole('button', { name: 'Price check' })
  await trigger.click()
  await page.getByText('Quoted total · P 12.50').waitFor()
  if (process.env.BAR_EVIDENCE_SCREENSHOT_DIR) {
    await mkdir(process.env.BAR_EVIDENCE_SCREENSHOT_DIR, { recursive: true })
    await page.screenshot({ path: path.join(process.env.BAR_EVIDENCE_SCREENSHOT_DIR, 'price-check-fixture.png') })
  }
  await page.keyboard.press('Escape')
  assert.equal(await trigger.evaluate((element) => element === document.activeElement), true)
  await page.evaluate(() => { window.refuse = true })
  await trigger.click()
  await page.getByText('Price unavailable. Shift unavailable').waitFor()
  await page.getByRole('button', { name: 'Close price check' }).click()
  assert.equal(await page.getByText('Basket: 2').count(), 1)
  assert.deepEqual(await page.evaluate(() => window.calls), Array(2).fill({
    items: [{ menu_item_id: 'water', quantity: 1, modifiers: [] }]
  }))
})
