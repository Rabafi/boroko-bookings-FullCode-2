import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('support panel fences late company and revoked-session reads and keeps instructions local', { timeout: 60000 }, async () => {
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(p => p && existsSync(p))
  assert.ok(executablePath, 'An installed browser is required. No download is permitted.')
  const entry = `import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
    import Panel from './src/renderer/src/components/command-central/SupportEvidencePanel.jsx';
    const auth={user:{id:'operator',role:'admin'},authRuntimeStatus:{status:'authenticated',generation:1}};
    const f=window.fixture={auth, pending:{}, writes:[], holdDraft:false, draftResolve:null};
    window.api={admin:{getLocalCompanySupportEvidence:id=>new Promise(resolve=>{f.pending[id]=resolve}),
      getLocalCompanySupportDraft:()=>f.holdDraft?new Promise(resolve=>{f.draftResolve=resolve}):Promise.resolve(null),
      saveLocalCompanySupportDraft:async(id,text,revision)=>{f.writes.push({id,text,revision});return {text,revision:revision+1}}}};
    f.resolve=(id,serviceVersion)=>f.pending[id]({businessId:id,authorityId:'site-'+id,revision:1,
      observedAt:new Date().toISOString(),freshness:'known',serviceVersion,licenceAssignment:'assigned',
      licenceAcknowledged:false,pendingOperations:1,lastReportingReceipt:null,lastRecoveryEvidence:null});
    function App(){const [company,setCompany]=useState('company-a'),[,tick]=useState(0);
      f.switchCompany=setCompany; f.revoke=()=>{f.auth={user:null,authRuntimeStatus:{status:'signed_out',generation:2}};tick(x=>x+1)};
      return <Panel businessId={company} openCases={0}/>}
    createRoot(document.getElementById('root')).render(<App/>);`
  const bundle = await build({ stdin: { contents: entry, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic', logLevel: 'silent',
    plugins: [{ name: 'fixture-auth', setup(builder) {
      builder.onResolve({ filter: /\.\.\/\.\.\/app-context$/ }, () => ({ path: 'auth', namespace: 'fixture' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useAuth=()=>window.fixture.auth', loader: 'js' }))
    } }] })
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' })
    try {
      await context.route('**/*', route => route.abort())
      const page = await context.newPage()
      await page.setContent('<!doctype html><div id="root"></div>')
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      await page.waitForFunction(() => !!window.fixture?.pending['company-a'])
      await page.evaluate(() => window.fixture.switchCompany('company-b'))
      await page.waitForFunction(() => !!window.fixture.pending['company-b'])
      await page.evaluate(() => window.fixture.resolve('company-b', '2.3.4'))
      await page.getByText('Local Bar service version · 2.3.4').waitFor()
      await page.evaluate(() => window.fixture.resolve('company-a', '1.5.1'))
      await page.getByRole('button', { name: 'Prepare or open local draft' }).click()
      const draft = page.getByRole('textbox')
      await draft.waitFor()
      assert.match(await draft.inputValue(), /2\.3\.4/)
      assert.equal(await page.getByText('Local Bar service version · 1.5.1').count(), 0)
      const instruction = page.getByRole('button', { name: /Add instruction · Open Manage/ })
      await instruction.click(); await instruction.click()
      const text = await draft.inputValue()
      assert.equal(text.split('Local review instruction · Open Manage').length - 1, 1)
      assert.equal(await page.evaluate(() => window.fixture.writes.length), 0)
      await page.getByRole('button', { name: 'Save protected local draft' }).click()
      await page.waitForFunction(() => window.fixture.writes.length === 1)
      assert.equal(await page.evaluate(() => window.fixture.writes[0].id), 'company-b')
      await page.getByRole('button', { name: 'Close draft' }).click()
      await page.evaluate(() => { window.fixture.holdDraft = true })
      await page.getByRole('button', { name: 'Reopen local draft' }).click()
      await page.waitForFunction(() => !!window.fixture.draftResolve)
      await page.evaluate(() => window.fixture.revoke())
      await page.getByText('Support evidence is unavailable until the Command Central session is verified.').waitFor()
      await page.evaluate(() => window.fixture.draftResolve({ text: 'Private company B draft', revision: 1 }))
      assert.equal(await page.getByRole('textbox').count(), 0)
      assert.equal(await page.getByText('Private company B draft').count(), 0)
    } finally { await context.close() }
  } finally { await browser.close() }
})
