import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const terminalPath = 'src/renderer/src/components/hospitality-pos/HposTerminal.jsx'
const layoutPath = 'src/renderer/src/components/hospitality-pos/HposLayout.jsx'
const cssPath = 'src/renderer/src/styles/hospitality-pos.css'
const terminal = path.resolve(terminalPath)
const fixture = `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ProductCard } from 'virtual:terminal-card';
const item = { id:'fixture', name:'Getränkespezialitätenübersicht'.repeat(3), category:'Drinks', price:5 };
function Fixture() {
  const [count,setCount] = useState(0), [favourite,setFavourite] = useState(false);
  const barOnly = document.documentElement.dataset.fixtureMode === 'bar';
  return <div className="hpos-app-shell" data-bar-only={barOnly ? 'true' : undefined}><div className="hpos-terminal" style={{width:260}}>
    <ProductCard item={item} onAdd={() => setCount(n=>n+1)} inBasketQty={count}
      isFavourite={favourite} onToggleFavourite={() => setFavourite(v=>!v)} />
    <output id="count">{count}</output></div></div>;
}
createRoot(document.getElementById('root')).render(<Fixture />);`

test('Bar product cards retain visible keyboard focus and wrap long labels in forced colors', { timeout: 60000 }, async t => {
  assert.match(readFileSync(path.join(sourceRoot, layoutPath), 'utf8'), /className="hpos-app-shell" data-bar-only=\{barOnly \? 'true' : undefined\}/)
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(file => file && existsSync(file))
  assert.ok(executablePath, 'An installed browser is required. No browser download is permitted.')
  const bundle = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.png': 'dataurl', '.svg': 'dataurl' },
    logLevel: 'silent', plugins: [{ name: 'fixture-export', setup(b) {
      b.onResolve({ filter: /^virtual:terminal-card$/ }, () => ({ path: terminal }))
      b.onLoad({ filter: /HposTerminal\.jsx$/ }, args => path.resolve(args.path) !== terminal ? null : ({
        contents: readFileSync(path.join(sourceRoot, terminalPath), 'utf8') + '\nexport { ProductCard }\n',
        loader: 'jsx', resolveDir: path.dirname(terminal) }))
    } }] })
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  t.after(() => browser.close())
  for (const mode of ['bar', 'restaurant']) for (const forcedColors of ['none', 'active']) {
    await t.test(`${mode} keyboard focus with forced colors ${forcedColors}`, async () => {
      const context = await browser.newContext({ viewport: { width: 480, height: 700 }, serviceWorkers: 'block' })
      try {
        await context.route('**/*', route => route.abort())
        const page = await context.newPage(), errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.emulateMedia({ forcedColors })
        await page.setContent(`<!doctype html><html data-product="hospitality-pos" data-fixture-mode="${mode}"><body><div id="root"></div></body></html>`)
        await page.addStyleTag({ content: readFileSync(path.join(sourceRoot, cssPath), 'utf8') })
        await page.addScriptTag({ content: bundle.outputFiles[0].text })
        await page.locator('.hpos-terminal button').first().waitFor()
        await page.keyboard.press('Tab')
        const observed = await page.evaluate(() => {
          const button = document.querySelector('.hpos-terminal button'), card = button.parentElement
          const label = card.querySelector('.hpos-product-card__name')
          const b = getComputedStyle(button), c = card.getBoundingClientRect(), l = label.getBoundingClientRect()
          return { focused: button.matches(':focus-visible'), outline: b.outlineStyle, width: b.outlineWidth,
            offset: b.outlineOffset, labelWithinCard: l.left >= c.left && l.right <= c.right,
            wrap: getComputedStyle(label).overflowWrap }
        })
        if (mode === 'bar') assert.deepEqual(observed, { focused: true, outline: 'solid', width: '3px', offset: '-5px', labelWithinCard: true, wrap: 'anywhere' })
        else {
          assert.equal(observed.focused, true); assert.equal(observed.outline, 'none')
          assert.equal(observed.labelWithinCard, false); assert.equal(observed.wrap, 'normal')
        }
        await page.keyboard.press('Enter'); assert.equal(await page.locator('#count').textContent(), '1')
        await page.keyboard.press('Tab'); await page.keyboard.press('Enter')
        assert.equal(await page.locator('.hpos-terminal button').nth(1).getAttribute('aria-pressed'), 'true')
        assert.deepEqual(errors, [])
      } finally { await context.close() }
    })
  }
})
