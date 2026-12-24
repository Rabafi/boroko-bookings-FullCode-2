import { readFileSync, readdirSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
const dir = '.tmp/practice-controls-capture'
mkdirSync(dir) // exclusive new output
const cssDir = 'out/hospitality-pos/renderer/assets'
const css = readdirSync(cssDir).find(n => n.startsWith('index-') && n.endsWith('.css'))
if (!css) throw Error('Build hospitality-pos first')
const bundle = await esbuild.build({ stdin: { resolveDir: process.cwd(), loader:'jsx', contents:`
import React from 'react'; import {createRoot} from 'react-dom/client';
import {TrainingSetup} from './src/renderer/src/components/hospitality-pos/BarTraining.jsx';
window.api={barLocal:{trainingBegin:async()=>{},trainingReset:async()=>{}}};
createRoot(document.getElementById('root')).render(<TrainingSetup/>);` }, bundle:true, write:false,
  format:'iife', platform:'browser', jsx:'automatic', define:{'process.env.NODE_ENV':'"production"'} })
const server = createServer((req,res) => {
  if(req.url === '/app.js') {res.writeHead(200,{'content-type':'text/javascript'}); return res.end(bundle.outputFiles[0].text)}
  if(req.url === '/app.css') {res.writeHead(200,{'content-type':'text/css'}); return res.end(readFileSync(`${cssDir}/${css}`))}
  res.writeHead(200,{'content-type':'text/html'}); res.end('<!doctype html><html data-product="hospitality-pos"><body><div id="root"></div><script src="/app.js"></script></body></html>')
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
let browser
try {
  browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1})
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort())
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.addStyleTag({url:`http://127.0.0.1:${server.address().port}/app.css`})
  await page.getByRole('button',{name:'Reset practice'}).waitFor()
  await page.getByRole('heading',{name:'Set up your practice Bar'}).waitFor()
  await page.screenshot({path:`${dir}/59-practice-controls.png`})
  await page.evaluate(()=>{
    for(const [selector,n] of [['[aria-label="Practice controls"]','1'],['input[autocomplete="new-password"]','2']]) {
      const rect=document.querySelector(selector).getBoundingClientRect(), marker=document.createElement('span')
      marker.textContent=n; Object.assign(marker.style,{position:'fixed',left:`${rect.left+8}px`,top:`${rect.top+4}px`,zIndex:2147483647,
        background:'#075e52',color:'white',border:'2px solid white',borderRadius:'50%',width:'26px',height:'26px',textAlign:'center',font:'bold 16px/22px sans-serif'})
      document.body.append(marker)
    }
  })
  await page.screenshot({path:`${dir}/59-practice-controls-annotated.png`})
} finally { await browser?.close(); server.closeAllConnections(); await new Promise(r=>server.close(r)) }
