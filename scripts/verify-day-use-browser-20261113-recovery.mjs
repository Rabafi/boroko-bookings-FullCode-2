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
const evidence = join(root, 'docs/engineering/day-use/reporting-evidence-2026-11-13/browser')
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
let pending = ['pending','queued','unknown'].includes(scenario) ? [{...base,id:'pending-123',guest_name:'Uncertain charge',template_name:'Kayaking',adults:2,children:0,total:300,payment_method:'Charge to booking (pending)',_booking_charge_state:scenario==='queued'?'queued':scenario==='unknown'?'unknown':'failed',_booking_charge_booking_id:'booking-a',_booking_charge_booking_number:'BK-1001',_booking_charge_total:300}] : [];
window.auditCalls=[];
window.api={
 dayuse:{getConfig:async()=>structuredClone(config),getAll:async()=>{if(scenario==='read-error')throw new Error('Read failed');return structuredClone(rows)},getInventoryItems:async()=>[],getPendingCharges:async()=>structuredClone(pending),
 saveConfig:async(data)=>{window.auditCalls.push(['saveConfig',data]);return {data,meta:{persistence:'remote',online:true,pending:false}}},
 add:async(data)=>{window.auditCalls.push(['add',data]);return {id:'new-entry',total:300,balance_due:300}},
 getBillingStatus:async(id)=>{window.auditCalls.push(['getBillingStatus',id]);return {success:true,state:'unknown'}},resolveBookingCharge:async(id,method)=>{window.auditCalls.push(['resolveBookingCharge',id,method]);return {success:true}},updateStatus:async()=>({success:true}),delete:async()=>({success:true}),settleBalance:async()=>({success:true}),updatePaymentMethod:async(id,method)=>{window.auditCalls.push(['updatePaymentMethod',id,method]);return {success:true}},markChargeOutcome:async()=>({success:true})},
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
const browser = await chromium.launch({headless:true,channel:'msedge'})
const context = await browser.newContext({viewport:{width:1280,height:800},timezoneId:'Africa/Gaborone'})
const page = await context.newPage()
const observations = {date:'2026-11-13',capturedAt:new Date().toISOString(),componentSha256:createHash('sha256').update(await readFile(join(root,'src/renderer/src/components/DayUse.jsx'))).digest('hex'),boundary:'Actual DayUse.jsx and production CSS; synthetic IPC; isolated page, no installed shell or backend.',checks:{},browserErrors:[]}
page.on('pageerror',e=>observations.browserErrors.push(e.message))
const open = async scenario => {await page.goto(`${origin}/?scenario=${scenario||'normal'}`);await page.getByRole('heading',{name:'Day Use',exact:true}).waitFor();await page.waitForTimeout(150)}
const shot = name => page.screenshot({path:join(evidence,name+'.png'),fullPage:true})
try {
  await open()
  await shot('01-desk')
  await page.getByRole('combobox').filter({has:page.locator('option[value="all"]')}).nth(1).selectOption({label:'Kayaking'})
  observations.checks.activityFilterShowsMatchingGuest = await page.getByText('Kagiso M.',{exact:true}).count()>0
  await shot('02-filter')
  await open()
  await page.getByRole('button',{name:'Daily Schedule',exact:true}).click()
  observations.checks.scheduleShowsUnusedConfiguredSlot = await page.getByText('14:00',{exact:true}).count()>0
  await shot('03-schedule')
  await page.getByRole('button',{name:'Guest List',exact:true}).click()
  observations.checks.guestListIncludesCancelledParty = await page.locator('#printable-report').getByText('Cancelled visitor',{exact:true}).count()>0
  observations.checks.guestListPreservesGroupOperationalNote = (await page.locator('#printable-report').innerText()).includes('accessible seating')
  await shot('04-guest-list')
  await page.pdf({path:join(evidence,'guest-list-browser-fixture.pdf'),format:'A4',printBackground:true})
  await page.emulateMedia({media:'print'})
  await shot('12-guest-list-print')
  await page.emulateMedia({media:'screen'})
  await open()
  await page.getByRole('button',{name:'Add Entry',exact:true}).click()
  await shot('05-add-entry')
  observations.checks.formControls = await page.locator('form input, form select, form textarea').count()
  observations.checks.resourceProvisionalCopyPresent = await page.getByText(/This request is provisional/).count()>0
  observations.checks.visibleFormControls = await page.locator('form input:visible, form select:visible, form textarea:visible').count()
  observations.checks.optionalSections = await page.locator('form details summary').allTextContents()
  observations.checks.modalHasDialogRole = await page.getByRole('dialog').count()>0
  observations.checks.initialFocusInsideForm = await page.locator('form').evaluate(el=>el.contains(document.activeElement))
  observations.checks.formControlsWithoutAssociatedLabel = await page.locator('form input, form select, form textarea').evaluateAll(els=>els.filter(el=>!el.labels?.length&&!el.getAttribute('aria-label')&&!el.getAttribute('aria-labelledby')).length)
  const activityInput = page.locator('input[list="dayuse-activity-suggestions"]')
  await activityInput.fill('New activity')
  observations.checks.customActivityValue = await activityInput.inputValue()
  await page.locator('form').getByRole('button',{name:'Add Entry',exact:true}).focus()
  await page.keyboard.press('Tab')
  observations.checks.tabAfterLastControlStaysInDialog = await page.getByRole('dialog').evaluate(el=>el.contains(document.activeElement))
  await activityInput.focus()
  await page.keyboard.press('Escape')
  observations.checks.escapeClosesEntryForm = await page.locator('form').count()===0
  await open()
  await page.getByRole('button',{name:'Add Entry',exact:true}).click()
  await page.getByPlaceholder('e.g. John Doe').fill('Below minimum guest')
  await page.locator('form').getByRole('button',{name:'Add Entry',exact:true}).click()
  await page.waitForTimeout(150)
  observations.checks.entrySaveDispatched = await page.evaluate(()=>window.auditCalls.some(c=>c[0]==='add'))
  observations.checks.entrySaveAlerts = await page.getByRole('alert').allTextContents()
  observations.checks.entrySaveInvalidControls = await page.locator('form input:invalid').evaluateAll(els=>els.map(el=>({type:el.type,value:el.value,message:el.validationMessage})))
  await shot('14-save-failure')
  await page.getByRole('checkbox',{name:'Accept the activity rule exception and save it as a private booking'}).check()
  await page.locator('form').getByRole('button',{name:'Add Entry',exact:true}).click()
  await page.waitForTimeout(150)
  observations.checks.acknowledgedEntrySaveDispatched = await page.evaluate(()=>window.auditCalls.some(c=>c[0]==='add'))
  observations.checks.successfulSaveClosesDialog = await page.getByRole('dialog').count()===0
  await open()
  await page.getByRole('button',{name:'Activity Setup',exact:true}).click()
  observations.checks.setupHasEditControl = await page.getByRole('button',{name:/^Edit/}).count()>0
  observations.checks.setupHasArchiveControl = await page.getByRole('button',{name:/Archive|Restore/}).count()>0
  observations.checks.setupHasOperatingDayEditor = await page.getByText(/Open on|Operating days|Season start|Usual start/).count()>0
  await shot('06-setup')
  observations.checks.singleMaximumPeopleControl = await page.getByRole('spinbutton',{name:/^Maximum people per session/}).count()===1
  observations.checks.aggregateSessionLimitHelp = /Total adults and children across all bookings/.test(await page.locator('body').innerText())
  observations.checks.setupPricingLabels = {}
  const setupPriceMode = page.locator('select').filter({has:page.locator('option[value="per_person"]')}).first()
  for(const mode of ['per_person','flat','hourly','package']){
    await setupPriceMode.selectOption(mode)
    observations.checks.setupPricingLabels[mode] = await page.locator('input[id^="dayuse-setup-"]').evaluateAll(els=>els.map(el=>({id:el.id,value:el.value,label:Array.from(el.labels||[]).map(l=>l.textContent.trim()).join(' '),visible:!!el.getClientRects().length})))
  }
  await setupPriceMode.selectOption('per_person')
  await shot('17-setup-visible-pricing-labels')
  await page.setViewportSize({width:390,height:844})
  await shot('18-setup-mobile-pricing-labels')
  await page.setViewportSize({width:1280,height:800})
  await page.getByRole('textbox',{name:'Activity name',exact:true}).fill('New Workshop')
  await page.getByRole('button',{name:'Add template',exact:true}).click()
  await page.waitForTimeout(100)
  observations.checks.activitySaveDispatched = await page.evaluate(()=>window.auditCalls.some(c=>c[0]==='saveConfig'))
  observations.checks.activitySaveBlockedByMissingOpenDays = await page.getByText('Choose at least one day the activity is open.',{exact:true}).count()>0
  observations.checks.newActivityVisibleAfterSave = await page.getByText('New Workshop',{exact:true}).count()>0
  observations.checks.setupSuccessMessageVisible = await page.getByText('Day Use setup saved.',{exact:true}).count()>0
  await shot('07-setup-after-save')
  await page.getByRole('textbox',{name:'Resource name',exact:true}).fill('Bench')
  await page.getByRole('button',{name:'Add resource',exact:true}).click()
  await page.waitForTimeout(100)
  observations.checks.resourceSaveDispatched = await page.evaluate(()=>window.auditCalls.some(c=>c[0]==='saveConfig'))
  observations.checks.savedResourceVisible = await page.getByText('Bench',{exact:true}).count()>0
  observations.checks.resourceSaveShowsSuccess = await page.getByText('Day Use setup saved.',{exact:true}).count()>0
  await shot('11-resource-after-save')
  await open('pending')
  await shot('08-charge-recovery')
  await open('unknown')
  await page.getByRole('button',{name:'Check charge',exact:true}).first().click()
  observations.checks.unknownChargeCheckOpenedRecovery = await page.getByRole('dialog').count()===1
  observations.checks.unknownChargeReadServerStatus = await page.evaluate(()=>window.auditCalls.some(c=>c[0]==='getBillingStatus'))
  await shot('19-unknown-recovery')
  await page.getByRole('checkbox').check()
  await page.getByRole('button',{name:'Clear Pending',exact:true}).click()
  await page.waitForTimeout(100)
  observations.checks.unknownChargeResolvedThroughAuthority = await page.evaluate(()=>window.auditCalls.some(c=>c[0]==='resolveBookingCharge'))
  await open('empty')
  await shot('09-empty')
  await open('read-error')
  await shot('10-read-error')
  observations.checks.readErrorShowsFailure = /Read failed|could not|unable|retry/i.test(await page.locator('body').innerText())
  await open('posted')
  observations.checks.postedChargeSettlementVisible = await page.getByRole('button',{name:'Settle balance',exact:true}).count()>0
  observations.checks.postedChargeSettlementDisabled = await page.getByRole('button',{name:'Settle balance',exact:true}).isDisabled()
  await shot('13-posted-balance')
  await open('queued')
  observations.checks.queuedBannerOffersClearPending = await page.getByRole('button',{name:'Clear pending',exact:true}).count()>0
  await shot('15-queued-banner')
  if(observations.checks.queuedBannerOffersClearPending){
    await page.getByRole('button',{name:'Clear pending',exact:true}).first().click()
    observations.checks.chargeDialogUnlabelledSelects = await page.getByRole('dialog').locator('select').evaluateAll(els=>els.filter(el=>!el.labels?.length&&!el.getAttribute('aria-label')&&!el.getAttribute('aria-labelledby')).length)
    await page.getByRole('checkbox').check()
    await page.getByRole('button',{name:'Clear Pending',exact:true}).click()
    await page.waitForTimeout(100)
  }
  observations.checks.queuedClearChangesTender = await page.evaluate(()=>window.auditCalls.some(c=>c[0]==='updatePaymentMethod'&&c[2]==='Cash'))
  await open()
  await page.setViewportSize({width:390,height:844})
  await page.getByRole('button',{name:'Add Entry',exact:true}).click()
  observations.checks.mobileFormScrollHeight = await page.getByRole('dialog').evaluate(el=>({height:el.clientHeight,content:el.scrollHeight}))
  await shot('16-mobile-entry')
  await context.close()

  const chargeModule=await import(pathToFileURL(join(root,'src/shared/dayUseCharge.js')).href)
  const markerCalls=[]
  observations.checks.offlineChargeOutcome=await chargeModule.postDayUseCharge({entryId:'audit-entry',bookingId:'audit-booking',total:300,date:'2026-11-12',activityName:'Workshop'}, {
    addCharge:async()=>({success:true,offline:true,queued:true}),
    updatePaymentMethod:async()=>({success:true,offline:true}),
    markOutcome:async(id,opts)=>markerCalls.push(opts)
  })
  observations.checks.offlineChargeFinalMarker=markerCalls.at(-1)
  const markerFailureCalls=[]
  observations.checks.markerFailureOutcome=await chargeModule.postDayUseCharge({entryId:'audit-entry',bookingId:'audit-booking',total:300}, {
    addCharge:async()=>{markerFailureCalls.push('charge-dispatched');return {success:true}},
    updatePaymentMethod:async()=>({success:true}),markOutcome:async()=>{throw new Error('disk write failed')}
  })
  observations.checks.chargeDispatchedAfterMarkerFailure=markerFailureCalls.length>0
} finally {
  await browser.close()
  await new Promise(done=>server.close(done))
}
await writeFile(join(evidence,'observations.json'),JSON.stringify(observations,null,2)+'\n')
console.log(JSON.stringify(observations,null,2))


