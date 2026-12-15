import test from 'node:test'
import assert from 'node:assert/strict'
import { createDayUseBillingRecovery, readStrictRecoveryJournal } from '../src/main/domains/dayUseBillingRecovery.js'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture() {
  const data={ journal:[],queue:[],failed:[], calls:[],reads:0,removals:[],writes:0,failWrite:false,rpcError:null }
  const state={lodgeId:'lodge-1',isOnline:true,supabase:{
    from(){return {select(){return this},eq(){return this},async maybeSingle(){data.reads++;return {data:{updated_at:'2026-11-13T10:00:00.123456Z'},error:null}}}},
    async rpc(name,payload){data.calls.push({name,payload});return data.rpcError?{data:null,error:{message:data.rpcError}}:{data:{success:true,resolution:'no_charge'},error:null}}
  }}
  const deps={state,readCache:()=>structuredClone(data.journal),writeCache:(_name,rows,options)=>{
    data.writes++;assert.equal(options.requireDurable,true);if(data.failWrite) throw Error('flush failed');data.journal=structuredClone(rows)
  },readQueue:()=>data.queue,readFailedQueue:()=>data.failed,removeMarker:id=>data.removals.push(id),newId:()=>`id-${data.writes+1}`}
  return {data,state,deps,recover:createDayUseBillingRecovery(deps)}
}

test('recovery must durably save the complete intent before any request',async()=>{
  const f=fixture();f.data.failWrite=true
  await assert.rejects(f.recover('entry-1','Cash'),/flush failed/)
  assert.equal(f.data.calls.length,0)
  assert.deepEqual(f.data.removals,[])
})

test('unknown transport and a new process reuse the original operation and revision',async()=>{
  const f=fixture();f.data.rpcError='connection ended'
  await assert.rejects(f.recover('entry-1','Cash'),/connection ended/)
  const first=structuredClone(f.data.calls[0].payload)
  assert.equal(f.data.journal.length,1)
  await assert.rejects(createDayUseBillingRecovery(f.deps)('entry-1','Card'),/original recovery/)
  f.data.rpcError=null
  assert.equal((await createDayUseBillingRecovery(f.deps)('entry-1','Cash')).success,true)
  assert.deepEqual(f.data.calls[1].payload,first)
  assert.equal(f.data.reads,1)
  assert.deepEqual(f.data.removals,['entry-1'])
  assert.deepEqual(f.data.journal,[])
})

test('pending and failed queue operations block recovery without changing data',async()=>{
  for(const key of ['queue','failed']){
    const f=fixture();f.data[key]=[{table:'add_booking_charge',data:{p_idempotency_key:'dayuse-charge:entry-1'}}]
    await assert.rejects(f.recover('entry-1','Cash'),/waiting in Sync/)
    assert.equal(f.data.reads,0);assert.equal(f.data.calls.length,0);assert.deepEqual(f.data.removals,[])
  }
  for(const table of ['add_pool_day_use','update_pool_day_use']){
    const f=fixture();f.data.queue=[{table,data:{payload:{id:'entry-1'}}}]
    await assert.rejects(f.recover('entry-1','Cash'),/waiting in Sync/)
    assert.equal(f.data.calls.length,0)
  }
  const f=fixture();f.data.queue=[{table:'delete_pool_day_use',data:{p_id:'entry-1'}}]
  await assert.rejects(f.recover('entry-1','Cash'),/waiting in Sync/)
})

test('offline or unconfirmed server recovery cannot clear a marker',async()=>{
  const f=fixture();f.state.isOnline=false
  await assert.rejects(f.recover('entry-1','Cash'),/Connect to the server/)
  f.state.isOnline=true;f.data.rpcError='Room charge still active'
  await assert.rejects(f.recover('entry-1','Cash'),/still active/)
  assert.equal(f.data.journal.length,1);assert.deepEqual(f.data.removals,[])
})

test('a corrupt recovery journal fails closed and a valid crash temporary is recovered',()=>{
  const dir=mkdtempSync(join(tmpdir(),'dayuse-recovery-'))
  try {
    const file=join(dir,'day-use-billing-recovery.json')
    assert.deepEqual(readStrictRecoveryJournal(dir),[])
    writeFileSync(file,'{bad')
    assert.throws(()=>readStrictRecoveryJournal(dir),/could not be read/)
    writeFileSync(`${file}.tmp`,JSON.stringify([{entryId:'entry-1',operationKey:'same'}]))
    assert.deepEqual(readStrictRecoveryJournal(dir),[{entryId:'entry-1',operationKey:'same'}])
    assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),[{entryId:'entry-1',operationKey:'same'}])
  } finally {rmSync(dir,{recursive:true,force:true})}
})

test('overlapping recoveries persist both envelopes before either dispatch completes',async()=>{
  const f=fixture(), waiting=[]
  f.state.supabase.rpc=async(name,payload)=>{f.data.calls.push({name,payload});return new Promise(resolve=>waiting.push(resolve))}
  const a=f.recover('entry-1','Cash'),b=f.recover('entry-2','Card')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.data.journal.length,2)
  assert.deepEqual(new Set(f.data.journal.map(row=>row.entryId)),new Set(['entry-1','entry-2']))
  waiting.forEach(resolve=>resolve({data:{success:true,resolution:'no_charge'},error:null}))
  await Promise.all([a,b])
  assert.deepEqual(f.data.journal,[])
})

test('overlapping retries for one entry dispatch the identical saved envelope',async()=>{
  const f=fixture(), waiting=[]
  f.state.supabase.rpc=async(name,payload)=>{f.data.calls.push({name,payload});return new Promise(resolve=>waiting.push(resolve))}
  const a=f.recover('entry-1','Cash'),b=f.recover('entry-1','Cash')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.data.journal.length,1)
  assert.deepEqual(f.data.calls[0].payload,f.data.calls[1].payload)
  waiting.forEach(resolve=>resolve({data:{success:true,resolution:'no_charge'},error:null}))
  await Promise.all([a,b])
})
