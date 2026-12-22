import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'

const executablePath = process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath()

test('renewal candidates, protected recovery, scope changes and failed saves in the rendered workspace', {
  timeout: 60000, skip: !existsSync(executablePath) && 'No installed browser; no download is permitted.'
}, async (t) => {
  const entry = `
    import React, {useState} from 'react'; import {createRoot} from 'react-dom/client';
    import RenewalPreparation from './src/renderer/src/components/command-central/RenewalPreparation.jsx';
    const f=window.fixture={auth:{user:{id:'operator-a',lodge_id:'lodge-a',role:'admin'},authRuntimeStatus:{status:'authenticated',generation:1}},
      project:'project-a',records:{},writes:[],failSave:false};
    const dateIn=days=>{const d=new Date();d.setDate(d.getDate()+days);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')};
    const license=(id,name,days)=>({id,lodge_id:'lodge-a',lodge_name:name,product_id:'hospitality-pos',updated_at:'revision-1',expires_at:dateIn(days),
      currency:'BWP',commercial_package_key:'bar_pos',commercial_catalog_version:'v1',commercial_pricing_snapshot:{product_id:'hospitality-pos',
      commercial_package_key:'bar_pos',currency:'BWP',catalog_version:'v1',selection:{selected_addon_keys:['stock']},
      lines:[{line_type:'package',key:'bar_pos',billing_basis:'initial_purchase',recurring_amount:0},
      {line_type:'addon',key:'stock',billing_basis:'annual_addon',recurring_amount:'2500.00'}],totals:{recurring_annual:'2500.00'}}});
    const licenses=[license('subscription-a','First customer',15),license('subscription-b','Second customer',25),license('subscription-c','Later customer',45)];
    const key=operator=>f.project+'/'+operator;
    const scope=operator=>key(operator)+'/'+f.auth.authRuntimeStatus.generation;
    window.api={admin:{getRenewalDrafts:async operator=>{
      if(operator!==f.auth.user.id)throw Error('Operator changed');return {scopeKey:scope(operator),draft:f.records[key(operator)]||null}},
      saveRenewalDrafts:async(operator,scopeKey,text,revision)=>{
        f.writes.push({operator,scopeKey,revision});
        if(f.failSave)throw Error('Protected storage unavailable');
        if(operator!==f.auth.user.id||scopeKey!==scope(operator))throw Error('Scope changed');
        const old=f.records[key(operator)];if((old?.revision||0)!==revision)throw Error('Another window changed the draft');
        return f.records[key(operator)]={text,revision:revision+1};}}};
    function App(){const [mount,setMount]=useState(0), [,setTick]=useState(0);
      f.change=(operator,project)=>{f.project=project;f.auth={user:{id:operator,lodge_id:'lodge-a',role:'admin'},
        authRuntimeStatus:{status:'authenticated',generation:f.auth.authRuntimeStatus.generation+1}};setTick(v=>v+1)};
      f.reopen=()=>setMount(v=>v+1);
      return <><span data-testid="fixture-scope">{f.project}/{f.auth.user.id}</span><RenewalPreparation key={mount} licenses={licenses}/></>};
    createRoot(document.getElementById('root')).render(<App/>);`
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'jsx', resolveDir: process.cwd() }, bundle: true,
    write: false, platform: 'browser', format: 'iife', jsx: 'automatic', plugins: [{ name: 'isolated-auth', setup(build) {
      build.onResolve({ filter: /\.\.\/\.\.\/app-context$/ }, () => ({ path: 'auth', namespace: 'fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useAuth=()=>window.fixture.auth', loader: 'js' }))
    } }] })
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(
    `<!doctype html><div id="root"></div><script>${bundle.outputFiles[0].text}</script>`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-networking'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByText('First customer').waitFor()
  assert.equal(await page.getByLabel('Lead time (days)').inputValue(), '30')
  assert.equal(await page.getByText('Later customer').count(), 0)
  await page.getByLabel('Lead time (days)').fill('10')
  await page.getByText('No loaded subscriptions', { exact: false }).waitFor()
  await page.getByLabel('Lead time (days)').fill('30')
  await page.getByRole('button', { name: 'Prepare local draft' }).first().click()
  await page.getByText('Local draft saved', { exact: false }).waitFor()
  await page.evaluate(() => window.fixture.reopen())
  await page.getByText('Protected local drafts').waitFor()
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await page.getByText('Existing local draft', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'Prepare local draft' }).first().click()
  assert.equal(await page.evaluate(() => window.fixture.writes.length), 1)
  await page.evaluate(() => window.fixture.change('operator-b', 'project-a'))
  await page.getByTestId('fixture-scope').getByText('project-a/operator-b').waitFor()
  await page.getByText('First customer').waitFor()
  assert.equal(await page.getByText('Protected local drafts').count(), 0)
  await page.evaluate(() => window.fixture.change('operator-a', 'project-b'))
  await page.getByTestId('fixture-scope').getByText('project-b/operator-a').waitFor()
  await page.getByText('First customer').waitFor()
  assert.equal(await page.getByText('Protected local drafts').count(), 0)
  await page.evaluate(() => window.fixture.change('operator-a', 'project-a'))
  await page.getByTestId('fixture-scope').getByText('project-a/operator-a').waitFor()
  await page.getByText('Protected local drafts').waitFor()
  await page.evaluate(() => { window.fixture.failSave = true })
  await page.getByRole('button', { name: 'Prepare local draft' }).nth(1).click()
  await page.getByRole('alert').getByText('Protected storage unavailable', { exact: false }).waitFor()
  const stored = await page.evaluate(() => JSON.parse(window.fixture.records['project-a/operator-a'].text))
  assert.deepEqual(stored.drafts.map(d => d.subscriptionId), ['subscription-a'])
  await page.getByRole('button', { name: 'Reload protected drafts' }).click()
  await page.getByText('Protected local drafts').waitFor()
  assert.equal(await page.getByText('subscription-b', { exact: false }).count(), 0)
})
