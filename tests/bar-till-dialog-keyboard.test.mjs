import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('Bar Shared Till supports contained keyboard entry and restores focus', { timeout: 60000 }, async () => {
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(p => p && existsSync(p))
  assert.ok(executablePath, 'An installed browser is required. No browser download is permitted.')
  const fixture = `import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Dialog from './src/renderer/src/components/hospitality-pos/HposTillOperatorDialog.jsx';
function Fixture() {
  const [open,setOpen]=useState(false), [staffId,setStaff]=useState('a'), [pin,setPin]=useState(''), [busy,setBusy]=useState(false);
  window.setFixtureBusy=setBusy;
  const bar=document.documentElement.dataset.mode==='bar';
  return <div className="hpos-app-shell" data-bar-only={bar?'true':undefined}>
    <button id="open" onClick={()=>setOpen(true)}>Unlock till</button>
    {open && <Dialog staff={[{id:'a',name:'Alex',has_pin:true},{id:'b',name:'Blair',has_pin:true}]} activeStaffIds={['a','b']}
      staffId={staffId} pin={pin} busy={busy} onStaff={setStaff} onPin={setPin} onConfirm={()=>{}} onClose={()=>setOpen(false)}/>}
    <button id="outside">Outside</button></div>
}
createRoot(document.getElementById('root')).render(<Fixture/>);`
  const bundle = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, format: 'iife', platform: 'browser', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  try {
    for (const mode of ['bar', 'restaurant']) {
      const context = await browser.newContext({ serviceWorkers: 'block' })
      try {
        await context.route('**/*', route => route.abort())
        const page = await context.newPage(), errors = []
        page.on('pageerror', e => errors.push(e.message))
        await page.setContent(`<!doctype html><html data-mode="${mode}"><body><div id="root"></div></body></html>`)
        await page.addStyleTag({ content: readFileSync(path.resolve('src/renderer/src/styles/hospitality-pos.css'), 'utf8') })
        await page.addScriptTag({ content: bundle.outputFiles[0].text })
        await page.locator('#open').focus()
        await page.keyboard.press('Enter')
        const dialog = page.getByRole('dialog')
        await dialog.waitFor()
        if (mode === 'bar') {
          assert.equal(await dialog.evaluate(el => el === document.activeElement), true)
          assert.equal(await dialog.getByRole('button', { name: /Alex/ }).getAttribute('aria-pressed'), 'true')
          await page.keyboard.press('Shift+Tab')
          assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true)
          await page.keyboard.press('Tab')
          assert.equal(await dialog.getByRole('button', { name: 'Close' }).evaluate(el => el === document.activeElement), true)
          await dialog.getByRole('button', { name: /Blair/ }).click()
          assert.equal(await dialog.getByRole('button', { name: /Blair/ }).getAttribute('aria-pressed'), 'true')
          await page.keyboard.press('1'); await page.keyboard.press('2'); await page.keyboard.press('Backspace')
          assert.match(await dialog.getByRole('status').innerText(), /1 digit entered/i)
          assert.equal(await dialog.getByRole('button', { name: 'Delete last PIN digit' }).isEnabled(), true)
          await page.evaluate(() => window.setFixtureBusy(true))
          await page.waitForFunction(() => document.querySelector('.hpos-till-unlock [aria-label="Close"]')?.disabled === true)
          await page.keyboard.press('Escape')
          assert.equal(await dialog.isVisible(), true)
          await page.evaluate(() => window.setFixtureBusy(false))
          await page.waitForFunction(() => document.querySelector('.hpos-till-unlock [aria-label="Close"]')?.disabled === false)
          await page.keyboard.press('Escape')
          await dialog.waitFor({ state: 'detached' })
          await page.waitForFunction(() => document.activeElement?.id === 'open')
        } else {
          assert.equal(await page.locator('#open').evaluate(el => el === document.activeElement), true)
          assert.equal(await dialog.getByRole('button', { name: /Alex/ }).getAttribute('aria-pressed'), null)
          await page.keyboard.press('Escape')
          assert.equal(await dialog.isVisible(), true)
        }
        assert.deepEqual(errors, [])
      } finally { await context.close() }
    }
  } finally { await browser.close() }
})
