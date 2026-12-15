/** Independent, isolated probes. Real domain/cache/queue modules; synthetic server/session only. */
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { postDayUseCharge, buildDayUseChargeIntent, clearDayUsePendingCharge } from '../src/shared/dayUseCharge.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const evidence = join(root, 'docs/engineering/day-use/luna-review-evidence-2026-11-11')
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

  // Disk write failure must be tested below the mocked marker dependency.
  state.cacheDir = join(temp, 'missing-directory')
  let dispatched = 0
  const diskOutcome = await postDayUseCharge({entryId:'disk-entry',bookingId:'booking',total:100}, {
    markOutcome:pool.markDayUseBookingCharge,
    addCharge:async()=>{dispatched++;return {success:true}}, updatePaymentMethod:async()=>({success:true})
  })
  result.probes.diskFailure = { dispatched, outcome:diskOutcome.status, markerFileExists:existsSync(join(state.cacheDir,'day-use-charge-markers.json')) }
  state.cacheDir = temp

  // Explicit null in a stored envelope must not change when booking cache advances.
  const intent = buildDayUseChargeIntent({entryId:'null-revision',bookingId:'booking',total:100})
  const rpcCalls=[]
  state.isOnline=true; state.supabase=server([],rpcCalls)
  seed('bookings',[{id:'booking',updated_at:'2026-11-11T08:00:00Z'}])
  await addBookingCharge('booking',intent)
  seed('bookings',[{id:'booking',updated_at:'2026-11-11T09:00:00Z'}])
  await addBookingCharge('booking',intent)
  result.probes.nullRevision = {stored:intent.expected_updated_at, sent:rpcCalls.map(c=>c.payload.p_expected_updated_at), keys:rpcCalls.map(c=>c.payload.p_idempotency_key)}

  // A pending queue is not proof that the charge does not exist in the future.
  state.isOnline=false
  seed('pool-day-use',[{id:'queued-entry',date:'2026-11-11',total:100,balance_due:100,payment_method:'Charge to booking (pending)'}])
  seed('sync-queue',[{type:'rpc',table:'add_booking_charge',_queue_id:'booking-charge-charge1',data:{p_booking_id:'booking',p_idempotency_key:'dayuse-charge:queued-entry'}}])
  await pool.markDayUseBookingCharge('queued-entry',{state:'queued',queuedChargeId:'charge1',bookingId:'booking'})
  await pool.confirmQueuedDayUseCharge('queued-entry',{queuedChargeId:'charge1',bookingId:'booking'})
  const clearOutcome = await clearDayUsePendingCharge({entryId:'queued-entry',bookingId:'booking',total:100,tender:'Cash',chargePosted:false,chargeState:'queued'},{updatePaymentMethod:pool.updatePoolDayUsePaymentMethod,markOutcome:pool.markDayUseBookingCharge})
  result.probes.clearQueued = {outcome:clearOutcome, tender:read('pool-day-use')[0].payment_method, queue:read('sync-queue').map(q=>({name:q.table,id:q._queue_id,method:q.data?.payload?.payment_method}))}

  // Reconnection between charge acceptance and the renderer callback skips the dependent update.
  seed('sync-queue',[])
  state.isOnline=true
  await pool.confirmQueuedDayUseCharge('queued-entry',{queuedChargeId:'charge1',bookingId:'booking'})
  result.probes.reconnectBeforeConfirmation = {queuedTenderUpdates:read('sync-queue').length}
  // Replay only patches sync flags; no success hook changes the queued marker.
  // Model the resulting confirmed row, then the normal date-range cache eviction.
  seed('pool-day-use',[{id:'queued-entry',payment_method:'Charge to booking'}])
  state.supabase=server([])
  const beforeEviction=await pool.getPendingDayUseCharges()
  seed('pool-day-use',[])
  const afterEviction=await pool.getPendingDayUseCharges()
  result.probes.queuedMarkerAfterCacheEviction={before:beforeEviction.length,after:afterEviction.length,state:afterEviction[0]?._booking_charge_state}
  await pool.markDayUseBookingCharge('queued-entry',{cleared:true})

  // Same offline create intent should neither reserve stock twice nor mutate its envelope.
  state.isOnline=false
  seed('pool-day-use',[]); seed('sync-queue',[]); seed('failed-sync-queue',[])
  seed('inventory-items',[{id:'stock',name:'Item',current_stock:10}])
  const data={date:'2026-11-11',guest_name:'Replay',adults:1,fee_per_adult:100,intent_id:'3f6b1c2a-9d84-4f0e-8a2b-5c7d9e1f2a3b',extras:[{inventory_item_id:'stock',quantity:1,unit_price:10}]}
  const first=await pool.addPoolDayUse(data), second=await pool.addPoolDayUse(data)
  result.probes.offlineReplay = {sameId:first.id===second.id, stock:read('inventory-items')[0].current_stock, entries:read('pool-day-use').length, queuedCreates:read('sync-queue').filter(q=>q.table==='add_pool_day_use').length}
  try {const changed=await pool.addPoolDayUse({...data,deposit_amount:50,status:'completed',hourly_rate:900,duration_hours:8});result.probes.offlineChangedOmittedFields={accepted:true,total:changed.total}}
  catch(error){result.probes.offlineChangedOmittedFields={accepted:false,error:error.message}}

  // Read-before-replay capacity check counts the original committed entry against itself.
  const template={key:'test',name:'Test',capacity_per_slot:2,operating_days:[0,1,2,3,4,5,6]}
  seed('day_use_config',[{templates:[template],resources:[]}]); seed('pool-day-use',[])
  state.isOnline=true
  state.supabase=server([{id:data.intent_id,date:data.date,template_key:'test',template_name:'Test',adults:2,children:0,status:'checked_in',start_time:'09:00',total:200,balance_due:200}])
  try { await pool.addPoolDayUse({...data,adults:2,extras:[],template_key:'test',template_name:'Test',start_time:'09:00'}); result.probes.fullSlotRetry={rejected:false} }
  catch(error){result.probes.fullSlotRetry={rejected:true,error:error.message}}

  const changedCalls=[]
  state.supabase=server([{id:data.intent_id,date:data.date,guest_name:'Original',total:100,balance_due:100}],changedCalls)
  const changed=await pool.addPoolDayUse({...data,guest_name:'Different guest',fee_per_adult:400,extras:[]})
  result.probes.changedCreateReplay={accepted:changed.idempotent===true,total:changed.total,authoritativeRpcCalls:changedCalls.length}

  // Both editors read the same revision before either upsert; client checks do not serialize them.
  const revision='2026-11-11T08:00:00.000Z'
  const writes=[]
  const configRpcCalls=[]
  state.supabase={async rpc(name,args){configRpcCalls.push({name,args});return {data:null,error:{message:'Synthetic RPC unavailable: acceptance requires the unapplied draft'}}},from(){let payload=null;const b={select:()=>b,eq:()=>b,upsert:p=>{payload=p;writes.push(p);return b},maybeSingle:async()=>({data:payload||{updated_at:revision},error:null})};return b}}
  const configSaves=await Promise.allSettled([
    saveDayUseConfig({expected_updated_at:revision,templates:[{key:'a',name:'Editor A'}],resources:[]}),
    saveDayUseConfig({expected_updated_at:revision,templates:[{key:'b',name:'Editor B'}],resources:[]})
  ])
  result.probes.concurrentConfigSaves={outcomes:configSaves.map(v=>v.status),upserts:writes.length,configRpcCalls}

  // An authoritative idempotent receipt must not consume the local stock projection again.
  seed('day_use_config',[{templates:[],resources:[]}]);seed('pool-day-use',[]);seed('inventory-items',[{id:'stock',name:'Item',current_stock:10}])
  state.isOnline=true
  const replayServer=server([])
  replayServer.rpc=async()=>({data:{success:true,id:data.intent_id,total:110,balance_due:110,idempotent:true},error:null})
  state.supabase=replayServer
  await pool.addPoolDayUse(data)
  result.probes.onlineIdempotentStock={stock:read('inventory-items')[0].current_stock}

  // A network exception is ambiguous; it must not grant a safe-to-clear failed state.
  seed('pool-day-use',[{id:'ambiguous',payment_method:'Charge to booking (pending)',date:data.date,total:100,balance_due:100}])
  const unknownOutcome=await postDayUseCharge({entryId:'ambiguous',bookingId:'booking',total:100},{markOutcome:pool.markDayUseBookingCharge,addCharge:async()=>{throw new Error('Network reply lost after possible commit')},updatePaymentMethod:pool.updatePoolDayUsePaymentMethod})
  const recorded=read('day-use-charge-markers').find(m=>m.entryId==='ambiguous')
  const cleared=await clearDayUsePendingCharge({entryId:'ambiguous',bookingId:'booking',total:100,tender:'Cash',chargePosted:false,chargeState:recorded?.state},{updatePaymentMethod:pool.updatePoolDayUsePaymentMethod,markOutcome:pool.markDayUseBookingCharge})
  result.probes.ambiguousClear={outcome:unknownOutcome.status,markerState:recorded?.state,cleared:cleared.success}

  for(const file of ['src/main/domains/pool.js','src/main/domains/cacheStore.js','src/main/domains/bookings.js','src/main/domains/dayUseChargeMarkers.js','src/shared/dayUseCharge.js','src/renderer/src/components/DayUse.jsx']){
    result.hashes[file]=createHash('sha256').update(readFileSync(join(root,file))).digest('hex')
  }
  writeFileSync(join(evidence,'main-probes.json'),JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result,null,2))
} finally {
  // Delete only the explicitly created, verified temporary probe directory.
  if(!resolve(temp).startsWith(resolve(tmpdir()) + '\\') || !temp.includes('day-use-independent-')) throw new Error('Unsafe temporary cleanup path')
  rmSync(temp,{recursive:true,force:true})
}

