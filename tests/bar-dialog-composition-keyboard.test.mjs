import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('Bar till dialog ignores composed and repeated actions', { timeout: 60000 }, async () => {
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(p => p && existsSync(p))
  assert.ok(executablePath, 'An installed browser is required. No browser download is permitted.')
  const fixture = `import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Dialog from './src/renderer/src/components/hospitality-pos/HposTillOperatorDialog.jsx';
function Fixture() {
  const [open, setOpen] = useState(false), [pin, setPin] = useState(''), [count, setCount] = useState(0);
  return <div className="hpos-app-shell" data-bar-only="true">
    <button id="open" onClick={()=>setOpen(true)}>Open</button><output id="count">{count}</output>
    {open && <Dialog staff={[{id:'a',name:'Alex',has_pin:true}]} activeStaffIds={['a']}
      staffId="a" pin={pin} busy={false} onStaff={()=>{}} onPin={setPin}
      onConfirm={()=>setCount(n=>n+1)} onClose={()=>setOpen(false)}/>}</div>
}
createRoot(document.getElementById('root')).render(<Fixture/>);`
  const bundle = await build({ stdin: { contents: fixture, loader: 'jsx', resolveDir: process.cwd() },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' })
    try {
      await context.route('**/*', route => route.abort())
      const page = await context.newPage()
      await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      await page.locator('#open').click()
      const dialog = page.getByRole('dialog')
      await dialog.waitFor()
      await page.keyboard.down('1'); await page.keyboard.down('1'); await page.keyboard.up('1')
      assert.match(await dialog.getByRole('status').innerText(), /1 digit entered/)
      const composed = await dialog.evaluate(el => {
        const event = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })
        el.dispatchEvent(event)
        return event.defaultPrevented
      })
      assert.equal(composed, false)
      assert.equal(await dialog.isVisible(), true)
      const confirm = dialog.getByRole('button', { name: 'Unlock Till' })
      await confirm.focus()
      const repeated = await confirm.evaluate(el => {
        const event = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true })
        el.dispatchEvent(event)
        return event.defaultPrevented
      })
      assert.equal(repeated, true)
      assert.equal(await page.locator('#count').innerText(), '0')
      await page.keyboard.press('Enter')
      assert.equal(await page.locator('#count').innerText(), '1')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.id === 'open')
    } finally { await context.close() }
  } finally { await browser.close() }
})
