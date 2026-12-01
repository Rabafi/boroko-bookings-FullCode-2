/** Read-only Day Use audit: actual React component, synthetic IPC data, no Supabase. */
import { createRequire } from 'node:module'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { build } = require('esbuild')
const { chromium } = require('@playwright/test')
const evidence = join(root, 'docs/engineering/day-use/luna-followup-evidence-2026-11-12/browser')
await mkdir(evidence, { recursive: true })
const assets = join(root, 'out/lodge-camp/renderer/assets')
const cssName = (await readdir(assets)).find(name => /^index-.*\.css$/.test(name))
if (!cssName) throw new Error('Run npm run build first to provide production CSS')
const css = await readFile(join(assets, cssName))

const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import DayUse from './src/renderer/src/components/DayUse.jsx';
const date = new Intl.DateTimeFormat('en-CA', {timeZone:'Africa/Gaborone',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const config = { templates: [
 {key:'kayaking',name:'Kayaking',pricing_mode:'per_person',fee_per_adult:150,fee_per_child:75,capacity_per_slot:12,min_participants:4,min_age:8,operating_days:[0,1,2,3,4,5,6],usual_start_times:['09:00','11:00','14:00'],default_duration_hours:2,resource_needs:[{resource_key:'equipment',resource_name:'Equipment set',quantity:1}]},
 {key:'workshop',name:'Workshop',pricing_mode:'flat',flat_fee:500,capacity_per_slot:20,usual_start_times:['10:00','14:00'],operating_days:[0,1,2,3,4,5,6]},
 {key:'pool',name:'Pool Access',pricing_mode:'per_person',fee_per_adult:50,fee_per_child:25,operating_days:[0,1,2,3,4,5,6]}
], resources:[{key:'equipment',name:'Equipment set',type:'general'},{key:'room',name:'Meeting room',type:'general'}]};
const base = {date,phone:'71234567',fee_per_adult:150,fee_per_child:75,pricing_mode:'per_person',extras:[],activity_type:'facility',payment_method:'Cash',status:'checked_in',duration_hours:2,deposit_amount:0,balance_due:300};
let rows = [
 {...base,id:'entry-a',guest_name:'Kagiso M.',template_key:'kayaking',template_name:'Kayaking',adults:2,children:1,total:375,balance_due:375,start_time:'09:00',notes:'Group: Family visit\\nPlease arrange accessible seating'},
 {...base,id:'entry-b',guest_name:'Workshop group',template_key:'workshop',template_name:'Workshop',adults:10,children:0,total:500,balance_due:0,deposit_amount:500,start_time:'10:00'},
 {...base,id:'entry-c',guest_name:'Cancelled visitor',template_key:'kayaking',template_name:'Kayaking',adults:6,children:0,total:900,balance_due:0,start_time:'09:00',status:'cancelled'},
 {...base,id:'entry-d',guest_name:'Pool visitor',template_key:'pool',template_name:'Pool Access',adults:2,children:2,total:150,balance_due:0,deposit_amount:150,start_time:''}
];
const scenario = new URLSearchParams(location.search).get('scenario') || 'normal';
if(scenario==='empty') rows=[];
if(scenario==='posted') rows=[{...base,id:'posted-entry',guest_name:'Booking charged guest',template_key:'kayaking',template_name:'Kayaking',adults:2,children:0,total:300,balance_due:300,payment_method:'Charge to booking',_booking_charge_state:'posted',_booking_charge_booking_id:'booking-a',_booking_charge_total:300}];
let pending = ['pending','queued'].includes(scenario) ? [{...base,id:'pending-123',guest_name:'Uncertain charge',template_name:'Kayaking',adults:2,children:0,total:300,payment_method:'Charge to booking (pending)',_booking_charge_state:scenario==='queued'?'queued':'failed',_booking_charge_booking_id:'booking-a',_booking_charge_booking_number:'BK-1001',_booking_charge_total:300}] : [];
window.auditCalls=[];
window.api={
 dayuse:{getConfig:async()=>structuredClone(config),getAll:async()=>{if(scenario==='read-error')throw new Error('Read failed');return structuredClone(rows)},getInventoryItems:async()=>[],getPendingCharges:async()=>structuredClone(pending),
 saveConfig:async(data)=>{window.auditCalls.push(['saveConfig',data]);return {data,meta:{persistence:'remote',online:true,pending:false}}},
 add:async(data)=>{window.auditCalls.push(['add',data]);return {id:'new-entry',total:300,balance_due:300}},
 updateStatus:async()=>({success:true}),delete:async()=>({success:true}),settleBalance:async()=>({success:true}),updatePaymentMethod:async(id,method)=>{window.auditCalls.push(['updatePaymentMethod',id,method]);return {success:true}},markChargeOutcome:async()=>({success:true})},
 bookings:{getAll:async()=>[{id:'booking-a',booking_number:'BK-1001',customer_name:'Kagiso M.',status:'checked_in',room_number:'1',check_in:date,check_out:date,balance_due:0}]},
 charges:{add:async()=>({success:true,offline:true,queued:true})},
 sync:{onStatusChanged:()=>()=>{}},receipts:{printCurrent:async()=>({success:true}),savePDF:async()=>({success:true})},shell:{openExternal:async()=>{}}
};
createRoot(document.getElementById('root')).render(<DayUse/>);
`
const bundle = await build({
  stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true,
  platform: 'browser', format: 'iife', write: false, jsx: 'automatic', logLevel: 'error',
  plugins: [{ name: 'audit-settings-only', setup(builder) {
    builder.onResolve({filter:/^\.\.\/app-context$/}, () => ({path:'settings',namespace:'audit'}))
    builder.onLoad({filter:/.*/,namespace:'audit'}, () => ({contents:"export const useSettings=()=>({settings:{currency:'P',lodge_name:'Audit Test Lodge'}})",loader:'js'}))
  }}]
})
const html = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Day Use audit fixture</title><link rel="stylesheet" href="/style.css"><body style="background:#f8fafc"><div id="root"></div><script src="/app.js"></script></body></html>'
const server = createServer((req,res)=>{
  if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle.outputFiles[0].contents)}
  else if(req.url==='/style.css'){res.setHeader('Content-Type','text/css');res.end(css)}
  else {res.setHeader('Content-Type','text/html');res.end(html)}
})
await new Promise(done=>server.listen(0,'127.0.0.1',done))
const origin = `http://127.0.0.1:${server.address().port}`
const identity = { origin, fixture: 'Actual DayUse.jsx bundle with production CSS and synthetic IPC only; no installed shell or backend.', componentSha256: createHash('sha256').update(await readFile(join(root,'src/renderer/src/components/DayUse.jsx'))).digest('hex'), capturedAt: new Date().toISOString() }
await writeFile(join(evidence,'browser-fixture.json'), JSON.stringify(identity,null,2)+'\n')
console.log(JSON.stringify(identity,null,2))
await new Promise(() => {})
