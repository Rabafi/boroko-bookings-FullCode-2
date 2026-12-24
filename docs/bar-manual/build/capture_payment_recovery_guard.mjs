import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// Capture only the synthetic mounted Till fixture. Existing outputs and all
// approved guide files are left untouched.
const scratch = resolve('.tmp')
const dir = resolve(process.argv[2] || '.tmp/bar-payment-recovery-capture-v1')
if (!existsSync(scratch) || lstatSync(scratch).isSymbolicLink() || dirname(dir) !== scratch
  || !/^bar-payment-recovery-capture-[a-z0-9-]+$/.test(basename(dir)) || existsSync(dir)) {
  throw new Error('Choose a new bar-payment-recovery-capture directory directly under .tmp.')
}
const sources = ['src/renderer/src/components/hospitality-pos/HposTerminal.jsx',
  'src/renderer/src/styles/hospitality-pos.css', 'tests/bar-terminal-payment-dismiss-rendered.test.mjs']
const testSource = readFileSync(sources[2], 'utf8')
const start = testSource.indexOf('const fixture = `')
const end = testSource.indexOf('`\n\ntest(', start + 1)
if (start < 0 || end < 0) throw new Error('The mounted Till fixture could not be located.')
const fixture = testSource.slice(start + 'const fixture = `'.length, end)
  .replace('<HposTerminal/>', '<div className="hpos-app-shell" data-bar-only="true"><HposTerminal/></div>')
const bundle = await build({ stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true,
  write: false, platform: 'browser', format: 'iife', jsx: 'automatic', logLevel: 'silent', plugins: [{ name: 'synthetic-till', setup(b) {
    b.onResolve({ filter: /\.\/bar-local\/nativeTillApi\.js$/ }, () => ({ path: 'fixture', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const createLocalHposTillApi=()=>window.__tillApi', loader: 'js' }))
  } }] })
const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find(p => p && existsSync(p))
if (!executablePath) throw new Error('An installed browser is required. No download is permitted.')
mkdirSync(dir); mkdirSync(join(dir, 'raw')); mkdirSync(join(dir, 'annotated'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const browser = await chromium.launch({ headless: true, executablePath, args: ['--disable-background-networking'] })
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1, serviceWorkers: 'block' })
  try {
    await context.route('**/*', route => route.request().url() === 'http://127.0.0.1:41777/'
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html data-product="hospitality-pos"><body><div id="root"></div></body></html>' })
      : route.abort())
    const page = await context.newPage(), errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto('http://127.0.0.1:41777/')
    await page.evaluate(() => { window.__mode = 'bar' })
    await page.addStyleTag({ content: readFileSync(sources[1], 'utf8') })
    await page.addStyleTag({ content: `body{margin:0;background:#faf6f2;font-family:'Segoe UI',Arial,sans-serif}
      .capture-marker{position:absolute;z-index:2147483647;width:26px;height:26px;border-radius:50%;background:#125d48;color:white;
      font:700 16px/26px 'Segoe UI',Arial,sans-serif;text-align:center;pointer-events:none;box-shadow:0 0 0 2px white}` })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.getByRole('button', { name: 'Add Fixture Lemonade to order' }).press('Enter')
    await page.getByRole('button', { name: 'Cash', exact: true }).first().press('Enter')
    await page.getByRole('button', { name: 'Exact', exact: true }).click()
    await page.getByRole('button', { name: 'Take payment', exact: true }).click()
    await page.waitForFunction(() => typeof window.__rejectPayment === 'function')
    await page.evaluate(() => window.__rejectPayment())
    await page.getByRole('button', { name: 'Retry this exact attempt' }).waitFor()
    const back = page.getByRole('button', { name: 'Back', exact: true })
    if (!await back.isDisabled()) throw new Error('Payment Back was not guarded.')
    await page.keyboard.press('Escape')
    if (!await back.isVisible()) throw new Error('Escape dismissed the uncertain payment.')
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.evaluate(() => document.fonts.ready)
    const name = '58-payment-recovery-guard', raw = join(dir, 'raw', name + '.png')
    const annotated = join(dir, 'annotated', name + '-annotated.png')
    await page.screenshot({ path: raw, fullPage: true })
    const notes = ['An earlier sale needs checking. Review Sales before retrying.',
      'Retry uses the original operation. Re-check Sales can confirm the recorded result.',
      'Back and Escape remain blocked until the original payment is resolved.']
    await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button')]
      const targets = [
        [...document.querySelectorAll('[role="status"]')].find(el => el.textContent.includes('Earlier sale needs checking')),
        buttons.find(el => el.textContent.trim() === 'Retry this exact attempt'),
        buttons.find(el => el.textContent.trim() === 'Back')
      ]
      targets.forEach((target, i) => {
        if (!target) throw new Error('Missing payment annotation target ' + i)
        const r = target.getBoundingClientRect(), marker = document.createElement('i')
        marker.className = 'capture-marker'; marker.textContent = String(i + 1)
        marker.style.left = Math.max(2, r.left + window.scrollX - 30) + 'px'
        marker.style.top = (r.top + window.scrollY + 2) + 'px'
        document.body.append(marker)
      })
    })
    await page.screenshot({ path: annotated, fullPage: true })
    if (errors.length) throw new Error(errors.join('; '))
    writeFileSync(join(dir, 'capture.json'), JSON.stringify({
      scope: 'Synthetic mounted Bar Till after a simulated lost payment response. No real payment or approval.',
      source_sha256_lf: Object.fromEntries(sources.map(p => [p, sha(readFileSync(p, 'utf8').replaceAll('\r\n', '\n'))])),
      results: [{ name, raw: `raw/${name}.png`, raw_sha256: sha(readFileSync(raw)),
        annotated: `annotated/${name}-annotated.png`, annotated_sha256: sha(readFileSync(annotated)), notes }]
    }, null, 2) + '\n', { flag: 'wx' })
    console.log(dir)
  } finally { await context.close() }
} finally { await browser.close() }
