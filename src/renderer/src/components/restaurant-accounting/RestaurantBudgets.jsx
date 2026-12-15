import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Copy, RefreshCw, Save } from 'lucide-react'
import { useAccess, useAuth } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { AccountingButton, AccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage, AccountingPanel, EmptyState, accountingInvoke, inputClass, labelClass, money, runIdempotent, unwrap, useLocalAccountingScope } from './RestaurantAccountingUi'
import { normalizeBudgetResponse } from './budgetResponse'
import { createBarLocalBudgetsApi } from './barLocalBudgetsApi.js'

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** @typedef {'revenue'|'expense'} BudgetAccountTypeReadView */
/** @typedef {{account_id: string, code: string, name: string, account_type: BudgetAccountTypeReadView, months: Record<string, number>}} BudgetMatrixRowReadView */
/** Template identity and label are checked by normalizeBudgetResponse; nested line values are not inspected here. */
/** @typedef {{id: string, name: string, lines: unknown[]}} BudgetTemplateReadView */
/** @typedef {{matrix: BudgetMatrixRowReadView[], templates: BudgetTemplateReadView[], version_id?: unknown, version_status?: unknown, complete: boolean}} NormalizedBudgetDataReadView */
/** The normalizer validates matrix rows/months and template identities before returning valid data. */
/** @typedef {{valid: boolean, data: NormalizedBudgetDataReadView, error: string}} NormalizedBudgetResponseReadView */
/** @typedef {{code: string, name: string, type: 'asset'|'liability'|'equity'|'revenue'|'expense', active: boolean, version: number}} LocalBudgetAccountReadView */
/** @typedef {{id: string, name: string, period_start: unknown, period_end: unknown, active: boolean, version: number}} LocalBudgetSummaryReadView */
/** @typedef {{account_code: string, amount: string, description: string, account_name: string, account_type: 'asset'|'liability'|'equity'|'revenue'|'expense', actual_amount: string, variance: string}} LocalBudgetActualLineReadView */
/** Local adapter validates budget identity/period/version, lines, accounts, journal rows and snapshot watermark before returning detail. */
/** @typedef {LocalBudgetSummaryReadView & {lines: LocalBudgetActualLineReadView[], snapshot_watermark: number}} LocalBudgetDetailReadView */
/** `load()` returns these two validated collections plus its verified snapshot watermark. */
/** @typedef {{budgets: LocalBudgetSummaryReadView[], accounts: LocalBudgetAccountReadView[], snapshot_watermark: number}} LocalBudgetListReadView */
/** Initial renderer state predates the first local snapshot and therefore omits its watermark. */
/** @typedef {Omit<LocalBudgetListReadView, 'snapshot_watermark'> & {snapshot_watermark?: number}} LocalBudgetListStateView */
const emptyData = { matrix: [], templates: [], version_id: null, version_status: null, complete: false }

function HostedRestaurantBudgets() {
  const access = useAccess()
  const local = useLocalAccountingScope()
  const localReadiness = local.isLocalBar ? (local.localScopeVerified ? { error: 'Budgets are not yet available on a local Bar. No cloud accounting request was made.' } : (local.localScopeError ? { error: local.localScopeError } : null)) : undefined
  const canManage = canAccessCapability(access, 'accounting.manage')
  const [year, setYear] = useState(new Date().getFullYear())
  const [data, setData] = useState(/** @type {NormalizedBudgetDataReadView} */ (emptyData))
  const [draft, setDraft] = useState(/** @type {Record<string, string>} */ ({}))
  const [template, setTemplate] = useState({ name: '', description: '', accountId: '', defaultAmount: '' })
  const [apply, setApply] = useState({ templateId: '', month: new Date().getMonth() + 1 })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [budgetDataValid, setBudgetDataValid] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    setBudgetDataValid(false)
    try {
      if (local.isLocalBar) throw new Error(local.localScopeError || 'Budgets are not yet available on a local Bar. No cloud accounting request was made.')
      const response = unwrap(await accountingInvoke('getBudgets', Number(year)))
      // normalizeBudgetResponse performs the checks documented by NormalizedBudgetResponseReadView; raw RPC data remains unknown until it reaches this boundary.
      const normalized = /** @type {NormalizedBudgetResponseReadView} */ (normalizeBudgetResponse(response))
      setData(normalized.data)
      setBudgetDataValid(normalized.valid)
      setError(normalized.error)
      const nextDraft = /** @type {Record<string, string>} */ ({})
      normalized.data.matrix.forEach((row) => {
        for (let month = 1; month <= 12; month += 1) nextDraft[`${row.account_id}:${month}`] = String(row.months[month] ?? 0)
      })
      setDraft(nextDraft)
    } catch (loadError) {
      setData(emptyData)
      setDraft({})
      setError(loadError?.message || 'Budget data could not be loaded. Saving and approval are disabled.')
    } finally {
      setLoading(false)
    }
  }, [year, local.isLocalBar, local.localScopeError])

  useEffect(() => { load() }, [load])

  const entries = useMemo(() => data.matrix.flatMap((row) => months.map((_, index) => ({
    account_id: row.account_id,
    month: index + 1,
    amount: Number(draft[`${row.account_id}:${index + 1}`] || 0)
  }))), [data.matrix, draft])

  const save = async () => {
    if (!budgetDataValid || !data.complete || year < 2000 || year > 2100) return
    setBusy('save')
    setError('')
    try {
      await runIdempotent(`budget-matrix:${year}`, (/** @type {string} */ key) => accountingInvoke('saveBudgets', Number(year), entries, key))
      setNotice(`The complete ${year} budget matrix was saved atomically.`)
      await load()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setBusy('')
    }
  }

  const approve = async () => {
    if (!budgetDataValid || !data.complete || !data.version_id) return
    setBusy('approve')
    setError('')
    try {
      await accountingInvoke('approveBudgetVersion', data.version_id)
      setNotice('The budget version was approved.')
      await load()
    } catch (approvalError) {
      setError(approvalError.message)
    } finally {
      setBusy('')
    }
  }

  const createTemplate = async (/** @type {import('react').FormEvent<HTMLFormElement>} */ event) => {
    event.preventDefault()
    if (!budgetDataValid) return
    setBusy('template')
    setError('')
    try {
      await runIdempotent(`budget-template:${template.name}`, (/** @type {string} */ operationKey) => accountingInvoke('createBudgetTemplate', {
        name: template.name,
        description: template.description,
        operationKey,
        lines: [{ account_id: template.accountId, default_amount: Number(template.defaultAmount) }]
      }))
      setTemplate({ name: '', description: '', accountId: '', defaultAmount: '' })
      setNotice('Budget template saved with lodge-validated account ownership.')
      await load()
    } catch (templateError) {
      setError(templateError.message)
    } finally {
      setBusy('')
    }
  }

  const applyTemplate = async (/** @type {import('react').FormEvent<HTMLFormElement>} */ event) => {
    event.preventDefault()
    if (!budgetDataValid || year < 2000 || year > 2100) return
    setBusy('apply')
    setError('')
    try {
      await runIdempotent(`budget-template-apply:${apply.templateId}:${year}:${apply.month}`, (/** @type {string} */ operationKey) => accountingInvoke('applyBudgetTemplate', {
        templateId: apply.templateId,
        year: Number(year),
        month: Number(apply.month),
        operationKey
      }))
      setNotice('Template applied atomically to the selected month.')
      await load()
    } catch (templateError) {
      setError(templateError.message)
    } finally {
      setBusy('')
    }
  }

  const yearValid = Number.isInteger(year) && year >= 2000 && year <= 2100

  return <AccountingPage
    localReadiness={localReadiness}
    title="Budgets"
    description="Maintain a complete monthly revenue and expense matrix. Every account is lodge-validated and each save is atomic and retry-safe."
    actions={<>
      <AccountingExportButton fileName={`budget-${year}`} exportOperation="exportBudgets" exportArgs={[Number(year)]} disabled={!budgetDataValid} onError={setError} />
      <input aria-label="Budget year" type="number" min="2000" max="2100" className={`${inputClass} w-28`} value={year} onChange={(event) => setYear(Number(event.target.value))} />
      <AccountingButton tone="secondary" onClick={load}><RefreshCw size={15} />Refresh</AccountingButton>
      {canManage && <AccountingButton disabled={!budgetDataValid || !data.complete || !yearValid} busy={busy === 'save'} onClick={save}><Save size={15} />Save matrix</AccountingButton>}
      {canManage && data.version_id && data.version_status === 'draft' && <AccountingButton disabled={!budgetDataValid || !data.complete} tone="amber" busy={busy === 'approve'} onClick={approve}><CheckCircle2 size={15} />Approve version</AccountingButton>}
    </>}
  >
    <AccountingNotice>Only active revenue and expense accounts accept new budgets. Deactivating an account never removes historical statement activity. Version: {data.version_id ? `${data.version_status || 'draft'} · ${data.version_id}` : 'legacy/unversioned'}</AccountingNotice>
    {error && <AccountingNotice type="error">{error}</AccountingNotice>}
    {notice && <AccountingNotice type="success">{notice}</AccountingNotice>}
    {loading ? <AccountingLoading /> : <div className="space-y-4">
      <AccountingPanel title={`${year} monthly matrix`}>
        {data.matrix.length === 0 ? <EmptyState title="No active revenue or expense accounts" description="Configure the Chart of Accounts first." /> : <div className="overflow-x-auto"><table className="min-w-[1300px] w-full text-xs"><thead><tr className="border-b text-left text-slate-500"><th className="sticky left-0 bg-white py-2">Account</th>{months.map((month) => <th key={month} className="text-right">{month}</th>)}<th className="text-right">Annual</th></tr></thead><tbody>{data.matrix.map((row) => {
          const total = months.reduce((sum, _, index) => sum + Number(draft[`${row.account_id}:${index + 1}`] || 0), 0)
          return <tr key={row.account_id} className="border-b border-slate-100"><td className="sticky left-0 bg-white py-2 pr-3"><b>{row.code}</b> — {row.name}</td>{months.map((_, index) => <td key={index} className="pl-2"><input disabled={!canManage || !budgetDataValid} aria-label={`${row.name} ${months[index]}`} type="number" min="0" step="0.01" className="w-20 rounded border border-slate-200 px-2 py-1 text-right disabled:bg-slate-50" value={draft[`${row.account_id}:${index + 1}`] ?? '0'} onChange={(event) => setDraft({ ...draft, [`${row.account_id}:${index + 1}`]: event.target.value })} /></td>)}<td className="text-right font-bold">{money(total)}</td></tr>
        })}</tbody></table></div>}
      </AccountingPanel>
      {canManage && <div className="grid gap-4 xl:grid-cols-2">
        <AccountingPanel title="Create reusable template" description="Start with one default account line; additional templates can be created for other lines.">
          <form className="space-y-3" onSubmit={createTemplate}>
            <label className={labelClass}>Template name<input required className={inputClass} value={template.name} onChange={(event) => setTemplate({ ...template, name: event.target.value })} /></label>
            <label className={labelClass}>Description<input className={inputClass} value={template.description} onChange={(event) => setTemplate({ ...template, description: event.target.value })} /></label>
            <label className={labelClass}>Account<select required className={inputClass} value={template.accountId} onChange={(event) => setTemplate({ ...template, accountId: event.target.value })}><option value="">Select</option>{data.matrix.map((account) => <option key={account.account_id} value={account.account_id}>{account.code} — {account.name}</option>)}</select></label>
            <label className={labelClass}>Monthly default<input required type="number" min="0" step="0.01" className={inputClass} value={template.defaultAmount} onChange={(event) => setTemplate({ ...template, defaultAmount: event.target.value })} /></label>
            <AccountingButton disabled={!budgetDataValid} busy={busy === 'template'} type="submit">Create template</AccountingButton>
          </form>
        </AccountingPanel>
        <AccountingPanel title="Apply template to one month">
          <form className="space-y-3" onSubmit={applyTemplate}>
            <label className={labelClass}>Template<select required className={inputClass} value={apply.templateId} onChange={(event) => setApply({ ...apply, templateId: event.target.value })}><option value="">Select</option>{data.templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label className={labelClass}>Month<select className={inputClass} value={apply.month} onChange={(event) => setApply({ ...apply, month: Number(event.target.value) })}>{months.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}</select></label>
            <AccountingButton disabled={!budgetDataValid || !yearValid} busy={busy === 'apply'} type="submit"><Copy size={15} />Apply atomically</AccountingButton>
          </form>
        </AccountingPanel>
      </div>}
    </div>}
  </AccountingPage>
}

// Local Bar budgets (F20): scoped local adapter only — no hosted request.
function LocalBarBudgets() {
  const access = useAccess()
  const local = useLocalAccountingScope()
  const canManage = canAccessCapability(access, 'accounting.manage')
  const localApi = useMemo(() => {
    if (!local.localScopeVerified) return null
    try { return createBarLocalBudgetsApi(window.api.barLocal, local.localScope) } catch { return null }
  }, [local.localScopeVerified, local.localScopeKey])
  const [budgets, setBudgets] = useState([])
  const [accounts, setAccounts] = useState([])
  const [detail, setDetail] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [form, setForm] = useState({ name: '', periodStart: `${new Date().getFullYear()}-01-01`, periodEnd: `${new Date().getFullYear()}-12-31`, lines: [{ account_code: '', amount: '' }] })

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      local.requireLocalScope()
      if (!localApi) throw new Error('Local budget adapters are unavailable. Sign in again to this Bar; no cloud accounting request was made.')
      const loaded = await localApi.load()
      setBudgets(loaded.budgets); setAccounts(loaded.accounts)
    } catch (loadError) { setError(loadError.message) } finally { setLoading(false) }
  }, [localApi, local.localScopeKey])
  useEffect(() => { load() }, [load])

  const openBudget = async (budgetId) => {
    setBusy(`open:${budgetId}`); setError('')
    try { setDetail(await localApi.loadBudget(budgetId)) } catch (openError) { setError(openError.message) } finally { setBusy('') }
  }
  const openForEditOrCopy = async (budget, mode) => {
    setBusy(`${mode}:${budget.id}`); setError('')
    try {
      const loaded = await localApi.loadBudget(budget.id)
      setDetail(loaded)
      setForm({
        name: mode === 'copy' ? `${loaded.name} copy` : loaded.name,
        periodStart: loaded.period_start, periodEnd: loaded.period_end,
        lines: loaded.lines.map((line) => ({ account_code: line.account_code, amount: String(line.amount) })),
        budget_id: mode === 'edit' ? loaded.id : null,
        expected_version: mode === 'edit' ? loaded.version : null
      })
      setNotice(mode === 'copy'
        ? 'Copying creates a NEW budget draft from these lines. The original budget is unchanged; adjust the name/period before saving.'
        : 'Editing the selected version. Saving checks the version so a concurrent edit cannot be overwritten.')
    } catch (openError) { setError(openError.message) } finally { setBusy('') }
  }
  const save = async (event) => {
    event.preventDefault(); setBusy('save'); setError('')
    try {
      const payload = {
        name: form.name.trim(), period_start: form.periodStart, period_end: form.periodEnd,
        lines: form.lines.filter((line) => line.account_code && line.amount !== '').map((line) => ({ account_code: line.account_code, amount: line.amount })),
        ...(form.budget_id ? { budget_id: form.budget_id, expected_version: form.expected_version } : {})
      }
      const result = await localApi.submit(payload, form.budget_id ? `budget-edit:${form.budget_id}` : `budget:${form.name.trim().toLowerCase().replace(/[^a-z0-9:_-]+/g, '-')}:${form.periodStart}`)
      if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The local budget result is unresolved. Retry the same saved budget before continuing.')
      setNotice('Budget saved to this Bar.'); await load()
    } catch (saveError) { setError(saveError.message) } finally { setBusy('') }
  }
  const setLine = (index, key, value) => setForm((current) => ({ ...current, lines: current.lines.map((line, i) => i === index ? { ...line, [key]: value } : line) }))

  return <AccountingPage title="Budgets" description="Local Bar budgets with actuals from posted journals in this outlet." localReadiness={local.localReadiness} actions={<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15} />Refresh</AccountingButton>}>
    <AccountingNotice>Budgets are stored on this Bar only. No hosted Accounting request is made.</AccountingNotice>
    {error && <AccountingNotice type="error">{error}</AccountingNotice>}
    {notice && <AccountingNotice type="success">{notice}</AccountingNotice>}
    {loading ? <AccountingLoading /> : <div className="space-y-4">
      <AccountingPanel title="Budgets">
        {budgets.length === 0 ? <EmptyState title="No budgets yet" /> : <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-slate-500"><th>Name</th><th>Period</th><th>Active</th><th>Version</th><th /></tr></thead><tbody>{budgets.map((budget) => <tr key={budget.id} className="border-b border-slate-100"><td className="py-2"><b>{budget.name}</b></td><td>{budget.period_start} – {budget.period_end}</td><td>{budget.active ? 'Yes' : 'No'}</td><td>v{budget.version}</td><td className="text-right"><AccountingButton tone="secondary" busy={busy === `open:${budget.id}`} onClick={() => openBudget(budget.id)}>Actuals</AccountingButton>{canManage && <><AccountingButton tone="secondary" busy={busy === `edit:${budget.id}`} onClick={() => void openForEditOrCopy(budget, 'edit')}>Edit</AccountingButton><AccountingButton tone="secondary" busy={busy === `copy:${budget.id}`} onClick={() => void openForEditOrCopy(budget, 'copy')}>Copy</AccountingButton></>}</td></tr>)}</tbody></table></div>}
      </AccountingPanel>
      {detail && <AccountingPanel title={`${detail.name} — actuals`} description={`${detail.period_start} – ${detail.period_end}`}>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-slate-500"><th>Account</th><th className="text-right">Budget</th><th className="text-right">Actual</th><th className="text-right">Variance</th></tr></thead><tbody>{detail.lines.map((line) => <tr key={line.account_code} className="border-b border-slate-100"><td className="py-2">{line.account_code} — {line.account_name}</td><td className="text-right">{money(Number(line.amount))}</td><td className="text-right">{money(Number(line.actual_amount))}</td><td className="text-right">{money(Number(line.variance))}</td></tr>)}</tbody></table></div>
      </AccountingPanel>}
      {canManage && <AccountingPanel title={form.budget_id ? 'Edit budget' : 'Save budget'}>
        <form className="space-y-3" onSubmit={save}>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className={labelClass}>Name<input required className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className={labelClass}>Period start<input required type="date" className={inputClass} value={form.periodStart} onChange={(e) => setForm({ ...form, periodStart: e.target.value })} /></label>
            <label className={labelClass}>Period end<input required type="date" className={inputClass} value={form.periodEnd} onChange={(e) => setForm({ ...form, periodEnd: e.target.value })} /></label>
          </div>
          <div className="grid gap-2">{form.lines.map((line, index) => <div key={index} className="grid gap-2 sm:grid-cols-[1fr_12rem_auto]">
            <select required className={inputClass} value={line.account_code} onChange={(e) => setLine(index, 'account_code', e.target.value)}><option value="">Select account</option>{accounts.filter((a) => a.active).map((a) => <option key={a.code} value={a.code}>{a.code} — {a.name}</option>)}</select>
            <input required type="number" min="0" step="0.01" className={inputClass} value={line.amount} onChange={(e) => setLine(index, 'amount', e.target.value)} placeholder="Amount" />
            {form.lines.length > 1 && <AccountingButton type="button" tone="secondary" onClick={() => setForm({ ...form, lines: form.lines.filter((_, i) => i !== index) })}>Remove</AccountingButton>}
          </div>)}</div>
          <div className="flex gap-2">
            <AccountingButton type="button" tone="secondary" onClick={() => setForm({ ...form, lines: [...form.lines, { account_code: '', amount: '' }] })}>Add line</AccountingButton>
            <AccountingButton busy={busy === 'save'} type="submit"><Save size={15} />Save budget</AccountingButton>
          </div>
        </form>
      </AccountingPanel>}
    </div>}
  </AccountingPage>
}

export default function RestaurantBudgets() {
  const { user } = useAuth()
  return user?.localAuthority===true?<LocalBarBudgets/>:<HostedRestaurantBudgets/>
}