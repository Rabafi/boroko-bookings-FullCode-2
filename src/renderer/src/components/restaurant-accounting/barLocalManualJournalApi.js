// @ts-check
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MONEY=/^[0-9]{1,12}(\.[0-9]{1,2})?$/
/** Preserve decimal text for local authority; never round operator input into a different journal. */
export function normalizeLocalManualJournal(journal) {
 const text=(value)=>String(value||'').trim()
 const payload={entry_date:text(journal.entryDate),description:text(journal.description),reference_number:text(journal.referenceNumber)||null,evidence_ref:text(journal.evidenceRef),lines:journal.lines.map(line=>({account_id:text(line.accountId),debit:text(line.debit)||'0.00',credit:text(line.credit)||'0.00',memo:text(line.memo)||null}))}
 if(!/^\d{4}-\d{2}-\d{2}$/.test(payload.entry_date)||!payload.description||!payload.evidence_ref||payload.lines.length<2)throw Error('Enter the date, description, evidence reference and at least two journal lines.')
 let deb=0n,cred=0n
 const cents=(value)=>{const [whole,fraction='']=value.split('.');return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))}
 for(const line of payload.lines){if(!line.account_id||!MONEY.test(line.debit)||!MONEY.test(line.credit))throw Error('Amounts must have at most two decimal places.');const d=cents(line.debit),c=cents(line.credit);if((d>0n)===(c>0n))throw Error('Each line needs exactly one positive debit or credit.');deb+=d;cred+=c}
 if(deb<=0n||deb!==cred||deb>99999999999999n)throw Error('The journal must balance within the supported amount.')
 return payload
}
/** Original General Ledger verbs over scoped local command and recovery contracts. */
export function createLocalManualJournalApi(bridge,scope,storage) {
 const scopeKey=[scope.businessId,scope.outletId,scope.staffId].join(':')
 if(![scope.businessId,scope.outletId,scope.staffId].every(v=>UUID.test(v||'')))throw Error('A verified local accounting session is required.')
 const previews=new Map()
 const read=async(filters)=>{
  const value=await bridge.query('accounting.manual_journal',filters)
  if(value?.complete!==true||!Number.isSafeInteger(value.snapshot_watermark)||value.scope?.business_id!==scope.businessId||value.scope?.outlet_id!==scope.outletId||value.scope?.actor_staff_id!==scope.staffId)throw Error('The journal belongs to another session or is incomplete. Sign in again.')
  const d=value.data
  if(typeof d?.found!=='boolean'||(d.found&&(!UUID.test(d.id||'')||!['submitted','approved','posted'].includes(d.status)||!Number.isSafeInteger(d.version)||d.version<1||!Array.isArray(d.payload?.lines))))throw Error('The local journal status is invalid. Keep the original operation.')
  return d
 }
 const dispatch=async(command,payload,operationId)=>{
  const open=await bridge.getOpenIntents()
  if(!Array.isArray(open))throw Error('The protected operation journal could not be checked.')
  const own=open.find(item=>item.operation_id===operationId)
  if(own&&own.command!==command)throw Error('The saved operation does not match this journal action.')
  if(!own&&open.length)throw Error('Recover the earlier pending local operation before continuing.')
  const response=own?await bridge.retryOperation(operationId):await bridge.command({command,payload,operation_id:operationId})
  if(response?.ok===true&&response.outcome==='committed_local'&&UUID.test(response.result?.id||'')&&['submitted','approved','posted'].includes(response.result.status))return response.result
  const error=Error(response?.error?.message||'The result is uncertain. Retry this original saved operation.');error.confirmedRefusal=response?.outcome==='refused';throw error
 }
 return {
  async listDrafts(filters={}){
   const statuses=['submitted','approved','posted']
   const status=typeof filters.status==='string'&&filters.status.trim()?filters.status.trim():null
   if(status&&!statuses.includes(status))throw Error('Choose a manual journal draft status of submitted, approved or posted.')
   const search=typeof filters.search==='string'&&filters.search.trim()?filters.search.trim():null
   if(search&&search.length>200)throw Error('Shorten the manual journal draft search.')
   if(filters.from&&filters.to&&filters.to<filters.from)throw Error('The draft entry end date cannot be before its start date.')
   const value=await bridge.query('accounting.manual_journal_drafts',{...(status?{status}:{}),...(search?{search}:{}),...(filters.from?{from:filters.from}:{}),...(filters.to?{to:filters.to}:{}),...(filters.entry_date_from?{entry_date_from:filters.entry_date_from}:{}),...(filters.entry_date_to?{entry_date_to:filters.entry_date_to}:{}),limit:filters.limit??50,...(filters.cursor?{cursor:filters.cursor}:{})})
   if(value?.complete!==true||!Number.isSafeInteger(value.snapshot_watermark)||value.scope?.business_id!==scope.businessId||value.scope?.outlet_id!==scope.outletId||value.scope?.actor_staff_id!==scope.staffId||!Array.isArray(value.data)||typeof value.pagination?.has_more!=='boolean'||(value.pagination.has_more&&!value.pagination.next_cursor))throw Error('The manual journal draft list belongs to another session or is incomplete. Refresh before relying on it.')
   const seen=new Set()
   const drafts=value.data.map(row=>{
    const text=row?.description==null?'':row.description
    if(!row||typeof row!=='object'||Array.isArray(row)||!UUID.test(row.id||'')||seen.has(row.id)||!statuses.includes(row.status)||!Number.isSafeInteger(row.version)||row.version<1||(row.entry_date!=null&&!/^\d{4}-\d{2}-\d{2}$/.test(String(row.entry_date)))||typeof text!=='string'||!UUID.test(row.created_by||'')||(row.approved_by!=null&&!UUID.test(String(row.approved_by)))||typeof row.created_at!=='string'||!row.created_at)throw Error('The local authority returned an invalid manual journal draft. No hosted data was used.')
    seen.add(row.id);return{...row,description:text,reference_number:row.reference_number||null,evidence_ref:row.evidence_ref||'',approved_by:row.approved_by??null}
   })
   return{drafts,next_cursor:value.pagination.next_cursor||null,has_more:value.pagination.has_more,snapshot_watermark:value.snapshot_watermark}
  },
  async reviewDraft(id){if(!UUID.test(id))throw Error('Enter the journal draft UUID.');const draft=await read({draft_id:id});if(!draft.found)throw Error('The draft was not found in this outlet.');previews.set(id,draft);return draft},
  async invoke(method,arg){
   if(method==='getManualJournalSubmissionStatus')return read({operation_id:arg})
   if(method==='createAndSubmitManualJournal')return dispatch('accounting.manual.submit',arg.payload,arg.operationId)
   const action=method==='approveManualJournal'?'approve':method==='postManualJournal'?'post':null
   if(!action)throw Error('This accounting action has not been connected to local authority.')
   if(!UUID.test(arg))throw Error('Enter the journal draft UUID.')
   const key='bar:manual-journal:'+scopeKey+':'+action+':'+arg
   let record
   const raw=storage.getItem(key)
   if(raw){try{record=JSON.parse(raw)}catch{throw Error('The saved journal action is unreadable. Keep the record and contact support.')}
    if(!UUID.test(record?.operation_id||'')||record.command!=='accounting.manual.'+action||record.payload?.draft_id!==arg||!Number.isSafeInteger(record.payload.expected_version))throw Error('The saved journal action is invalid. Keep the original recovery record.')
   }else{
    // A2: approval still requires a visible review in this session, but the
     // version dispatched comes from an actual re-read at action time — a
     // cached preview may be stale. Posting already re-reads. A saved record
     // above always wins verbatim on the retry path.
     let draft=null
     if(action==='approve'){ if(previews.has(arg)) draft=await read({draft_id:arg}) }
     else draft=await read({draft_id:arg})
     if(draft?.found)previews.set(arg,draft)
    if(!draft?.found)throw Error('Review the draft evidence before approval.')
    record={command:'accounting.manual.'+action,operation_id:crypto.randomUUID(),payload:{draft_id:arg,expected_version:draft.version}}
    storage.setItem(key,JSON.stringify(record))
   }
   try{const result=await dispatch(record.command,record.payload,record.operation_id);storage.removeItem(key);previews.delete(arg);return result}
   catch(error){if(error.confirmedRefusal){storage.removeItem(key);previews.delete(arg)}throw error}
  }
 }
}
