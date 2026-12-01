import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import esbuild from 'esbuild'
const entry = `
import React from 'react'; import {createRoot} from 'react-dom/client'
import Page from './src/renderer/src/components/restaurant/RestaurantStaffPerformance.jsx'
import {SettingsContext,AuthContext} from './src/renderer/src/app-context.jsx'
window.calls=[];window.fail=false
window.api={barLocal:{query:async(name,filters)=>{window.calls.push(name);if(window.fail)throw new Error('Local report is unavailable');return {complete:true,snapshot_watermark:1,scope:{business_id:'business',outlet_id:'outlet',actor_staff_id:'manager',device_id:'device'},pagination:{has_more:false,next_cursor:null},data:[{staff_id:'cashier',display_name:'Cashier A',net_processed:'7.50',order_count:1,void_count:0,discount_count:0,shift_count:1,closed_seconds:'3600',open_count:0}]}}},pos:new Proxy({}, {get(){throw new Error('Hosted call forbidden')}})}
createRoot(document.getElementById('root')).render(<SettingsContext.Provider value={{settings:{authority_mode:'bar_local',lodge_id:'business',outlet_id:'outlet',currency:'BWP'}}}><AuthContext.Provider value={{user:{id:'manager'}}}><Page/></AuthContext.Provider></SettingsContext.Provider>)
`
test('original Staff Performance renders local scoped results and withholds stale figures on failure', { timeout: 90000 }, async (t) => {
  const bundle=await esbuild.build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',loader:{'.css':'empty','.png':'dataurl','.svg':'dataurl'},define:{'process.env.NODE_ENV':'"development"',__TSA_BONNO_PRODUCT__:'"hospitality-pos"'}})
  const server=createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<div id="root"></div><script>'+bundle.outputFiles[0].text+'</script>'))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve))})
  const browser=await chromium.launch({headless:true,executablePath:process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH});t.after(()=>browser.close())
  const page=await browser.newPage();await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('heading',{name:'Staff Performance'}).waitFor()
  await page.getByText('BWP 7.50',{exact:true}).first().waitFor()
  await page.getByText('Closed hours',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.calls),['workforce.performance'])
  await page.evaluate(()=>{window.fail=true});await page.getByRole('button',{name:'Load'}).click()
  await page.getByText('Local report is unavailable',{exact:true}).waitFor()
  assert.equal(await page.getByText('BWP 7.50',{exact:true}).count(),0)
  assert.deepEqual(await page.evaluate(()=>window.calls),['workforce.performance','workforce.performance'])
})
