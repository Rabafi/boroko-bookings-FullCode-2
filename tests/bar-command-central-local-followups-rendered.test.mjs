import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('support shows current scoped follow-ups without claiming incident history or fleet impact', { timeout: 60000 }, async () => {
  const executablePath = [process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', chromium.executablePath()].find(p => p && existsSync(p))
  assert.ok(executablePath, 'An installed browser is required. No download is permitted.')
  const entry = `import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
    import Panel from './src/renderer/src/components/command-central/SupportEvidencePanel.jsx';
    const auth={user:{id:'operator',role:'admin'},authRuntimeStatus:{status:'authenticated',generation:1}};
    const f=window.fixture={auth};
    window.api={admin:{getLocalCompanySupportEvidence:async id=>({businessId:id,authorityId:'site-'+id,
      revision:2,generation:1,observedAt:new Date(Date.now()-(id==='old'? 90000000 : 0)).toISOString(),
      freshness:'known',serviceVersion:'2.3.4',licenceAssignment:'assigned',licenceAcknowledged:false,pendingOperations:3})}};
    function App(){const [company,setCompany]=useState('current'); f.switchCompany=setCompany;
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
    const page = await browser.newPage({ serviceWorkers: 'block' })
    await page.route('**/*', route => route.abort())
    await page.setContent('<!doctype html><div id="root"></div>')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const findings = page.getByLabel('Current local follow-ups')
    await findings.getByText('Licence acknowledgement missing', { exact: false }).waitFor()
    await findings.getByText('3 pending operation(s)', { exact: false }).waitFor()
    assert.equal(await findings.getByRole('listitem').count(), 2)
    await findings.getByText('Recurrence and fleet impact are unknown.', { exact: false }).waitFor()
    await page.evaluate(() => window.fixture.switchCompany('old'))
    await findings.getByText('Snapshot is stale', { exact: false }).waitFor()
    assert.equal(await findings.getByRole('listitem').count(), 1)
    assert.equal(await findings.getByText('3 pending operation(s)', { exact: false }).count(), 0)
  } finally { await browser.close() }
})
