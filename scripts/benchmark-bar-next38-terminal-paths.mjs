// Opt-in synthetic mounted UI benchmark. Does not contact a Bar service or payment provider.
// Run from the repository root: node scripts/benchmark-bar-next38-terminal-paths.mjs --run
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import os from 'node:os'

const args = process.argv.slice(2)
if (!args.includes('--run')) {
  console.error('Opt in with --run. Optional --output=<new-file> and --load-label=<description>.')
  process.exit(2)
}
const output = args.find(arg => arg.startsWith('--output='))?.slice(9)
const load = args.find(arg => arg.startsWith('--load-label='))?.slice(13) || 'Not recorded'
const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(p => p && existsSync(p))
if (!executablePath) throw Error('An installed browser is required. No browser download is permitted.')
const bundle = await build({ entryPoints: ['tests/fixtures/bar-next38-terminal-paths.jsx'], bundle: true,
  write: false, platform: 'browser', format: 'iife', jsx: 'automatic', logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  plugins: [{ name: 'synthetic-till-only', setup(b) {
    b.onResolve({ filter: /\.\/bar-local\/nativeTillApi\.js$/ }, () => ({ path: 'till', namespace: 'synthetic' }))
    b.onLoad({ filter: /.*/, namespace: 'synthetic' }, () => ({ contents: 'export const createLocalHposTillApi=()=>window.__tillApi', loader: 'js' }))
  } }] })
const css = readFileSync('src/renderer/src/styles/hospitality-pos.css', 'utf8')
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname === '/fixture.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].contents)
  if (url.pathname === '/fixture.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(css)
  if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(
    '<!doctype html><html data-product="hospitality-pos"><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>')
  res.writeHead(404).end()
})
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
const origin = `http://127.0.0.1:${server.address().port}`
let browser
try {
  browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  const results = []
  for (const mode of ['operator', 'payment', 'close']) {
    const samples = []
    // Each sample uses a fresh context to avoid carrying payment recovery or session state between runs.
    for (let i = 0; i < 36; i++) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
      try {
        let blocked = 0
        await context.route('**/*', route => {
          if (new URL(route.request().url()).origin === origin) return route.continue()
          blocked++; return route.abort()
        })
        const page = await context.newPage(), errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.goto(`${origin}/?mode=${mode}`, { waitUntil: 'load', timeout: 30000 })
        let action, result
        if (mode === 'operator') {
          await page.getByRole('button', { name: /Fixture operator/ }).click()
          await page.getByRole('button', { name: '1', exact: true }).click()
          action = page.getByRole('button', { name: 'Unlock Till' })
          result = '[data-bench-result="operator"]'
        } else if (mode === 'payment') {
          await page.getByRole('button', { name: 'Add Fixture Lemonade to order' }).press('Enter')
          await page.getByRole('button', { name: 'Cash', exact: true }).first().press('Enter')
          await page.getByRole('button', { name: 'Exact', exact: true }).click()
          action = page.getByRole('button', { name: 'Take payment', exact: true })
          result = 'button'
        } else {
          action = page.getByRole('button', { name: 'Show close preview' })
          result = '.hpos-cashup-review-values'
        }
        // Start on the actual click and finish when the expected mounted result appears.
        await page.evaluate(({ mode, result }) => {
          window.__next38Sample = new Promise((resolve) => {
            let start, observer, timeout
            const onClick = () => {
              start = performance.now()
              timeout = setTimeout(() => {
                observer?.disconnect()
                resolve({ timedOut: true })
              }, 15000)
              observer = new MutationObserver(() => {
                const found = mode === 'payment'
                  ? [...document.querySelectorAll(result)].some(el => el.textContent.trim() === 'Retry this exact attempt')
                  : mode === 'close' ? document.querySelector(result)?.textContent.includes('Expected cash')
                    && [...document.querySelectorAll('button')].some(el => el.textContent.trim() === 'Approve & close')
                    : Boolean(document.querySelector(result))
                if (!found) return
                observer.disconnect(); clearTimeout(timeout)
                const committedMs = performance.now() - start
                requestAnimationFrame(() => requestAnimationFrame(() => resolve({ committedMs, frameMs: performance.now() - start })))
              })
              observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
            }
            document.addEventListener('click', onClick, { capture: true, once: true })
          })
        }, { mode, result })
        await action.click()
        const sample = await page.evaluate(() => window.__next38Sample)
        if (sample?.timedOut) {
          const body = (await page.locator('body').innerText()).slice(0, 4000)
          throw Error(`NEXT-38 ${mode} sample ${i + 1}: result timed out. Page errors: ${errors.join('; ') || 'none'}.\n${body}`)
        }
        if (errors.length || blocked) throw Error(`Fixture errors ${errors.length}, external requests ${blocked}: ${errors.join('; ')}`)
        samples.push(sample)
      } finally { await context.close() }
    }
    const warm = samples.slice(6)
    const summarize = key => {
      const sorted = warm.map(s => s[key]).sort((a, b) => a - b)
      return { p50Ms: sorted[Math.ceil(sorted.length * 0.5) - 1], p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] }
    }
    results.push({ mode, first: samples[0], warmups: 5, warmSamples: warm.length,
      commit: summarize('committedMs'), twoAnimationFrames: summarize('frameMs') })
  }
  const report = { recordedAt: new Date().toISOString(), host: { platform: os.platform(), release: os.release(),
    arch: os.arch(), cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, node: process.version, browser: browser.version() },
    environment: { viewport: [1280, 800], load, externalRequests: 0, dataset: 'One synthetic product, operator and submitted drawer' },
    scope: 'Mounted UI with synthetic adapters. Operator uses simulated confirmation, payment simulates a lost reply, close reads a synthetic submitted drawer. No actual authorization, financial commit, server latency, hardware or full app startup is measured. Each sample uses a fresh context. Two frames are a paint proxy. Run separately with measured indexing, backup, Sync retry and low-disk workloads for qualification.', results }
  const json = JSON.stringify(report, null, 2) + '\n'
  if (output) writeFileSync(output, json, { flag: 'wx' })
  process.stdout.write(json)
} finally {
  if (browser) await browser.close()
  await new Promise(resolve => server.close(resolve))
}
