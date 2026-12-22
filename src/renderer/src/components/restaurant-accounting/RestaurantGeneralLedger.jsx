import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { BookOpen, Download, Link2, RefreshCw, RotateCcw, Send } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { createManualJournalIntent, journalIntentStorageKey, loadManualJournalIntent, normalizeManualJournalPayload, reconcileManualJournalStatus, restoreManualJournalForm, saveManualJournalIntent } from './journalIntent'
import { normalizeLocalManualJournal, createLocalManualJournalApi } from './barLocalManualJournalApi.js'
import { createBarLocalGeneralLedgerApi } from './barLocalGeneralLedgerApi.js'
import { createBarLocalBalanceSheetApi } from './barLocalBalanceSheetApi.js'
import { createBarLocalAccountingApi } from './barLocalAccountingApi.js'
import { downloadLocalAccountingCsv } from './localAccountingCsv.js'
import { normalizeTrialBalanceResponse } from './trialBalanceResponse'
import { canAccessCapability } from '../../../../shared/accessControl'
import { AccountingButton, AccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage, AccountingPanel, EmptyState, accountingInvoke, firstOfMonth, inputClass, labelClass, money, runIdempotent, today, unwrap } from './RestaurantAccountingUi'
import { useAccountingPrompt } from './AccountingPromptDialog'

const emptyJournal = () => ({ entryDate: today(), description: '', referenceNumber: '', lines: [{ accountId:'',debit:'',credit:'',memo:'' },{ accountId:'',debit:'',credit:'',memo:'' }] })

// Malformed server responses (null data, missing arrays) must render as empty
// ledger state, never crash the page into the recovery screen.
const normalizeWorkspace = (value) => {
  const source = value && typeof value === 'object' ? value : {}
  return {
    ...source,
    entries: Array.isArray(source.entries)
      ? source.entries.map((entry) => ({
        ...(entry && typeof entry === 'object' ? entry : {}),
        lines: Array.isArray(entry?.lines) ? entry.lines : [],
      }))
      : [],
    trial_balance: Array.isArray(source.trial_balance) ? source.trial_balance : [],
  }
}
const normalizeRows = (value) => (Array.isArray(value) ? value : [])
const LOCAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function briefingLedgerTarget(search) {
  const params = new URLSearchParams(search)
  const date = params.get('briefingDate'), account = params.get('account'), journal = params.get('journal')
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + 'T00:00:00Z'))
    || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date
    || !account || !/^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/.test(account) || !LOCAL_UUID.test(journal || '')) return null
  return { startDate: date, endDate: date, accountId: account, journal }
}

function verifiedLocalBootstrap(result, scope) {
  const data = result?.data
  return result?.complete === true && result?.pagination?.has_more === false
    && Number.isSafeInteger(result?.snapshot_watermark) && result.snapshot_watermark >= 0
    && Array.isArray(result?.unavailable) && result.unavailable.length === 0
    && result?.scope?.business_id === scope.businessId && result?.scope?.outlet_id === scope.outletId
    && result?.scope?.actor_staff_id === scope.staffId && result?.scope?.device_id === scope.deviceId
    && result?.scope?.role === scope.role
    && data && typeof data === 'object' && !Array.isArray(data)
    && data?.business?.id === scope.businessId && data?.outlet?.id === scope.outletId
    && data?.operator?.staff_id === scope.staffId
}

export default function RestaurantGeneralLedger() {
  const location = useLocation()
  const navigate = useNavigate()
  const { user } = useAuth()
  const { settings } = useSettings()
  const isLocalBar = user?.localAuthority === true || user?.authority_mode === 'bar_local' || settings?.authority_mode === 'bar_local'
  const lodgeId = String(settings?.lodge_id || user?.lodge_id || '').trim()
  const actorId = String(user?.id || user?.user_id || '').trim()
  const localScope = useMemo(() => ({
    businessId: String(user?.lodge_id || '').trim(),
    outletId: String(settings?.outlet_id || '').trim(),
    staffId: String(user?.id || user?.user_id || '').trim(),
    deviceId: String(settings?.device_id || '').trim(),
    role: String(user?.role || '').trim()
  }), [user?.lodge_id, user?.id, user?.user_id, user?.role, settings?.outlet_id, settings?.device_id])
  const localScopeKey = JSON.stringify([localScope.businessId, localScope.outletId, localScope.staffId, localScope.deviceId, localScope.role])
  const localScopeKeyRef = useRef(localScopeKey)
  localScopeKeyRef.current = localScopeKey
  const cloudJournalIntentKey = journalIntentStorageKey(lodgeId, actorId)
  const localJournalIntentKey = isLocalBar && [localScope.businessId, localScope.outletId, localScope.staffId].every((value) => LOCAL_UUID.test(value))
    ? `bar-local:manual-journal:v1:${localScope.businessId}:${localScope.outletId}:${localScope.staffId}` : ''
  const journalIntentKey = isLocalBar ? localJournalIntentKey : cloudJournalIntentKey
  const journalSubmitLock = useRef(false)
  const access=useAccess(), canManage=canAccessCapability(access,'accounting.manage'), canApprove=canAccessCapability(access,'accounting.approve')
  const { promptText, dialog: promptDialog } = useAccountingPrompt()
  const ledgerLoadRevision=useRef(0)
  const [trialBalance,setTrialBalance]=useState(null)
  const [accounts,setAccounts]=useState([]),[workspace,setWorkspace]=useState(normalizeWorkspace()),[mappings,setMappings]=useState([])
  const [filters,setFilters]=useState(()=>isLocalBar && briefingLedgerTarget(location.search)
    ? (({startDate,endDate,accountId})=>({startDate,endDate,accountId}))(briefingLedgerTarget(location.search))
    : {startDate:firstOfMonth(),endDate:today(),accountId:''}),[journal,setJournal]=useState(emptyJournal())
  const briefingTarget = isLocalBar ? briefingLedgerTarget(location.search) : null
  useEffect(() => {
    const target = isLocalBar ? briefingLedgerTarget(location.search) : null
    if (target) setFilters({ startDate: target.startDate, endDate: target.endDate, accountId: target.accountId })
  }, [isLocalBar, location.search])
  const [closeMonth,setCloseMonth]=useState(()=>today().slice(0,7)),[closeData,setCloseData]=useState(null),[closeError,setCloseError]=useState(''),[closeBusy,setCloseBusy]=useState('')
  const [mapping,setMapping]=useState({mappingType:'category',sourceKey:'',accountId:''}),[orderId,setOrderId]=useState(''),[draftId,setDraftId]=useState('')
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const [journalIntent,setJournalIntent]=useState(null),[journalRecoveryBlocked,setJournalRecoveryBlocked]=useState(false),[journalIntentScopeReadyFor,setJournalIntentScopeReadyFor]=useState('')
  const [localScopeStatus,setLocalScopeStatus]=useState({key:'',status:'loading',error:''})
  const [reviewedDraft,setReviewedDraft]=useState(null)
  const [draftPanel,setDraftPanel]=useState({status:'',search:''})
  // A2 fencing: editable inputs (draftPanel) are kept apart from the filters
  // actually applied to the server (draftApplied). A cursor is only ever
  // issued for an applied set at a snapshot watermark, so typing a new
  // search without applying it cannot rebind an old cursor to new filters.
  const [draftApplied,setDraftApplied]=useState({status:'',search:''})
  const draftAppliedRef=useRef({status:'',search:''})
  const draftListGenerationRef=useRef(0)
  const draftReviewGenerationRef=useRef(0)
  const [draftList,setDraftList]=useState({drafts:[],next_cursor:null,has_more:false,snapshot_watermark:null})
  const draftListRef=useRef({drafts:[],next_cursor:null,has_more:false,snapshot_watermark:null})
  const [draftListBusy,setDraftListBusy]=useState(''),[draftListError,setDraftListError]=useState('')
  const pendingJournalIntent = journalIntent?.scopeKey === journalIntentKey ? journalIntent : null
  const journalIntentScopeReady = journalIntentScopeReadyFor === journalIntentKey

  useEffect(() => {
    if (!isLocalBar) { setLocalScopeStatus({key:localScopeKey,status:'not_local',error:''}); return }
    let active = true
    const fail = (message) => { if (active && localScopeKeyRef.current === localScopeKey) setLocalScopeStatus({key:localScopeKey,status:'error',error:message}) }
    setLocalScopeStatus({key:localScopeKey,status:'loading',error:''})
    if (localScope.businessId !== String(settings?.lodge_id || '').trim()
      || ![localScope.businessId,localScope.outletId,localScope.staffId,localScope.deviceId].every((value) => LOCAL_UUID.test(value))
      || !localScope.role) {
      fail('The signed-in Bar business, outlet, staff, device and role could not be verified. No cloud accounting request was made.')
      return () => { active = false }
    }
    const bridge = window.api?.barLocal
    if (typeof bridge?.query !== 'function') {
      fail('The local Bar query bridge is unavailable. No cloud accounting request was made.')
      return () => { active = false }
    }
    bridge.query('bootstrap', {}).then((result) => {
      if (!active || localScopeKeyRef.current !== localScopeKey) return
      if (!verifiedLocalBootstrap(result, localScope)) throw new Error('The authenticated local Bar bootstrap does not match this business, outlet, staff, device and role.')
      setLocalScopeStatus({key:localScopeKey,status:'verified',error:''})
    }).catch((cause) => fail(cause?.message || 'The authenticated local Bar scope could not be confirmed.'))
    return () => { active = false }
  }, [isLocalBar, localScopeKey, localScope, settings?.lodge_id])

  const localScopeVerified = isLocalBar && localScopeStatus.key === localScopeKey && localScopeStatus.status === 'verified'
  const localScopeError = isLocalBar && localScopeStatus.key === localScopeKey && localScopeStatus.status === 'error' ? localScopeStatus.error : ''
  const localReadiness = useMemo(() => {
    if (!isLocalBar) return undefined
    if (localScopeVerified) return {active:true,ready:true,source:'verified local Bar bootstrap'}
    return localScopeError ? {error:localScopeError} : null
  }, [isLocalBar, localScopeVerified, localScopeError])
  const localApis = useMemo(() => {
    if (!isLocalBar || !localScopeVerified) return {ledger:null,accounts:null,manual:null,balanceSheet:null,error:''}
    try {
      const bridge = window.api?.barLocal
      const scope = {businessId:localScope.businessId,outletId:localScope.outletId,staffId:localScope.staffId,timezone:String(settings?.timezone||'').trim()}
      return {
        ledger:createBarLocalGeneralLedgerApi(bridge, scope),
        accounts:createBarLocalAccountingApi(bridge, scope),
        manual:createLocalManualJournalApi(bridge, scope, window.localStorage),
        balanceSheet:createBarLocalBalanceSheetApi(bridge, scope),
        error:''
      }
    } catch (cause) {
      return {ledger:null,accounts:null,manual:null,balanceSheet:null,error:cause?.message || 'Local accounting adapters are unavailable.'}
    }
  }, [isLocalBar, localScopeVerified, localScopeKey])

  const load=useCallback(async()=>{
    const revision=++ledgerLoadRevision.current
    setLoading(true);setError('');setTrialBalance(null)
    try {
      if (isLocalBar) {
        if (!localScopeVerified) throw new Error(localScopeError || 'Checking the authenticated local Bar scope. No cloud accounting request was made.')
        if (localApis.error || !localApis.ledger || !localApis.accounts) throw new Error(localApis.error || 'Local accounting adapters are unavailable.')
        const filtersLocal = {from:filters.startDate,to:filters.endDate,...(filters.accountId?{account_code:filters.accountId}:{})}
        const [accountRows,ledger,mappingRows] = await Promise.all([
          localApis.accounts.list(true), localApis.ledger.loadFirstPage(filtersLocal), localApis.ledger.listMappings()
        ])
        if (revision!==ledgerLoadRevision.current || localScopeKeyRef.current!==localScopeKey) return
        setAccounts(normalizeRows(accountRows))
        setWorkspace(normalizeWorkspace({entries:ledger.entries,next_cursor:ledger.next_cursor,has_more:ledger.has_more,
          complete:!ledger.has_more,returned_count:ledger.entries.length,total_count:ledger.entries.length,snapshot_watermark:ledger.snapshot_watermark}))
        setMappings(normalizeRows(mappingRows))
        setTrialBalance(normalizeRows(ledger.trialBalance))
      } else {
        const [a,w,m,t]=await Promise.all([accountingInvoke('getAccounts'),accountingInvoke('getLedgerPage',{...filters,cursor:null,pageSize:100}),accountingInvoke('getPosMappings'),accountingInvoke('getLedger',filters)])
        if(revision!==ledgerLoadRevision.current)return
        setAccounts(normalizeRows(unwrap(a,[])));setWorkspace(normalizeWorkspace(unwrap(w,{})));setMappings(normalizeRows(unwrap(m,[])));setTrialBalance(normalizeTrialBalanceResponse(t))
      }
    } catch(e) {
      if(revision===ledgerLoadRevision.current){setError(e.message);if(isLocalBar){setAccounts([]);setWorkspace(normalizeWorkspace());setMappings([]);setTrialBalance(null)}}
    } finally {if(revision===ledgerLoadRevision.current)setLoading(false)}
  },[filters,lodgeId,actorId,isLocalBar,localScopeVerified,localScopeError,localScopeKey,localApis])
  const loadMore=async()=>{
    if(!workspace.next_cursor)return
    const revision=ledgerLoadRevision.current;setBusy('page');setError('')
    try {
      if (isLocalBar) {
        if (!localApis.ledger || !workspace.snapshot_watermark) throw new Error('The verified local ledger snapshot is unavailable. Refresh before loading more rows.')
        const next=await localApis.ledger.readNextPage({from:filters.startDate,to:filters.endDate,...(filters.accountId?{account_code:filters.accountId}:{}),cursor:workspace.next_cursor})
        if(revision!==ledgerLoadRevision.current || localScopeKeyRef.current!==localScopeKey)return
        if(next.snapshot_watermark!==workspace.snapshot_watermark)throw new Error('The local ledger changed between pages. Refresh before relying on the list.')
        const seen=new Set(workspace.entries.map(entry=>entry.id))
        if(next.entries.some(entry=>seen.has(entry.id)))throw new Error('The local ledger page repeated a journal. Refresh before relying on the list.')
        setWorkspace({...workspace,entries:[...workspace.entries,...next.entries],next_cursor:next.next_cursor,has_more:next.has_more,complete:!next.has_more,returned_count:workspace.entries.length+next.entries.length,total_count:workspace.entries.length+next.entries.length})
      } else {
        const next=normalizeWorkspace(unwrap(await accountingInvoke('getLedgerPage',{...filters,cursor:workspace.next_cursor,pageSize:100}),{}))
        if(revision!==ledgerLoadRevision.current)return
        setWorkspace({...next,entries:[...workspace.entries,...next.entries]})
      }
    } catch(e){setError(e.message)} finally{setBusy('')}
  }
  const loadDrafts=async(cursor=null,applyEdits=false)=>{
    if(!isLocalBar||!localApis.ledger){setDraftListError('The local Bar draft list is unavailable until the signed-in Bar scope is verified. No cloud accounting request was made.');return}
    // Generation fencing: every new request (search, page, post-action
    // refresh) supersedes any in-flight reply; stale replies are ignored.
    const generation=++draftListGenerationRef.current
    const applied=applyEdits?{status:draftPanel.status,search:draftPanel.search}:draftAppliedRef.current
    if(applyEdits){
      // Applying edited inputs resets the cursor: the previous applied set's
      // cursor/snapshot are discarded before the new first page is requested.
      draftAppliedRef.current=applied;setDraftApplied(applied)
      const empty={drafts:[],next_cursor:null,has_more:false,snapshot_watermark:null}
      draftListRef.current=empty;setDraftList(empty)
    }
    if(cursor&&(draftListRef.current.snapshot_watermark===null||!draftListRef.current.next_cursor||cursor!==draftListRef.current.next_cursor)){
      setDraftListError('This draft page cursor no longer belongs to the applied search. Search again before loading more drafts.')
      return
    }
    setDraftListBusy(cursor?'drafts-more':'drafts-search');setDraftListError('')
    try{
      const result=await localApis.ledger.listDrafts({status:applied.status||undefined,search:applied.search||undefined,...(cursor?{cursor}:{})})
      if(generation!==draftListGenerationRef.current||localScopeKeyRef.current!==localScopeKey)return
      if(cursor){
        if(result.snapshot_watermark!==draftListRef.current.snapshot_watermark)throw new Error('The draft list changed between pages. Search again before relying on it.')
        const seen=new Set(draftListRef.current.drafts.map(draft=>draft.id))
        if(result.drafts.some(draft=>seen.has(draft.id)))throw new Error('The draft list repeated a journal. Search again before relying on it.')
        const next={drafts:[...draftListRef.current.drafts,...result.drafts],next_cursor:result.next_cursor,has_more:result.has_more,snapshot_watermark:result.snapshot_watermark}
        draftListRef.current=next;setDraftList(next)
      }else{
        const next={drafts:result.drafts,next_cursor:result.next_cursor,has_more:result.has_more,snapshot_watermark:result.snapshot_watermark}
        draftListRef.current=next;setDraftList(next)
      }
    }catch(e){if(generation===draftListGenerationRef.current&&localScopeKeyRef.current===localScopeKey)setDraftListError(e.message)}
    finally{if(generation===draftListGenerationRef.current&&localScopeKeyRef.current===localScopeKey)setDraftListBusy('')}
  }
  useEffect(()=>{if(!isLocalBar)return;draftListGenerationRef.current+=1;draftReviewGenerationRef.current+=1;draftAppliedRef.current={status:'',search:''};setDraftApplied({status:'',search:''});setDraftPanel({status:'',search:''});const emptyDraftList={drafts:[],next_cursor:null,has_more:false,snapshot_watermark:null};draftListRef.current=emptyDraftList;setAccounts([]);setWorkspace(normalizeWorkspace());setMappings([]);setTrialBalance(null);setReviewedDraft(null);setDraftId('');setDraftList(emptyDraftList);setDraftListError('');setError('');setNotice('')},[isLocalBar,localScopeKey])
  useEffect(()=>{if(isLocalBar&&localScopeVerified&&(canManage||canApprove))loadDrafts()},[isLocalBar,localScopeVerified,canManage,canApprove,localScopeKey])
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
    }catch(e){setJournalRecoveryBlocked(true);setJournalIntentScopeReadyFor(journalIntentKey);setError(e.message)}
  },[journalIntentKey])
  const totals=useMemo(()=>(trialBalance||[]).reduce((v,row)=>({debit:v.debit+Number(row.debit||0),credit:v.credit+Number(row.credit||0)}),{debit:0,credit:0}),[trialBalance])
  const journalTotals=journal.lines.reduce((v,row)=>({debit:v.debit+Number(row.debit||0),credit:v.credit+Number(row.credit||0)}),{debit:0,credit:0})
  const setLine=(index,key,value)=>setJournal({...journal,lines:journal.lines.map((line,i)=>i===index?{...line,[key]:value}:line)})
  const addLine=()=>setJournal({...journal,lines:[...journal.lines,{accountId:'',debit:'',credit:'',memo:''}]})

  const submitJournalIntent=async(intent,lockHeld=false)=>{
    if(journalSubmitLock.current&&!lockHeld)return
    journalSubmitLock.current=true
    setBusy('journal');setError('');setNotice('')
    try{
      const response=isLocalBar
        ? await localApis.manual.invoke('createAndSubmitManualJournal',{operationId:intent.operationId,payload:intent.payload})
        : unwrap(await accountingInvoke('createAndSubmitManualJournal',{operationId:intent.operationId,payload:intent.payload}),{})
      const result=isLocalBar?response:(response?.data||response)
      const id=result?.id
      const status=result?.status
      if(!id||!['submitted','approved','posted'].includes(status))throw new Error('The server returned no confirmed manual journal status. Check server status before starting another journal.')
      setDraftId(id)
      window.localStorage.removeItem(journalIntentKey)
      setJournalIntent(null)
      setJournal(emptyJournal())
      setNotice(status==='submitted'?`Journal submitted for independent approval. Draft ${id}`:`This journal already reached ${status}. Draft ${id}`)
      await load()
      if(isLocalBar)void loadDrafts()
    }catch(e){
      const uncertain={...intent,state:'unknown'}
      try{saveManualJournalIntent(window.localStorage,journalIntentKey,uncertain);setJournalIntent(uncertain)}catch(storageError){setError(`${e.message} The pending journal recovery record could not be updated: ${storageError.message}`);return}
      setError(`${e.message} Use Check server status before creating another journal.`)
    }finally{journalSubmitLock.current=false;setBusy('')}
  }
  const postJournal=async(e)=>{
    e.preventDefault()
    if(journalSubmitLock.current)return
    journalSubmitLock.current=true
    if(pendingJournalIntent){journalSubmitLock.current=false;setError('A manual journal is awaiting recovery. Check its server status before editing or starting another.');return}
    if(!journalIntentScopeReady){journalSubmitLock.current=false;setError('The active profile recovery check is still running. Try again in a moment.');return}
    if(journalRecoveryBlocked){journalSubmitLock.current=false;setError('A saved manual journal recovery record must be resolved before another submission.');return}
    if(!journalIntentKey){journalSubmitLock.current=false;setError('The active lodge and signed-in actor could not be confirmed; the journal was not submitted.');return}
    try{
      const payload=isLocalBar?normalizeLocalManualJournal(journal):normalizeManualJournalPayload(journal)
      const operationId=window.crypto?.randomUUID?.()
      if(!operationId)throw new Error('This device cannot create a UUID recovery key; the journal was not submitted.')
      const intent=createManualJournalIntent({scopeKey:journalIntentKey,payload,operationId})
      saveManualJournalIntent(window.localStorage,journalIntentKey,intent)
      setJournalIntent(intent)
      await submitJournalIntent(intent,true)
    }catch(e2){setError(e2.message);journalSubmitLock.current=false;setBusy('')}
  }
  const checkJournalStatus=async()=>{
    if(!pendingJournalIntent||journalSubmitLock.current)return
    journalSubmitLock.current=true;setBusy('journal-status');setError('')
    try{
      const response=isLocalBar
        ? await localApis.manual.invoke('getManualJournalSubmissionStatus',pendingJournalIntent.operationId)
        : unwrap(await accountingInvoke('getManualJournalSubmissionStatus',pendingJournalIntent.operationId),{})
      const result=isLocalBar?response:(response?.data||response)
      const recovery=reconcileManualJournalStatus(pendingJournalIntent,result)
      if(recovery.draftId)setDraftId(recovery.draftId)
      if(recovery.terminal){
        window.localStorage.removeItem(journalIntentKey);setJournalIntent(null);setJournalRecoveryBlocked(false)
        if(recovery.status!=='rejected')setJournal(emptyJournal())
        setNotice(recovery.status==='rejected'?`The server confirms journal ${recovery.draftId} was rejected. Correct or replace the saved entry before submitting with a new operation key.`:`The server confirms journal ${recovery.draftId} is ${recovery.status}. No duplicate submission was created.`)
        if(isLocalBar)void loadDrafts()
      }else{
        saveManualJournalIntent(window.localStorage,journalIntentKey,recovery.intent);setJournalIntent(recovery.intent)
        setNotice(recovery.draftId?`The original draft ${recovery.draftId} is ${recovery.status||'in progress'}. Retry the same saved submission to continue it.`:'No committed journal is visible yet. The original request may still arrive. Keep this recovery record and retry only the saved submission with its original operation key.')
      }
    }catch(e){setError(`Submission status could not be confirmed. Keep the saved entry and retry status check: ${e.message}`)}
    finally{journalSubmitLock.current=false;setBusy('')}
  }

  const reviewDraft=async(idArg)=>{
    const id=String(idArg??draftId).trim();if(!id)return
    const generation=++draftReviewGenerationRef.current
    if(idArg!==undefined)setDraftId(id)
    setBusy('draft-review');setError('');setNotice('')
    try{
      if(!isLocalBar)throw new Error('Use the cloud journal review workflow for this business.')
      const draft=await localApis.manual.reviewDraft(id)
      if(generation!==draftReviewGenerationRef.current||localScopeKeyRef.current!==localScopeKey)return
      setReviewedDraft(draft)
      setNotice(`Journal ${draft.id} loaded from this outlet for review.`)
    }catch(e){if(generation===draftReviewGenerationRef.current&&localScopeKeyRef.current===localScopeKey){setReviewedDraft(null);setError(e.message)}}finally{if(generation===draftReviewGenerationRef.current)setBusy('')}
  }
  const selectDraft=async(draft)=>{
    setDraftId(draft.id);setReviewedDraft(null)
    await reviewDraft(draft.id)
  }
  const approveDraft=async()=>{
    const id=draftId.trim();setBusy('draft');setError('');setNotice('')
    try{
      if(isLocalBar){
        // A2: re-read the actual draft immediately before acting; a cached
        // review may be stale (status/version changed by another operator).
        draftReviewGenerationRef.current+=1
        const fresh=await localApis.manual.reviewDraft(id)
        setReviewedDraft(fresh)
        if(fresh.status!=='submitted')throw new Error('This journal is no longer submitted, so it cannot be approved. Refresh the draft list before continuing.')
        if(fresh.created_by===localScope.staffId)throw new Error('The person who created this journal cannot approve it.')
        const result=await localApis.manual.invoke('approveManualJournal',id)
        setReviewedDraft(null);setNotice(`Journal ${result.id} approved independently. Posting is a separate step.`)
      }else{
        await accountingInvoke('approveManualJournal',id)
        setNotice('Manual journal approved. A separate posting action is now required.')
      }
      await load()
      if(isLocalBar)void loadDrafts()
    }catch(e){setError(e.message)}finally{setBusy('')}
  }
  const postDraft=async()=>{
    const id=draftId.trim();setBusy('draft');setError('');setNotice('')
    try{
      if(isLocalBar){
        // A2: re-read the actual draft immediately before posting.
        draftReviewGenerationRef.current+=1
        const fresh=await localApis.manual.reviewDraft(id)
        setReviewedDraft(fresh)
        if(fresh.status!=='approved')throw new Error('This journal is not approved, so it cannot be posted. Refresh the draft list before continuing.')
        const result=await localApis.manual.invoke('postManualJournal',id)
        setReviewedDraft(null);setNotice(`Journal ${result.id} posted atomically and is immutable.`)
      }else{
        await accountingInvoke('postManualJournal',id)
        setNotice('Manual journal posted atomically and is now immutable.')
      }
      await load()
      if(isLocalBar)void loadDrafts()
    }catch(e){setError(e.message)}finally{setBusy('')}
  }
  const reverse=async(entry)=>{
    const reason=isLocalBar?await promptText({kind:'text',title:'Reverse journal',label:'Reason for reversal (required)',confirmLabel:'Continue'}):window.prompt('Reason for reversal (required):');if(!reason)return
    // F11: local reversals need an independent accounting.approve approval
    // (a different operator). Approving your own reversal is refused by the server.
    const approverPin=isLocalBar?await promptText({kind:'pin',title:'Approver PIN',label:'Approver PIN (a different operator with accounting.approve)',confirmLabel:'Post reversal'}):null
    if(isLocalBar&&!approverPin)return
    setBusy(entry.id);setError('');setNotice('')
    try{
      if(isLocalBar){
        const result=await localApis.ledger.reverse(entry,reason,`reversal:${entry.id}`,approverPin)
        if(result?.outcome!=='committed_local')throw new Error(result?.error?.message||'The local reversal result is unresolved. Retry the same saved reversal before continuing.')
      }else{
        await runIdempotent(`reversal:${entry.id}`,operationKey=>accountingInvoke('reverseJournal',{entryId:entry.id,reason,operationKey}))
      }
      setNotice('Reversal journal posted. The original remains in the audit trail.');await load()
    }catch(e){setError(e.message)}finally{setBusy('')}
  }
  const localMappingAccountIsAllowed=(account)=>{
    if(!account?.is_active)return false
    if(!isLocalBar)return true
    const type=String(account.account_type||account.type||'').toLowerCase()
    if(mapping.mappingType==='comp_cost')return Boolean(mapping.sourceKey)&&type===(mapping.sourceKey==='cogs'?'expense':'asset')
    if(mapping.mappingType==='discount'&&mapping.sourceKey.trim().toLowerCase()==='comp')return type==='revenue'
    return true
  }
  const saveMapping=async(e)=>{
    e.preventDefault()
    if(!isLocalBar&&mapping.mappingType==='comp_cost'){setError('Comp-cost mappings are only available in the local Bar ledger.');return}
    setBusy('mapping');setError('');setNotice('')
    try{
      if(isLocalBar){
        const existing=mappings.find(row=>row.mappingType===mapping.mappingType&&row.sourceKey===mapping.sourceKey)
        const result=await localApis.ledger.saveMapping({...mapping,expectedVersion:existing?.version},`mapping:${mapping.mappingType}:${mapping.sourceKey}`)
        if(result?.outcome!=='committed_local')throw new Error('The local mapping result is unresolved. Retry this same mapping before creating another.')
      }else{
        await accountingInvoke('setPosMapping',mapping)
      }
      setMapping({...mapping,sourceKey:'',accountId:''});setNotice('POS mapping saved. Future order postings use this account.');await load()
    }catch(e2){setError(e2.message)}finally{setBusy('')}
  }
  const postOrder=async(e)=>{
    e.preventDefault();setBusy('order');setError('');setNotice('')
    try{
      let result
      if(isLocalBar){
        // F11: creating a new POS journal consumes an independent approval;
        // posting an already-journalled sale adopts it without one, but the
        // till cannot know that beforehand, so approval is requested first.
        const approverPin=await promptText({kind:'pin',title:'Approver PIN',label:'Approver PIN (a different operator with accounting.approve)',confirmLabel:'Post order'})
        if(!approverPin)return
        result=await localApis.ledger.postOrder(orderId.trim(),`pos-order:${orderId.trim()}`,approverPin)
        if(result?.outcome!=='committed_local')throw new Error('The local POS order posting is unresolved. Retry the same saved order before continuing.')
      }else result=await accountingInvoke('postPosOrder',orderId.trim())
      const replayed=isLocalBar?(result?.replayed===true||result?.result?.replayed===true):unwrap(result,{})?.replayed===true
      setNotice(replayed?'This POS order was already posted; no duplicate journal was created.':'POS order posted as one retry-safe journal.');setOrderId('');await load()
    }catch(e2){setError(e2.message)}finally{setBusy('')}
  }
  const exportLocalLedger=async()=>{
    if(!isLocalBar||!localApis.ledger)return
    setBusy('export');setError('')
    try{
      const localFilters={from:filters.startDate,to:filters.endDate,...(filters.accountId?{account_code:filters.accountId}:{})}
      const [all,first]=await Promise.all([localApis.ledger.loadAll(localFilters),localApis.ledger.loadFirstPage(localFilters)])
      if(localScopeKeyRef.current!==localScopeKey)throw new Error('The Bar session changed while the export was being prepared. Sign in to the intended outlet and retry.')
      if(all.snapshot_watermark!==first.snapshot_watermark)throw new Error('The ledger changed while the export was being prepared. Refresh and export again.')
      const rows=all.entries.flatMap(entry=>entry.lines.map(line=>[entry.entry_date,entry.id,entry.description,entry.source_type||'',entry.reference_number||'',line.account_code,line.account_name,line.debit,line.credit,line.description||'']))
      downloadLocalAccountingCsv({fileName:'bar-general-ledger',headers:['Date','Journal ID','Description','Source','Reference','Account code','Account name','Debit','Credit','Line description'],rows})
      setNotice(`Exported ${rows.length} verified ledger lines from local snapshot ${all.snapshot_watermark}.`)
    }catch(e){setError(e.message)}finally{setBusy('')}
  }

  const recheckClose=async()=>{
    if(!localApis.balanceSheet){setCloseError('Local period-close service is unavailable.');return}
    setCloseBusy('recheck');setCloseError('')
    try{setCloseData(await localApis.balanceSheet.getPeriodClose(closeMonth))}
    catch(e){setCloseError(e?.message||'The period-close checklist could not be loaded.')}
    finally{setCloseBusy('')}
  }
  const prepareClose=async()=>{
    if(!localApis.balanceSheet||!canManage){setCloseError('Preparing close evidence needs the local accounting management permission.');return}
    setCloseBusy('prepare');setCloseError('')
    try{await localApis.balanceSheet.preparePeriodClose(closeMonth);setCloseData(await localApis.balanceSheet.getPeriodClose(closeMonth))}
    catch(e){setCloseError(e?.message||'Close evidence could not be prepared.')}
    finally{setCloseBusy('')}
  }
  const closeBlockerText=(blocker)=>{
    const code=typeof blocker==='string'?blocker:String(blocker?.code||'')
    const message=typeof blocker==='string'?blocker:String(blocker?.message||blocker?.detail||'')
    const guidance={duplicate_duplicate_journal:'Resolve the duplicate journal evidence in the journal review before preparing close.',unresolved_duplicate:'An unresolved duplicate needs a reviewed resolution before close.',drawer_open:'Close the shared drawer period in Cash & close first.',bank_unreconciled:'Reconcile the bank statement lines for this period first.',draft_journal:'A draft journal is still awaiting approval — approve or reject it first.',missing_cost_evidence:'POS cost evidence is incomplete for this period; review stock costing before close.'}[code]
    return message||code ? `${message||code}${guidance?` — ${guidance}`:''}` : 'Blocking — no guidance available yet for this code.'
  }

  return <AccountingPage title="General ledger" description="Review immutable journals, submit balanced manual entries for independent approval, reverse mistakes, and post individual POS orders using explicit revenue, tender, tax, discount, and tip mappings." localReadiness={localReadiness} actions={<>{isLocalBar?<AccountingButton tone="secondary" busy={busy==='export'} disabled={!localScopeVerified} onClick={exportLocalLedger}><Download size={15}/>Export CSV</AccountingButton>:<AccountingExportButton fileName="general-ledger" exportOperation="exportLedgerReport" exportArgs={[filters]} onError={setError}/>}<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15}/>Refresh</AccountingButton></>}>
    <AccountingNotice>Posted journals cannot be edited or deleted. Corrections create dated reversal journals, preserving the original evidence.</AccountingNotice>
    {isLocalBar&&<AccountingNotice>Local Bar exports are prepared from a complete, outlet-scoped database snapshot. Cloud Restaurant exports keep their existing service workflow.</AccountingNotice>}
    {error&&<AccountingNotice type="error">{error}</AccountingNotice>}{notice&&<AccountingNotice type="success">{notice}</AccountingNotice>}
    <AccountingPanel title="Ledger filters" className="mb-4"><div className="grid gap-3 md:grid-cols-4"><label className={labelClass}>From<input type="date" className={inputClass} value={filters.startDate} onChange={e=>setFilters({...filters,startDate:e.target.value})}/></label><label className={labelClass}>To<input type="date" className={inputClass} value={filters.endDate} onChange={e=>setFilters({...filters,endDate:e.target.value})}/></label><label className={labelClass}>Account<select className={inputClass} value={filters.accountId} onChange={e=>setFilters({...filters,accountId:e.target.value})}><option value="">All accounts</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label></div></AccountingPanel>
    {isLocalBar&&localApis.balanceSheet&&<AccountingPanel title="Period close checklist" description="Read-only server assessment for one accounting month. Recheck re-runs it; preparing records evidence and never closes the period by itself. Final close recomputes under lock." className="mb-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className={labelClass}>Accounting month<input type="month" className={inputClass} value={closeMonth} onChange={e=>{setCloseMonth(e.target.value);setCloseData(null)}}/></label>
        <AccountingButton tone="secondary" busy={closeBusy==='recheck'} disabled={!/^\d{4}-(0[1-9]|1[0-2])$/.test(closeMonth)} onClick={recheckClose}>Recheck</AccountingButton>
        {canManage&&<AccountingButton busy={closeBusy==='prepare'} disabled={!/^\d{4}-(0[1-9]|1[0-2])$/.test(closeMonth)||closeData?.status==='closed'} onClick={prepareClose}>Prepare evidence</AccountingButton>}
      </div>
      {closeError&&<AccountingNotice type="error">{closeError}</AccountingNotice>}
      {closeData&&<div className="mt-3 space-y-2 text-sm">
        <p>Status: <b>{closeData.status}</b> · version {closeData.version}{closeData.checklist&&closeData.current_assessment?.checklist_hash&&closeData.checklist.checklist_hash!==closeData.current_assessment.checklist_hash?' · Evidence changed since preparation — re-prepare before close.':''}</p>
        <ul className="list-disc pl-5">{(closeData.current_assessment?.checks||[]).map((check,index)=>{const label=typeof check==='string'?check:String(check?.label||check?.code||check?.name||'Check');const passed=typeof check==='string'?null:(check?.passed??check?.ok??check?.status==='pass');const detail=typeof check==='string'?'':String(check?.detail||check?.message||'');return <li key={index}>{passed===true?'✓':passed===false?'✗':'•'} {label}{detail?` — ${detail}`:''}</li>})}</ul>
        {(closeData.current_assessment?.blockers||[]).length>0&&<div><b>Blockers:</b><ul className="list-disc pl-5">{closeData.current_assessment.blockers.map((blocker,index)=><li key={index}>{closeBlockerText(blocker)}</li>)}</ul></div>}
        {closeData.current_assessment?.ready===false&&<p className="font-semibold text-rose-700">Not ready to close yet.</p>}
        {closeData.current_assessment?.ready===true&&closeData.status!=='closed'&&<p className="font-semibold text-emerald-700">Checklist is ready. Close it from the Balance sheet close flow with independent approval.</p>}
      </div>}
    </AccountingPanel>}
    {loading?<AccountingLoading/>:<div className="space-y-4">
      <AccountingPanel title="Trial balance" description={trialBalance===null?'Trial balance unavailable. Refresh to verify the server totals.':`Debits ${money(totals.debit)} · Credits ${money(totals.credit)}`}>
        {trialBalance===null?<EmptyState title="Trial balance could not be verified"/>:trialBalance.length===0?<EmptyState title="No posted ledger activity in this period"/>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th className="text-right">Natural balance</th></tr></thead><tbody>{trialBalance.map(r=><tr key={r.account_id} className="border-b border-slate-100"><td className="py-2"><b>{r.code}</b> — {r.name}</td><td className="text-right">{money(r.debit)}</td><td className="text-right">{money(r.credit)}</td><td className="text-right font-bold">{money(r.balance)}</td></tr>)}</tbody></table></div>}
      </AccountingPanel>
      {briefingTarget&&<AccountingPanel title="Briefing source journal" description={`Journal ${briefingTarget.journal} · ${briefingTarget.startDate} · Account ${briefingTarget.accountId}`}>
        <AccountingButton tone="secondary" onClick={()=>navigate('/hpos/manage')}>Back to daily briefing</AccountingButton>
        {workspace.entries.filter(entry=>entry.id===briefingTarget.journal).map(entry=><div key={entry.id}>
          <p className="font-semibold">{entry.entry_date} · {entry.source_type} · {entry.reference_number||entry.source_id}</p>
          {entry.lines.map(line=><p key={line.id} className="text-sm">{line.account_code} — {line.account_name} · Debit {line.debit} · Credit {line.credit}</p>)}
        </div>)}
        {!workspace.entries.some(entry=>entry.id===briefingTarget.journal)&&<p className="text-sm">The source journal is outside the loaded page. Load the next ledger page to continue reviewing.</p>}
      </AccountingPanel>}
      <AccountingPanel title="Posted journals" description={`${workspace.returned_count||workspace.entries.length} of ${workspace.total_count||workspace.entries.length} rows · ${workspace.complete===false?'More pages available':'Complete screen population'}`}>
        {workspace.entries.length===0?<EmptyState title="No journals found"/>:<div className="space-y-3">{workspace.entries.map(e=><article key={e.id} className="rounded-xl border border-slate-200 p-3"><div className="flex flex-wrap justify-between gap-2"><div><b>{e.entry_date} · {e.description}</b><p className="text-xs text-slate-500">{e.source_type} · {e.reference_number||'No reference'} · Key {e.posting_key}</p></div>{canManage&&!e.reversal_of&&(!isLocalBar||e.source_type==='manual.approved')?<AccountingButton tone="secondary" busy={busy===e.id} onClick={()=>reverse(e)}><RotateCcw size={14}/>Reverse</AccountingButton>:(isLocalBar&&e.source_type!=='manual.approved'&&<span className="text-xs text-slate-500">Source journal — correct via its sale/purchase workflow</span>)}</div><div className="mt-3 grid gap-1">{e.lines.map(line=><div key={line.id} className="grid grid-cols-[1fr_auto_auto] gap-4 text-xs"><span>{line.account_code} — {line.account_name}</span><span>D {money(line.debit)}</span><span>C {money(line.credit)}</span></div>)}</div></article>)}</div>}
        {workspace.has_more&&<AccountingButton tone="secondary" busy={busy==='page'} onClick={loadMore}>Load next ledger page</AccountingButton>}
      </AccountingPanel>
      {canManage&&<AccountingPanel title="Submit manual journal" description="Submission creates a local, immutable draft; another authorized user must review, approve and post it."><form className="space-y-3" onSubmit={postJournal}><fieldset disabled={Boolean(pendingJournalIntent)||!journalIntentScopeReady} className="space-y-3"><div className="grid gap-3 sm:grid-cols-2"><label className={labelClass}>Date<input required type="date" className={inputClass} value={journal.entryDate} onChange={e=>setJournal({...journal,entryDate:e.target.value})}/></label><label className={labelClass}>Reference<input className={inputClass} value={journal.referenceNumber} onChange={e=>setJournal({...journal,referenceNumber:e.target.value})}/></label></div><label className={labelClass}>Description<input required className={inputClass} value={journal.description} onChange={e=>setJournal({...journal,description:e.target.value})}/></label><label className={labelClass}>Evidence / attachment reference<input required className={inputClass} placeholder="Receipt, approval, or document reference" value={journal.evidenceRef||''} onChange={e=>setJournal({...journal,evidenceRef:e.target.value})}/></label>{journal.lines.map((line,i)=><div key={i} className="grid gap-2 rounded-xl bg-slate-50 p-2 sm:grid-cols-[1fr_100px_100px]"><select required className={inputClass} value={line.accountId} onChange={e=>setLine(i,'accountId',e.target.value)}><option value="">Account</option>{accounts.filter(a=>a.is_active).map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select><input aria-label="Debit" placeholder="Debit" inputMode="decimal" className={inputClass} value={line.debit} onChange={e=>setLine(i,'debit',e.target.value)}/><input aria-label="Credit" placeholder="Credit" inputMode="decimal" className={inputClass} value={line.credit} onChange={e=>setLine(i,'credit',e.target.value)}/></div>)}<div className="flex flex-wrap items-center gap-3"><AccountingButton tone="secondary" disabled={Boolean(pendingJournalIntent)} onClick={addLine}>Add line</AccountingButton><span className={`text-xs font-bold ${journalTotals.debit===journalTotals.credit&&journalTotals.debit>0?'text-emerald-700':'text-rose-700'}`}>D {money(journalTotals.debit)} · C {money(journalTotals.credit)}</span><AccountingButton busy={busy==='journal'} disabled={Boolean(pendingJournalIntent)||journalTotals.debit!==journalTotals.credit||journalTotals.debit<=0||!journalIntentKey||journalRecoveryBlocked||!journalIntentScopeReady} type="submit"><BookOpen size={15}/>Submit journal</AccountingButton></div></fieldset></form></AccountingPanel>}
      {pendingJournalIntent&&<AccountingPanel title="Resolve pending journal submission" description={isLocalBar?"The original normalized payload and operation UUID stay locked until the local authority confirms the outcome.":"The original normalized payload and operation UUID stay locked until the server confirms the outcome."}><p className="text-sm text-slate-700">{pendingJournalIntent.payload?.description||"Manual journal"} · Operation {pendingJournalIntent.operationId} · {pendingJournalIntent.state||"status unknown"}</p><div className="mt-3 flex flex-wrap gap-2"><AccountingButton disabled={busy!==""} busy={busy==="journal-status"} onClick={checkJournalStatus}>{isLocalBar?"Check local status":"Check server status"}</AccountingButton><AccountingButton disabled={busy!==""} busy={busy==="journal"} onClick={()=>submitJournalIntent(pendingJournalIntent)}>Retry original submission</AccountingButton></div></AccountingPanel>}
      {/* A2: accounting.manual_journal_drafts (migration 0261) lists scoped
          draft summaries with status/search filters; selecting one loads the
          exact draft through reviewDraft below. The typed draft UUID review
          stays as a fallback in the panel after this one. */}
      {isLocalBar&&(canManage||canApprove)&&<AccountingPanel title="Pending manual journals" description="Manual journals submitted in this outlet. Search by receipt reference, evidence, description or linked source (e.g. a POS sale), then load one to review it. The creator cannot approve it, and posting stays a separate step." className="mb-0">
        <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();loadDrafts(null,true)}}>
          <label className={labelClass}>Status<select className={inputClass} value={draftPanel.status} onChange={e=>setDraftPanel({...draftPanel,status:e.target.value})}><option value="">Pending (submitted &amp; approved)</option><option value="submitted">Submitted</option><option value="approved">Approved</option><option value="posted">Posted</option></select></label>
          <label className={labelClass}>Reference, evidence, description or source<input className={inputClass} placeholder="Search journals" value={draftPanel.search} onChange={e=>setDraftPanel({...draftPanel,search:e.target.value})}/></label>
          <AccountingButton type="submit" tone="secondary" busy={draftListBusy==='drafts-search'} disabled={!localApis.ledger}><RefreshCw size={15}/>Search drafts</AccountingButton>
        </form>
        {draftListError&&<AccountingNotice type="error">{draftListError}</AccountingNotice>}
        {draftListBusy==='drafts-search'&&draftList.drafts.length===0?<AccountingLoading/>:draftList.drafts.length===0?<EmptyState title="No manual journals found"/>:<div className="mt-3 space-y-2">{draftList.drafts.map(draft=><article key={draft.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3"><div><b>{draft.entry_date||'No entry date'} · {draft.description||'Manual journal'}</b><p className="text-xs text-slate-500">{draft.status} · version {draft.version} · Ref {draft.reference_number||'No reference'} · Evidence {draft.evidence_ref||'No evidence reference'}{draft.source_id?` · Source ${draft.source_type?`${draft.source_type} `:''}${draft.source_id}`:''} · created by {draft.created_by===localScope.staffId?'you':'another staff member'}{draft.approved_by?` · approved by ${draft.approved_by===localScope.staffId?'you':'another staff member'}`:''} · {draft.created_at}</p></div><AccountingButton tone="secondary" busy={busy==='draft-review'&&draftId===draft.id} disabled={busy==='draft-review'} onClick={()=>selectDraft(draft)}>Load to review</AccountingButton></article>)}</div>}
        {draftList.has_more&&<div className="mt-3"><AccountingButton tone="secondary" busy={draftListBusy==='drafts-more'} disabled={Boolean(draftListBusy)} onClick={()=>loadDrafts(draftList.next_cursor)}>Load more drafts</AccountingButton></div>}
      </AccountingPanel>}
      {(isLocalBar?canManage||canApprove:canManage)&&<AccountingPanel title={isLocalBar?'Review, approve or post a journal':'Approve or post a submitted draft'} description={isLocalBar?'Load the exact outlet draft before approval. The creator cannot approve it, and posting stays separate.':'Use the draft ID after an independent maker-checker review.'}>
        <div className="flex flex-wrap gap-2"><input className={inputClass} placeholder="Manual journal draft UUID" value={draftId} onChange={e=>{setDraftId(e.target.value);if(reviewedDraft?.id!==e.target.value.trim())setReviewedDraft(null)}}/>
          {isLocalBar?<AccountingButton tone="secondary" busy={busy==='draft-review'} disabled={!draftId.trim()} onClick={()=>reviewDraft()}>Review draft</AccountingButton>:<AccountingButton busy={busy==='draft'} disabled title="Legacy hosted draft submission was retired. Create journals with the form above, then approve and post here.">Submit legacy draft</AccountingButton>}
          <AccountingButton busy={busy==='draft'} disabled={isLocalBar&&(!canApprove||reviewedDraft?.id!==draftId.trim()||reviewedDraft?.created_by===localScope.staffId)} onClick={approveDraft}>Approve</AccountingButton>
          <AccountingButton busy={busy==='draft'} disabled={isLocalBar&&(!canManage||reviewedDraft?.id!==draftId.trim()||reviewedDraft?.status!=='approved')} onClick={postDraft}>Post</AccountingButton>
        </div>
        {isLocalBar&&reviewedDraft?.id===draftId.trim()&&<div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"><p className="font-bold">{reviewedDraft.status} · {reviewedDraft.payload?.entry_date} · created by {reviewedDraft.created_by===localScope.staffId?'you':'another staff member'}</p><p className="mt-1">{reviewedDraft.payload?.description} · Evidence: {reviewedDraft.payload?.evidence_ref}</p><div className="mt-2 space-y-1">{reviewedDraft.payload?.lines?.map((line,index)=><p key={`${reviewedDraft.id}:${index}`} className="text-xs">{line.account_id} · Debit {line.debit} · Credit {line.credit} · {line.memo||''}</p>)}</div></div>}
      </AccountingPanel>}
      {canManage&&<div className="grid gap-4 xl:grid-cols-2"><AccountingPanel title="POS GL mapping"><form className="grid gap-3" onSubmit={saveMapping}><label className={labelClass}>Mapping type<select className={inputClass} value={mapping.mappingType} onChange={e=>setMapping({...mapping,mappingType:e.target.value,sourceKey:'',accountId:''})}>{['category','tender','discount','tax','tips',...(isLocalBar?['comp_cost']:[])].map(x=><option key={x}>{x}</option>)}</select></label><label className={labelClass}>{mapping.mappingType==='comp_cost'?'Cost source':'Source key'}{isLocalBar&&mapping.mappingType==='comp_cost'?<select required className={inputClass} value={mapping.sourceKey} onChange={e=>setMapping({...mapping,sourceKey:e.target.value,accountId:''})}><option value="">Select cost source</option><option value="cogs">COGS — expense for the consumed stock cost</option><option value="inventory">Inventory — asset account for stock reduction</option></select>:<input required className={inputClass} placeholder="e.g. food, cash, vat" value={mapping.sourceKey} onChange={e=>setMapping({...mapping,sourceKey:e.target.value})}/>}</label><label className={labelClass}>GL account<select required className={inputClass} value={mapping.accountId} onChange={e=>setMapping({...mapping,accountId:e.target.value,expectedVersion:mappings.find(row=>row.mappingType===mapping.mappingType&&row.sourceKey===mapping.sourceKey)?.version})}><option value="">Select</option>{accounts.filter(localMappingAccountIsAllowed).map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>{isLocalBar&&mapping.mappingType==='comp_cost'&&<p className="text-xs text-slate-500">Choose an existing active expense account for COGS or asset account for inventory. No account code or default is invented.</p>}{isLocalBar&&mapping.mappingType==='discount'&&mapping.sourceKey.trim().toLowerCase()==='comp'&&<><p className="text-xs text-slate-500">Use an existing revenue-type account for Sales Discounts. The local Bar posts the full menu value as a contra-revenue discount, separately from frozen stock cost in COGS. The item&apos;s mapped revenue account must be a different account; the server checks both mappings before posting. If you do not have a Sales Discounts account, create a revenue account in Chart of Accounts first.</p><AccountingButton tone="secondary" type="button" onClick={()=>{window.location.hash='/restaurant/chart-of-accounts'}}>Open Chart of Accounts</AccountingButton></>}<AccountingButton busy={busy==='mapping'} type="submit"><Link2 size={15}/>Save mapping</AccountingButton></form><p className="mt-3 text-xs text-slate-500">{mappings.length} mappings configured.</p>{isLocalBar&&mappings.length>0&&<ul className="mt-3 space-y-1 text-xs text-slate-600">{mappings.map(row=><li key={row.id}>{row.mappingType} · {row.sourceKey} → {row.account_code} · v{row.version}</li>)}</ul>}</AccountingPanel><AccountingPanel title="Post one POS order" description="Uses the original sale UUID as its permanent source identity. Local retries reuse the same saved operation."><form className="flex flex-wrap gap-2" onSubmit={postOrder}><input required className={inputClass} placeholder="POS order UUID" value={orderId} onChange={e=>setOrderId(e.target.value)}/><AccountingButton busy={busy==='order'} type="submit"><Send size={15}/>Post</AccountingButton></form></AccountingPanel></div>}
    </div>}{promptDialog}
  </AccountingPage>
}
