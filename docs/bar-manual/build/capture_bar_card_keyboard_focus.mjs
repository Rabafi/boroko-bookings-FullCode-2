// Capture the scoped regression fixture without network or browser downloads.
// Run from the repository root. An explicit new output directory is required.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const root = process.cwd()
const sourceRoot = path.resolve(process.argv[2] || root)
const output = process.argv[3] && path.resolve(process.argv[3])
if (!output || existsSync(output)) throw Error('Supply a new output directory as argument 3.')
const terminalPath = 'src/renderer/src/components/hospitality-pos/HposTerminal.jsx'
const cssPath = 'src/renderer/src/styles/hospitality-pos.css'
const terminal = path.join(root, terminalPath)
const testSource = readFileSync(path.join(sourceRoot, 'tests/bar-next38-card-accessibility.test.mjs'), 'utf8').replace(/\r\n/g, '\n')
const fixture = testSource.match(/const fixture = `([\s\S]*?)`\n\ntest\(/)?.[1]
assert.ok(fixture, 'The final scoped test fixture must be present.')
const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(p => p && existsSync(p))
assert.ok(executablePath, 'An installed Chromium is required. No downloads are permitted.')
const bundle = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: root },
  bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  logLevel: 'silent', plugins: [{ name: 'fixture-export', setup(b) {
    b.onResolve({ filter: /^virtual:terminal-card$/ }, () => ({ path: terminal }))
    b.onLoad({ filter: /HposTerminal\.jsx$/ }, args => path.resolve(args.path) !== terminal ? null : ({
      contents: readFileSync(path.join(sourceRoot, terminalPath), 'utf8') + '\nexport { ProductCard }\n',
      loader: 'jsx', resolveDir: path.dirname(terminal) }))
  } }] })
const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
try {
  const context = await browser.newContext({ viewport: { width: 480, height: 700 }, serviceWorkers: 'block', deviceScaleFactor: 1 })
  await context.route('**/*', route => route.abort())
  const page = await context.newPage()
  await page.setContent('<!doctype html><html data-product="hospitality-pos" data-fixture-mode="bar"><body style="margin:40px"><div id="root"></div></body></html>')
  await page.addStyleTag({ content: readFileSync(path.join(sourceRoot, cssPath), 'utf8') })
  // The counter is a test assertion aid, outside the actual product card.
  await page.addStyleTag({ content: '#count { display: none !important; }' })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const card = page.locator('.hpos-product-card')
  await card.waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await page.locator('.hpos-product-card__select').evaluate(el => el.matches(':focus-visible')), true)
  const bounds = await card.boundingBox()
  const star = await card.locator('button').nth(1).boundingBox()
  assert.ok(bounds && star && bounds.x >= 30 && bounds.y >= 30)
  const clip = { x: Math.floor(bounds.x) - 30, y: Math.floor(bounds.y) - 30,
    width: Math.ceil(bounds.width) + 60, height: Math.ceil(bounds.height) + 60 }
  mkdirSync(output)
  mkdirSync(path.join(output, 'raw'))
  const file = '52-bar-card-keyboard-focus.png'
  const raw = await page.screenshot({ clip, animations: 'disabled' })
  writeFileSync(path.join(output, 'raw', file), raw, { flag: 'wx' })
  // Use the same numbered circles and leader lines as the guide workflow.
  process.env.BAR_GUIDE_CAPTURE_DIR = output
  const { annotateScreenshot } = await import(pathToFileURL(path.join(root, 'docs/bar-manual/build/annotate_screenshots.mjs')).href)
  const marks = [
    [18, 18, '1', 34, 34],
    [18, 104, '2', 52, 86],
    [clip.width - 18, 18, '3', Math.round(star.x - clip.x + star.width / 2), Math.round(star.y - clip.y + star.height / 2)]
  ]
  const annotated = await annotateScreenshot(output, file, marks)
  const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')
  const manifest = { scope: 'Synthetic Bar-only ProductCard keyboard focus', fixture: 'Scoped regression test fixture',
    raw: { file: `raw/${file}`, sha256: sha256(path.join(output, 'raw', file)) },
    annotated: { file: `annotated/${file.replace('.png', '-annotated.png')}`, sha256: sha256(annotated) },
    source: { terminal: sha256(path.join(sourceRoot, terminalPath)), css: sha256(path.join(sourceRoot, cssPath)) },
    marks, limits: 'Synthetic component capture. Visual editorial approval and physical accessibility testing remain required.' }
  writeFileSync(path.join(output, 'capture.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  console.log(JSON.stringify(manifest, null, 2))
  await context.close()
} finally { await browser.close() }
