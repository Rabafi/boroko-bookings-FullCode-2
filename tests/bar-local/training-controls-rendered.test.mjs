import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const browserPath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()

test('practice setup and reset require explicit confirmation and call only practice IPC', {
  skip: !existsSync(browserPath), timeout: 90000
}, async t => {
  const entry = `
    import React from 'react'
    import {createRoot} from 'react-dom/client'
    import {TrainingFrame, TrainingSetup} from './src/renderer/src/components/hospitality-pos/BarTraining.jsx'
    window.fixture = { calls: [] }
    window.api = {barLocal: {
      trainingBegin: async request => { window.fixture.calls.push(['begin', request]); throw Error('Fixture setup stopped') },
      trainingReset: async request => { window.fixture.calls.push(['reset', request]); throw Error('Fixture reset stopped') }
    }}
    createRoot(document.getElementById('root')).render(<TrainingSetup/>)
  `
  const bundle = await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' } })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' })
    .end('<html data-product="hospitality-pos"><div id="root"></div><script>' + bundle.outputFiles[0].text + '</script></html>'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ headless: true, executablePath: browserPath })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await page.goto('http://127.0.0.1:' + server.address().port)
  // The product stylesheet hides ordinary asides. Practice controls must
  // remain visible in the actual product shell and after setup.
  await page.addStyleTag({ content: readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8') })
  await page.getByRole('heading', { name: 'Set up your practice Bar' }).waitFor()
  assert.equal(await page.getByRole('region', { name: 'Practice controls' }).isVisible(), true)
  assert.match(await page.getByRole('status').textContent(), /No live money, stock or cloud sync/)
  await page.getByLabel('Practice owner PIN').fill('456789')
  await page.getByRole('button', { name: 'Create or resume practice Bar' }).click()
  await page.getByText('Fixture setup stopped').waitFor()
  await page.getByRole('button', { name: 'Reset practice' }).click()
  const confirm = page.getByRole('button', { name: 'Confirm reset' })
  assert.equal(await confirm.isDisabled(), true)
  await page.getByLabel('Type RESET_TRAINING to confirm practice reset').fill('RESET_LIVE')
  assert.equal(await confirm.isDisabled(), true)
  await page.getByLabel('Type RESET_TRAINING to confirm practice reset').fill('RESET_TRAINING')
  await confirm.click()
  await page.getByText('Fixture reset stopped').waitFor()
  assert.deepEqual(await page.evaluate(() => window.fixture.calls), [
    ['begin', { pin: '456789' }], ['reset', { confirm: 'RESET_TRAINING' }]
  ])
})
