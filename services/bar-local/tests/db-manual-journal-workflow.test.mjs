import test from 'node:test'
import assert from 'node:assert/strict'
import {createHarness} from './harness.mjs'
test('manual journals require independent evidence approval, preserve scope and post exactly once under concurrency',async(t)=>{
 const h=await createHarness(t,{entitlementFeatures:['bar_stock_purchasing_pro', 'bar_accounting_workforce']})
 await h.migrator.query("INSERT INTO bar_local.accounting_accounts(code,name,type) VALUES('1000','Cash','asset'),('4000','Revenue','revenue')")
 const payload={entry_date:new Date().toISOString().slice(0,10),description:'Approved opening journal',evidence_ref:'isolated-fixture-evidence',reference_number:null,lines:[{account_id:'1000',debit:'10.01',credit:'0.00',memo:null},{account_id:'4000',debit:'0.00',credit:'10.01',memo:null}]}
 const submit=h.envelope('accounting.manual.submit',payload)
 const submitted=await h.call('cmd_manual_journal_action',submit);assert.equal(submitted.ok,true,JSON.stringify(submitted));const id=submitted.result.id
 const replay=await h.call('cmd_manual_journal_action',submit);assert.equal(replay.replayed,true);assert.equal(replay.result.id,id)
 assert.equal((await h.query('accounting.manual_journal',{operation_id:submit.operation_id})).data.status,'submitted')
 const own=await h.call('cmd_manual_journal_action',h.envelope('accounting.manual.approve',{draft_id:id,expected_version:1}));assert.equal(own.error.code,'INDEPENDENT_APPROVAL_REQUIRED')
 const premature=await h.call('cmd_manual_journal_action',h.envelope('accounting.manual.post',{draft_id:id,expected_version:1}));assert.equal(premature.error.code,'INDEPENDENT_APPROVAL_REQUIRED')
 const approved=await h.call('cmd_manual_journal_action',h.envelope('accounting.manual.approve',{draft_id:id,expected_version:1}),{tokenHash:h.managerTokenHash});assert.equal(approved.ok,true,JSON.stringify(approved))
 const post=h.envelope('accounting.manual.post',{draft_id:id,expected_version:2});const client=await h.newRuntimeClient()
 const [a,b]=await Promise.all([h.call('cmd_manual_journal_action',post),h.callWith(client,'cmd_manual_journal_action',h.envelope('accounting.manual.post',{draft_id:id,expected_version:2}))]);assert.equal([a,b].filter(x=>x.ok).length,1)
 const winner=a.ok?a:b;assert.equal(winner.result.status,'posted')
 assert.equal((await h.migrator.query('SELECT count(*)::int n FROM bar_local.journal_entries')).rows[0].n,1)
 assert.equal((await h.query('accounting.trial_balance',{from:payload.entry_date,to:payload.entry_date})).data.find(x=>x.account_code==='1000').debit,'10.01')
 const changed=await h.call('cmd_manual_journal_action',h.envelope('accounting.manual.submit',{...payload,lines:[{account_id:'1000',debit:'1.001',credit:'0'},{account_id:'4000',debit:'0',credit:'1.001'}]}));assert.equal(changed.error.code,'VALIDATION_FAILED')
 await assert.rejects(h.call('cmd_journal_post',h.envelope('accounting.journal.post',{entry_date:payload.entry_date,memo:'Bypass',source_type:'manual',lines:[]})),/independent approval/i)
 const foreign='d347a6cf-18b4-4a42-9d1d-0a8e12dcbe28'
 assert.equal((await h.query('accounting.manual_journal',{draft_id:foreign})).data.found,false)
 const outsider=await h.insertStaff('No accounting','cashier',['pos.view']);const token='f'.repeat(64)
 await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)',[outsider,h.deviceId,h.outletId,token])
 await assert.rejects(h.call('cmd_manual_journal_action',h.envelope('accounting.manual.approve',{draft_id:id,expected_version:3}),{tokenHash:token}),/capability|permission|allowed/i)
})
