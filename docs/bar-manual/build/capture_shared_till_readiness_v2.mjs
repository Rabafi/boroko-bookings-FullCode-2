import { readFileSync, existsSync, writeFileSync, mkdirSync, lstatSync } from 'node:fs'
import { dirname, join, resolve, basename } from 'node:path'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright'
import { build } from 'esbuild'

// Run from the repository root. Only a new, named child of .tmp is writable.
const scratch = resolve('.tmp')
const dir = resolve(process.argv[2] || '.tmp/bar-shared-till-readiness-capture-v2')
if (!existsSync(scratch) || lstatSync(scratch).isSymbolicLink() || dirname(dir) !== scratch
  || !/^bar-shared-till-readiness-capture(?:-[a-z0-9-]+)?$/.test(basename(dir)) || existsSync(dir)) {
  throw Error('Supply a new .tmp/bar-shared-till-readiness-capture[-suffix] directory.')
}
mkdirSync(dir)
mkdirSync(join(dir, 'raw'))
mkdirSync(join(dir, 'annotated'))
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const entry = `
  import React, {useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import {MemoryRouter} from 'react-router'
  import Dialog from './src/renderer/src/components/hospitality-pos/HposTillOperatorDialog.jsx'
  import Readiness from './src/renderer/src/components/hospitality-pos/HposSetupReadiness.jsx'
  const business='fiction-business', outlet='fiction-outlet'
  window.api={barLocal:{
    refreshReadiness:async()=>{
      if(window.fixtureMode==='unknown') throw Error('Synthetic service unavailable')
      return {ready:false,blockers:['empty_catalogue'],authority_epoch:2,authority_id:'fiction-authority',
        business_id:business,outlet_id:outlet,schema_version:'0294',commit_sequence:12,cloud_export:'integration_disabled'}
    },
    query:async()=>{throw Error('Synthetic stage evidence unavailable')},
    adminCloudRecoveryStatus:async()=>({ok:true,recovery_auth:{configured:false}}),
    getStatus:async()=>({})
  }}
  function Till(){
    const [staffId,onStaff]=useState('a'), [pin,onPin]=useState('')
    return <div className="hpos-app-shell" data-bar-only="true"><Dialog
      staff={[{id:'a',name:'Alex Morgan',has_pin:true},{id:'b',name:'Blair Taylor',has_pin:true}]}
      activeStaffIds={['a','b']} staffId={staffId} pin={pin} busy={false} onStaff={onStaff}
      onPin={onPin} onConfirm={()=>{}} onClose={()=>{}} isOnline={false}/></div>
  }
  createRoot(document.getElementById('root')).render(window.fixtureMode==='till' ? <Till/> :
    <MemoryRouter><Readiness/></MemoryRouter>)
`
const virtualContext = `
  export const useSettings=()=>({settings:{authority_mode:'bar_local',property_type:'bar',
    business_id:'fiction-business',outlet_id:'fiction-outlet',device_id:'fiction-device',name:'Example Bar'}})
  export const useAuth=()=>({user:{id:'fiction-owner',role:'owner',localAuthority:true}})
  export const useAccess=()=>({capabilities:{'pos.manage':true}})
`
const bundle = await build({ stdin:{contents:entry,resolveDir:process.cwd(),loader:'jsx'},
  bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',logLevel:'silent',
  define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'isolated-context',setup(plugin){
    plugin.onResolve({filter:/app-context$/},()=>({path:'context',namespace:'fixture'}))
    plugin.onResolve({filter:/BarCloudSyncSetupTask\.jsx$/},()=>({path:'cloud-task',namespace:'fixture'}))
    plugin.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='context'
      ? virtualContext : 'export default function CloudTask(){return null}'}))
  }}]})
const appCss=readFileSync('src/renderer/src/styles/hospitality-pos.css','utf8')
const frameCss=`
  *{box-sizing:border-box}body{margin:0;background:#f1f3ee;color:#302a2f;font:14px 'Segoe UI',Arial,sans-serif}
  #frame{position:relative;display:flex;align-items:flex-start;padding:24px 24px 24px 48px;width:792px;background:#f1f3ee}
  #subject{width:720px;flex:none} #subject.ready{padding:20px;background:#fffaf7;border:1px solid #ddcfd0;border-radius:18px}
  #subject.ready .hpos-setup-readiness-page > :not(section[aria-label="Ready to trade"]){display:none}
  #subject .hpos-app-shell{min-height:0!important;height:auto!important;background:transparent!important;overflow:visible!important}
  #subject .hpos-modal-backdrop{position:relative!important;inset:auto!important;display:block!important;background:transparent!important;padding:0!important;min-height:0!important;height:auto!important}
  #subject .hpos-till-unlock{position:relative!important;margin:0!important;width:100%!important;max-width:none!important}
  #subject.ready .hpos-setup-stage-list{margin-top:12px}
  .marker{display:none;position:absolute;left:12px;width:24px;height:24px;border-radius:50%;background:#125d48;color:white;font-weight:700;text-align:center;line-height:24px}
  .marker:after{content:'';position:absolute;left:24px;top:11px;width:13px;height:2px;background:#125d48}
  body.annotated .marker{display:block}
`
const cases = [
  {mode:'till',name:'53-shared-till-keyboard-v2',subject:'.hpos-till-unlock',
    notes:['Select a clocked-in staff member.','Use Tab and Shift+Tab to move within the dialog. Type the private PIN or use the keypad.','Unlock Till confirms the selected staff member.'],
    targets:['.hpos-till-staff-grid','.hpos-till-pin','.hpos-till-unlock-confirm']},
  {mode:'unknown',name:'54-ready-to-trade-unknown-v2',subject:'section[aria-label="Ready to trade"]',
    notes:['Unknown means the local service has not confirmed the gate.','Review service health, then refresh the readiness page.'],
    targets:['article:first-of-type .hpos-status-badge','article:nth-child(2) button']},
  {mode:'blocked',name:'55-ready-to-trade-blocked-v2',subject:'section[aria-label="Ready to trade"]',
    notes:['A confirmed blocker keeps trading gated.','Add your first product, then refresh readiness.'],
    targets:['article:last-child .hpos-status-badge','article:last-child button']}
]
const browser=await chromium.launch({headless:true,executablePath:[
  process.env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH,chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find(p=>p&&existsSync(p)),args:['--disable-background-networking']})
const results=[]
try{
  for(const c of cases){
    const context=await browser.newContext({viewport:{width:1150,height:1200},deviceScaleFactor:1,offline:true,serviceWorkers:'block'})
    try{
      await context.route('**/*',route=>route.abort())
      const page=await context.newPage()
      const errors=[];page.on('pageerror',e=>errors.push(e.message))
      await page.setContent('<!doctype html><html><body><main id="frame"><div id="subject" class="'+
        (c.mode==='till'?'till':'ready')+'"><div id="root"></div></div>'+
        c.notes.map((_,i)=>'<i class="marker" id="m'+i+'">'+(i+1)+'</i>').join('')+'</main></body></html>')
      await page.addStyleTag({content:appCss})
      await page.addStyleTag({content:frameCss})
      await page.evaluate(mode=>{window.fixtureMode=mode},c.mode)
      await page.addScriptTag({content:bundle.outputFiles[0].text})
      await page.locator(c.subject).waitFor()
      if(c.mode==='till'){
        await page.keyboard.press('1');await page.keyboard.press('2');await page.keyboard.press('Tab')
        if(!await page.getByRole('status').getByText(/2 digits entered/).count()) throw Error('PIN input not verified')
      }else{
        await page.getByText(c.mode==='unknown'?'Local readiness could not be verified.':
          'Add at least one active product to the local catalogue.',{exact:false}).last().waitFor()
      }
      await page.evaluate(()=>document.fonts.ready)
      const raw=join(dir,'raw',c.name+'.png'), annotated=join(dir,'annotated',c.name+'-annotated.png')
      await page.locator(c.subject).screenshot({path:raw})
      await page.evaluate(({notes,targets})=>{
        document.body.classList.add('annotated')
        const frame=document.querySelector('#frame').getBoundingClientRect()
        notes.forEach((text,i)=>{
          const target=document.querySelector('#subject '+targets[i])
          if(!target) throw Error('Missing annotation target '+targets[i])
          const rect=target.getBoundingClientRect()
          const stagger=targets[0].includes('last-child') ? (i===0?-15:15) : 0
          document.querySelector('#m'+i).style.top=(rect.top-frame.top+Math.max(0,(rect.height-24)/2)+stagger)+'px'
        })
      },c)
      await page.locator('#frame').screenshot({path:annotated})
      if(errors.length) throw Error(errors.join('; '))
      results.push({name:c.name,raw:'raw/'+c.name+'.png',raw_sha256:sha(raw),
        annotated:'annotated/'+c.name+'-annotated.png',annotated_sha256:sha(annotated),
        raw_bounds:await page.locator(c.subject).boundingBox(),frame_bounds:await page.locator('#frame').boundingBox(),notes:c.notes})
    }finally{await context.close()}
  }
}finally{await browser.close()}
writeFileSync(join(dir,'capture.json'),JSON.stringify({scope:'Fictional isolated component captures; no live services or approvals.',
  source_sha256_lf:Object.fromEntries(['src/renderer/src/components/hospitality-pos/HposTillOperatorDialog.jsx',
    'src/renderer/src/components/hospitality-pos/useBarDialogKeyboard.js',
    'src/renderer/src/components/hospitality-pos/HposSetupReadiness.jsx',
    'src/renderer/src/components/hospitality-pos/bar-local/hposSetupReadiness.js',
    'src/renderer/src/styles/hospitality-pos.css'].map(f=>[f,createHash('sha256')
      .update(readFileSync(f,'utf8').replaceAll('\r\n','\n')).digest('hex')])),results,
  limits:'Component fixtures only. Guide approval, installed verification and physical accessibility testing remain open.'},null,2)+'\n')
console.log(JSON.stringify(results,null,2))
