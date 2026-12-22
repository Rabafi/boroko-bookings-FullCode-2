import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus, RefreshCw, Scale, Sparkles } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { createBarLocalAccountingApi } from './barLocalAccountingApi.js'
import { useAccountingPrompt } from './AccountingPromptDialog'
import { confirmLocalAccountDeactivation } from './accountDeactivationConfirmation.js'
import { canAccessCapability } from '../../../../shared/accessControl'
import { AccountingButton, AccountingError, AccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage, AccountingPanel, EmptyState, accountingInvoke, inputClass, labelClass, money, runIdempotent, today, unwrap, useLocalAccountingScope } from './RestaurantAccountingUi'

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
  const local = useLocalAccountingScope()
  const localApi = useMemo(() => {
    if (!local.isLocalBar || !local.localScopeVerified) return null
    try { return createBarLocalAccountingApi(window.api.barLocal, local.localScope) } catch { return null }
  }, [local.isLocalBar, local.localScopeVerified, local.localScopeKey])
  const canManage = canAccessCapability(access, 'accounting.manage')
  const { promptText, dialog: promptDialog } = useAccountingPrompt()
  const canExport = canAccessCapability(access, 'export.manage')
  const [accounts, setAccounts] = useState(/** @type {RestaurantAccountReadView[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [account, setAccount] = useState(blankAccount)
  const [opening, setOpening] = useState(blankOpening)
  const [openingEvidence, setOpeningEvidence] = useState('')
  const [pendingLocal, setPendingLocal] = useState(/** @type {LocalAccountingPendingIntentExpectedView|null} */ (null))
  const [editingAccount, setEditingAccount] = useState(/** @type {RestaurantAccountReadView|null} */ (null))
  const confirmationScope = useRef({ key: '', verified: false, canManage: false, accounts })
  confirmationScope.current = { key: local.localScopeKey, verified: local.localScopeVerified, canManage, accounts }

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local accounting adapters are unavailable. Sign in again to this Bar; no cloud accounting request was made.')
        setAccounts(await localApi.list(true))
        setPendingLocal(localApi.hasPending(window.localStorage))
      } else {
        setAccounts(unwrap(await accountingInvoke('getAccounts'), []).map(row => ({ ...row, balance: row.balance ?? row.ledger_balance ?? 0 })))
      }
    }
    catch (e) { setError(e.message); if (local.isLocalBar && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) }
    finally { setLoading(false) }
  }, [local.isLocalBar, localApi])
  useEffect(() => { load() }, [load])

  const grouped = useMemo(() => /** @type {Array<[RestaurantAccountType, RestaurantAccountReadView[]]>} */ (
    ['asset','liability','equity','revenue','expense'].map(type => [type, accounts.filter(a => a.account_type === type)])
  ), [accounts])
  const activeEquity = accounts.filter(a => a.account_type === 'equity' && a.is_active)

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const create = async (event) => {
    event.preventDefault(); setBusy('create'); setError(''); setNotice('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local accounting adapters are unavailable. Sign in again to this Bar.')
        await localApi.save(window.localStorage, { code: account.code, name: account.name, type: account.accountType, active: editingAccount ? editingAccount.is_active : true, parent_code: account.parentId || null, description: account.description || null, ...(editingAccount ? { expected_version: editingAccount.version } : {}) })
      } else {
        await accountingInvoke('createAccount', { ...account, parentId: account.parentId || null })
      }
      setAccount(blankAccount); setEditingAccount(null); setNotice(editingAccount ? 'Account changes were saved. Posted history remains unchanged.' : 'Account created. No balance was invented; opening value must be posted as a dated journal below.'); await load()
    } catch (e) { setError(e.message); if (local.isLocalBar && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const postOpening = async (event) => {
    event.preventDefault(); setBusy('opening'); setError(''); setNotice('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local accounting adapters are unavailable. Sign in again to this Bar.')
        const accountRow = accounts.find((a) => a.id === opening.accountId)
        const equityRow = accounts.find((a) => a.id === opening.equityAccountId)
        if (!accountRow || !equityRow) throw new Error('Choose the opening account and equity offset from the local chart.')
        const submitted = await localApi.postOpening(window.localStorage, {
          amount: String(opening.amount), account_code: accountRow.code, account_type: accountRow.account_type,
          equity_code: equityRow.code, entry_date: opening.entryDate, evidence_ref: openingEvidence,
        })
        // A1: link the exact authoritative manual-journal draft receipt.
        // accounting.manual.submit returns the draft id/status; never claim
        // success without it, and never invite a resubmit that could create
        // a second opening draft.
        const draftId = submitted?.result?.id || submitted?.receipt?.id || ''
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(draftId)) || submitted?.result?.status !== 'submitted') {
          setNotice('Opening balance journal was submitted on this Bar, but this device could not read its draft ID from the receipt. Find the opening journal in General Ledger → Pending manual journals before submitting anything else; do not submit this opening again.')
        } else {
          setNotice(`Opening balance submitted as manual journal draft ${draftId} for independent approval. It is not posted until another authorized user approves and posts draft ${draftId} in the General Ledger.`)
        }
      } else {
        await runIdempotent(`opening:${opening.accountId}:${opening.entryDate}`, operationKey => accountingInvoke('postOpeningBalance', { ...opening, amount: Number(opening.amount), operationKey }))
        setNotice('Opening balance posted as a balanced, immutable journal.')
      }
      setOpening(blankOpening); setOpeningEvidence(''); await load()
    } catch (e) { setError(e.message); if (local.isLocalBar && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }
  const seed = async () => {
    setBusy('seed'); setError(''); setNotice('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local accounting adapters are unavailable. Sign in again to this Bar.')
        const seeded = await localApi.seedDefaults(window.localStorage)
        setNotice(`Default accounts available (${seeded.inserted} created, ${seeded.skipped} already existed). Existing codes were not duplicated.`)
      } else {
        await accountingInvoke('seedAccounts'); setNotice('Default accounts are available. Existing codes were not duplicated.')
      }
      await load()
    }
    catch (e) { setError(e.message); if (local.isLocalBar && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }
  /** @param {RestaurantAccountReadView} item @param {string} classification */
  const classify = async (item, classification) => {
    setBusy(item.id); setError('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local accounting adapters are unavailable. Sign in again to this Bar.')
        await localApi.save(window.localStorage, { code: item.code, name: item.name, type: item.account_type, active: item.is_active, expected_version: item.version, parent_code: item.parent_code || null, description: item.description || null, cash_flow_classification: classification || null })
      } else {
        await accountingInvoke('setCashFlow', item.id, classification)
      }
      setNotice('Cash-flow classification saved.'); await load()
    } catch (e) { setError(e.message); if (local.isLocalBar && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }

  /** @param {RestaurantAccountReadView} item */
  const deactivate = async (item) => {
    if (local.isLocalBar) {
      const scopeKey = local.localScopeKey
      const enteredCode = await promptText({ title: `Deactivate ${item.code} — ${item.name}?`,
        label: `Type ${item.code} to confirm. Historical journal activity remains intact.`, confirmLabel: 'Deactivate account' })
      if (enteredCode === null) return
      const current = confirmationScope.current
      if (!confirmLocalAccountDeactivation({ enteredCode, account: item,
        currentAccount: current.accounts.find(row => row.id === item.id), scopeKey,
        currentScopeKey: current.key, verified: current.verified, canManage: current.canManage })) {
        setError('Confirmation or account access changed. Refresh the chart and review the account again.')
        return
      }
    } else if (!window.confirm(`Deactivate ${item.code} — ${item.name}? Historical journal activity remains intact.`)) return
    setBusy(item.id); setError('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local accounting adapters are unavailable. Sign in again to this Bar.')
        await localApi.save(window.localStorage, { code: item.code, name: item.name, type: item.account_type, active: false, expected_version: item.version, parent_code: item.parent_code || null, description: item.description || null, ...(item.cash_flow_classification ? { cash_flow_classification: item.cash_flow_classification } : {}) })
      } else {
        await accountingInvoke('deleteAccount', item.id)
      }
      await load()
    } catch (e) { setError(e.message); if (local.isLocalBar && localApi) setPendingLocal(localApi.hasPending(window.localStorage)) } finally { setBusy('') }
  }

  return <AccountingPage title="Chart of accounts" description="Create the business-scoped account structure used by every accounting workflow. Posted history remains immutable when an account is deactivated." localReadiness={local.localReadiness} actions={<>{/* A1/export: no governed local export contract exists for the chart
      (accounting.accounts.list is accounting.read; the only local
      export.manage contracts are outbox bundles and payroll exports), so
      no local export button is offered instead of an ungoverned download. */}
      {!local.isLocalBar && <AccountingExportButton fileName="chart-of-accounts" exportOperation="exportChart" onError={setError}/>}<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15}/>Refresh</AccountingButton></>}>
    {promptDialog}
    <AccountingNotice>Balances shown here are ledger-derived. Opening balances require an account, an equity offset, a date, and a retry-safe journal posting.</AccountingNotice>
    {local.isLocalBar && <AccountingNotice type="warning">Export is unavailable on a local Bar for the chart of accounts: there is no governed local export contract under export.manage for this report. No chart file is downloaded.</AccountingNotice>}
    {error && <AccountingNotice type="error">{error}</AccountingNotice>}{notice && <AccountingNotice type="success">{notice}</AccountingNotice>}
    {loading ? <AccountingLoading/> : <>
      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <AccountingPanel title="Accounts" actions={canManage && <AccountingButton tone="secondary" busy={busy==='seed'} disabled={Boolean(pendingLocal)} onClick={seed}><Sparkles size={15}/>Seed defaults</AccountingButton>}>
          {accounts.length === 0 ? <EmptyState title="No accounts configured" description="Seed the standard chart or create the first account."/> :
            <div className="space-y-5">{grouped.map(([type, rows]) => rows.length > 0 && <div key={type}><h3 className="mb-2 text-xs font-black uppercase tracking-wider text-slate-500">{type}</h3><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Code</th><th>Name</th><th className="text-right">Balance</th><th>Status</th><th/></tr></thead><tbody>{rows.map(row => <tr key={row.id} className="border-b border-slate-100"><td className="py-2 font-mono font-bold">{row.code}</td><td>{row.name}{row.parent_code && <><br/><small className="text-slate-400">Parent {row.parent_code}</small></>}{row.description && <><br/><small className="text-slate-400">{row.description}</small></>}</td><td className="text-right font-semibold">{money(row.balance)}</td><td>{row.is_active ? 'Active' : 'Inactive'}</td><td className="text-right">{canManage && row.is_active && <div className="flex justify-end gap-2">{local.isLocalBar && <button className="text-xs font-bold text-slate-600" onClick={()=>{setEditingAccount(row); setAccount({code:row.code,name:row.name,accountType:row.account_type,parentId:row.parent_code||'',description:row.description||''})}}>Edit</button>}<select aria-label={`Cash-flow classification for ${row.name}`} className="rounded border border-slate-200 px-2 py-1 text-xs" value={row.cash_flow_classification||''} onChange={e=>classify(row,e.target.value)}><option value="">Cash-flow class</option>{row.account_type==='asset'&&<option value="cash">cash</option>}<option value="operating">operating</option><option value="investing">investing</option><option value="financing">financing</option></select><button className="text-xs font-bold text-rose-700" disabled={busy===row.id} onClick={()=>deactivate(row)}>Deactivate</button></div>}</td></tr>)}</tbody></table></div></div>)}</div>}
        </AccountingPanel>
        <div className="space-y-4">
          <AccountingPanel title={editingAccount ? 'Edit account' : 'Create account'} description="Account codes are unique within this company. Posted journal history prevents changing an account’s financial type.">
            {!canManage ? <AccountingNotice type="warning">You have read-only Accounting access.</AccountingNotice> : <form className="space-y-3" onSubmit={create}>
              <label className={labelClass}>Code<input required className={inputClass} value={account.code} disabled={Boolean(editingAccount)} onChange={e=>setAccount({...account,code:e.target.value})}/></label>
              <label className={labelClass}>Name<input required className={inputClass} value={account.name} onChange={e=>setAccount({...account,name:e.target.value})}/></label>
              <label className={labelClass}>Type<select className={inputClass} value={account.accountType} onChange={e=>setAccount({...account,accountType:e.target.value})}>{['asset','liability','equity','revenue','expense'].map(x=><option key={x}>{x}</option>)}</select></label>
              {/* A1: parent/description round-trip on both surfaces (local
                  parent values are account codes; hosted are account ids). */}
              <label className={labelClass}>Parent (optional)<select className={inputClass} value={account.parentId} onChange={e=>setAccount({...account,parentId:e.target.value})}><option value="">None</option>{accounts.filter(a=>a.is_active).map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>
              <label className={labelClass}>Description<textarea className={inputClass} value={account.description} onChange={e=>setAccount({...account,description:e.target.value})}/></label>
              <AccountingButton busy={busy==='create'} type="submit"><Plus size={15}/>{editingAccount ? 'Save changes' : 'Create account'}</AccountingButton>{editingAccount && <AccountingButton type="button" tone="secondary" onClick={()=>{setEditingAccount(null); setAccount(blankAccount)}}>Cancel edit</AccountingButton>}
            </form>}
          </AccountingPanel>
          <AccountingPanel title="Post opening balance" description="Creates a dated double-entry journal against equity.">
            {!canManage ? <AccountingNotice type="warning">Manage permission is required.</AccountingNotice> : <form className="space-y-3" onSubmit={postOpening}>
              <label className={labelClass}>Account<select required className={inputClass} value={opening.accountId} onChange={e=>setOpening({...opening,accountId:e.target.value})}><option value="">Select</option>{accounts.filter(a=>a.is_active).map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>
              <label className={labelClass}>Equity offset<select required className={inputClass} value={opening.equityAccountId} onChange={e=>setOpening({...opening,equityAccountId:e.target.value})}><option value="">Select</option>{activeEquity.map(a=><option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>
              <label className={labelClass}>Entry date<input required type="date" className={inputClass} value={opening.entryDate} onChange={e=>setOpening({...opening,entryDate:e.target.value})}/></label>
              <label className={labelClass}>Amount<input required type="number" step="0.01" min="0.01" className={inputClass} value={opening.amount} onChange={e=>setOpening({...opening,amount:e.target.value})}/></label>
              {local.isLocalBar && <label className={labelClass}>Evidence reference<input required className={inputClass} value={openingEvidence} onChange={e=>setOpeningEvidence(e.target.value)} placeholder="Source document reference for independent approval"/></label>}
              <AccountingButton busy={busy==='opening'} type="submit"><Scale size={15}/>Post balanced opening</AccountingButton>
            </form>}
          </AccountingPanel>
        </div>
      </div>
    </>}
  </AccountingPage>
}

