import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { RefreshCw } from 'lucide-react'
import { AccountingButton, AccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage, AccountingPanel, EmptyState, accountingInvoke, firstOfMonth, inputClass, labelClass, money, runIdempotent, today, unwrap } from './RestaurantAccountingUi'
import { useAccess } from '../../app-context'
import { useLocalAccountingScope } from './RestaurantAccountingUi'
import { createBarLocalBalanceSheetApi } from './barLocalBalanceSheetApi.js'
import { useAccountingPrompt } from './AccountingPromptDialog'
import { canAccessCapability } from '../../../../shared/accessControl'

import { downloadLocalAccountingCsv } from './localAccountingCsv.js'
function Rows({rows,valueKey='balance'}){return rows?.length?<div className="divide-y divide-slate-100">{rows.map(r=><div key={r.id||r.account_id} className="flex justify-between gap-4 py-2 text-sm"><span><b>{r.code}</b> — {r.name}{!r.is_active&&<small className="ml-2 text-slate-400">(inactive)</small>}</span><b>{money(r[valueKey])}</b></div>)}</div>:<EmptyState title="No activity"/>}
export default function RestaurantBalanceSheet(){
 const location=useLocation()
 const access=useAccess(),canClose=canAccessCapability(access,'accounting.close')
 const local=useLocalAccountingScope()
 const localApi=useMemo(()=>{ if(!local.isLocalBar||!local.localScopeVerified) return null; try{ return createBarLocalBalanceSheetApi(window.api.barLocal, local.localScope) }catch{ return null } },[local.isLocalBar,local.localScopeVerified,local.localScopeKey])
 const {promptText,dialog:promptDialog}=useAccountingPrompt()
 const periodOf=(d)=>String(d?.startDate||'').slice(0,7)
 const [dates,setDates]=useState({startDate:firstOfMonth(),endDate:today()}),[data,setData]=useState(null),[periodClose,setPeriodClose]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState('')
 // A7: the local close month is an explicit operator choice. It used to be
 // derived from the statement report's start date, so changing the report
 // range silently retargeted prepare/close/reopen at a different month.
 const [closeMonth,setCloseMonth]=useState(()=>{
   const requested=new URLSearchParams(location.search).get('closePeriod')
   return /^\d{4}-(0[1-9]|1[0-2])$/.test(requested||'')?requested:today().slice(0,7)
 })
 useEffect(()=>{
   const requested=new URLSearchParams(location.search).get('closePeriod')
   if(/^\d{4}-(0[1-9]|1[0-2])$/.test(requested||''))setCloseMonth(requested)
 },[location.search])
 const localCloseMonthValid=/^\d{4}-(0[1-9]|1[0-2])$/.test(closeMonth)
 const loadGenerationRef=useRef(0)
 const [closeError,setCloseError]=useState('')
 const load=useCallback(async()=>{const generation=++loadGenerationRef.current;setLoading(true);setError('');setCloseError('');try{
   if(local.isLocalBar){ local.requireLocalScope(); if(!localApi) throw new Error('Local financial-statement adapters are unavailable. Sign in again to this Bar; no cloud accounting request was made.');
     // A7: statement reads and the privileged close check are isolated. A
     // reader without close rights (or a failed checklist read) still sees
     // authorized statements; only the close status reports unavailable.
     const [statementResult,closeResult]=await Promise.allSettled([localApi.load(dates.startDate,dates.endDate),localApi.getPeriodClose(closeMonth)]);
     if(generation!==loadGenerationRef.current) return;
     if(statementResult.status==='rejected') throw statementResult.reason;
     setData(statementResult.value);
     if(closeResult.status==='fulfilled'){ setPeriodClose(closeResult.value); setCloseError('') } else { setPeriodClose(null); setCloseError(closeResult.reason?.message||'The close checklist could not be loaded.') } }
   else { const [statementResult,closeResult]=await Promise.allSettled([accountingInvoke('getStatements',dates.startDate,dates.endDate),accountingInvoke('getPeriodClose',dates.startDate,dates.endDate)]);
     if(generation!==loadGenerationRef.current) return;
     if(statementResult.status==='rejected') throw statementResult.reason;
     setData(unwrap(statementResult.value,null));
     if(closeResult.status==='fulfilled'){ setPeriodClose(unwrap(closeResult.value,null)); setCloseError('') } else { setPeriodClose(null); setCloseError(closeResult.reason?.message||'The close checklist could not be loaded.') } }
  }catch(e){if(generation===loadGenerationRef.current)setError(e.message)}finally{if(generation===loadGenerationRef.current)setLoading(false)}},[dates,closeMonth,local.isLocalBar,localApi])
 useEffect(()=>{load()},[load])
 const prepareClose=async()=>{try{
    if(local.isLocalBar){ local.requireLocalScope(); if(!localApi) throw new Error('Local financial-statement adapters are unavailable. Sign in again to this Bar.'); await localApi.preparePeriodClose(closeMonth) }
    else await runIdempotent(`period-close:${dates.startDate}:${dates.endDate}`,operationKey=>accountingInvoke('preparePeriodClose',{startDate:dates.startDate,endDate:dates.endDate,operationKey}));
    await load()}catch(e){setError(e.message)}}
  const approveClose=async()=>{try{
    if(local.isLocalBar){ local.requireLocalScope(); if(!localApi) throw new Error('Local financial-statement adapters are unavailable. Sign in again to this Bar.'); const hash=periodClose?.checklist?.checklist_hash||periodClose?.current_assessment?.checklist_hash; if(!hash||!Number.isSafeInteger(periodClose?.version)) throw new Error('Refresh the prepared checklist before approving close.'); const pin=await promptText({kind:'pin',title:'Close period',label:'Enter a different authorised manager PIN to close this period',confirmLabel:'Close period'}); if(!pin) return; await localApi.closePeriod(closeMonth,periodClose.version,hash,pin) }
    else await accountingInvoke('approvePeriodClose',periodClose.id);
    await load()}catch(e){setError(e.message)}}
  const reopenClose=async()=>{const reason=local.isLocalBar?await promptText({kind:'text',title:'Reopen period',label:'Reason for reopening this accounting period',confirmLabel:'Continue'}):window.prompt('Reason for reopening this accounting period:');if(!reason?.trim())return;try{
    if(local.isLocalBar){ local.requireLocalScope(); if(!localApi) throw new Error('Local financial-statement adapters are unavailable. Sign in again to this Bar.'); const pin=await promptText({kind:'pin',title:'Reopen period',label:'Enter a different authorised manager PIN to reopen this period',confirmLabel:'Reopen period'}); if(!pin) return; await localApi.reopenPeriod(closeMonth,periodClose.version,reason.trim(),pin) }
    else await accountingInvoke('reopenPeriodClose',periodClose.id,reason.trim());
    await load()}catch(e){setError(e.message)}}
 const bs=data?.balance_sheet,is=data?.income_statement,cf=data?.cash_flow||{}
 return <AccountingPage title="Financial statements" description="Balance sheet, income statement, and explicitly classified cash flow derived only from posted accounting journals." localReadiness={local.localReadiness} actions={<>{/* Export: no governed local export contract exists for financial
      statements (statement/journal queries are accounting.read; only outbox
      bundles and payroll exports carry export.manage locally), so no local
      statements export button is offered instead of an ungoverned download. */}
      {!local.isLocalBar&&<AccountingExportButton fileName="financial-statements" exportOperation="exportStatements" exportArgs={[dates.startDate,dates.endDate]} onError={setError}/>}<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15}/>Refresh</AccountingButton></>}>
  <AccountingNotice>Historical activity remains visible when an account is deactivated. Cash movements with missing or conflicting classifications are reported as unclassified—not guessed.</AccountingNotice>
  {local.isLocalBar&&<AccountingNotice type="warning">Statements export is unavailable on a local Bar: there is no governed local export contract under export.manage for financial statements. No statements file is downloaded.</AccountingNotice>}{error&&<AccountingNotice type="error">{error}</AccountingNotice>}
  <AccountingPanel title="Statement period" className="mb-4"><div className="grid max-w-xl gap-3 sm:grid-cols-2"><label className={labelClass}>From<input type="date" className={inputClass} value={dates.startDate} onChange={e=>setDates({...dates,startDate:e.target.value})}/></label><label className={labelClass}>To<input type="date" className={inputClass} value={dates.endDate} onChange={e=>setDates({...dates,endDate:e.target.value})}/></label></div></AccountingPanel>
   {loading?<AccountingLoading/>:data&&<div className="space-y-4">
   <AccountingPanel title="Period close control" description={local.isLocalBar?"Choose the accounting month to close explicitly — it is not taken from the statement report dates above.":""}><div className="flex flex-wrap items-center gap-3 text-sm">{local.isLocalBar&&<label className={labelClass}>Accounting month to close<input type="month" className={inputClass} value={closeMonth} onChange={e=>{setCloseMonth(e.target.value);setPeriodClose(null)}}/></label>}<span className="rounded-full bg-slate-100 px-3 py-1 font-bold uppercase tracking-wide text-slate-600">{periodClose?.status||(closeError?'unavailable':'not prepared')}</span>{canClose? <>{(!periodClose||(local.isLocalBar&&(periodClose?.status==='open'||periodClose?.status==='blocked')))&&<AccountingButton tone="secondary" disabled={local.isLocalBar&&!localCloseMonthValid} onClick={prepareClose}>Prepare close checklist</AccountingButton>}{periodClose?.status==='blocked'&&<AccountingNotice type="warning">Close is blocked until every checklist exception is resolved.</AccountingNotice>}{periodClose?.status==='prepared'&&<AccountingButton tone="primary" disabled={local.isLocalBar&&!localCloseMonthValid} onClick={approveClose}>Approve and close period</AccountingButton>}{periodClose?.status==='closed'&&<AccountingButton tone="secondary" disabled={local.isLocalBar&&!localCloseMonthValid} onClick={reopenClose}>Reopen with reason</AccountingButton>}</> : <span className="text-xs font-semibold text-slate-500">Requires Accounting period-close permission.</span>}</div>{closeError&&<AccountingNotice type="warning">Period-close status is unavailable: {closeError} Authorized statements are unaffected; approve/reopen stay unavailable until the checklist loads (Prepare remains the recovery path).</AccountingNotice>}{periodClose?.checklist&&<pre className="mt-3 overflow-auto rounded-xl bg-slate-50 p-3 text-xs text-slate-600">{JSON.stringify(periodClose.checklist,null,2)}</pre>}</AccountingPanel>
   {Number(bs?.difference||0)!==0&&<AccountingNotice type="error">Balance sheet difference is {money(bs.difference)}. This is a release-blocking ledger exception that must be investigated, not hidden.</AccountingNotice>}
  {cf.complete===false&&<AccountingNotice type="warning">Cash-flow output is incomplete because one or more cash movements lack a single valid classification. Set account cash-flow classifications in Chart of Accounts before relying on this statement.</AccountingNotice>}
  {Number(cf.unclassified||0)!==0&&<AccountingNotice type="warning">{money(cf.unclassified)} of cash movement is unclassified. Set account cash-flow classifications in Chart of Accounts before relying on cash-flow reporting.</AccountingNotice>}
   <div className="grid gap-4 xl:grid-cols-3"><AccountingPanel title="Assets"><Rows rows={bs.assets} valueKey={local.isLocalBar?'balance':'historical_balance'}/><div className="mt-3 flex justify-between border-t pt-3 font-black"><span>Total assets</span><span>{money(bs.assets_total)}</span></div></AccountingPanel><AccountingPanel title="Liabilities"><Rows rows={bs.liabilities} valueKey={local.isLocalBar?'balance':'historical_balance'}/><div className="mt-3 flex justify-between border-t pt-3 font-black"><span>Total liabilities</span><span>{money(bs.liabilities_total)}</span></div></AccountingPanel><AccountingPanel title="Equity"><Rows rows={bs.equity} valueKey={local.isLocalBar?'balance':'historical_balance'}/><div className="mt-3 flex justify-between border-t pt-3 text-sm"><span>Current-period earnings</span><b>{money(bs.current_period_earnings)}</b></div><div className="mt-3 flex justify-between border-t pt-3 font-black"><span>Liabilities + equity</span><span>{money(bs.liabilities_and_equity_total)}</span></div></AccountingPanel></div>
   <div className="grid gap-4 xl:grid-cols-2"><AccountingPanel title="Income statement — revenue"><Rows rows={is.revenue} valueKey={local.isLocalBar?'period':'amount'}/><div className="mt-3 flex justify-between border-t pt-3 font-black"><span>Total revenue</span><span>{money(is.revenue_total)}</span></div></AccountingPanel><AccountingPanel title="Income statement — expenses"><Rows rows={is.expenses} valueKey={local.isLocalBar?'period':'amount'}/><div className="mt-3 flex justify-between border-t pt-3 font-black"><span>Total expenses</span><span>{money(is.expense_total)}</span></div></AccountingPanel></div>
   <AccountingPanel title="Period result"><div className="text-3xl font-black text-slate-900">{money(is.net_income)}</div></AccountingPanel>
   <AccountingPanel title="Cash flow classifications"><div className="grid gap-3 sm:grid-cols-4">{['operating','investing','financing','unclassified'].map(k=><div key={k} className="rounded-xl bg-slate-50 p-3"><p className="text-xs font-bold uppercase text-slate-500">{k}</p><b className={k==='unclassified'&&Number(cf[k]||0)!==0?'text-rose-700':'text-slate-900'}>{money(cf[k])}</b></div>)}</div></AccountingPanel>
  </div>}{promptDialog}
 </AccountingPage>
}

