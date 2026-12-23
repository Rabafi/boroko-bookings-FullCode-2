// Synthetic presentation benchmark only. No app authority or hardware is connected.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { performance } from 'node:perf_hooks'

const args = process.argv.slice(2)
const output = args.find(arg => arg.startsWith('--output='))?.slice('--output='.length)
const concurrent = args.includes('--concurrent-load')
const terminal = path.resolve('src/renderer/src/components/hospitality-pos/HposTerminal.jsx')
const bundle = await build({
  entryPoints: ['tests/fixtures/bar-next38-render-benchmark.jsx'], bundle: true, write: false,
  format: 'iife', platform: 'browser', jsx: 'automatic', logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  plugins: [{ name: 'fixture-only-terminal-export', setup(b) {
    b.onResolve({ filter: /^virtual:bar-terminal-card$/ }, () => ({ path: terminal }))
    b.onLoad({ filter: /HposTerminal\.jsx$/ }, args => {
      if (path.resolve(args.path) !== terminal) return null
      return { contents: readFileSync(terminal, 'utf8') + '\nexport { ProductCard }\n',
        loader: 'jsx', resolveDir: path.dirname(terminal) }
    })
  } }]
})
const javascript = bundle.outputFiles[0].contents
const server = createServer((req, res) => {
  if (req.url === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(javascript); return }
  if (req.url === '/') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>'); return }
  res.writeHead(404).end()
})
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
const origin = `http://127.0.0.1:${server.address().port}`
let browser
try {
  const start = performance.now()
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(file => file && existsSync(file))
  if (!executablePath) throw Error('No installed browser. No download is permitted.')
  browser = await chromium.launch({ headless: true, executablePath, args: ['--disable-background-networking'] })
  const launchMs = performance.now() - start
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  let blocked = 0
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    blocked++; return route.abort()
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const navigation = performance.now()
  await page.goto(origin, { waitUntil: 'load', timeout: 30000 })
  await page.waitForFunction(() => window.__barBench?.ready, null, { timeout: 30000 })
  const firstDisplayMs = performance.now() - navigation
  const results = []
  for (const kind of ['scan', 'line-add', 'lookup']) {
    const run = i => page.evaluate(({ kind, i }) => window.__barBench.run(kind, i), { kind, i })
    const first = await run(0)
    for (let i = 1; i <= 5; i++) await run(i)
    const samples = []
    for (let i = 6; i < 36; i++) samples.push(await run(i))
    const summarize = key => {
      const sorted = samples.map(v => v[key]).sort((a, b) => a - b)
      return { p50Ms: sorted[14], p95Ms: sorted[28] }
    }
    results.push({ kind, first, warmSamples: samples.length, commit: summarize('committedMs'), twoAnimationFrames: summarize('frameMs') })
  }
  if (errors.length || blocked) throw Error(`Fixture errors: ${errors.length}; external requests blocked: ${blocked}; ${errors.slice(0, 2).join('; ')}`)
  const report = {
    recordedAt: new Date().toISOString(), scope: 'Synthetic ProductCard, scanner decoder, search index and fixture basket only',
    host: { platform: os.platform(), release: os.release(), arch: os.arch(), cpu: os.cpus()[0]?.model,
      logicalCpus: os.cpus().length, node: process.version, browser: browser.version(), viewport: [1280, 800] },
    environment: { concurrentLoad: concurrent ? 'Full regression running during measurement' : 'Not recorded',
      externalRequests: blocked, browserErrors: errors.length, products: 5000, visibleCards: 24 },
    method: { launchMs, firstDisplayMs, warmups: 5, warmSamples: 30,
      note: 'First display is a single fresh browser context, including navigation and two frames. First action is per path in the same browser. Times start in-page before synthetic DOM events; two frames are a paint proxy. No real scanner, application startup, database, IPC, authority checks, LAN, payment, close, or physical hardware is measured. Concurrent load prevents budget certification.' },
    results
  }
  const json = JSON.stringify(report, null, 2) + '\n'
  if (output) writeFileSync(output, json, { flag: 'wx' })
  process.stdout.write(json)
  await context.close()
} finally {
  if (browser) await browser.close()
  await new Promise(resolve => server.close(resolve))
}
