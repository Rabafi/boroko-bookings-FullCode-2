import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, FileUp, Landmark, RefreshCw, SearchCheck, X } from 'lucide-react'
import { useAccess, useAuth } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { AccountingButton, AccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage, AccountingPanel, EmptyState, accountingInvoke, inputClass, labelClass, money, runIdempotent, today, unwrap, useLocalAccountingScope } from './RestaurantAccountingUi'
import { createBarLocalBankReconciliationApi } from './barLocalBankReconciliationApi.js'
import { useAccountingPrompt } from './AccountingPromptDialog'
import { formatCentsSigned, freezeBankStatementIntent, parseBankAmountToCents, validateBankStatementRows } from './bankStatementParser.js'

// Expected views of the existing bank RPCs and the validating local adapter. RPC responses remain unvalidated here.
/** @typedef {string|number} BankAmountExpectedView */
/** @typedef {{id: string, name: string, account_type: string, is_active: boolean, account_number?: string|null, bank_name?: string|null, account_code?: string|null, ledger_balance?: BankAmountExpectedView|null}} BankLedgerAccountExpectedView */
/** @typedef {{id: string, name: string, account_number: string|null, ledger_balance: BankAmountExpectedView, account_type: string, is_active: boolean}} CloudBankAccountExpectedView */
/** @typedef {{id: string, status: string, file_name?: string|null, statement_hash?: string|null, period_start?: string|null, period_end?: string|null}} BankImportExpectedView */
/** @typedef {{id: string, statement_import_id: string|null, transaction_date: string, description: string|null, debit: BankAmountExpectedView, credit: BankAmountExpectedView, is_reconciled: boolean, reconciled_entry_id: string|null, exception_reason: string|null, allocations?: Array<{id: string, status: string}>}} BankTransactionExpectedView */
/** @typedef {{id: string, status: string, reconciliation_date: string, statement_balance: BankAmountExpectedView, difference: BankAmountExpectedView}} BankReconciliationExpectedView */
/** @typedef {{accounts: CloudBankAccountExpectedView[], imports: BankImportExpectedView[], transactions: BankTransactionExpectedView[], reconciliations: BankReconciliationExpectedView[]}} CloudBankWorkspaceExpectedView */
/** @typedef {{date?: number|null, description?: number|null, debit?: number|null, credit?: number|null, balance?: number|null, reference?: number|null}} BankColumnMappingExpectedView */
/** @typedef {{transaction_date: string, description: string, debit: number, credit: number, balance_after: number, reference_number: string|null}} BankImportRowExpectedView */
/** @typedef {{id: string, name: string, institution: string|null, account_number: string|null, account_code: string, active: boolean, version: number}} LocalBankAccountExpectedView */
/** @typedef {{id: string, bank_account_id: string, statement_date: string, external_ref: string, amount: string, description: string|null}} LocalBankStatementLineExpectedView */
/** @typedef {{id: string, statement_line_id: string, bank_account_id: string, operation_id: string, journal_entry_id: string|null, ap_payment_id: string|null, evidence_type: 'journal'|'ap_payment', reconciled_on: string, note: string|null}} LocalBankReconciliationExpectedView */
/** @typedef {{id: string, entry_date: string, description: string, source_type: string, amount: string, journal_entry_id?: string|null, ap_payment_id?: string|null}} LocalBankCandidateExpectedView */
/** @typedef {{accounts: LocalBankAccountExpectedView[], lines: LocalBankStatementLineExpectedView[], reconciliations: LocalBankReconciliationExpectedView[], payments: Array<{id: string, journal_entry_id: string, payment_account_code: string, status: 'posted'|'reversal', amount: string}>, journals: Array<{id: string, entry_date: string, description: string, lines: Array<{account_code: string, debit: string, credit: string}>}>, ledgerAccounts: BankLedgerAccountExpectedView[], snapshot_watermark: number}} LocalBankSnapshotExpectedView */
/** @typedef {{external_ref: string, statement_date: string, amount: string, description: string}|{error: string}} BankImportPreviewRowExpectedView */
/** @typedef {{accountId: string, name: string, bankName: string, accountNumber: string, accountType: string, isActive: boolean}} CloudBankAccountFormView */
/** @typedef {{statementImportId: string, statementBalance: string, reconciliationDate: string, transactionIds: string[]}} BankReconciliationFormView */
/** @typedef {{transactionId: string, candidates: Array<{journal_line_id: string, journal_entry_id: string, available_amount: BankAmountExpectedView, entry_date: string, description: string, source_type: string, exact_amount?: BankAmountExpectedView}>, candidateId: string, amount: string, reason: string, evidence: string}} CloudBankMatchFormView */
/** @typedef {{name: string, bankName: string, accountNumber: string, accountCode: string}} LocalBankAccountFormView */
/** @typedef {{lineId: string, candidateId: string, candidates: LocalBankCandidateExpectedView[], date: string, note: string}} LocalBankMatchFormView */
/** @typedef {{title: string, description?: string, actions?: import('react').ReactNode, children: import('react').ReactNode, className?: string}} RestaurantAccountingPanelPropsExpectedView */
/** @typedef {{eyebrow?: string, title: string, description: string, actions?: import('react').ReactNode, children: import('react').ReactNode, localAuthorityReady?: boolean}} RestaurantAccountingPagePropsExpectedView */
/** @typedef {{title: string, description?: string}} RestaurantAccountingEmptyStatePropsExpectedView */
const AccountingPage = /** @type {(props: RestaurantAccountingPagePropsExpectedView) => import('react').ReactElement} */ (AccountingPageRuntime);
const AccountingPanel = /** @type {(props: RestaurantAccountingPanelPropsExpectedView) => import('react').ReactElement} */ (AccountingPanelRuntime);
const EmptyState = /** @type {(props: RestaurantAccountingEmptyStatePropsExpectedView) => import('react').ReactElement} */ (EmptyStateRuntime);

/** @param {unknown} cause @param {string} fallback */
function errorMessage(cause, fallback) {
  const errorView = /** @type {{message?: string|null}|null|undefined} */ (cause);
  return errorView?.message || fallback;
}
/** @param {unknown} cause */
function errorValue(cause) {
  return /** @type {{message: string}} */ (cause).message;
}

/** @param {string} text @returns {{headers: string[], records: string[][]}} */
function parseCsv(text){
 const input=String(text||'').replace(/^\uFEFF/,'');const records=[];let record=[];let field='';let quoted=false;let afterQuote=false
 for(let i=0;i<input.length;i++){const ch=input[i]
  if(quoted){if(ch==='"'&&input[i+1]==='"'){field+='"';i++;continue}if(ch==='"'){quoted=false;afterQuote=true;continue}field+=ch;continue}
  if(afterQuote){if(ch===','){record.push(field.trim());field='';afterQuote=false;continue}if(ch==='\r'||ch==='\n'){record.push(field.trim());if(record.some(Boolean))records.push(record);record=[];field='';afterQuote=false;if(ch==='\r'&&input[i+1]==='\n')i++;continue}if(/\s/.test(ch))continue;throw new Error('CSV has characters after a quoted field')}
  if(ch==='"'&&field.trim()===''){quoted=true;field='';continue}if(ch===','){record.push(field.trim());field='';continue}if(ch==='\r'||ch==='\n'){record.push(field.trim());if(record.some(Boolean))records.push(record);record=[];field='';if(ch==='\r'&&input[i+1]==='\n')i++;continue}field+=ch
 }
 if(quoted)throw new Error('CSV contains an unterminated quoted field');if(field!==''||record.length){record.push(field.trim());if(record.some(Boolean))records.push(record)}
 if(records.length<2)throw new Error('CSV requires a header and at least one transaction')
 return {headers:records[0],records:records.slice(1)}
}

/** @param {string[]} headers @returns {BankColumnMappingExpectedView} */
function inferredMapping(headers){
 const normalized=headers.map(x=>String(x||'').trim().toLowerCase());const find=(/** @type {string[]} */ names)=>names.map(n=>normalized.indexOf(n)).find(i=>i>=0)
 return {date:find(['date','transaction_date']),description:find(['description','details']),debit:find(['debit','withdrawal']),credit:find(['credit','deposit']),balance:find(['balance','balance_after']),reference:find(['reference','reference_number'])}
}

function normalizeBankRows(records,mapping,amountProfile='point'){
 const required=['date','description','debit','credit','balance'];if(required.some(key=>mapping?.[key]==null||mapping?.[key]===-1))throw new Error('Map date, description, debit, credit, and balance_after before importing')
 const parsed=validateBankStatementRows(records,mapping,{profile:amountProfile})
 if(parsed.errors.length)throw new Error(`${parsed.errors[0].message}${parsed.errors.length>1?` (+${parsed.errors.length-1} more statement errors)`:''}`)
 return parsed.rows.map(row=>({transaction_date:row.transaction_date,description:row.description,debit:Number(row.debitCents)/100,credit:Number(row.creditCents)/100,balance_after:row.balanceCents===null?0:Number(row.balanceCents)/100,reference_number:row.reference,signed_amount:formatCentsSigned(row.signedCents),_signedCents:row.signedCents,_rowNumber:row.rowNumber}))
}

function HostedRestaurantBankReconciliation(){
 const access=useAccess(),canManage=canAccessCapability(access,'accounting.manage'),canApprove=canAccessCapability(access,'accounting.bank_approve')
 const local=useLocalAccountingScope()
 const localReadiness=local.isLocalBar?(local.localScopeVerified?{error:'Bank reconciliation is not yet available on a local Bar. No cloud accounting request was made.'}:(local.localScopeError?{error:local.localScopeError}:null)):undefined
 const [accounts,setAccounts]=useState([]),[bank,setBank]=useState({accounts:[],imports:[],transactions:[],reconciliations:[]}),[bankId,setBankId]=useState(''),[exportReconciliationId,setExportReconciliationId]=useState('')
 const [account,setAccount]=useState({accountId:'',name:'',bankName:'',accountNumber:'',accountType:'checking',isActive:true}),[file,setFile]=useState({name:'',headers:[],records:[],mapping:{}})
 const [openingBalance,setOpeningBalance]=useState(''),[closingBalance,setClosingBalance]=useState('')
 const [amountProfile,setAmountProfile]=useState('point')
 const [recon,setRecon]=useState({statementImportId:'',statementBalance:'',reconciliationDate:today(),transactionIds:[]})
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('')
 const [match,setMatch]=useState({transactionId:'',candidates:[],candidateId:'',amount:'',reason:'',evidence:''})
 const load=useCallback(async()=>{setLoading(true);setError('');try{if(local.isLocalBar)throw new Error(local.localScopeError||'Bank reconciliation is not yet available on a local Bar. No cloud accounting request was made.');const[a,w]=await Promise.all([accountingInvoke('getAccounts'),accountingInvoke('getBank',bankId||null)]);setAccounts(unwrap(a,[]));setBank(unwrap(w,{accounts:[],imports:[],transactions:[],reconciliations:[]}))}catch(e){setError(e.message)}finally{setLoading(false)}},[bankId,local.isLocalBar,local.localScopeError])
 useEffect(()=>{load()},[load])
 useEffect(()=>{if(!bank.reconciliations.some(r=>r.id===exportReconciliationId&&r.status==='completed'))setExportReconciliationId(bank.reconciliations.find(r=>r.status==='completed')?.id||'')},[bank.reconciliations,exportReconciliationId])
 const previewRows=useMemo(()=>{try{return normalizeBankRows(file.records,file.mapping,amountProfile)}catch{return []}},[file.records,file.mapping,amountProfile])
 const previewErrors=useMemo(()=>{const required=['date','description','debit','credit','balance'];if(required.some(k=>file.mapping?.[k]==null||file.mapping?.[k]===-1))return[];return validateBankStatementRows(file.records,file.mapping,{profile:amountProfile}).errors},[file.records,file.mapping,amountProfile])
 const requiredBankMapping=['date','description','debit','credit','balance'].every(key=>file.mapping?.[key]!=null&&file.mapping?.[key]!==-1)
 const selectedImport=bank.imports.find(i=>i.id===recon.statementImportId)
 const eligible=useMemo(()=>bank.transactions.filter(t=>(!recon.statementImportId||t.statement_import_id===recon.statementImportId)&&!t.is_reconciled&&(t.reconciled_entry_id||t.exception_reason)),[bank.transactions,recon.statementImportId])
 /** @param {import('react').FormEvent<HTMLFormElement>} e */
 const saveAccount=async(e)=>{e.preventDefault();setBusy('account');setError('');try{await accountingInvoke('saveBankAccount',account);setAccount({accountId:'',name:'',bankName:'',accountNumber:'',accountType:'checking',isActive:true});setNotice('Bank account linked to an active asset account. No scalar opening balance was created.');await load()}catch(e2){setError(errorValue(e2))}finally{setBusy('')}}
 /** @param {import('react').ChangeEvent<HTMLInputElement>} e */
 const chooseFile=async(e)=>{const f=e.target.files?.[0];setFile({name:'',headers:[],records:[],mapping:{}});setNotice('');setError('');if(!f)return;try{const parsed=parseCsv(await f.text());setFile({name:f.name,headers:parsed.headers,records:parsed.records,mapping:inferredMapping(parsed.headers)});setNotice('Preview parsed. Confirm the column mapping, balances, and debit/credit sign convention before importing.')}catch(err){setError(errorValue(err));e.target.value=''}}
 const importFile=async()=>{setBusy('import');setError('');try{if(!requiredBankMapping||previewRows.length===0)throw new Error('Map all required columns and correct the preview before importing');if(openingBalance===''||closingBalance==='')throw new Error('Opening and closing balance evidence is required');await runIdempotent(`bank-import:${bankId}:${file.name}`,(/** @type {string} */ operationKey)=>accountingInvoke('importBank',{bankAccountId:bankId,fileName:file.name,transactions:previewRows,openingBalance:Number(openingBalance),closingBalance:Number(closingBalance),operationKey}));setFile({name:'',headers:[],records:[],mapping:{}});setOpeningBalance('');setClosingBalance('');setNotice('Statement evidence imported immutably. Duplicate rows or conflicting retries are rejected.');await load()}catch(e){setError(errorValue(e))}finally{setBusy('')}}
 const openMatch=async(t)=>{setBusy(`candidates:${t.id}`);setError('');try{const r=/** @type {{candidates: CloudBankMatchFormView['candidates']}} */ (unwrap(await accountingInvoke('getBankCandidates',t.id),{candidates:[]}));setMatch({transactionId:t.id,candidates:r.candidates||[],candidateId:'',amount:'',reason:'',evidence:''})}catch(e){setError(errorValue(e))}finally{setBusy('')}}
 const propose=async()=>{setBusy('propose');setError('');try{const candidate=match.candidates.find(x=>x.journal_line_id===match.candidateId);if(!candidate)throw new Error('Select one posted journal line as match evidence.');const amount=Number(match.amount||candidate.available_amount);if(!Number.isFinite(amount)||amount<=0||amount>Number(candidate.available_amount))throw new Error('Allocation amount must be positive and within the available journal-line balance.');if(!match.reason.trim())throw new Error('A reason is required for every bank allocation.');await runIdempotent(`bank-match:${match.transactionId}:${candidate.journal_line_id}:${amount}`,(/** @type {string} */ operationId)=>accountingInvoke('proposeBankAllocation',{bankTransactionId:match.transactionId,allocations:[{journal_entry_id:candidate.journal_entry_id,journal_line_id:candidate.journal_line_id,allocated_amount:amount}],reason:match.reason.trim(),evidence:{operation_id:operationId,operator_note:match.evidence.trim()||null}}));setMatch({transactionId:'',candidates:[],candidateId:'',amount:'',reason:'',evidence:''});setNotice('Locked bank allocation proposed. A different authorised reviewer must approve it.');await load()}catch(e){setError(errorValue(e))}finally{setBusy('')}}
 /** @param {string} id @param {boolean} approve */
 const review=async(id,approve)=>{setBusy(id);setError('');try{const reason=approve?'Approved against posted journal evidence.':window.prompt('Reason for rejecting this allocation:')||'';if(!approve&&!reason.trim())return;await accountingInvoke('reviewBankAllocation',id,approve,reason);await load()}catch(e){setError(errorValue(e))}finally{setBusy('')}}
 const exceptTx=async(t)=>{const reason=window.prompt('Document why this statement row is an exception:');if(!reason)return;setBusy(t.id);setError('');try{await accountingInvoke('exceptBank',t.id,reason);await load()}catch(e){setError(errorValue(e))}finally{setBusy('')}}
 /** @param {string} id */
 const toggle=id=>setRecon({...recon,transactionIds:recon.transactionIds.includes(id)?recon.transactionIds.filter(x=>x!==id):[...recon.transactionIds,id]})
 /** @param {import('react').FormEvent<HTMLFormElement>} e */
 const createRecon=async(e)=>{e.preventDefault();setBusy('recon');setError('');try{const r=await accountingInvoke('createReconciliation',{bankAccountId:bankId,...recon,statementBalance:Number(recon.statementBalance),adjustments:[]});setNotice(`Draft reconciliation created with difference ${money(r?.data?.difference)}. It can complete only at zero.`);setRecon({statementImportId:'',statementBalance:'',reconciliationDate:today(),transactionIds:[]});await load()}catch(e2){setError(errorValue(e2))}finally{setBusy('')}}
 const complete=async(r)=>{const notes=window.prompt('Completion notes (optional):')||'';setBusy(r.id);setError('');try{await accountingInvoke('completeReconciliation',r.id,notes);setNotice('Bank reconciliation packet completed with immutable statement evidence. Accounting-period close remains a separate control.');await load()}catch(e){setError(errorValue(e))}finally{setBusy('')}}
 const assets=accounts.filter(a=>a.is_active&&a.account_type==='asset')
 return <AccountingPage title="Bank reconciliation" description="Preserve imported statement evidence, propose deterministic matches, require independent review, reconcile to zero, and lock completed periods." localReadiness={localReadiness} actions={<><label className="flex items-center gap-2 text-xs font-semibold text-slate-600">Completed packet<select aria-label="Completed reconciliation packet" className="rounded-lg border border-slate-300 px-2 py-2" value={exportReconciliationId} onChange={e=>setExportReconciliationId(e.target.value)}><option value="">Select a completed packet</option>{bank.reconciliations.filter(r=>r.status==='completed').map(r=><option key={r.id} value={r.id}>{r.reconciliation_date} · {r.id}</option>)}</select></label><AccountingExportButton disabled={!exportReconciliationId} exportArgs={[{reconciliation_id:exportReconciliationId}]} fileName="bank-reconciliation" exportOperation="exportBank" onError={setError}/><AccountingButton tone="secondary" onClick={load}><RefreshCw size={15}/>Refresh</AccountingButton></>}>
  <AccountingNotice>Import evidence cannot be edited or deleted. A different person must approve proposed matches and complete a prepared reconciliation.</AccountingNotice>{error&&<AccountingNotice type="error">{error}</AccountingNotice>}{notice&&<AccountingNotice type="success">{notice}</AccountingNotice>}
  {loading?<AccountingLoading/>:<div className="space-y-4">
   <AccountingPanel title="Bank account"><div className="flex flex-wrap gap-3"><select className={`${inputClass} max-w-md`} value={bankId} onChange={e=>{setBankId(e.target.value);setMatch({transactionId:'',candidates:[],candidateId:'',amount:'',reason:'',evidence:''});setFile({name:'',headers:[],records:[],mapping:{}});setRecon({...recon,statementImportId:'',transactionIds:[]})}}><option value="">All bank accounts</option>{bank.accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.account_number} · {money(a.ledger_balance)}</option>)}</select><span className="text-xs text-slate-500">Matches are selected per statement row and allocated against posted journal evidence.</span></div></AccountingPanel>
   <div className="grid gap-4 xl:grid-cols-2">
    {canManage&&<AccountingPanel title="Configure bank account" description="Opening values must be posted in Chart of Accounts, never stored here."><form className="grid gap-3 sm:grid-cols-2" onSubmit={saveAccount}><label className={labelClass}>Display name<input required className={inputClass} value={account.name} onChange={e=>setAccount({...account,name:e.target.value})}/></label><label className={labelClass}>Bank<input className={inputClass} value={account.bankName} onChange={e=>setAccount({...account,bankName:e.target.value})}/></label><label className={labelClass}>Account number<input required className={inputClass} value={account.accountNumber} onChange={e=>setAccount({...account,accountNumber:e.target.value})}/></label><label className={labelClass}>Type<select className={inputClass} value={account.accountType} onChange={e=>setAccount({...account,accountType:e.target.value})}>{['checking','savings','cash','mobile_money'].map(x=><option key={x}>{x}</option>)}</select></label><label className={`${labelClass} sm:col-span-2`}>GL asset account<select required className={inputClass} value={account.accountId} onChange={e=>setAccount({...account,accountId:e.target.value})}><option value="">Select</option>{assets.map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><AccountingButton busy={busy==='account'} type="submit"><Landmark size={15}/>Save bank account</AccountingButton></form></AccountingPanel>}
    {canManage&&<AccountingPanel title="Import statement CSV" description="RFC 4180 preview. Map date, description, debit, credit, and balance_after explicitly; every row must carry balance_after. Signed amount is credit minus debit."><div className="space-y-3"><input type="file" accept=".csv,text/csv" className={inputClass} onChange={chooseFile}/>{file.headers.length>0&&<div className="grid gap-2 sm:grid-cols-2">{[['date','Date'],['description','Description'],['debit','Debit / withdrawal'],['credit','Credit / deposit'],['balance','Balance after'],['reference','Reference']].map(([key,label])=><label key={key} className={labelClass}>{label}<select className={inputClass} value={file.mapping?.[key]??''} onChange={e=>setFile({...file,mapping:{...file.mapping,[key]:e.target.value===''?null:Number(e.target.value)}})}><option value="">Not mapped</option>{file.headers.map((header,index)=><option key={`${key}-${index}`} value={index}>{header}</option>)}</select></label>)}</div>}{file.headers.length>0&&<label className={labelClass}>Amount format<select className={inputClass} value={amountProfile} onChange={e=>setAmountProfile(e.target.value)}><option value="point">Point decimal (12.34)</option><option value="comma">Comma decimal (12,34)</option></select></label>}{previewErrors.length>0&&<div role="alert" className="text-sm font-semibold text-red-700">{previewErrors.slice(0,5).map((entry,index)=><p key={index}>Row {entry.row} · {entry.column}: {entry.message}{entry.raw?` (raw “${entry.raw}”)`:''}</p>)}</div>}{file.records.length>0&&<><p className="text-sm font-semibold">{file.name}: {previewRows.length} validated rows{!requiredBankMapping&&' · map required columns'}</p><div className="grid gap-2 sm:grid-cols-2"><label className={labelClass}>Opening balance<input required type="number" step="0.01" className={inputClass} value={openingBalance} onChange={e=>setOpeningBalance(e.target.value)}/></label><label className={labelClass}>Closing balance<input required type="number" step="0.01" className={inputClass} value={closingBalance} onChange={e=>setClosingBalance(e.target.value)}/></label></div></>}<AccountingButton disabled={!bankId||previewRows.length===0||!requiredBankMapping||openingBalance===''||closingBalance===''} busy={busy==='import'} onClick={importFile}><FileUp size={15}/>Preview and import immutable evidence</AccountingButton></div></AccountingPanel>}
   </div>
   <AccountingPanel title="Statement transactions">{bank.transactions.length===0?<EmptyState title="No statement rows for this selection"/>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Date / description</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th>Control status</th><th/></tr></thead><tbody>{bank.transactions.map(t=>{const allocations=t.allocations||[];const pending=allocations.filter(a=>a.status==='proposed');return <tr key={t.id} className="border-b border-slate-100"><td className="py-2">{t.transaction_date}<br/><b>{t.description}</b><br/><span className="text-xs text-slate-500">Signed {money(Number(t.credit)-Number(t.debit))}</span></td><td className="text-right">{money(t.debit)}</td><td className="text-right">{money(t.credit)}</td><td>{t.is_reconciled?'Reconciled':t.exception_reason?'Exception documented':pending.length?`Allocation pending review (${pending.length})`:allocations.some(a=>a.status==='approved')?'Allocation approved':'Unmatched'}</td><td className="text-right"><div className="flex justify-end gap-2">{canApprove&&!t.is_reconciled&&!t.exception_reason&&<AccountingButton tone="secondary" busy={busy===`candidates:${t.id}`} onClick={()=>openMatch(t)}><SearchCheck size={13}/>Select journal evidence</AccountingButton>}{canApprove&&pending.map(a=><span key={a.id} className="inline-flex gap-1"><AccountingButton busy={busy===a.id} onClick={()=>review(a.id,true)}><Check size={13}/>Approve</AccountingButton><AccountingButton tone="secondary" onClick={()=>review(a.id,false)}><X size={13}/>Reject</AccountingButton></span>)}{canManage&&!t.is_reconciled&&!t.reconciled_entry_id&&!t.exception_reason&&<AccountingButton tone="secondary" onClick={()=>exceptTx(t)}>Exception</AccountingButton>}</div></td></tr>})}</tbody></table></div>}</AccountingPanel>
   {canApprove&&match.transactionId&&<AccountingPanel title="Propose locked allocation" description="The server locks the bank row and journal target, enforces both remaining capacities, and records proposer/evidence/reason."><div className="grid gap-3 md:grid-cols-2"><label className={labelClass}>Posted journal evidence<select required className={inputClass} value={match.candidateId} onChange={e=>{const candidate=match.candidates.find(x=>x.journal_line_id===e.target.value);setMatch({...match,candidateId:e.target.value,amount:candidate?String(candidate.available_amount):''})}}><option value="">Select candidate</option>{match.candidates.map(c=><option key={c.journal_line_id} value={c.journal_line_id}>{c.entry_date} · {c.description} · {c.source_type} · available {money(c.available_amount)}{c.exact_amount?' · exact':''}</option>)}</select></label><label className={labelClass}>Allocated amount<input required type="number" min="0.01" step="0.01" className={inputClass} value={match.amount} onChange={e=>setMatch({...match,amount:e.target.value})}/></label><label className={labelClass}>Reason<input required className={inputClass} value={match.reason} onChange={e=>setMatch({...match,reason:e.target.value})}/></label><label className={labelClass}>Evidence note<input className={inputClass} value={match.evidence} onChange={e=>setMatch({...match,evidence:e.target.value})}/></label></div><div className="mt-3 flex gap-2"><AccountingButton busy={busy==='propose'} disabled={!match.candidateId||!match.reason.trim()} onClick={propose}>Propose allocation</AccountingButton><AccountingButton tone="secondary" onClick={()=>setMatch({transactionId:'',candidates:[],candidateId:'',amount:'',reason:'',evidence:''})}>Cancel</AccountingButton></div></AccountingPanel>}
   {canManage&&bankId&&<AccountingPanel title="Prepare reconciliation"><form className="space-y-3" onSubmit={createRecon}><div className="grid gap-3 md:grid-cols-3"><label className={labelClass}>Statement import<select required className={inputClass} value={recon.statementImportId} onChange={e=>setRecon({...recon,statementImportId:e.target.value,transactionIds:[]})}><option value="">Select evidence</option>{bank.imports.map(i=><option key={i.id} value={i.id}>{i.file_name||i.id} · {i.period_start}–{i.period_end}</option>)}</select></label><label className={labelClass}>Statement balance<input required type="number" step="0.01" className={inputClass} value={recon.statementBalance} onChange={e=>setRecon({...recon,statementBalance:e.target.value})}/></label><label className={labelClass}>Reconciliation date<input required type="date" min={selectedImport?.period_end} className={inputClass} value={recon.reconciliationDate} onChange={e=>setRecon({...recon,reconciliationDate:e.target.value})}/></label></div><div className="grid gap-2">{eligible.map(t=><label key={t.id} className="flex items-center gap-2 rounded-lg bg-slate-50 p-2 text-sm"><input type="checkbox" checked={recon.transactionIds.includes(t.id)} onChange={()=>toggle(t.id)}/>{t.transaction_date} · {t.description} · {money(Number(t.credit)-Number(t.debit))}</label>)}</div><AccountingButton disabled={recon.transactionIds.length===0} busy={busy==='recon'} type="submit">Create draft reconciliation</AccountingButton></form></AccountingPanel>}
   <AccountingPanel title="Reconciliation history">{bank.reconciliations.length===0?<EmptyState title="No reconciliations"/>:<div className="space-y-2">{bank.reconciliations.map(r=><div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3"><span><b>{r.reconciliation_date}</b> · Statement {money(r.statement_balance)} · Difference {money(r.difference)} · {r.status}</span>{canApprove&&r.status==='draft'&&<AccountingButton disabled={Number(r.difference)!==0} busy={busy===r.id} onClick={()=>complete(r)}>Complete & lock</AccountingButton>}</div>)}</div>}</AccountingPanel>
  </div>}
 </AccountingPage>
}

// Local Bar bank reconciliation (F20): scoped local adapter only. Statement
// evidence, exact journal/payment candidates and one-to-one reconciliation
// all stay on this Bar; allocation packets remain visible read-only here.
function LocalBarBankReconciliation(){
 const access=useAccess(),canManage=canAccessCapability(access,'accounting.manage'),canApprove=canAccessCapability(access,'accounting.approve')
 const {promptText,dialog:promptDialog}=useAccountingPrompt()
 const local=useLocalAccountingScope()
 const localApi=useMemo(()=>{ if(!local.localScopeVerified) return null; try{ return createBarLocalBankReconciliationApi(window.api.barLocal, local.localScope) }catch{ return null } },[local.localScopeVerified,local.localScopeKey])
 const [snapshot,setSnapshot]=useState(null)
 const [bankAccountId,setBankAccountId]=useState('')
 const [file,setFile]=useState({name:'',headers:[],records:[],mapping:{}})
 const [selectedLineId,setSelectedLineId]=useState('')
  const [proposeDraft,setProposeDraft]=useState(null)
   const [packetImportId,setPacketImportId]=useState('')
   const [packetBalance,setPacketBalance]=useState('')
   const [packetDate,setPacketDate]=useState(today())
   const [packetNote,setPacketNote]=useState('')
 const [candidates,setCandidates]=useState([])
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('')
 const load=useCallback(async()=>{setLoading(true);setError('');try{local.requireLocalScope();if(!localApi)throw new Error('Local bank adapters are unavailable. Sign in again to this Bar; no cloud accounting request was made.');const loaded=await localApi.load();setSnapshot(loaded);setCandidates([]);setSelectedLineId('')}catch(loadError){setError(loadError.message)}finally{setLoading(false)}},[localApi,local.localScopeKey])
 useEffect(()=>{load()},[load])
 const [amountProfile,setAmountProfile]=useState('point')
 const [frozenIntent,setFrozenIntent]=useState(null)
 const previewRows=useMemo(()=>{try{return normalizeBankRows(file.records,file.mapping,amountProfile)}catch{return []}},[file.records,file.mapping,amountProfile])
 const previewErrors=useMemo(()=>{const required=['date','description','debit','credit','balance'];if(required.some(k=>file.mapping?.[k]==null||file.mapping?.[k]===-1))return[];return validateBankStatementRows(file.records,file.mapping,{profile:amountProfile}).errors},[file.records,file.mapping,amountProfile])
 const requiredMapping=['date','description','debit','credit','balance'].every(key=>file.mapping?.[key]!=null&&file.mapping?.[key]!==-1)
 const chooseFile=async(e)=>{const f=e.target.files?.[0];setFile({name:'',headers:[],records:[],mapping:{}});setFrozenIntent(null);setNotice('');setError('');if(!f)return;try{const parsed=parseCsv(await f.text());setFile({name:f.name,headers:parsed.headers,records:parsed.records,mapping:inferredMapping(parsed.headers)});setNotice('Preview parsed. Confirm the mapping, then review & freeze before importing.')}catch(err){setError(err.message);e.target.value=''}}
 const freezeReview=async()=>{
  setBusy('freeze');setError('');setNotice('')
  try{
   if(!bankAccountId)throw new Error('Select a bank account before reviewing the statement')
   if(!requiredMapping||previewRows.length===0)throw new Error('Map all required columns and correct the preview before reviewing')
   if(previewErrors.length)throw new Error(`Fix ${previewErrors.length} statement error${previewErrors.length===1?'':'s'} first — nothing was frozen. First: row ${previewErrors[0].row} (${previewErrors[0].column}): ${previewErrors[0].message}`)
   const intent=await freezeBankStatementIntent({businessId:local.localScope.businessId,outletId:local.localScope.outletId,bankAccountId,fileName:file.name,headers:file.headers,records:file.records,mapping:file.mapping,profile:amountProfile})
   setFrozenIntent(intent)
   setNotice(`Statement reviewed and frozen (${intent.totals.count} rows, digest ${intent.digest.slice(0,12)}…). Changing the file, mapping, format or bank account requires a new review.`)
  }catch(freezeError){setFrozenIntent(null);setError(freezeError.message)}finally{setBusy('')}
 }
 const importFile=async()=>{
  setBusy('import');setError('')
  try{
   if(!frozenIntent)throw new Error('Review & freeze the statement first — the frozen intent is the only thing that can be imported. Nothing was sent.')
   if(frozenIntent.scope.bank_account_id!==bankAccountId)throw new Error('The frozen statement belongs to a different bank account. Review & freeze it again. Nothing was sent.')
   // Early operator warning only; the locked service transaction is the
   // authority. Identity is exact BigInt cents plus description evidence.
   const existingByKey=new Map((snapshot?.lines||[]).filter(line=>!line.bank_account_id||line.bank_account_id===bankAccountId).map(line=>[`${line.statement_date}|${line.external_ref}`,line]))
   const conflicts=[];let identical=0
   for(const line of frozenIntent.lines){
    const existing=existingByKey.get(`${line.statement_date}|${line.external_ref}`);if(!existing)continue
    let existingCents=null;try{existingCents=parseBankAmountToCents(String(existing.amount),{profile:'point',allowNegative:true})}catch{existingCents=null}
    const reviewedCents=parseBankAmountToCents(line.amount,{profile:'point',allowNegative:true})
    if(existingCents!==null&&existingCents===reviewedCents&&String(existing.description||'').trim()===line.description)identical+=1;else conflicts.push(line.row_number)
   }
   if(conflicts.length)throw new Error(`Bank reference already exists with different content at row(s) ${conflicts.join(', ')}. Import stopped for review — nothing was sent.`)
   const result=await localApi.submitBankStatementImport(frozenIntent)
   if(result?.outcome==='refused')throw new Error(result?.error?.message||'The statement import was refused by this Bar. Correct the statement and review it again.')
   if(result?.outcome!=='committed_local')throw new Error(result?.error?.message||'The statement import result is unresolved. Retry the same frozen import before continuing.')
   const counts=result.result
   setFile({name:'',headers:[],records:[],mapping:{}});setFrozenIntent(null);setNotice(`Statement evidence imported immutably on this Bar: ${counts.imported} imported${counts.skipped?`, ${counts.skipped} already-present identical skipped`:''}${identical?` (${identical} row(s) match evidence already on this Bar)`:''}.`);await load()
  }catch(importError){setError(importError.message)}finally{setBusy('')}
 }
 const openCandidates=(lineId)=>{
  setError('')
  try{setCandidates(localApi.getCandidates(snapshot,lineId));setSelectedLineId(lineId)}
  catch(candidateError){setError(candidateError.message);setCandidates([])}
 }
 const reconcile=async(candidate)=>{
  setBusy(`reconcile:${candidate.id}`);setError('')
  try{
   const payload=candidate.type==='ap_payment'
    ? {statement_line_id:selectedLineId,ap_payment_id:candidate.ap_payment_id,reconciled_on:today(),note:'Matched to supplier payment evidence'}
    : {statement_line_id:selectedLineId,journal_entry_id:candidate.journal_entry_id,reconciled_on:today(),note:'Matched to posted journal evidence'}
   const result=await localApi.submit('accounting.bank.reconcile',payload,`bank-reconcile:${selectedLineId}:${candidate.id}`)
   if(result?.outcome!=='committed_local')throw new Error(result?.error?.message||'The reconciliation result is unresolved. Retry the same saved reconciliation before continuing.')
   setNotice('Statement line reconciled on this Bar.');await load()
  }catch(reconcileError){setError(reconcileError.message)}finally{setBusy('')}
 }
   // A4: allocation propose / independent review / exception actions on
  // this Bar. Proposals lock capacities server-side; review consumes an
  // independent approver PIN through the adapter's approval path.
  const proposeAllocation=async()=>{
   if(!proposeDraft)throw new Error('Choose a candidate first.')
   const amount=String(proposeDraft.amount||'').trim()
   if(!/^\d{1,12}(\.\d{1,2})?$/.test(amount)||Number(amount)<=0)throw new Error('Enter a positive allocation amount with no more than two decimal places.')
   if(String(proposeDraft.reason||'').trim().length<8)throw new Error('Give an allocation reason of at least 8 characters.')
   setBusy('propose-allocation');setError('')
   try{
    const result=await localApi.submit('accounting.bank.allocation.propose',{statement_line_id:proposeDraft.lineId,journal_entry_id:proposeDraft.candidate.journal_entry_id,allocated_amount:amount,reason:proposeDraft.reason.trim()},`bank-alloc-propose:${proposeDraft.lineId}:${proposeDraft.candidate.id}`)
    if(result?.outcome!=='committed_local')throw new Error(result?.error?.message||'The allocation proposal result is unresolved. Retry the same saved proposal before continuing.')
    setProposeDraft(null);setNotice('Allocation proposed. A different authorised reviewer must approve or reject it below.');await load()
   }catch(proposeError){setError(proposeError.message)}finally{setBusy('')}
  }
  const exceptLine=async(line)=>{
   const reason=await promptText({kind:'text',title:'Document exception',label:'Why is this statement line an exception? (at least 8 characters)',confirmLabel:'Record exception'})
   if(!reason||String(reason).trim().length<8){if(reason)setError('Give an exception reason of at least 8 characters.');return}
   setBusy(`except:${line.id}`);setError('')
   try{
    const result=await localApi.submit('accounting.bank.transaction.except',{statement_line_id:line.id,reason:String(reason).trim()},`bank-except:${line.id}`)
    if(result?.outcome!=='committed_local')throw new Error(result?.error?.message||'The exception result is unresolved. Retry the same saved exception before continuing.')
    setNotice('Statement line recorded as an exception on this Bar.');await load()
   }catch(exceptError){setError(exceptError.message)}finally{setBusy('')}
  }
  const reviewProposal=async(proposal,decision)=>{
   const pin=await promptText({kind:'pin',title:decision==='approved'?'Approve allocation':'Reject allocation',label:'Enter a different authorised approver PIN (accounting.approve)',confirmLabel:decision==='approved'?'Approve':'Reject'})
   if(!pin)return
   setBusy(`review:${proposal.id}`);setError('')
   try{
    const result=await localApi.submitApproved('accounting.bank.allocation.review',{proposal_id:proposal.id,decision,expected_version:proposal.version},`bank-alloc-review:${proposal.id}:${decision}`,pin)
    if(result?.outcome!=='committed_local')throw new Error(result?.error?.message||'The allocation review result is unresolved. Retry the same saved review before continuing.')
    setNotice(`Allocation ${decision}.`);await load()
   }catch(reviewError){setError(reviewError.message)}finally{setBusy('')}
  }
   // A4: reconciliation packet create/complete on this Bar. Create locks the
   // bank account + imported statement and computes the ledger difference
   // server-side; complete requires independent approval at zero difference
   // with the period open (maker-checker enforced in SQL).
   const createPacket=async()=>{
    const statementImport=(snapshot?.imports||[]).find(item=>item.id===packetImportId)
    if(!statementImport)throw new Error('Choose an imported statement first.')
    const balance=String(packetBalance||'').trim()
    if(!/^-?\d{1,12}(\.\d{1,2})?$/.test(balance))throw new Error('Enter the exact statement balance with no more than two decimal places.')
    if(!/^\d{4}-\d{2}-\d{2}$/.test(packetDate||''))throw new Error('Enter the reconciliation date.')
    setBusy('packet-create');setError('')
    try{
     const payload={bank_account_id:statementImport.bank_account_id,statement_import_id:statementImport.id,statement_balance:balance,reconciliation_date:packetDate,...(String(packetNote||'').trim()?{note:String(packetNote).trim()}:{})}
     const result=await localApi.submit('accounting.bank.reconciliation.create',payload,`bank-packet-create:${statementImport.id}`)
     if(result?.outcome!=='committed_local')throw new Error(result?.error?.message||'The packet creation result is unresolved. Retry the same saved packet before continuing.')
     setNotice(`Reconciliation packet created with difference ${money(Number(result.result?.difference||0))}. Complete it only at zero difference with independent approval.`);await load()
    }catch(packetError){setError(packetError.message)}finally{setBusy('')}
   }
   const completePacket=async(packet)=>{
    const pin=await promptText({kind:'pin',title:'Complete packet',label:'Enter a different authorised approver PIN (accounting.approve)',confirmLabel:'Complete packet'})
    if(!pin)return
    setBusy(`packet-complete:${packet.id}`);setError('')
    try{
     const result=await localApi.submitApproved('accounting.bank.reconciliation.complete',{packet_id:packet.id,expected_version:packet.version},`bank-packet-complete:${packet.id}`,pin)
     if(result?.outcome!=='committed_local')throw new Error(result?.error?.message||'The packet completion result is unresolved. Retry the same saved completion before continuing.')
     setNotice('Reconciliation packet completed and locked on this Bar.');await load()
    }catch(completeError){setError(completeError.message)}finally{setBusy('')}
   }
const reconciledIds=new Set((snapshot?.reconciliations||[]).map(r=>r.statement_line_id))
 return <AccountingPage title="Bank reconciliation" description="Import statement evidence and match lines to exact posted journal or supplier-payment evidence on this Bar." localReadiness={local.localReadiness} localAuthorityReady={!!localApi} actions={<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15}/>Refresh</AccountingButton>}>
  <AccountingNotice>No hosted Accounting request is made. Imported evidence and matches stay on this Bar; reconciliation packets are created and completed here under maker-checker control.</AccountingNotice>
  {error&&<AccountingNotice type="error">{error}</AccountingNotice>}{notice&&<AccountingNotice type="success">{notice}</AccountingNotice>}
  {loading?<AccountingLoading/>:!snapshot?<EmptyState title="Bank workspace unavailable"/>:<div className="space-y-4">
   {canManage&&<AccountingPanel title="Import statement CSV" description="RFC 4180 preview. Map date, description, debit, credit, balance_after and a reference on every row; signed amount is credit minus debit. Review & freeze locks the exact rows, mapping and format before anything is sent.">
    <div className="space-y-3">
     <label className={labelClass}>Bank account<select required className={inputClass} value={bankAccountId} onChange={e=>{setBankAccountId(e.target.value);setFrozenIntent(null)}}><option value="">Select</option>{snapshot.accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.account_code}</option>)}</select></label>
     <input type="file" accept=".csv,text/csv" className={inputClass} onChange={chooseFile}/>
     <label className={labelClass}>Amount format<select className={inputClass} value={amountProfile} onChange={e=>{setAmountProfile(e.target.value);setFrozenIntent(null)}}><option value="point">Point decimal (12.34)</option><option value="comma">Comma decimal (12,34)</option></select></label>
     {file.headers.length>0&&<div className="grid gap-2 sm:grid-cols-2">{[['date','Date'],['description','Description'],['debit','Debit / withdrawal'],['credit','Credit / deposit'],['balance','Balance after'],['reference','Reference']].map(([key,label])=><label key={key} className={labelClass}>{label}<select className={inputClass} value={file.mapping?.[key]??''} onChange={e=>{setFile({...file,mapping:{...file.mapping,[key]:e.target.value===''?null:Number(e.target.value)}});setFrozenIntent(null)}}><option value="">Not mapped</option>{file.headers.map((header,index)=><option key={`${key}-${index}`} value={index}>{header}</option>)}</select></label>)}</div>}
     {previewErrors.length>0&&<div role="alert" className="text-sm font-semibold text-red-700">{previewErrors.slice(0,5).map((entry,index)=><p key={index}>Row {entry.row} · {entry.column}: {entry.message}{entry.raw?` (raw “${entry.raw}”)`:''}</p>)}{previewErrors.length>5&&<p>…and {previewErrors.length-5} more. Nothing can be imported until these are fixed.</p>}</div>}
     {file.records.length>0&&<p className="text-sm font-semibold">{file.name}: {previewRows.length} validated rows{!requiredMapping&&' · map required columns'}{previewRows.length>0&&` · debits ${formatCentsSigned(previewRows.reduce((sum,row)=>sum+(row._signedCents<0n?-row._signedCents:0n),0n))} · credits ${formatCentsSigned(previewRows.reduce((sum,row)=>sum+(row._signedCents>0n?row._signedCents:0n),0n))}`}</p>}
     {frozenIntent&&<p className="text-sm font-semibold">Reviewed &amp; frozen: {frozenIntent.totals.count} rows · debits {frozenIntent.totals.debit} · credits {frozenIntent.totals.credit} · opening {frozenIntent.opening_balance} → closing {frozenIntent.closing_balance} · {frozenIntent.direction} · {frozenIntent.profile==='point'?'point decimal':'comma decimal'} · digest {frozenIntent.digest.slice(0,12)}… (file name is display only)</p>}
     <div className="flex flex-wrap gap-2"><AccountingButton tone="secondary" disabled={!bankAccountId||previewRows.length===0||!requiredMapping||previewErrors.length>0} busy={busy==='freeze'} onClick={freezeReview}><SearchCheck size={15}/>Review &amp; freeze statement</AccountingButton><AccountingButton disabled={!frozenIntent} busy={busy==='import'} onClick={importFile}><FileUp size={15}/>Import reviewed statement</AccountingButton></div>
    </div>
   </AccountingPanel>}
   <AccountingPanel title="Statement lines">
    {snapshot.lines.length===0?<EmptyState title="No statement lines"/>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-slate-500"><th>Date / description</th><th className="text-right">Amount</th><th>Status</th><th/></tr></thead><tbody>{snapshot.lines.map(line=><tr key={line.id} className="border-b border-slate-100"><td className="py-2">{line.statement_date}<br/><b>{line.description||line.external_ref}</b><br/><span className="text-xs text-slate-500">{line.external_ref}</span></td><td className="text-right">{money(Number(line.amount))}</td><td>{reconciledIds.has(line.id)?'Reconciled':'Unmatched'}</td><td className="text-right">{!reconciledIds.has(line.id)&&canManage&&<AccountingButton tone="secondary" busy={selectedLineId===line.id&&busy!==''} onClick={()=>openCandidates(line.id)}><SearchCheck size={13}/>Find exact matches</AccountingButton>}{!reconciledIds.has(line.id)&&canManage&&<AccountingButton tone="secondary" busy={busy===`except:${line.id}`} onClick={()=>void exceptLine(line)}>Exception</AccountingButton>}</td></tr>)}</tbody></table></div>}
   </AccountingPanel>
   {selectedLineId&&<AccountingPanel title="Exact matches" description="Only journal/payment evidence whose remaining amount exactly equals the statement line is offered.">
    {candidates.length===0?<EmptyState title="No exact matches" description="No posted journal or supplier payment matches this amount exactly. Leave the line unmatched and investigate."/>:<div className="space-y-2">{candidates.map(candidate=><div key={candidate.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3"><span><b>{candidate.entry_date}</b> · {candidate.description} · {candidate.source_type} · {money(Number(candidate.amount))}</span><AccountingButton busy={busy===`reconcile:${candidate.id}`} onClick={()=>reconcile(candidate)}><Check size={13}/>Reconcile</AccountingButton>{canManage&&<AccountingButton tone="secondary" busy={busy==='propose-allocation'} onClick={()=>setProposeDraft({lineId:selectedLineId,candidate,amount:String(candidate.amount||''),reason:''})}>Propose allocation</AccountingButton>}</div>)}</div>}
   </AccountingPanel>}
   {proposeDraft&&canManage&&<AccountingPanel title="Propose locked allocation" description="The server locks the statement line and journal target, enforces both remaining capacities, and records proposer, reason and evidence. A different authorised reviewer must approve it below.">
     <div className="grid gap-3 md:grid-cols-2"><label className={labelClass}>Allocated amount<input required type="number" min="0.01" step="0.01" className={inputClass} value={proposeDraft.amount} onChange={e=>setProposeDraft({...proposeDraft,amount:e.target.value})}/></label><label className={labelClass}>Reason (at least 8 characters)<input required className={inputClass} value={proposeDraft.reason} onChange={e=>setProposeDraft({...proposeDraft,reason:e.target.value})} placeholder="Why this allocation matches"/></label></div>
     <div className="mt-3 flex gap-2"><AccountingButton busy={busy==='propose-allocation'} disabled={!proposeDraft.amount||String(proposeDraft.reason||'').trim().length<8} onClick={()=>void proposeAllocation()}>Propose allocation</AccountingButton><AccountingButton tone="secondary" onClick={()=>setProposeDraft(null)}>Cancel</AccountingButton></div>
    </AccountingPanel>}
    <AccountingPanel title="Allocation packets and exceptions">
    <p className="text-sm">Packets: {snapshot.packets.length} · Exceptions: {snapshot.exceptions.length} · Allocation proposals: {snapshot.proposals.length}</p>
    {canManage&&snapshot.imports.length>0&&<div className="mb-3 rounded-xl border border-slate-200 p-3"><p className="text-xs font-semibold text-slate-500 mb-2">Create reconciliation packet</p><div className="grid gap-3 md:grid-cols-2"><label className={labelClass}>Imported statement<select required className={inputClass} value={packetImportId} onChange={e=>{const chosen=(snapshot.imports||[]).find(item=>item.id===e.target.value);setPacketImportId(e.target.value);setPacketBalance(chosen?String(chosen.closing_balance??''):'');setPacketDate(chosen?.period_end||today())}}><option value="">Select evidence</option>{snapshot.imports.map(item=><option key={item.id} value={item.id}>{item.file_name||item.id} · {item.period_start}–{item.period_end}</option>)}</select></label><label className={labelClass}>Statement balance<input required type="number" step="0.01" className={inputClass} value={packetBalance} onChange={e=>setPacketBalance(e.target.value)}/></label><label className={labelClass}>Reconciliation date<input required type="date" className={inputClass} value={packetDate} onChange={e=>setPacketDate(e.target.value)}/></label><label className={labelClass}>Note (optional)<input className={inputClass} value={packetNote} onChange={e=>setPacketNote(e.target.value)} placeholder="Packet note"/></label></div><div className="mt-3"><AccountingButton busy={busy==='packet-create'} disabled={!packetImportId||!/^-?\d{1,12}(\.\d{1,2})?$/.test(String(packetBalance||'').trim())} onClick={()=>void createPacket()}>Create packet</AccountingButton></div></div>}
     {snapshot.packets.length>0&&<div className="mt-2 overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-slate-500"><th>Date</th><th>Status</th><th className="text-right">Difference</th><th/></tr></thead><tbody>{snapshot.packets.map(packet=><tr key={packet.id} className="border-b border-slate-100"><td className="py-2">{packet.reconciliation_date}</td><td>{packet.status} · v{packet.version}</td><td className="text-right">{money(Number(packet.difference||0))}</td><td className="text-right">{canApprove&&packet.status==='draft'&&Number(packet.difference||0)===0&&<AccountingButton busy={busy===`packet-complete:${packet.id}`} onClick={()=>void completePacket(packet)}>Complete packet</AccountingButton>}</td></tr>)}</tbody></table></div>}
   {snapshot.proposals.length>0&&<div className="mt-3"><p className="text-xs font-semibold text-slate-500 mb-1">Allocation proposals</p><div className="space-y-1">{snapshot.proposals.map(proposal=><div key={proposal.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm"><span>Line {String(proposal.statement_line_id).slice(0,8)} · {money(Number(proposal.allocated_amount))} · {proposal.status}{proposal.reason?` · ${proposal.reason}`:''}</span>{canApprove&&proposal.status==='proposed'&&<span className="flex gap-2"><AccountingButton busy={busy===`review:${proposal.id}`} onClick={()=>void reviewProposal(proposal,'approved')}><Check size={13}/>Approve</AccountingButton><AccountingButton tone="secondary" onClick={()=>void reviewProposal(proposal,'rejected')}><X size={13}/>Reject</AccountingButton></span>}</div>)}</div></div>}
     {snapshot.exceptions.length>0&&<div className="mt-3"><p className="text-xs font-semibold text-slate-500 mb-1">Documented exceptions</p><ul className="space-y-1 text-sm text-slate-600">{snapshot.exceptions.map(item=><li key={item.id}>Line {String(item.statement_line_id||'').slice(0,8)} · {item.reason||'No reason recorded'}</li>)}</ul></div>}
     </AccountingPanel>
  </div>}
 {promptDialog}</AccountingPage>
}

export default function RestaurantBankReconciliation(){
 const { user } = useAuth()
 return user?.localAuthority===true?<LocalBarBankReconciliation/>:<HostedRestaurantBankReconciliation/>
}

