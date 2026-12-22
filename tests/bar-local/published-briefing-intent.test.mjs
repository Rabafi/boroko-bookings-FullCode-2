import test from 'node:test'
import assert from 'node:assert/strict'
import { createBriefingPublisher, verifiedBriefingAuthority } from '../../src/renderer/src/components/hospitality-pos/bar-local/publishedBriefing.js'

const scope = { businessId:'11111111-1111-4111-8111-111111111111', outletId:'22222222-2222-4222-8222-222222222222',
  staffId:'33333333-3333-4333-8333-333333333333', authorityId:'44444444-4444-4444-8444-444444444444', epoch:1 }
test('runtime staff_id and routed authority must match the report scope', () => {
  const authority = { business_id:scope.businessId,active_outlet_id:scope.outletId,authority_id:scope.authorityId,authority_epoch:1 }
  const status = { adapter:{ authority },session:{ staff:{ staff_id:scope.staffId } } }
  const report = { business_id:scope.businessId,outlet_id:scope.outletId,actor_staff_id:scope.staffId }
  assert.equal(verifiedBriefingAuthority(status,report),authority)
  assert.equal(verifiedBriefingAuthority(status,{ ...report,actor_staff_id:scope.businessId }),null)
  assert.equal(verifiedBriefingAuthority(status,{ ...report,outlet_id:scope.businessId }),null)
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
