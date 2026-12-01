import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw, Scale, Sparkles } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { createBarLocalAccountingApi } from './barLocalAccountingApi.js'
import { canAccessCapability } from '../../../../shared/accessControl'
import { AccountingButton, AccountingError, AccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage, AccountingPanel, EmptyState, accountingInvoke, inputClass, labelClass, money, runIdempotent, today, unwrap } from './RestaurantAccountingUi'
import { downloadLocalAccountingCsv } from './localAccountingCsv.js'

/** @typedef {'asset'|'liability'|'equity'|'revenue'|'expense'} RestaurantAccountType */
/** @typedef {{id:string,code:string,name:string,account_type:RestaurantAccountType,is_active:boolean,balance:unknown,cash_flow_classification?:string|null,version?:number}} RestaurantAccountReadView */
/** The get_restaurant_accounts RPC returns these database columns; this expected view does not validate its JSON response. @typedef {{id:string,code:string,name:string,account_type:RestaurantAccountType,is_active:boolean,balance?:unknown,ledger_balance?:unknown,cash_flow_classification?:string|null}} RestaurantAccountRpcExpectedView */
/** The local manual-submit SQL result returns a UUID ID; the renderer still does not validate the command response. @typedef {{result?:{id?:string}|null}|null|undefined} LocalOpeningSubmissionExpectedView */
/** @typedef {{code:string,name:string,accountType:string,parentId:string,description:string}} AccountFormView */
/** @typedef {{accountId:string,equityAccountId:string,entryDate:string,amount:string,evidenceRef?:string}} OpeningBalanceFormView */
/** @typedef {{command:unknown,operation_id:unknown,payload:Record<string,unknown>}} LocalAccountingPendingIntentExpectedView */

/** @type {AccountFormView} */
const blankAccount = { code: '', name: '', accountType: 'asset', parentId: '', description: '' }
/** @type {OpeningBalanceFormView} */
const blankOpening = { accountId: '', equityAccountId: '', entryDate: today(), amount: '' }

export default function RestaurantChartOfAccounts() {
  const access = useAccess()
  const { user } = useAuth()
  const { settings } = useSettings()
  const localAuthority = user?.localAuthority === true || settings?.authority_mode === 'bar_local'
  const localApi = useMemo(() => localAuthority ? createBarLocalAccountingApi(window.api?.barLocal, { businessId: settings?.lodge_id || settings?.id, outletId: settings?.outlet_id, staffId: user?.id }) : null, [localAuthority, settings?.lodge_id, settings?.id, settings?.outlet_id, user?.id])
  const localApiForAuthority = () => {
    if (!localApi) throw new Error('Local Bar accounting scope is unavailable. Sign in again before continuing.')
    return localApi
  }
  const [pendingLocal, setPendingLocal] = useState(/** @type {LocalAccountingPendingIntentExpectedView|null} */ (null))
  const [localCashFlowSupported, setLocalCashFlowSupported] = useState(false)
  const canManage = canAccessCapability(access, 'accounting.manage')
  const canExport = canAccessCapability(access, 'export.manage')
  const [accounts, setAccounts] = useState(/** @type {RestaurantAccountReadView[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [account, setAccount] = useState(/** @type {AccountFormView} */ (blankAccount))
  const [editingAccount, setEditingAccount] = useState(/** @type {RestaurantAccountReadView|null} */ (null))
  const [opening, setOpening] = useState(/** @type {OpeningBalanceFormView} */ (blankOpening))

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      if (localAuthority) {
        const api = localApiForAuthority()
        const rows = await api.list(true)
        setAccounts(rows)
        setLocalCashFlowSupported(api.supportsCashFlow())
        setPendingLocal(api.hasPending(window.localStorage))
        return
      }
      const rpcRows = /** @type {RestaurantAccountRpcExpectedView[]} */ (unwrap(await accountingInvoke('getAccounts'), []))
      setAccounts(rpcRows.map(row => ({ ...row, balance: row.balance ?? row.ledger_balance ?? 0 })))
    }
    catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }, [localAuthority, localApi])
  useEffect(() => { load() }, [load])

  const grouped = useMemo(() => /** @type {Array<[RestaurantAccountType, RestaurantAccountReadView[]]>} */ (
    ['asset','liability','equity','revenue','expense'].map(type => [type, accounts.filter(a => a.account_type === type)])
  ), [accounts])
  const activeEquity = accounts.filter(a => a.account_type === 'equity' && a.is_active)

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const create = async (event) => {
    event.preventDefault(); setBusy('create'); setError(''); setNotice('')
    try {
      if (localAuthority) await localApiForAuthority().save(window.localStorage, {
        code: account.code, name: account.name, type: account.accountType,
        active: editingAccount ? editingAccount.is_active : true,
        ...(editingAccount ? { expected_version: editingAccount.version } : {})
      })
      else await accountingInvoke('createAccount', { ...account, parentId: account.parentId || null })
      setAccount(blankAccount); setEditingAccount(null)
      setNotice(editingAccount ? 'Account changes were saved. Posted history remains unchanged.' : 'Account created. No balance was invented; opening value must be posted as a dated journal below.')
      await load()
    } catch (e) { setError(e.message); if (localAuthority && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const postOpening = async (event) => {
    event.preventDefault(); setBusy('opening'); setError(''); setNotice('')
    try {
      let submittedDraftId = ''
      if (localAuthority) { const target = accounts.find(row => row.id === opening.accountId); const submitted = /** @type {LocalOpeningSubmissionExpectedView} */ (await localApiForAuthority().postOpening(window.localStorage, { account_code: opening.accountId, account_type: target?.account_type, equity_code: opening.equityAccountId, entry_date: opening.entryDate, amount: opening.amount, evidence_ref: opening.evidenceRef })); submittedDraftId = submitted?.result?.id || '' }
      else await runIdempotent(`opening:${opening.accountId}:${opening.entryDate}`, operationKey => accountingInvoke('postOpeningBalance', { ...opening, amount: Number(opening.amount), operationKey }))
      setOpening(blankOpening); setNotice(localAuthority?`Opening journal ${submittedDraftId} submitted. Use General Ledger to review, independently approve and post it.`:'Opening balance posted as a balanced, immutable journal.'); await load()
    } catch (e) { setError(e.message); if (localAuthority && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }
  const seed = async () => {
    setBusy('seed'); setError(''); setNotice('')
    try {
      if (localAuthority) {
        const result = await localApiForAuthority().seedDefaults(window.localStorage)
        setNotice(`Local default chart ready. Added ${result.inserted} account${result.inserted === 1 ? '' : 's'}; ${result.skipped} existing account${result.skipped === 1 ? '' : 's'} were left unchanged.`)
      } else await accountingInvoke('seedAccounts')
      if (!localAuthority) setNotice('Default accounts are available. Existing codes were not duplicated.')
      await load()
    }
    catch (e) { setError(e.message) } finally { setBusy('') }
  }
  /** @param {RestaurantAccountReadView} item @param {string} classification */
  const classify = async (item, classification) => {
    setBusy(item.id); setError('')
    try {
      if (localAuthority) await localApiForAuthority().save(window.localStorage, {
        code: item.code, name: item.name, type: item.account_type, active: item.is_active,
        expected_version: item.version, cash_flow_classification: classification || null
      })
      else await accountingInvoke('setCashFlow', item.id, classification)
      setNotice('Cash-flow classification saved to the account record.'); await load()
    } catch (e) { setError(e.message); if (localAuthority && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }

  /** @param {RestaurantAccountReadView} item */
  const deactivate = async (item) => {
    if (!window.confirm(`Deactivate ${item.code} — ${item.name}? Historical journal activity remains intact.`)) return
    setBusy(item.id); setError('')
    try {
      if (localAuthority) await localApiForAuthority().save(window.localStorage, { code: item.code, name: item.name, type: item.account_type, active: false, expected_version: item.version })
      else await accountingInvoke('deleteAccount', item.id)
      await load()
    } catch (e) { setError(e.message); if (localAuthority && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }

  /** @param {RestaurantAccountReadView} item */
  const reactivate = async (item) => {
    if (!localAuthority || !window.confirm(`Reactivate ${item.code} — ${item.name}? It will be available to new local accounting workflows.`)) return
    setBusy(item.id); setError(''); setNotice('')
    try {
      await localApiForAuthority().save(window.localStorage, { code: item.code, name: item.name, type: item.account_type, active: true, expected_version: item.version })
      setNotice(`Account ${item.code} is active again.`); await load()
    } catch (e) { setError(e.message); if (localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }

  const retryLocal = async () => {
    setBusy('retry'); setError('')
    try { await localApiForAuthority().retry(window.localStorage); setPendingLocal(null); setNotice('The saved accounting operation was confirmed by the local authority.'); await load() }
    catch (e) { setError(e.message); if (localApi) setPendingLocal(localApi.hasPending(window.localStorage)) }
    finally { setBusy('') }
  }

  const exportLocal = () => {
    try {
      if (!canExport || !localAuthority || loading || error) throw new Error('A complete, authorized local chart is required before export.')
      downloadLocalAccountingCsv({
        fileName: 'bar-chart-of-accounts',
        headers: ['Account code', 'Account name', 'Account type', 'Cash-flow classification', 'Status', 'Ledger balance', 'Version'],
        rows: accounts.map(row => [row.code, row.name, row.account_type, row.cash_flow_classification || '', row.is_active ? 'active' : 'inactive', row.balance, row.version])
      })
      setNotice('The complete local chart of accounts was downloaded as CSV.')
    } catch (e) { setError(e.message) }
  }

  return <AccountingPage localAuthorityReady={localAuthority} title="Chart of accounts" description="Create the business-scoped account structure used by every accounting workflow. Posted history remains immutable when an account is deactivated." actions={<>{localAuthority && canExport && <AccountingButton tone="secondary" onClick={exportLocal} disabled={loading || Boolean(error)}>Download CSV</AccountingButton>}{!localAuthority && <AccountingExportButton fileName="chart-of-accounts" exportOperation="exportChart" onError={setError}/>}<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15}/>Refresh</AccountingButton></>}>
    <AccountingNotice>Balances shown here are ledger-derived. Opening balances require an account, an equity offset, a date, and a retry-safe journal posting.</AccountingNotice>
    {localAuthority && <AccountingNotice>Local accounts and submitted opening journal evidence are stored in this Bar’s database. Opening journals require independent approval and posting in General Ledger. Cash-flow classifications are saved with the account version and used in local statement snapshots.</AccountingNotice>}
    {localAuthority && !localCashFlowSupported && <AccountingNotice type="warning">This local database has not reported the cash-flow classification migration. Account editing and default chart setup remain available; classification controls stay locked until the local database is updated.</AccountingNotice>}
    {localAuthority && pendingLocal !== null && <AccountingNotice type="warning">A local accounting operation has an unresolved result. Retry the saved operation before continuing. <button type="button" disabled={busy==='retry'} onClick={retryLocal} className="ml-2 underline">Retry saved operation</button></AccountingNotice>}
    {error && <AccountingNotice type="error">{error}</AccountingNotice>}{notice && <AccountingNotice type="success">{notice}</AccountingNotice>}
    {loading ? <AccountingLoading/> : <>
      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <AccountingPanel title="Accounts" actions={canManage && <AccountingButton tone="secondary" busy={busy==='seed'} disabled={Boolean(pendingLocal)} onClick={seed}><Sparkles size={15}/>Seed defaults</AccountingButton>}>
          {accounts.length === 0 ? <EmptyState title="No accounts configured" description="Seed the standard chart or create the first account."/> :
            <div className="space-y-5">{grouped.map(([type, rows]) => rows.length > 0 && <div key={type}><h3 className="mb-2 text-xs font-black uppercase tracking-wider text-slate-500">{type}</h3><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Code</th><th>Name</th><th className="text-right">Balance</th><th>Status</th><th>Cash flow</th><th/></tr></thead><tbody>{rows.map(row => <tr key={row.id} className="border-b border-slate-100"><td className="py-2 font-mono font-bold">{row.code}</td><td>{row.name}</td><td className="text-right font-semibold">{money(row.balance)}</td><td>{row.is_active ? 'Active' : 'Inactive'}</td><td>{canManage && row.is_active ? <select aria-label={`Cash-flow classification for ${row.name}`} className="rounded border border-slate-200 px-2 py-1 text-xs" value={row.cash_flow_classification||''} disabled={busy===row.id || Boolean(pendingLocal) || (localAuthority && !localCashFlowSupported)} onChange={e=>classify(row,e.target.value)}><option value="">Unclassified</option>{row.account_type==='asset'&&<option value="cash">Cash</option>}<option value="operating">Operating</option><option value="investing">Investing</option><option value="financing">Financing</option></select> : <span className="text-xs text-slate-500">{row.cash_flow_classification || 'Unclassified'}</span>}</td><td className="text-right">{canManage && localAuthority && <button className="mr-2 text-xs font-bold text-slate-700" disabled={busy===row.id || Boolean(pendingLocal)} onClick={()=>{setEditingAccount(row);setAccount({code:row.code,name:row.name,accountType:row.account_type,parentId:'',description:''})}}>Edit</button>}{canManage && row.is_active && <button className="text-xs font-bold text-rose-700" disabled={busy===row.id || Boolean(pendingLocal)} onClick={()=>deactivate(row)}>Deactivate</button>}{canManage && localAuthority && !row.is_active && <button className="text-xs font-bold text-emerald-700" disabled={busy===row.id || Boolean(pendingLocal)} onClick={()=>reactivate(row)}>Reactivate</button>}</td></tr>)}</tbody></table></div></div>)}</div>}
        </AccountingPanel>
        <div className="space-y-4">
          <AccountingPanel title={editingAccount ? 'Edit account' : 'Create account'} description="Account codes are unique within this company. Posted journal history prevents changing an account’s financial type.">
            {!canManage ? <AccountingNotice type="warning">You have read-only Accounting access.</AccountingNotice> : <form className="space-y-3" onSubmit={create}>
              <label className={labelClass}>Code<input required className={inputClass} value={account.code} disabled={Boolean(editingAccount)} onChange={e=>setAccount({...account,code:e.target.value})}/></label>
              <label className={labelClass}>Name<input required className={inputClass} value={account.name} onChange={e=>setAccount({...account,name:e.target.value})}/></label>
              <label className={labelClass}>Type<select className={inputClass} value={account.accountType} onChange={e=>setAccount({...account,accountType:e.target.value})}>{['asset','liability','equity','revenue','expense'].map(x=><option key={x}>{x}</option>)}</select></label>
              {!localAuthority && <label className={labelClass}>Parent (optional)<select className={inputClass} value={account.parentId} onChange={e=>setAccount({...account,parentId:e.target.value})}><option value="">None</option>{accounts.filter(a=>a.is_active).map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>}
              {!localAuthority && <label className={labelClass}>Description<textarea className={inputClass} value={account.description} onChange={e=>setAccount({...account,description:e.target.value})}/></label>}
              <div className="flex flex-wrap gap-2"><AccountingButton busy={busy==='create'} disabled={Boolean(pendingLocal)} type="submit"><Plus size={15}/>{editingAccount ? 'Save account' : 'Create account'}</AccountingButton>{editingAccount&&<AccountingButton tone="secondary" type="button" onClick={()=>{setEditingAccount(null);setAccount(blankAccount)}}>Cancel edit</AccountingButton>}</div>
            </form>}
          </AccountingPanel>
          <AccountingPanel title="Post opening balance" description="Creates a dated double-entry journal against equity.">
            {!canManage ? <AccountingNotice type="warning">Manage permission is required.</AccountingNotice> : <form className="space-y-3" onSubmit={postOpening}>
              <label className={labelClass}>Account<select required className={inputClass} value={opening.accountId} onChange={e=>setOpening({...opening,accountId:e.target.value})}><option value="">Select</option>{accounts.filter(a=>a.is_active).map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>
              <label className={labelClass}>Equity offset<select required className={inputClass} value={opening.equityAccountId} onChange={e=>setOpening({...opening,equityAccountId:e.target.value})}><option value="">Select</option>{activeEquity.map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>
              <label className={labelClass}>Entry date<input required type="date" className={inputClass} value={opening.entryDate} onChange={e=>setOpening({...opening,entryDate:e.target.value})}/></label>
              {localAuthority&&<label className={labelClass}>Source document reference<input required className={inputClass} value={opening.evidenceRef||''} onChange={e=>setOpening({...opening,evidenceRef:e.target.value})}/></label>}<label className={labelClass}>Amount<input required type="number" step="0.01" min="0.01" className={inputClass} value={opening.amount} onChange={e=>setOpening({...opening,amount:e.target.value})}/></label>
              <AccountingButton busy={busy==='opening'} type="submit"><Scale size={15}/>Post balanced opening</AccountingButton>
            </form>}
          </AccountingPanel>
        </div>
      </div>
    </>}
  </AccountingPage>
}

