/** Independent, isolated probes. Real domain/cache/queue modules; synthetic server/session only. */
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { postDayUseCharge, buildDayUseChargeIntent, clearDayUsePendingCharge } from '../src/shared/dayUseCharge.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const evidence = join(root, 'docs/engineering/day-use/independent-evidence-2026-11-13')
mkdirSync(evidence, { recursive: true })
const require = createRequire(import.meta.url)
const { build } = require('esbuild')
const temp = mkdtempSync(join(tmpdir(), 'day-use-independent-'))
const state = globalThis.__dayUseIndependentState = {
  isOnline: false, supabase: null, lodgeId: '11111111-1111-4111-8111-111111111111',
  currentUser: { id: 'u1', isMasterAdmin: true }, adminDb: null,
  cacheDir: temp, cacheRootDir: temp, profilesCacheDir: temp, replayAuthReady: false
}
const result = { capturedAt: new Date().toISOString(), boundary: 'Real main/cache/queue code, isolated temporary profile, synthetic server. No live writes.', probes: {}, hashes: {} }
const seed = (name, data) => writeFileSync(join(state.cacheDir, name + '.json'), JSON.stringify(data))
const read = name => JSON.parse(readFileSync(join(state.cacheDir, name + '.json'), 'utf8'))
function server(rows = [], rpcCalls = []) {
  return {
    from(table) {
      const b = { select:()=>b, eq:()=>b, neq:()=>b, lt:()=>b, lte:()=>b, gt:()=>b, gte:()=>b,
        in:()=>b, order:()=>b, range:()=>b, limit:()=>b,
        single:async()=>({data:table==='pool_day_use'?rows[0]||null:null,error:null}),
        maybeSingle:async()=>({data:table==='pool_day_use'?rows[0]||null:null,error:null}),
        then:done=>done({data:table==='pool_day_use'?rows:[],error:null}) }
      return b
    },
    async rpc(name, payload) { rpcCalls.push({name, payload}); return {data:{success:true,id:'receipt'},error:null} }
  }
}
try {
  const bundle = await build({
    stdin: { contents: "export * as pool from './src/main/domains/pool.js'; export {addBookingCharge} from './src/main/domains/bookings.js'; export {saveDayUseConfig} from './src/main/domains/dayUseConfig.js';", resolveDir: root },
    bundle:true, platform:'node', format:'esm', target:'node20', write:false, logLevel:'error',
    define:{'import.meta.env':JSON.stringify({VITE_SUPABASE_URL:'https://stub.invalid',VITE_SUPABASE_ANON_KEY:'k',VITE_ENV:'test'})},
    banner:{js:"import {createRequire as __cr} from 'node:module'; const require=__cr(import.meta.url);"},
    plugins:[{name:'isolated-session',setup(b){
      b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'fixture'}))
      b.onResolve({filter:/state\.js$/},()=>({path:'state',namespace:'fixture'}))
      b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='state'
        ? 'export const state=globalThis.__dayUseIndependentState; export const setState=n=>Object.assign(state,n);'
        : `const noop=()=>{}; export const app={getPath:()=>'.',on:noop,whenReady:()=>Promise.resolve(),isPackaged:false}; export const ipcMain={handle:noop,on:noop}; export const ipcRenderer={invoke:async()=>{},on:noop,send:noop}; export const shell={openExternal:noop,openPath:noop}; export const dialog={showMessageBox:async()=>({response:0}),showErrorBox:noop}; export const safeStorage={isEncryptionAvailable:()=>false,encryptString:v=>Buffer.from(String(v)),decryptString:v=>String(v)}; export const BrowserWindow=class {static getAllWindows(){return []}}; export const clipboard={writeText:noop}; export default {app,ipcMain,ipcRenderer,shell,dialog,safeStorage,BrowserWindow,clipboard};`
      }))
    }}]
  })
  const path = join(temp, 'probe.mjs')
  writeFileSync(path, bundle.outputFiles[0].text)
  const { pool, addBookingCharge, saveDayUseConfig } = await import(pathToFileURL(path).href)


  const entryId='30000000-0000-4000-8000-000000000001'
  const request={date:'2026-11-13',guest_name:'Deleted original intent',adults:1,fee_per_adult:100,intent_id:entryId,payment_method:'Charge to booking (pending)'}
  state.isOnline=true
  const rpcCalls=[]
  const client=server([],rpcCalls)
  client.rpc=async(name,payload)=>{rpcCalls.push({name,payload});return {data:{success:true,id:entryId,total:100,balance_due:100,idempotent:true,deleted:true},error:null}}
  state.supabase=client
  seed('pool-day-use',[])
  const receiptResult=await pool.addPoolDayUse(request)
  result.probes.tombstoneMain={returned:receiptResult,cache:read('pool-day-use'),rpcCalls}
  for(const file of ['src/main/domains/pool.js','src/renderer/src/components/DayUse.jsx','src/main/domains/infrastructure.js'])result.hashes[file]=createHash('sha256').update(readFileSync(join(root,file))).digest('hex')
  writeFileSync(join(evidence,'main-probes.json'),JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result,null,2))
} finally {
  // Delete only the explicitly created, verified temporary probe directory.
  if(!resolve(temp).startsWith(resolve(tmpdir()) + '\\') || !temp.includes('day-use-independent-')) throw new Error('Unsafe temporary cleanup path')
  rmSync(temp,{recursive:true,force:true})
}

