// Reuse an installed browser; this runner never downloads browser binaries.
import {existsSync,readdirSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawn} from 'node:child_process'
import {chromium} from 'playwright'

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const env={...process.env}
let executable=env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH??env.LUNA_CHROMIUM_EXECUTABLE_PATH??chromium.executablePath()
if(!existsSync(executable)&&process.platform==='win32'&&env.LOCALAPPDATA){
 const cache=path.join(env.LOCALAPPDATA,'ms-playwright')
 if(existsSync(cache)){
  const installed=readdirSync(cache).filter(name=>/^chromium_headless_shell-\d+$/.test(name)).sort((a,b)=>Number(b.split('-').at(-1))-Number(a.split('-').at(-1)))
  for(const name of installed){
   const candidate=path.join(cache,name,'chrome-headless-shell-win64','chrome-headless-shell.exe')
   if(existsSync(candidate)){executable=candidate;break}
  }
 }
}
if(!existsSync(executable))throw Error('No installed Chromium was found. Set BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH to an installed compatible browser. No tests were skipped or browser downloaded.')
env.BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH=executable
async function run(command,args){
 const child=spawn(command,args,{cwd:root,env,stdio:'inherit',windowsHide:true})
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code??1))})
 if(code!==0)process.exit(Number(code))
}
if(process.platform==='win32')await run(process.env.ComSpec??'cmd.exe',['/d','/s','/c','npm --prefix packages/bar-contracts run build'])
else await run('npm',['--prefix','packages/bar-contracts','run','build'])
await run(process.execPath,['--test','--test-concurrency=1',
 'tests/bar-local/invoice-math.test.mjs',
 'tests/bar-local/training-controls-rendered.test.mjs',
 'tests/bar-local/manage-pin-rendered.test.mjs',
 'tests/bar-local/sell-compact-controls-rendered.test.mjs',
 'tests/bar-local/catalogue-price-tools-rendered.test.mjs',
 'tests/bar-local/today-overview-rendered.test.mjs',
 'tests/bar-local/device-settings-rendered.test.mjs',
 'tests/bar-local/shared-till-lock-rendered.test.mjs',
 'tests/bar-local/slow-mover-rendered.test.mjs',
 'tests/bar-local/daily-count-remount-rendered.test.mjs',
 'tests/bar-local/daily-count-rendered.test.mjs',
 'tests/bar-local/paid-basic-shift-readback-rendered.test.mjs',
 'tests/bar-local/trading-calendar-rendered.test.mjs',
 'tests/bar-cloud-licence-status-rendered.test.mjs',
 'tests/bar-dialog-composition-keyboard.test.mjs',
 'tests/bar-terminal-payment-dismiss-rendered.test.mjs',
 'tests/bar-command-central-support-rendered.test.mjs',
 'tests/bar-local/startup-browser.test.mjs',
 'services/bar-local/tests/native-hpos-menu-rendered-smoke.test.mjs',
 'services/bar-local/tests/paid-basic-shift-rendered.test.mjs',
 'tests/bar-local/paid-basic-shift-rendered.test.mjs',
 'services/bar-local/tests/mixed-profile-login-rendered.test.mjs',
 'services/bar-local/tests/price-check-rendered.test.mjs',
 'services/bar-local/tests/tab-add-recovery-rendered.test.mjs',
 'services/bar-local/tests/daily-briefing-rendered.test.mjs',
 'services/bar-local/tests/till-basket-history-rendered.test.mjs',
 'services/bar-local/tests/preferred-supplier-rendered.test.mjs',
 'services/bar-local/tests/sales-alternatives-rendered.test.mjs',
 'services/bar-local/tests/catalogue-price-batch-rendered.test.mjs',
 'services/bar-local/tests/stock-movement-review-rendered.test.mjs',
 'services/bar-local/tests/stock-planning-demand-rendered.test.mjs',
 'services/bar-local/tests/licence-enrollment-rendered.test.mjs',
 'tests/bar-catalogue-price-reversal.test.mjs',
 'tests/bar-briefing-expense-rendered.test.mjs',
 'tests/bar-command-central-renewal-rendered.test.mjs',
 'services/bar-local/tests/owner-recovery-accessibility.test.mjs',
 'services/bar-local/tests/command-central-work-pagination-rendered.test.mjs',
 'tests/manager-pwa-owner-offline-browser.test.mjs',
 'services/bar-local/tests/native-hpos-stock-rendered-smoke.test.mjs'])
