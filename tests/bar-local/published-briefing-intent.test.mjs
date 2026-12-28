import test from 'node:test'
import assert from 'node:assert/strict'
import { briefingPublicationConfirmation, canOfferAccountingPublication, createBriefingPublisher, verifiedBriefingAuthority } from '../../src/renderer/src/components/hospitality-pos/bar-local/publishedBriefing.js'

const scope = { businessId:'11111111-1111-4111-8111-111111111111', outletId:'22222222-2222-4222-8222-222222222222',
  staffId:'33333333-3333-4333-8333-333333333333', authorityId:'44444444-4444-4444-8444-444444444444', epoch:1 }

test('retry confirmation discloses the saved accounting consent independently of the current checkbox', () => {
  const day = '2026-12-21'
  assert.match(briefingPublicationConfirmation({payload:{calculation_version:2,accounting_consent:true}},day,0,false), /includes verified expense and profit/)
  assert.match(briefingPublicationConfirmation({payload:{calculation_version:1}},day,0,true), /excludes expenses and profit/)
  assert.match(briefingPublicationConfirmation(null,day,3,false), /Expenses and profit are excluded/)
  assert.match(briefingPublicationConfirmation(null,day,3,true), /may also be included/)
})

test('accounting publication requires the verified schema, scope and effective rights', () => {
  const identity={business_id:scope.businessId,outlet_id:scope.outletId,authority_id:scope.authorityId,authority_epoch:1}
  const ready={...identity,schema_version:'0298_published_briefing_accounting.sql'}
  const access={entitlement:{enterprise_addons:['bar_accounting_workforce']},capabilities:{'accounting.read':true,'settings.manage':true,'pos.reports':true}}
  assert.equal(canOfferAccountingPublication(ready,identity,access),true)
  for(const bad of [{...ready,schema_version:'0297_basic_self_attendance.sql'},{...ready,outlet_id:scope.businessId},{...ready,authority_epoch:2}])
    assert.equal(canOfferAccountingPublication(bad,identity,access),false)
  assert.equal(canOfferAccountingPublication(ready,identity,{...access,entitlement:{enterprise_addons:[]}}),false)
  assert.equal(canOfferAccountingPublication(ready,identity,{...access,capabilities:{...access.capabilities,'accounting.read':false}}),false)
})

test('accounting consent is explicit and preserved in an uncertain retry', async () => {
  const map=new Map(), storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}
  let saved
  const bridge={getOpenIntents:async()=>saved?[{...saved,scope:{business_id:scope.businessId,outlet_id:scope.outletId,
    actor_staff_id:scope.staffId,authority_id:scope.authorityId,authority_epoch:scope.epoch}}]:[],command:async request=>{saved=request;throw Error('reply lost')},
    retryOperation:async()=>({outcome:'committed_local'})}
  const publisher=createBriefingPublisher(bridge,scope,storage)
  await assert.rejects(publisher.publish('2026-12-21',[],{accountingConsent:true}),/reply lost/)
  assert.equal(saved.payload.calculation_version,2)
  assert.equal(saved.payload.accounting_consent,true)
  assert.deepEqual(publisher.pending(),saved)
  await publisher.retry()
  assert.equal(publisher.pending(),null)
})
test('runtime staff_id and routed authority must match the report scope', () => {
  const authority = { business_id:scope.businessId,active_outlet_id:scope.outletId,authority_id:scope.authorityId,authority_epoch:1 }
  const status = { adapter:{ authority },session:{ staff:{ staff_id:scope.staffId } } }
  const report = { business_id:scope.businessId,outlet_id:scope.outletId,actor_staff_id:scope.staffId }
  assert.equal(verifiedBriefingAuthority(status,report),authority)
  assert.equal(verifiedBriefingAuthority(status,{ ...report,actor_staff_id:scope.businessId }),null)
  assert.equal(verifiedBriefingAuthority(status,{ ...report,outlet_id:scope.businessId }),null)
  assert.equal(verifiedBriefingAuthority({ ...status,session:{ staff:{ staff_id:scope.staffId,id:scope.businessId } } },report),null)
  assert.equal(verifiedBriefingAuthority({ ...status,session_active:false },report),null)
})
test('an uncertain publication keeps its original ID and payload for retry', async () => {
  const map = new Map(), storage = { getItem:k=>map.get(k)??null, setItem:(k,v)=>map.set(k,v), removeItem:k=>map.delete(k) }
  const sent = []; let open = []
  const bridge = { getOpenIntents:async()=>open, command:async request=>{ sent.push(request); open=[{ ...request, scope:{
    business_id:scope.businessId,outlet_id:scope.outletId,actor_staff_id:scope.staffId,authority_id:scope.authorityId,authority_epoch:scope.epoch } }]; throw Error('reply lost') },
    retryOperation:async id=>{ assert.equal(id,sent[0].operation_id); return { outcome:'committed_local' } } }
  const publisher=createBriefingPublisher(bridge,scope,storage)
  await assert.rejects(publisher.publish('2026-12-21',[]),/reply lost/)
  assert.equal(publisher.pending().operation_id,sent[0].operation_id)
  await assert.rejects(publisher.publish('2026-12-21',[]),/Resolve/)
  await publisher.retry(); assert.equal(publisher.pending(),null)
})
