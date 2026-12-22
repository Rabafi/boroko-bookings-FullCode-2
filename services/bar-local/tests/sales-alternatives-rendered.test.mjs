import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'

test('available alternatives require explicit selection and preserve the basket on cancel', {timeout:60000}, async t=>{
  const entry=`import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
    import Dialog from './src/renderer/src/components/hospitality-pos/bar-local/SalesAlternativesDialog.jsx';
    function Fixture(){const [open,setOpen]=useState(true),[selected,setSelected]=useState('None');return <>
      <button onClick={()=>setOpen(true)}>Find alternatives</button><output>{selected}</output>
      {open&&<Dialog item={{name:'Sample lager'}} currency="BWP" alternatives={[{id:'a',priceCents:1800,item:{name:'Sample light lager'}}]}
        onClose={()=>setOpen(false)} onSelect={item=>{setSelected(item.name);setOpen(false)}}/>}</>}
    createRoot(document.getElementById('root')).render(<Fixture/>);`
  const bundle=await esbuild.build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic'})
  const css=await postcss([tailwindcss()]).process(readFileSync('src/renderer/src/index.css','utf8'),{from:'src/renderer/src/index.css'})
  const pos=readFileSync('src/renderer/src/styles/hospitality-pos.css','utf8')
  const server=createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(
    `<!doctype html><html data-product="hospitality-pos"><style>${css.css}\n${pos}</style><div id="root"></div><script>${bundle.outputFiles[0].text}</script></html>`))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve))})
  const browser=await chromium.launch({headless:true,executablePath:process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH})
  t.after(()=>browser.close())
  const page=await browser.newPage();const origin=`http://127.0.0.1:${server.address().port}`
  await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort())
  await page.goto(origin)
  const dialog=page.getByRole('dialog',{name:'Alternatives for Sample lager'})
  await dialog.waitFor()
  if(process.env.BAR_GUIDE_CAPTURE_DIR)await dialog.screenshot({path:`${process.env.BAR_GUIDE_CAPTURE_DIR}/sales-alternatives.png`})
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  assert.equal(await page.locator('output').textContent(),'None')
  await page.getByRole('button',{name:'Find alternatives'}).click()
  await dialog.getByRole('button',{name:'Add Sample light lager · BWP 18.00'}).click()
  assert.equal(await page.locator('output').textContent(),'Sample light lager')
})
