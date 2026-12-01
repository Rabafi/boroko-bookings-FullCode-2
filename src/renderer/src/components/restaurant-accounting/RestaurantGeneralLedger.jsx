import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Link2, RefreshCw, RotateCcw, Send } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { createManualJournalIntent, journalIntentStorageKey, loadManualJournalIntent, normalizeManualJournalPayload, reconcileManualJournalStatus, restoreManualJournalForm, saveManualJournalIntent } from './journalIntent'
import { normalizeTrialBalanceResponse } from './trialBalanceResponse'
import { canAccessCapability } from '../../../../shared/accessControl'
import { createLocalManualJournalApi, normalizeLocalManualJournal } from './barLocalManualJournalApi.js'
import { createBarLocalGeneralLedgerApi } from './barLocalGeneralLedgerApi.js'
import { downloadLocalAccountingCsv } from './localAccountingCsv.js'
import { AccountingButton, AccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage, AccountingPanel, EmptyState, accountingInvoke, firstOfMonth, inputClass, labelClass, money, runIdempotent, today, unwrap } from './RestaurantAccountingUi'

/** Expected account fields used by this view; hosted getAccounts RPC values remain unvalidated. @typedef {{id:string,code:string,name:string,is_active?:boolean}} LedgerAccountExpectedReadView */
/** normalizeTrialBalanceResponse validates finite totals and a truthy account_id, but not these display-name/code shapes. @typedef {{account_id:string,code:string,name:string,debit:number,credit:number,balance:number}} LedgerTrialBalanceExpectedReadView */
/** Local ledger pages validate these row keys and decimal values; hosted RPC rows remain unvalidated expected data. @typedef {{id:string,account_code:string,account_name:string,debit:number|string,credit:number|string}} LedgerLineExpectedReadView */
/** @typedef {{id:string,entry_date:string,description:string,source_type?:string,reference_number?:string|null,posting_key?:string,reversal_of?:unknown,lines:LedgerLineExpectedReadView[]}} LedgerEntryExpectedReadView */
/** Expected UI projection only; normalizeWorkspace checks top-level arrays and does not validate nested server row fields. @typedef {{entries:LedgerEntryExpectedReadView[],next_cursor?:unknown,has_more?:boolean,returned_count?:number,total_count?:number,complete?:boolean,snapshot_watermark?:number,trial_balance?:unknown[]}} LedgerWorkspaceExpectedReadView */
/** Local listMappings validates id/type/key/account/version; hosted mapping RPC values remain unvalidated expected data. @typedef {{id:string,mapping_type:string,source_key:string,account_code?:string,accountId?:string,mappingType?:string,sourceKey?:string,version:number}} LedgerPosMappingExpectedReadView */
/** Expected fields returned by the journal intent helper; restored localStorage payload fields remain unvalidated. @typedef {{entry_date:string,description:string,reference_number:string|null,evidence_ref:string,lines:Array<{account_id:string,debit:number|string,credit:number|string,memo:string|null}>}} JournalIntentPayloadExpectedReadView */
/** The storage helper checks version/scope/UUID and that lines is an array, not the nested payload fields. @typedef {{version:number,scopeKey:string,operationId:string,payload:JournalIntentPayloadExpectedReadView,state:string,draftId?:string|null,status?:string|null}} JournalIntentExpectedReadView */
/** Review helper validates the local scope, id/status/version and lines array; nested payload and submitter fields remain expected data. @typedef {{id:string,status:'submitted'|'approved'|'posted',created_by?:string|null,payload:{entry_date:string,description:string,evidence_ref:string,reference_number?:string|null,lines:Array<{account_id:string,debit:number|string,credit:number|string}>}}} ManualJournalReviewExpectedReadView */
/** @typedef {{id?:string,status?:string}} ManualJournalSubmissionExpectedReadView */
/** @typedef {{data?:unknown}|null|undefined} AccountingEnvelopeExpectedReadView */
/** Local adapters throw Error, the main IPC handler rethrows with message, and local storage exposes error.message; this view adds no runtime validation. @typedef {{message:string,outcome?:unknown}} AccountingCaughtErrorExpectedReadView */
/** @typedef {{startDate:string,endDate:string,accountId:string}} LedgerFiltersView */
/** @typedef {{mappingType:string,sourceKey:string,accountId:string}} LedgerMappingFormView */
/** @typedef {import('../../types/desktop-api').RestaurantAccountingArguments} RestaurantAccountingArguments */
/** @typedef {'createAndSubmitManualJournal'|'getManualJournalSubmissionStatus'|'approveManualJournal'|'postManualJournal'} JournalInvokeOperation */

/** Expected form view; restored storage remains unvalidated. @typedef {{accountId:string,debit:string,credit:string,memo:string}} JournalLineFormExpectedView */
/** @typedef {{entryDate:string,description:string,referenceNumber:string,evidenceRef?:string,lines:JournalLineFormExpectedView[]}} JournalFormExpectedView */
/** @returns {JournalFormExpectedView} */
const emptyJournal = () => ({ entryDate: today(), description: '', referenceNumber: '', lines: [{ accountId:'',debit:'',credit:'',memo:'' },{ accountId:'',debit:'',credit:'',memo:'' }] })

/** Only these fields are validated by createBarLocalGeneralLedgerApi before export; other row fields stay unknown. */
/** @typedef {{account_code:string,account_name:string,debit:unknown,credit:unknown}} LocalLedgerExportLineExpectedView */
/** @typedef {Record<string,unknown> & {id:string,entry_date:unknown,description:string,lines:LocalLedgerExportLineExpectedView[]}} LocalLedgerExportEntryExpectedView */
/** @typedef {{entries:LocalLedgerExportEntryExpectedView[],snapshot_watermark:number}} LocalLedgerExportSnapshotExpectedView */

// Malformed server responses (null data, missing arrays) must render as empty
// ledger state, never crash the page into the recovery screen.
/**
 * @param {unknown} value
 * @returns {LedgerWorkspaceExpectedReadView}
 */
const normalizeWorkspace = (value) => {
  const source = /** @type {Record<string, unknown>} */ (value && typeof value === 'object' ? value : {})
  return /** @type {LedgerWorkspaceExpectedReadView} */ ({
    ...source,
    entries: Array.isArray(source.entries)
      ? source.entries.map((/** @type {unknown} */ entry) => ({
        ...(entry && typeof entry === 'object' ? entry : {}),
        lines: Array.isArray((/** @type {{lines?:unknown}|null|undefined} */ (entry))?.lines)
          ? (/** @type {{lines?:unknown[]}|null|undefined} */ (entry)).lines
          : [],
      }))
      : [],
    trial_balance: Array.isArray(source.trial_balance) ? source.trial_balance : [],
  })
}
/** @param {unknown} value @returns {unknown[]} */
const normalizeRows = (value) => (Array.isArray(value) ? value : [])

export default function RestaurantGeneralLedger() {
  const { user } = useAuth()
  const { settings } = useSettings()
  const localAuthority = user?.localAuthority === true || settings?.authority_mode === 'bar_local'
  const localLedgerApi = useMemo(() => {
    if (!localAuthority) return null
    try {
      return createBarLocalGeneralLedgerApi(window.api?.barLocal, {
        businessId: settings?.lodge_id || user?.lodge_id || '',
        outletId: settings?.outlet_id || '',
        staffId: user?.id || ''
      })
    } catch { return null }
  }, [localAuthority, settings?.lodge_id, settings?.outlet_id, user?.id, user?.lodge_id])
  const lodgeId = String(settings?.lodge_id || user?.lodge_id || '').trim()
  // Preserve the legacy cache fallback; persisted auth data is not validated by its context view.
  const actorId = String(user?.id || (/** @type {(typeof user & {user_id?:unknown})} */ (user))?.user_id || '').trim()
  const journalIntentKey = journalIntentStorageKey(localAuthority?lodgeId+':'+String(settings?.outlet_id||''):lodgeId, actorId)
  const operationScope = useCallback((key) => localAuthority
    ? `bar:${lodgeId}:${String(settings?.outlet_id || '')}:${actorId}:${key}`
    : key, [localAuthority, lodgeId, settings?.outlet_id, actorId])
  const manualApi=useMemo(()=>{if(!localAuthority)return null;try{return createLocalManualJournalApi(window.api?.barLocal,{businessId:lodgeId,outletId:String(settings?.outlet_id||''),staffId:actorId},window.localStorage)}catch{return null}},[localAuthority,lodgeId,settings?.outlet_id,actorId])
  /**
   * @template {JournalInvokeOperation} K
   * @param {K} method
   * @param {RestaurantAccountingArguments[K][0]} arg
   * @returns {Promise<unknown>}
   */
  const journalInvoke=(method,arg)=>localAuthority?manualApi.invoke(method,arg):accountingInvoke(method,arg)
  const [draftReview,setDraftReview]=useState(/** @type {ManualJournalReviewExpectedReadView|null} */ (null))
  const reviewDraft=async()=>{setBusy('draft');setError('');setDraftReview(null);try{setDraftReview(await manualApi.reviewDraft(draftId.trim()))}catch(e){setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}finally{setBusy('')}}
  const journalSubmitLock = useRef(false)
  const access=useAccess(), canManage=canAccessCapability(access,'accounting.manage'), canExport=canAccessCapability(access,'export.manage')
  const ledgerLoadRevision=useRef(0)
  const [trialBalance,setTrialBalance]=useState(/** @type {LedgerTrialBalanceExpectedReadView[]|null} */ (null))
  const [accounts,setAccounts]=useState(/** @type {LedgerAccountExpectedReadView[]} */ ([])),[workspace,setWorkspace]=useState(normalizeWorkspace()),[mappings,setMappings]=useState(/** @type {LedgerPosMappingExpectedReadView[]} */ ([]))
  const [filters,setFilters]=useState(/** @type {LedgerFiltersView} */ ({startDate:firstOfMonth(),endDate:today(),accountId:''})),[journal,setJournal]=useState(emptyJournal())
  const [mapping,setMapping]=useState(/** @type {LedgerMappingFormView} */ ({mappingType:'category',sourceKey:'',accountId:''})),[orderId,setOrderId]=useState(''),[draftId,setDraftId]=useState('')
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const [verifiedLedgerFilters,setVerifiedLedgerFilters]=useState('')
  const [journalIntent,setJournalIntent]=useState(/** @type {JournalIntentExpectedReadView|null} */ (null)),[journalRecoveryBlocked,setJournalRecoveryBlocked]=useState(false),[journalIntentScopeReadyFor,setJournalIntentScopeReadyFor]=useState('')
  const pendingJournalIntent = journalIntent?.scopeKey === journalIntentKey ? journalIntent : null
  const journalIntentScopeReady = journalIntentScopeReadyFor === journalIntentKey
  const ledgerVerified = verifiedLedgerFilters === JSON.stringify(filters)

  const load=useCallback(async()=>{const revision=++ledgerLoadRevision.current;setLoading(true);setError('');setTrialBalance(null);setVerifiedLedgerFilters('');try{if(localAuthority){if(!localLedgerApi)throw new Error('The local ledger scope could not be verified. Sign in again before continuing.');const snapshot=await localLedgerApi.loadFirstPage({from:filters.startDate,to:filters.endDate,account_code:filters.accountId||undefined});if(revision!==ledgerLoadRevision.current)return;setAccounts(snapshot.trialBalance.map((/** @type {LedgerTrialBalanceExpectedReadView} */ row)=>({id:row.account_id,code:row.code,name:row.name,is_active:true})));setWorkspace({entries:snapshot.entries,next_cursor:snapshot.next_cursor,has_more:snapshot.has_more,returned_count:snapshot.entries.length,total_count:snapshot.entries.length,complete:!snapshot.has_more,snapshot_watermark:snapshot.snapshot_watermark});setMappings(await localLedgerApi.listMappings());setTrialBalance(snapshot.trialBalance);setVerifiedLedgerFilters(JSON.stringify(filters));return}const [a,w,m,t]=await Promise.all([accountingInvoke('getAccounts'),accountingInvoke('getLedgerPage',{...filters,cursor:null,pageSize:100}),accountingInvoke('getPosMappings'),accountingInvoke('getLedger',filters)]);if(revision!==ledgerLoadRevision.current)return;setAccounts(/** @type {LedgerAccountExpectedReadView[]} */ (normalizeRows(unwrap(a,[]))));setWorkspace(normalizeWorkspace(unwrap(w,{})));setMappings(/** @type {LedgerPosMappingExpectedReadView[]} */ (normalizeRows(unwrap(m,[]))));setTrialBalance(/** @type {LedgerTrialBalanceExpectedReadView[]} */ (normalizeTrialBalanceResponse(t)));setVerifiedLedgerFilters(JSON.stringify(filters))}catch(e){if(revision===ledgerLoadRevision.current)setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}finally{if(revision===ledgerLoadRevision.current)setLoading(false)}},[filters,localAuthority,localLedgerApi])
  const loadMore=async()=>{if(!ledgerVerified||!workspace.next_cursor)return;const revision=ledgerLoadRevision.current;setBusy('page');setError('');try{if(localAuthority){if(!localLedgerApi)throw new Error('The local ledger scope could not be verified. Sign in again before continuing.');const next=await localLedgerApi.readNextPage({from:filters.startDate,to:filters.endDate,account_code:filters.accountId||undefined,cursor:workspace.next_cursor});if(next.snapshot_watermark!==workspace.snapshot_watermark)throw new Error('The ledger changed after this page was loaded. Refresh before continuing.');if(revision!==ledgerLoadRevision.current)return;setWorkspace(current=>({...current,entries:[...current.entries,...next.entries],next_cursor:next.next_cursor,has_more:next.has_more,returned_count:current.entries.length+next.entries.length,complete:!next.has_more}));return}const next=normalizeWorkspace(unwrap(await accountingInvoke('getLedgerPage',{...filters,cursor:workspace.next_cursor,pageSize:100}),{}));if(revision!==ledgerLoadRevision.current)return;setWorkspace({...next,entries:[...workspace.entries,...next.entries]})}catch(e){setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}finally{setBusy('')}}
  useEffect(()=>{load();return()=>{ledgerLoadRevision.current+=1}},[load])
  useEffect(()=>{
    setJournalIntentScopeReadyFor('')
    setDraftId('')
    setJournalRecoveryBlocked(false)
    if(!journalIntentKey){setJournalIntent(null);setJournalIntentScopeReadyFor(journalIntentKey);return}
    try{
      const restored=loadManualJournalIntent(window.localStorage,journalIntentKey,journalIntentKey)
      setJournalIntent(restored)
      if(restored)setJournal(restoreManualJournalForm(restored))
      setJournalIntentScopeReadyFor(journalIntentKey)
    }catch(e){setJournalRecoveryBlocked(true);setJournalIntentScopeReadyFor(journalIntentKey);setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}
  },[journalIntentKey])
  const totals=useMemo(()=>(trialBalance||[]).reduce((v,row)=>({debit:v.debit+Number(row.debit||0),credit:v.credit+Number(row.credit||0)}),{debit:0,credit:0}),[trialBalance])
  const journalTotals=journal.lines.reduce((v,row)=>({debit:v.debit+Number(row.debit||0),credit:v.credit+Number(row.credit||0)}),{debit:0,credit:0})
  /** @param {number} index @param {keyof JournalLineFormExpectedView} key @param {string} value */
  const setLine=(index,key,value)=>setJournal({...journal,lines:journal.lines.map((line,i)=>i===index?{...line,[key]:value}:line)})
  const addLine=()=>setJournal({...journal,lines:[...journal.lines,{accountId:'',debit:'',credit:'',memo:''}]})

  /** @param {JournalIntentExpectedReadView} intent @param {boolean} [lockHeld] */
  const submitJournalIntent=async(intent,lockHeld=false)=>{
    if(journalSubmitLock.current&&!lockHeld)return
    journalSubmitLock.current=true
    setBusy('journal');setError('');setNotice('')
    try{
      const response=unwrap(await journalInvoke('createAndSubmitManualJournal',{operationId:intent.operationId,payload:intent.payload}),{})
      // Hosted RPC values remain unvalidated; the local adapter checks its result, but this shared read view adds no guard.
      const result=/** @type {ManualJournalSubmissionExpectedReadView} */ ((/** @type {AccountingEnvelopeExpectedReadView} */ (response))?.data||response)
      const id=result?.id
      const status=result?.status
      if(!id||!['submitted','approved','posted'].includes(/** @type {string} */ (status)))throw new Error('The server returned no confirmed manual journal status. Check server status before starting another journal.')
      setDraftId(id)
      window.localStorage.removeItem(journalIntentKey)
      setJournalIntent(null)
      setJournal(emptyJournal())
      setNotice(status==='submitted'?`Journal submitted for independent approval. Draft ${id}`:`This journal already reached ${status}. Draft ${id}`)
      await load()
    }catch(e){
      const uncertain={...intent,state:'unknown'}
      try{saveManualJournalIntent(window.localStorage,journalIntentKey,uncertain);setJournalIntent(uncertain)}catch(storageError){setError(`${(/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message} The pending journal recovery record could not be updated: ${(/** @type {AccountingCaughtErrorExpectedReadView} */ (storageError)).message}`);return}
      setError(`${(/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message} Use Check server status before creating another journal.`)
    }finally{journalSubmitLock.current=false;setBusy('')}
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} e */
  const postJournal=async(e)=>{
    e.preventDefault()
    if(journalSubmitLock.current)return
    journalSubmitLock.current=true
    if(pendingJournalIntent){journalSubmitLock.current=false;setError('A manual journal is awaiting recovery. Check its server status before editing or starting another.');return}
    if(!journalIntentScopeReady){journalSubmitLock.current=false;setError('The active profile recovery check is still running. Try again in a moment.');return}
    if(journalRecoveryBlocked){journalSubmitLock.current=false;setError('A saved manual journal recovery record must be resolved before another submission.');return}
    if(!journalIntentKey){journalSubmitLock.current=false;setError('The active lodge and signed-in actor could not be confirmed; the journal was not submitted.');return}
    try{
      const payload=localAuthority?normalizeLocalManualJournal(journal):normalizeManualJournalPayload(journal)
      const operationId=window.crypto?.randomUUID?.()
      if(!operationId)throw new Error('This device cannot create a UUID recovery key; the journal was not submitted.')
      const intent=createManualJournalIntent({scopeKey:journalIntentKey,payload,operationId})
      saveManualJournalIntent(window.localStorage,journalIntentKey,intent)
      setJournalIntent(intent)
      await submitJournalIntent(intent,true)
    }catch(e2){setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e2)).message);journalSubmitLock.current=false;setBusy('')}
  }
  const checkJournalStatus=async()=>{
    if(!pendingJournalIntent||journalSubmitLock.current)return
    journalSubmitLock.current=true;setBusy('journal-status');setError('')
    try{
      const response=unwrap(await journalInvoke('getManualJournalSubmissionStatus',pendingJournalIntent.operationId),{})
      const result=(/** @type {AccountingEnvelopeExpectedReadView} */ (response))?.data||response
      const recovery=reconcileManualJournalStatus(pendingJournalIntent,result)
      if(recovery.draftId)setDraftId(recovery.draftId)
      if(recovery.terminal){
        window.localStorage.removeItem(journalIntentKey);setJournalIntent(null);setJournalRecoveryBlocked(false)
        if(recovery.status!=='rejected')setJournal(emptyJournal())
        setNotice(recovery.status==='rejected'?`The server confirms journal ${recovery.draftId} was rejected. Correct or replace the saved entry before submitting with a new operation key.`:`The server confirms journal ${recovery.draftId} is ${recovery.status}. No duplicate submission was created.`)
      }else{
        saveManualJournalIntent(window.localStorage,journalIntentKey,recovery.intent);setJournalIntent(recovery.intent)
        setNotice(recovery.draftId?`The original draft ${recovery.draftId} is ${recovery.status||'in progress'}. Retry the same saved submission to continue it.`:'No committed journal is visible yet. The original request may still arrive. Keep this recovery record and retry only the saved submission with its original operation key.')
      }
    }catch(e){setError(`Submission status could not be confirmed. Keep the saved entry and retry status check: ${(/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message}`)}
    finally{journalSubmitLock.current=false;setBusy('')}
  }

  const submitLegacyDraft=async()=>{if(!draftId.trim())return;setBusy('draft');setError('');try{const result=/** @type {ManualJournalSubmissionExpectedReadView} */ (unwrap(await accountingInvoke('submitLegacyJournal',draftId.trim()),{}));setNotice(`Legacy manual journal ${result?.id||draftId.trim()} submitted for independent approval.`)}catch(e){setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}finally{setBusy('')}}
  const approveDraft=async()=>{setBusy('draft');setError('');try{await journalInvoke('approveManualJournal',draftId.trim());setNotice('Manual journal approved. A separate posting action is now required.')}catch(e){setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}finally{setBusy('')}}
  const postDraft=async()=>{setBusy('draft');setError('');try{await journalInvoke('postManualJournal',draftId.trim());setNotice('Manual journal posted atomically and is now immutable.');await load()}catch(e){setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}finally{setBusy('')}}
  /** @param {LedgerEntryExpectedReadView} entry */
  const reverse=async(entry)=>{const reason=window.prompt('Reason for reversal (required):');if(!reason)return;setBusy(entry.id);setError('');try{await runIdempotent(operationScope(`reversal:${entry.id}`),/** @param {string} operationKey */ (operationKey)=>localAuthority?/** Local entries are rendered only after load verifies the API exists. */ (/** @type {NonNullable<typeof localLedgerApi>} */ (localLedgerApi)).reverse(entry,reason,operationKey):accountingInvoke('reverseJournal',{entryId:entry.id,reason,operationKey}));setNotice('Reversal journal posted. The original remains in the audit trail.');await load()}catch(e){if((/** @type {AccountingCaughtErrorExpectedReadView} */ (e))?.outcome==='unknown')setError(`${(/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message} Retry the same saved reversal from Manage; no duplicate journal was created.`);else setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}finally{setBusy('')}}
  /** @param {import('react').FormEvent<HTMLFormElement>} e */
  const saveMapping=async(e)=>{e.preventDefault();setBusy('mapping');setError('');try{if(localAuthority){if(!localLedgerApi)throw new Error('The local ledger scope could not be verified. Sign in again before continuing.');const current=mappings.find(row=>row.mapping_type===mapping.mappingType&&row.source_key===mapping.sourceKey);const result=await runIdempotent(operationScope(`pos-mapping:${mapping.mappingType}:${mapping.sourceKey}`),(/** @param {string} operationKey */ operationKey)=>localLedgerApi.saveMapping({...mapping,...(current?{expectedVersion:current.version}:{})},operationKey));if(result?.outcome!=='committed_local'){setNotice('');setError(result?.error?.message||result?.error?.detail||'The local authority did not save this mapping. Review the error and refresh before retrying.');return}}else{await accountingInvoke('setPosMapping',mapping)}setMapping({...mapping,sourceKey:'',accountId:''});setNotice('POS mapping saved. Future order postings use this account.');await load()}catch(e2){if((/** @type {AccountingCaughtErrorExpectedReadView} */ (e2))?.outcome==='unknown')setError(`${(/** @type {AccountingCaughtErrorExpectedReadView} */ (e2)).message} Retry the same saved mapping from Manage; do not create a replacement.`);else setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e2)).message)}finally{setBusy('')}}
  /** @param {import('react').FormEvent<HTMLFormElement>} e */
  const postOrder=async(e)=>{e.preventDefault();setBusy('order');setError('');try{let result;if(localAuthority){if(!localLedgerApi)throw new Error('The local ledger scope could not be verified. Sign in again before continuing.');result=await runIdempotent(operationScope(`pos-order:${orderId.trim()}`),(/** @param {string} operationKey */ operationKey)=>localLedgerApi.postOrder(orderId.trim(),operationKey));if(result?.outcome!=='committed_local'){setNotice('');setError(result?.error?.message||result?.error?.detail||'The local authority did not post this order. The saved order ID is unchanged; review the error before retrying.');return}}else{result=await accountingInvoke('postPosOrder',orderId.trim())}const posted=unwrap(result,{})||{};setNotice(posted?.replayed===true||result?.replayed===true?'This POS order was already posted; no duplicate journal was created.':posted?.source_type==='pos.comp_cost'||result?.result?.source_type==='pos.comp_cost'?'Comp stock cost posted to the mapped COGS and inventory accounts.':'POS order posted as one retry-safe journal.');setOrderId('');await load()}catch(e2){if((/** @type {AccountingCaughtErrorExpectedReadView} */ (e2))?.outcome==='unknown')setError(`${(/** @type {AccountingCaughtErrorExpectedReadView} */ (e2)).message} Retry the same saved posting from Manage; no duplicate journal was created.`);else setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e2)).message)}finally{setBusy('')}}
  const exportLocalLedger=async()=>{if(!localAuthority||!localLedgerApi||!canExport||!ledgerVerified)return;setBusy('export');setError('');try{const snapshot=/** @type {LocalLedgerExportSnapshotExpectedView} */ (await localLedgerApi.loadAll({from:filters.startDate,to:filters.endDate,account_code:filters.accountId||undefined}));const rows=snapshot.entries.flatMap(entry=>entry.lines.map(line=>[entry.entry_date,entry.id,entry.description,entry.source_type,entry.reference_number||'',entry.posting_key,line.account_code,line.account_name,line.debit,line.credit]));downloadLocalAccountingCsv({fileName:'bar-general-ledger',headers:['Entry date','Journal ID','Description','Source type','Reference','Operation ID','Account code','Account name','Debit','Credit'],rows});setNotice(`Downloaded ${snapshot.entries.length} complete local journal entries as CSV from snapshot ${snapshot.snapshot_watermark}.`)}catch(e){setError((/** @type {AccountingCaughtErrorExpectedReadView} */ (e)).message)}finally{setBusy('')}}

  return <AccountingPage localAuthorityReady={localAuthority} title="General ledger" description="Review the immutable journal history and trial balance for this Bar outlet." actions={<>{localAuthority&&canExport&&<AccountingButton tone="secondary" disabled={!ledgerVerified||busy!==''} busy={busy==='export'} onClick={()=>void exportLocalLedger()}>Download CSV</AccountingButton>}{!localAuthority&&<AccountingExportButton fileName="general-ledger" exportOperation="exportLedgerReport" exportArgs={[filters]} onError={setError}/>}<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15}/>Refresh</AccountingButton></>}>
    <AccountingNotice>Posted journals cannot be edited or deleted. Corrections create dated reversal journals, preserving the original evidence.</AccountingNotice>
    {localAuthority&&<AccountingNotice type="warning">Local journals, reversals, POS mappings and single-order posting use the same scoped atomic contracts. A reversal creates a new sign-negated journal and never edits the original; POS mappings and order postings use the signed-in outlet and stable retry operations.</AccountingNotice>}
    {error&&<AccountingNotice type="error">{error}</AccountingNotice>}{notice&&<AccountingNotice type="success">{notice}</AccountingNotice>}
    <AccountingPanel title="Ledger filters" className="mb-4"><div className="grid gap-3 md:grid-cols-4"><label className={labelClass}>From<input type="date" className={inputClass} value={filters.startDate} onChange={e=>setFilters({...filters,startDate:e.target.value})}/></label><label className={labelClass}>To<input type="date" className={inputClass} value={filters.endDate} onChange={e=>setFilters({...filters,endDate:e.target.value})}/></label><label className={labelClass}>Account<select className={inputClass} value={filters.accountId} onChange={e=>setFilters({...filters,accountId:e.target.value})}><option value="">All accounts</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label></div></AccountingPanel>
    {loading?<AccountingLoading/>:<div className="space-y-4">
      <AccountingPanel title="Trial balance" description={!ledgerVerified||trialBalance===null?'Trial balance unavailable. Refresh to verify the server totals.':`Debits ${money(totals.debit)} · Credits ${money(totals.credit)}`}>
        {!ledgerVerified||trialBalance===null?<EmptyState title="Trial balance could not be verified"/>:trialBalance.length===0?<EmptyState title="No posted ledger activity in this period"/>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th className="text-right">Natural balance</th></tr></thead><tbody>{trialBalance.map(r=><tr key={r.account_id} className="border-b border-slate-100"><td className="py-2"><b>{r.code}</b> — {r.name}</td><td className="text-right">{money(r.debit)}</td><td className="text-right">{money(r.credit)}</td><td className="text-right font-bold">{money(r.balance)}</td></tr>)}</tbody></table></div>}
      </AccountingPanel>
      <AccountingPanel title="Posted journals" description={!ledgerVerified ? 'Journal list unavailable. Refresh to verify this period.' : localAuthority
        ? `${workspace.entries.length} rows loaded · ${workspace.has_more ? 'more pages available' : 'complete for this period and filter'}`
        : `${workspace.returned_count||workspace.entries.length} of ${workspace.total_count||workspace.entries.length} rows · ${workspace.complete===false?'More pages available':'Complete screen population'}`}>
        {!ledgerVerified?<EmptyState title="Journal list could not be verified"/>:workspace.entries.length===0?<EmptyState title="No journals found"/>:<div className="space-y-3">{workspace.entries.map(e=><article key={e.id} className="rounded-xl border border-slate-200 p-3"><div className="flex flex-wrap justify-between gap-2"><div><b>{e.entry_date} · {e.description}</b><p className="text-xs text-slate-500">{e.source_type} · {e.reference_number||'No reference'} · Key {e.posting_key}</p></div>{canManage&&!e.reversal_of&&<AccountingButton tone="secondary" busy={busy===e.id} onClick={()=>reverse(e)}><RotateCcw size={14}/>Reverse</AccountingButton>}</div><div className="mt-3 grid gap-1">{e.lines.map(line=><div key={line.id} className="grid grid-cols-[1fr_auto_auto] gap-4 text-xs"><span>{line.account_code} — {line.account_name}</span><span>D {money(line.debit)}</span><span>C {money(line.credit)}</span></div>)}</div></article>)}</div>}
        {ledgerVerified&&workspace.has_more&&<AccountingButton tone="secondary" busy={busy==='page'} onClick={loadMore}>Load next ledger page</AccountingButton>}
      </AccountingPanel>
      {canManage&&<div className="grid gap-4 xl:grid-cols-2">
        <AccountingPanel title="Submit manual journal" description="Submission creates a draft and requires evidence; an independent authorized user must approve and post it."><form className="space-y-3" onSubmit={postJournal}><fieldset disabled={Boolean(pendingJournalIntent)||!journalIntentScopeReady} className="space-y-3"><div className="grid gap-3 sm:grid-cols-2"><label className={labelClass}>Date<input required type="date" className={inputClass} value={journal.entryDate} onChange={e=>setJournal({...journal,entryDate:e.target.value})}/></label><label className={labelClass}>Reference<input className={inputClass} value={journal.referenceNumber} onChange={e=>setJournal({...journal,referenceNumber:e.target.value})}/></label></div><label className={labelClass}>Description<input required className={inputClass} value={journal.description} onChange={e=>setJournal({...journal,description:e.target.value})}/></label><label className={labelClass}>Evidence / attachment reference<input required className={inputClass} placeholder="Receipt, approval, or document reference" value={journal.evidenceRef||''} onChange={e=>setJournal({...journal,evidenceRef:e.target.value})}/></label>{journal.lines.map((line,i)=><div key={i} className="grid gap-2 rounded-xl bg-slate-50 p-2 sm:grid-cols-[1fr_100px_100px]"><select required className={inputClass} value={line.accountId} onChange={e=>setLine(i,'accountId',e.target.value)}><option value="">Account</option>{accounts.filter(a=>a.is_active).map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select><input aria-label="Debit" placeholder="Debit" type="number" min="0" step="0.01" className={inputClass} value={line.debit} onChange={e=>setLine(i,'debit',e.target.value)}/><input aria-label="Credit" placeholder="Credit" type="number" min="0" step="0.01" className={inputClass} value={line.credit} onChange={e=>setLine(i,'credit',e.target.value)}/></div>)}<div className="flex flex-wrap items-center gap-3"><AccountingButton tone="secondary" disabled={Boolean(pendingJournalIntent)} onClick={addLine}>Add line</AccountingButton><span className={`text-xs font-bold ${journalTotals.debit===journalTotals.credit&&journalTotals.debit>0?'text-emerald-700':'text-rose-700'}`}>D {money(journalTotals.debit)} · C {money(journalTotals.credit)}</span><AccountingButton busy={busy==='journal'} disabled={Boolean(pendingJournalIntent)||journalTotals.debit!==journalTotals.credit||journalTotals.debit<=0||!journalIntentKey||journalRecoveryBlocked||!journalIntentScopeReady} type="submit"><BookOpen size={15}/>Submit journal</AccountingButton></div></fieldset></form></AccountingPanel>
        <div className="space-y-4">{pendingJournalIntent&&<AccountingPanel title="Resolve pending journal submission" description="The original normalized payload and operation UUID stay locked until the server confirms the outcome."><p className="text-sm text-slate-700">{pendingJournalIntent.payload?.description||"Manual journal"} · Operation {pendingJournalIntent.operationId} · {pendingJournalIntent.state||"status unknown"}</p><div className="mt-3 flex flex-wrap gap-2"><AccountingButton disabled={busy!==""} busy={busy==="journal-status"} onClick={checkJournalStatus}>Check server status</AccountingButton><AccountingButton disabled={busy!==""} busy={busy==="journal"} onClick={()=>submitJournalIntent(pendingJournalIntent)}>Retry original submission</AccountingButton></div></AccountingPanel>}<AccountingPanel title="Approve or post a submitted draft" description="Use the draft ID after an independent maker-checker review."><div className="flex gap-2"><input className={inputClass} placeholder="Manual journal draft UUID" value={draftId} onChange={e=>{setDraftId(e.target.value);setDraftReview(null)}}/>{localAuthority?<AccountingButton busy={busy==='draft'} onClick={reviewDraft}>Review draft</AccountingButton>:<AccountingButton busy={busy==='draft'} onClick={submitLegacyDraft}>Submit legacy draft</AccountingButton>}<AccountingButton busy={busy==='draft'} onClick={approveDraft}>Approve</AccountingButton><AccountingButton busy={busy==='draft'} onClick={postDraft}>Post</AccountingButton></div>{localAuthority&&draftReview&&draftReview.id===draftId.trim()&&<div className="mt-3 space-y-2 text-sm"><p>{draftReview.payload.entry_date} · {draftReview.payload.description} · {draftReview.status}</p><p>Evidence: {draftReview.payload.evidence_ref} · Reference: {draftReview.payload.reference_number||'None'}</p><p>Submitted by: {draftReview.created_by}</p>{draftReview.payload.lines.map((line,index)=><div key={index} className="grid grid-cols-3 gap-3"><span>{line.account_id}</span><span>D {line.debit}</span><span>C {line.credit}</span></div>)}</div>}</AccountingPanel><AccountingPanel title="POS GL mapping"><form className="grid gap-3" onSubmit={saveMapping}><label className={labelClass}>Mapping type<select className={inputClass} value={mapping.mappingType} onChange={e=>setMapping({...mapping,mappingType:e.target.value,sourceKey:e.target.value==='comp_cost'?'cogs':''})}>{(localAuthority?['category','tender','discount','tax','tips','comp_cost']:['category','tender','discount','tax','tips']).map(x=><option key={x}>{x}</option>)}</select></label>{localAuthority&&mapping.mappingType==='comp_cost'&&<p className="text-xs text-slate-600 sm:col-span-3">Complimentary-drink cost needs two local mappings before it can be posted: cogs to an expense account and inventory to an asset account. The local service checks the account types.</p>}<label className={labelClass}>Source key{localAuthority&&mapping.mappingType==='comp_cost'?<select required className={inputClass} value={mapping.sourceKey} onChange={e=>setMapping({...mapping,sourceKey:e.target.value,accountId:''})}><option value="cogs">cogs — expense</option><option value="inventory">inventory — asset</option></select>:<input required className={inputClass} placeholder="e.g. food, cash, vat" value={mapping.sourceKey} onChange={e=>setMapping({...mapping,sourceKey:e.target.value})}/>}</label><label className={labelClass}>GL account<select required className={inputClass} value={mapping.accountId} onChange={e=>setMapping({...mapping,accountId:e.target.value})}><option value="">Select</option>{accounts.filter(a=>a.is_active).map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><AccountingButton busy={busy==='mapping'} type="submit"><Link2 size={15}/>Save mapping</AccountingButton></form><p className="mt-3 text-xs text-slate-500">{mappings.length} mappings configured.</p></AccountingPanel><AccountingPanel title="Post one POS order" description="Uses the order UUID as the permanent source identity. Retries cannot duplicate it."><form className="flex gap-2" onSubmit={postOrder}><input required className={inputClass} placeholder="POS order UUID" value={orderId} onChange={e=>setOrderId(e.target.value)}/><AccountingButton busy={busy==='order'} type="submit"><Send size={15}/>Post</AccountingButton></form></AccountingPanel></div>
      </div>}
    </div>}
  </AccountingPage>
}
