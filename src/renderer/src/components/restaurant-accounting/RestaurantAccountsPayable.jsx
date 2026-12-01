import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, CreditCard, FileCheck2, FilePlus2, FileText, Plus, RefreshCw, RotateCcw, Send, Trash2 } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { createBarLocalAccountsPayableApi } from './barLocalAccountsPayableApi.js'
import { downloadLocalAccountingCsv } from './localAccountingCsv.js'
import { AccountingButton, AccountingExportButton as RawAccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage as RawAccountingPage, AccountingPanel as RawAccountingPanel, EmptyState as RawEmptyState, accountingInvoke, inputClass, labelClass, money, runIdempotent, today, unwrap } from './RestaurantAccountingUi'

/** These imported helpers permit omitted props in their implementation; this local component view reflects those runtime defaults/conditionals. */
/** @typedef {{eyebrow?: string, title: string, description: string, actions?: import('react').ReactNode, children: import('react').ReactNode, localAuthorityReady?: boolean}} ApPageProps */
/** @typedef {{title?: string, description?: string, actions?: import('react').ReactNode, children: import('react').ReactNode, className?: string}} ApPanelProps */
/** @typedef {{fileName: string, data?: unknown, disabled?: boolean, exportOperation: string, exportArgs?: unknown[], onError: (message: string) => void}} ApExportButtonProps */
/** @typedef {{title: string, description?: string}} ApEmptyStateProps */
const AccountingPage = /** @type {import('react').ComponentType<ApPageProps>} */ (RawAccountingPage)
const AccountingPanel = /** @type {import('react').ComponentType<ApPanelProps>} */ (RawAccountingPanel)
const AccountingExportButton = /** @type {import('react').ComponentType<ApExportButtonProps>} */ (RawAccountingExportButton)
const EmptyState = /** @type {import('react').ComponentType<ApEmptyStateProps>} */ (RawEmptyState)

/** @typedef {{description: string, quantity: string, unit_cost: string, tax_amount: string, tax_code: string, expense_account_id: string}} ApInvoiceLineDraftExpectedView */
/** @typedef {{supplierName: string, billNumber: string, billDate: string, dueDate: string, notes: string, currency: string, exchangeRate: string, taxCode: string, sourceDocumentRef: string, sourceDocumentHash: string, lines: ApInvoiceLineDraftExpectedView[]}} ApBillDraftExpectedView */
/** @typedef {{billId: string, noteNumber: string, noteDate: string, reason: string, sourceDocumentRef: string, sourceDocumentHash: string, lines: ApInvoiceLineDraftExpectedView[]}} ApCreditDraftExpectedView */
/** Account rows are read from get_restaurant_accounts or the local scoped account-list producer. */
/** @typedef {{id: string, code: string, name: string, account_type: string, is_active: boolean}} ApAccountExpectedView */
/** @typedef {{id: string, name: string, active: boolean}} ApSupplierExpectedView */
/** Fields are returned by get_restaurant_ap_workspace_v2; JSON is not validated by this consumer. */
/** @typedef {{id: string, supplier_id?: string|null, supplier_name: string, bill_number: string, bill_date: string, due_date: string|null, total: number|string, amount_paid: number|string, credited_amount?: number|string, outstanding: number|string, status: string, currency?: string|null, items?: unknown[], evidence?: unknown[], credit_notes?: ApCreditNoteExpectedView[]}} ApBillExpectedView */
/** @typedef {{id: string, note_number?: string, reason?: string, total?: number|string, status?: string, supplier_name?: string, bill_number?: string}} ApCreditNoteExpectedView */
/** SQL always returns these totals; local load computes them from its validated ledger snapshot. Empty RPC fallback intentionally has none. */
/** @typedef {{open_bills?: number, total_outstanding?: number|string, overdue_outstanding?: number|string, unrecognized_bills?: number}} ApSummaryExpectedView */
/** The hosted RPC returns bills/summary/controls only; validated local load additionally supplies scoped suppliers/accounts/watermark. */
/** @typedef {{id: string, invoice_id: string, supplier_id: string, supplier_name: string, invoice_number: string, payment_date: string, amount: number, method: string, payment_account_code: string, reference: string, status: 'posted'|'reversal', reverses_payment_id: string|null, reversed: boolean}} ApLocalPaymentExpectedView */
/** @typedef {{bills: ApBillExpectedView[], payments?: ApLocalPaymentExpectedView[], suppliers?: ApSupplierExpectedView[], accounts?: ApAccountExpectedView[], summary: ApSummaryExpectedView, controls: Record<string, unknown>, snapshot_watermark?: number}} ApWorkspaceExpectedView */
/** @typedef {Omit<ApWorkspaceExpectedView, 'suppliers'|'accounts'> & {suppliers: ApSupplierExpectedView[], accounts: ApAccountExpectedView[]}} ApLocalWorkspaceExpectedView */
/** @typedef {{reconciliation?: {status?: string, difference?: number|string}|null, opening_balance?: number|string, control_totals?: {recognized_bills?: number|string, payments?: number|string, credit_notes?: number|string, outstanding?: number|string}|null, rows?: {event_type: string, event_id: string, event_date: string, reference?: string|null, debit?: number|string, credit?: number|string, balance?: number|string}[]}} ApSupplierStatementExpectedView */

/** @returns {ApInvoiceLineDraftExpectedView} */
const blankLine = () => ({ description: '', quantity: '1', unit_cost: '', tax_amount: '0', tax_code: '', expense_account_id: '' })
/** @returns {ApBillDraftExpectedView} */
const blank = () => ({ supplierName: '', billNumber: '', billDate: today(), dueDate: today(), notes: '', currency: 'BWP', exchangeRate: '1', taxCode: '', sourceDocumentRef: '', sourceDocumentHash: '', lines: [blankLine()] })
/** @returns {ApCreditDraftExpectedView} */
const blankCredit = () => ({ billId: '', noteNumber: '', noteDate: today(), reason: '', sourceDocumentRef: '', sourceDocumentHash: '', lines: [blankLine()] })

/** @param {{lines: ApInvoiceLineDraftExpectedView[], accounts: ApAccountExpectedView[], onChange: (index: number, key: keyof ApInvoiceLineDraftExpectedView, value: string) => void, onAdd: () => void, onRemove: (index: number) => void, title?: string, localAuthority?: boolean}} props */
function LineEditor({ lines, accounts, onChange, onAdd, onRemove, title = 'Bill lines', localAuthority = false }) {
  return <AccountingPanel title={title} description="The server derives line totals, tax totals, and the recognized AP balance. Never enter a manually calculated bill total.">
    <div className="space-y-3">
      {lines.map((line, index) => <div key={index} className="rounded-xl border border-slate-200 p-3">
        <div className="grid gap-3 md:grid-cols-6">
          <label className={`${labelClass} md:col-span-2`}>Description<input required className={inputClass} value={line.description} onChange={e => onChange(index, 'description', e.target.value)} /></label>
          <label className={labelClass}>Quantity<input required type="number" min="0.001" step="0.001" className={inputClass} value={line.quantity} onChange={e => onChange(index, 'quantity', e.target.value)} /></label>
          <label className={labelClass}>Unit cost<input required type="number" min="0" step="0.01" className={inputClass} value={line.unit_cost} onChange={e => onChange(index, 'unit_cost', e.target.value)} /></label>
          <label className={labelClass}>{localAuthority ? 'Tax rate (%)' : 'Tax amount'}<input type="number" min="0" max={localAuthority ? '100' : undefined} step={localAuthority ? '0.01' : '0.01'} className={inputClass} value={line.tax_amount} onChange={e => onChange(index, 'tax_amount', e.target.value)} /></label>
          <label className={labelClass}>Tax code<input className={inputClass} value={line.tax_code || ''} onChange={e => onChange(index, 'tax_code', e.target.value)} /></label>
          <label className={`${labelClass} md:col-span-5`}>Expense / asset account<select required className={inputClass} value={line.expense_account_id} onChange={e => onChange(index, 'expense_account_id', e.target.value)}><option value="">Select</option>{accounts.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>
          {lines.length > 1 && <div className="flex items-end"><AccountingButton type="button" tone="secondary" onClick={() => onRemove(index)}><Trash2 size={14} />Remove</AccountingButton></div>}
        </div>
      </div>)}
      <AccountingButton type="button" tone="secondary" onClick={onAdd}><Plus size={14} />Add line</AccountingButton>
    </div>
  </AccountingPanel>
}

export default function RestaurantAccountsPayable() {
  const { user } = useAuth()
  const { settings: localSettings } = useSettings()
  const localAuthority = user?.localAuthority === true || localSettings?.authority_mode === 'bar_local'
  const localApi = useMemo(() => {
    if (!localAuthority) return null
    try { return createBarLocalAccountsPayableApi(window.api?.barLocal, { businessId: localSettings?.lodge_id || user?.lodge_id, outletId: localSettings?.outlet_id, staffId: user?.id }) }
    catch { return null }
  }, [localAuthority, localSettings?.lodge_id, localSettings?.outlet_id, user?.id, user?.lodge_id])
  const apOperationScope = useCallback((key) => localAuthority
    ? `bar:${String(localSettings?.lodge_id || user?.lodge_id || '')}:${String(localSettings?.outlet_id || '')}:${String(user?.id || '')}:${key}`
    : key, [localAuthority, localSettings?.lodge_id, localSettings?.outlet_id, user?.id, user?.lodge_id])
  const access = useAccess()
  const canManage = canAccessCapability(access, 'accounting.manage')
  const canPay = canAccessCapability(access, 'accounting.ap_pay')
  const canExport = canAccessCapability(access, 'export.manage')
  const [accounts, setAccounts] = useState(/** @type {ApAccountExpectedView[]} */ ([]))
  const [data, setData] = useState(/** @type {ApWorkspaceExpectedView} */ ({ bills: [], suppliers: [], summary: {}, controls: {} }))
  const [form, setForm] = useState(/** @type {() => ApBillDraftExpectedView} */ (blank))
  const [credit, setCredit] = useState(/** @type {() => ApCreditDraftExpectedView} */ (blankCredit))
  const [settings, setSettings] = useState({ payableAccountId: '', inputTaxAccountId: '' })
  const [payment, setPayment] = useState({ billId: '', paymentDate: today(), amount: '', paymentAccountId: '', reference: '', notes: '', method: 'bank' })
  const [paymentReversal, setPaymentReversal] = useState({ paymentId: '', reversalDate: today(), reason: '' })
  const [approvalPin, setApprovalPin] = useState('')
  const [selectedSupplier, setSelectedSupplier] = useState('')
  const [statement, setStatement] = useState(/** @type {ApSupplierStatementExpectedView|null} */ (null))
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      if (localAuthority) {
        if (!localApi) throw new Error('The local Accounts Payable scope could not be verified. Sign in again before continuing.')
        const workspace = /** @type {ApLocalWorkspaceExpectedView} */ (await localApi.load())
        setAccounts(workspace.accounts || [])
        // Both AP producers expose outstanding as a number. This type-only view
        // leaves JavaScript's existing relational coercion unchanged.
        setData({ ...workspace, summary: { open_bills: workspace.bills.filter(bill => ['approved', 'partially_paid', 'overdue'].includes(bill.status) && /** @type {number} */ (bill.outstanding) > 0).length, .../** @type {Record<string, unknown>} */ (workspace.summary) } })
        return
      }
      const [a, workspace] = await Promise.all([accountingInvoke('getAccounts'), accountingInvoke('getAp')])
      // The IPC producer returns the Supabase JSON envelopes; the expected
      // views describe consumed fields but do not validate that untrusted JSON.
      setAccounts(/** @type {ApAccountExpectedView[]} */ (/** @type {unknown} */ (unwrap(a, []))))
      setData(/** @type {ApWorkspaceExpectedView} */ (/** @type {unknown} */ (unwrap(workspace, { bills: [], summary: {}, controls: {} }))))
    } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setLoading(false) }
  }, [localAuthority, localApi])
  useEffect(() => { load() }, [load])

  const suppliers = useMemo(() => [...new Set(data.bills.map(b => b.supplier_name).filter(Boolean))].sort(), [data.bills])
  useEffect(() => { if (!selectedSupplier && suppliers[0]) setSelectedSupplier(suppliers[0]) }, [selectedSupplier, suppliers])
  useEffect(() => {
    let cancelled = false
    if (!selectedSupplier) { setStatement(null); return undefined }
    const resolveStatement = async () => {
      if (localAuthority) {
        if (!localApi) throw new Error('The local Accounts Payable scope could not be verified. Sign in again before continuing.')
        const supplier = /** @type {ApSupplierExpectedView[]} */ (data.suppliers || []).find(item => item.name === selectedSupplier)
        if (!supplier) { setStatement(null); return }
        setStatement(/** @type {ApSupplierStatementExpectedView} */ (await localApi.statement(supplier.id)))
        return
      }
      const result = await accountingInvoke('getApSupplierStatement', selectedSupplier)
      if (!cancelled) setStatement(/** @type {ApSupplierStatementExpectedView|null} */ (/** @type {unknown} */ (unwrap(result, null))))
    }
    resolveStatement().catch(e => { if (!cancelled) setError((/** @type {Error} */ (e)).message) })
    return () => { cancelled = true }
  }, [localAuthority, localApi, selectedSupplier, data.suppliers])

  /** @template {ApBillDraftExpectedView|ApCreditDraftExpectedView} Draft @param {import('react').Dispatch<import('react').SetStateAction<Draft>>} setter @returns {(index: number, key: keyof ApInvoiceLineDraftExpectedView, value: string) => void} */
  const updateLine = (setter) => (index, key, value) => setter(current => ({ ...current, lines: current.lines.map((line, i) => i === index ? { ...line, [key]: value } : line) }))
  const updateBillLine = updateLine(setForm)
  const updateCreditLine = updateLine(setCredit)
  const addBillLine = () => setForm(current => ({ ...current, lines: [...current.lines, blankLine()] }))
  const addCreditLine = () => setCredit(current => ({ ...current, lines: [...current.lines, blankLine()] }))
  /** @param {number} index */
  const removeBillLine = (index) => setForm(current => ({ ...current, lines: current.lines.filter((_, i) => i !== index) }))
  /** @param {number} index */
  const removeCreditLine = (index) => setCredit(current => ({ ...current, lines: current.lines.filter((_, i) => i !== index) }))
  /** @param {ApInvoiceLineDraftExpectedView[]} lines */
  const normalizeLines = (lines) => lines.map(line => ({ ...line, quantity: Number(line.quantity), unit_cost: Number(line.unit_cost), tax_amount: Number(line.tax_amount || 0) }))

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const create = async (event) => {
    event.preventDefault(); setBusy('create'); setError(''); setNotice('')
    try {
      if (localAuthority) {
        const supplier = /** @type {ApSupplierExpectedView[]} */ (data.suppliers).find(item => item.id === form.supplierName && item.active)
        if (!supplier) throw new Error('Choose an active supplier from this local outlet before saving the invoice.')
        const result = await runIdempotent(apOperationScope(`bill:${supplier.id}:${form.billNumber}`), /** @type {(operationKey: string) => Promise<unknown>} */ (operationKey => (/** @type {NonNullable<typeof localApi>} */ (localApi)).createDraft({
          supplier_id: supplier.id, invoice_number: form.billNumber, invoice_date: form.billDate, due_date: form.dueDate,
          payable_account_code: settings.payableAccountId, tax_account_code: settings.inputTaxAccountId,
          lines: normalizeLines(form.lines).map(line => ({ ...line, tax_rate: Number(line.tax_amount || 0) / 100 }))
        }, operationKey)))
        if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The local authority refused this invoice draft.')
      } else {
        await runIdempotent(`bill:${form.supplierName}:${form.billNumber}`, /** @type {(operationKey: string) => Promise<unknown>} */ (operationKey => accountingInvoke('createBill', { ...form, operationKey, lines: normalizeLines(form.lines) })))
      }
      setForm(blank()); setNotice('Draft bill and its complete line set were created atomically. It is excluded from AP liability until independently approved.'); await load()
    } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }
  /** @param {'submit'|'approve'} name @param {ApBillExpectedView} bill */
  const action = async (name, bill) => {
    setBusy(`${name}:${bill.id}`); setError(''); setNotice('')
    try {
      if (localAuthority) {
        const result = await runIdempotent(apOperationScope(`bill-approval:${bill.id}`), /** @type {(key: string) => Promise<unknown>} */ (key => (/** @type {NonNullable<typeof localApi>} */ (localApi)).approveInvoice(bill.id, approvalPin, key)))
        if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The local authority refused invoice approval.')
      } else if (name === 'submit') await runIdempotent(`bill-submit:${bill.id}`, /** @type {() => Promise<unknown>} */ (() => accountingInvoke('submitBill', bill.id)))
      else await runIdempotent(`bill-approval:${bill.id}`, /** @type {(key: string) => Promise<unknown>} */ (key => accountingInvoke('approveBill', bill.id, key)))
      setApprovalPin(''); setNotice(name === 'submit' ? 'Bill submitted for independent approval.' : 'Bill approved and accrued to the ledger.'); await load()
    } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const pay = async (event) => {
    event.preventDefault(); setBusy('pay'); setError(''); setNotice('')
    try {
      if (localAuthority) {
        const result = await runIdempotent(apOperationScope(`bill-payment:${payment.billId}:${payment.reference || payment.paymentDate}:${payment.amount}`), /** @type {(operationKey: string) => Promise<unknown>} */ (operationKey => (/** @type {NonNullable<typeof localApi>} */ (localApi)).postPayment({
          invoice_id: payment.billId, payment_date: payment.paymentDate, amount: payment.amount,
          payment_account_code: payment.paymentAccountId, reference: payment.reference, method: payment.method
        }, approvalPin, operationKey)))
        if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The local authority refused the supplier payment.')
      } else {
        await runIdempotent(`bill-payment:${payment.billId}:${payment.reference || payment.paymentDate}`, /** @type {(operationKey: string) => Promise<unknown>} */ (operationKey => accountingInvoke('payBill', { ...payment, amount: Number(payment.amount), operationKey })))
      }
      setApprovalPin(''); setPayment({ billId: '', paymentDate: today(), amount: '', paymentAccountId: '', reference: '', notes: '', method: 'bank' }); setNotice('Payment was recorded once and posted to the ledger.'); await load()
    } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const reversePayment = async (event) => {
    event.preventDefault(); setBusy('reverse-payment'); setError(''); setNotice('')
    try {
      if (!localAuthority || !localApi) throw new Error('Local payment reversal is unavailable in this workspace.')
      const selected = (data.payments || []).find(item => item.id === paymentReversal.paymentId)
      if (!selected || selected.status !== 'posted' || selected.reversed) throw new Error('Refresh payment history and select a posted payment that has not already been reversed.')
      const reason = paymentReversal.reason.trim()
      if (reason.length < 8) throw new Error('Enter a clear reason of at least eight characters for the audit record.')
      const result = await runIdempotent(apOperationScope(`ap-payment-reversal:${selected.id}:${paymentReversal.reversalDate}:${reason}`), key => localApi.reversePayment({
        payment_id: selected.id, reversal_date: paymentReversal.reversalDate, reason
      }, approvalPin, key))
      if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The local authority refused the payment reversal.')
      setApprovalPin(''); setPaymentReversal({ paymentId: '', reversalDate: today(), reason: '' })
      setNotice('Supplier payment reversed through a new audited journal entry. The original payment remains in history.'); await load()
    } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }
  const saveSettings = async (event) => {
    event.preventDefault(); setBusy('settings'); setError('')
    try { await accountingInvoke('setApSettings', settings); setNotice('AP control accounts saved.') } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const createCredit = async (event) => {
    event.preventDefault(); setBusy('credit-create'); setError(''); setNotice('')
    try {
      let created
      if (localAuthority) {
        if (!localApi) throw new Error('The local Accounts Payable scope could not be verified. Sign in again before continuing.')
        const result = await runIdempotent(apOperationScope(`credit-note:${credit.billId}:${credit.noteNumber}`), /** @type {(operationKey: string) => Promise<unknown>} */ (operationKey => (/** @type {NonNullable<typeof localApi>} */ (localApi)).createCredit({ ...credit, invoice_id: credit.billId }, operationKey)))
        if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The local authority refused this credit note.')
        created = /** @type {{id?: string}} */ (/** @type {unknown} */ (unwrap(result?.result || result?.receipt || result, {})))
      } else {
        const result = await runIdempotent(`credit-note:${credit.billId}:${credit.noteNumber}`, /** @type {(operationKey: string) => Promise<unknown>} */ (operationKey => accountingInvoke('createCreditNote', { ...credit, operationKey, lines: normalizeLines(credit.lines) })))
        // This existing IPC/RPC response is read without runtime validation.
        created = /** @type {{id?: string}} */ (/** @type {unknown} */ (unwrap(result, {})))
      }
      setCredit(blankCredit()); setNotice(`Credit note draft ${created.id || ''} was created with immutable document evidence.`); await load()
    } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }
  /** @param {'submit'|'approve'} name @param {ApCreditNoteExpectedView} note */
  const creditAction = async (name, note) => {
    setBusy(`credit-${name}:${note.id}`); setError(''); setNotice('')
    try {
      const version = Number(note.version)
      if (localAuthority) {
        if (!localApi) throw new Error('The local Accounts Payable scope could not be verified. Sign in again before continuing.')
        if (!Number.isSafeInteger(version) || version < 1) throw new Error('Refresh the credit note before changing its status.')
        const result = name === 'submit'
          ? await runIdempotent(apOperationScope(`credit-note-submit:${note.id}`), /** @type {(key: string) => Promise<unknown>} */ (key => (/** @type {NonNullable<typeof localApi>} */ (localApi)).submitCredit(note.id, version, key)))
          : await runIdempotent(apOperationScope(`credit-note-approval:${note.id}`), /** @type {(key: string) => Promise<unknown>} */ (key => (/** @type {NonNullable<typeof localApi>} */ (localApi)).approveCredit(note.id, version, approvalPin, key)))
        if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The local authority refused this credit-note action.')
      } else if (name === 'submit') await runIdempotent(`credit-note-submit:${note.id}`, /** @type {() => Promise<unknown>} */ (() => accountingInvoke('submitCreditNote', note.id)))
      else await runIdempotent(`credit-note-approval:${note.id}`, /** @type {(key: string) => Promise<unknown>} */ (key => accountingInvoke('approveCreditNote', note.id, key)))
      if (localAuthority) setApprovalPin('')
      setNotice(name === 'submit' ? 'Credit note submitted for independent approval.' : 'Credit note approved and posted as an AP reversal.'); await load()
    } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }

  const liabilities = accounts.filter(a => a.is_active && a.account_type === 'liability')
  const assets = accounts.filter(a => a.is_active && a.account_type === 'asset')
  const expenseAccounts = accounts.filter(a => a.is_active && ['asset', 'expense'].includes(a.account_type))
  const payableBills = data.bills.filter(b => ['approved', 'partially_paid', 'overdue'].includes(b.status) && Number(b.outstanding ?? (Number(b.total) - Number(b.amount_paid))) > 0)
  const exportLocal = () => {
    try {
      if (!localAuthority || !canExport || loading || error) throw new Error('A complete, authorized local Accounts Payable snapshot is required before export.')
      downloadLocalAccountingCsv({ fileName: 'bar-accounts-payable',
        headers: ['Supplier', 'Invoice number', 'Invoice date', 'Due date', 'Total', 'Paid', 'Outstanding', 'Status', 'Currency'],
        rows: data.bills.map(bill => [bill.supplier_name, bill.bill_number, bill.bill_date, bill.due_date || '', Number(bill.total).toFixed(2), Number(bill.amount_paid).toFixed(2), Number(bill.outstanding).toFixed(2), bill.status, bill.currency || 'BWP']) })
      setNotice('The complete local Accounts Payable snapshot was downloaded as CSV.')
    } catch (e) { setError((/** @type {Error} */ (e)).message) }
  }

  return <AccountingPage localAuthorityReady={localAuthority} title="Accounts payable" description="Capture complete supplier invoices, recognize liability only after independent approval, reconcile supplier statements, and correct recognized AP with evidenced credit notes." actions={<>{localAuthority && canExport && <AccountingButton tone="secondary" onClick={exportLocal} disabled={loading || Boolean(error)}>Download CSV</AccountingButton>}{!localAuthority && <AccountingExportButton fileName="accounts-payable" exportOperation="exportAp" onError={setError} />}<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15} />Refresh</AccountingButton></>}>
    <AccountingNotice>Draft and submitted bills are not AP liability. Posted credit notes reduce the payable balance before payment. Purchasing/PO/GRN matching is deliberately not asserted because this installation has no authoritative purchasing source tables.</AccountingNotice>
    {localAuthority && <AccountingNotice type="warning">Local mode captures invoice drafts, recognizes invoices, records and reverses payments, builds an authoritative supplier statement, and drafts/submits/approves credit notes with a different manager’s approval PIN. Credit-note approval posts a new compensating journal; statements and controls are derived from the local AP ledger. No hosted Accounting request is made.</AccountingNotice>}
    {localAuthority && canManage && <label className={`${labelClass} mb-4 max-w-sm`}>Different manager approval PIN<input type="password" inputMode="numeric" autoComplete="off" className={inputClass} value={approvalPin} onChange={e => setApprovalPin(e.target.value)} /></label>}
    {error && <AccountingNotice type="error">{error}</AccountingNotice>}{notice && <AccountingNotice type="success">{notice}</AccountingNotice>}
    {loading ? <AccountingLoading /> : <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-4"><AccountingPanel title="Open recognized bills"><b className="text-2xl">{data.summary.open_bills || 0}</b></AccountingPanel><AccountingPanel title="Outstanding"><b className="text-2xl">{money(data.summary.total_outstanding)}</b></AccountingPanel><AccountingPanel title="Overdue"><b className="text-2xl text-rose-700">{money(data.summary.overdue_outstanding)}</b></AccountingPanel><AccountingPanel title="Unrecognized drafts"><b className="text-2xl">{data.summary.unrecognized_bills || 0}</b></AccountingPanel></div>

      <AccountingPanel title="Supplier statement and reconciliation" description="A statement is built from recognized bills, payments, and approved credit notes, then compared with the AP control account. A mismatch is an exception, not a rounded-away adjustment.">
        <div className="flex flex-wrap items-end gap-3"><label className={labelClass}>Supplier<select className={`${inputClass} min-w-64`} value={selectedSupplier} onChange={e => setSelectedSupplier(e.target.value)}><option value="">Select supplier</option>{suppliers.map(s => <option key={s} value={s}>{s}</option>)}</select></label>{statement && <span className={`rounded-full px-3 py-2 text-sm font-semibold ${statement.reconciliation?.status === 'reconciled' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{statement.reconciliation?.status === 'reconciled' ? 'Reconciled' : 'Exception'} · Difference {money(statement.reconciliation?.difference)}</span>}</div>
        {statement && <div className="mt-4 space-y-3"><div className="grid gap-3 md:grid-cols-4"><div><small>Opening</small><p className="font-bold">{money(statement.opening_balance)}</p></div><div><small>Recognized bills</small><p className="font-bold">{money(statement.control_totals?.recognized_bills)}</p></div><div><small>Payments / credits</small><p className="font-bold">{money(Number(statement.control_totals?.payments || 0) + Number(statement.control_totals?.credit_notes || 0))}</p></div><div><small>Subledger balance</small><p className="font-bold">{money(statement.control_totals?.outstanding)}</p></div></div><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Date</th><th>Type / reference</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th className="text-right">Balance</th></tr></thead><tbody>{(statement.rows || []).map(row => <tr key={`${row.event_type}-${row.event_id}`} className="border-b border-slate-100"><td className="py-2">{row.event_date}</td><td>{row.event_type} · {row.reference || row.event_id}</td><td className="text-right">{money(row.debit)}</td><td className="text-right">{money(row.credit)}</td><td className="text-right">{money(row.balance)}</td></tr>)}</tbody></table></div></div>}
      </AccountingPanel>

      <AccountingPanel title="Supplier bills"><div className="overflow-x-auto">{data.bills.length === 0 ? <EmptyState title="No supplier bills" /> : <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Supplier / invoice</th><th>Dates / evidence</th><th className="text-right">Total</th><th className="text-right">Outstanding</th><th>Status</th><th /></tr></thead><tbody>{data.bills.map(b => <tr key={b.id} className="border-b border-slate-100 align-top"><td className="py-2"><b>{b.supplier_name}</b><br /><small>{b.bill_number} · {b.currency || 'BWP'}</small><br /><small>{localAuthority ? 'Local invoice line details loaded' : `${b.items?.length || 0} line(s)}`}</small></td><td>{b.bill_date}<br /><small>Due {b.due_date}</small><br /><small>{b.evidence?.length || 0} evidence file(s)</small></td><td className="text-right">{money(b.total, b.currency || 'BWP')}<br /><small>Credits {money(b.credited_amount, b.currency || 'BWP')}</small></td><td className="text-right">{money(b.outstanding, b.currency || 'BWP')}</td><td>{b.status}</td><td className="text-right"><div className="flex flex-col items-end gap-2">{canManage && !localAuthority && b.status === 'draft' && <AccountingButton tone="secondary" busy={busy === `submit:${b.id}`} onClick={() => action('submit', b)}><Send size={13} />Submit</AccountingButton>}{canManage && !localAuthority && b.status === 'submitted' && <AccountingButton busy={busy === `approve:${b.id}`} onClick={() => action('approve', b)}><Check size={13} />Approve</AccountingButton>}{canPay && !localAuthority && payableBills.some(x => x.id === b.id) && <AccountingButton tone="amber" onClick={() => setPayment({ ...payment, billId: b.id, amount: String(b.outstanding ?? Number(b.total) - Number(b.amount_paid)) })}><CreditCard size={13} />Pay</AccountingButton>}{canManage && !localAuthority && ['approved', 'partially_paid', 'overdue'].includes(b.status) && <AccountingButton tone="secondary" onClick={() => setCredit({ ...blankCredit(), billId: b.id })}><FileCheck2 size={13} />Credit note</AccountingButton>}</div></td></tr>)}</tbody></table>}</div></AccountingPanel>

      {localAuthority && <AccountingPanel title="Local supplier payment history" description="A reversal creates a new linked ledger entry; it never edits or deletes the original payment."><div className="overflow-x-auto">{(data.payments || []).length === 0 ? <EmptyState title="No supplier payments" description="Confirmed payments will appear here with their original invoice and audit status." /> : <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Date / invoice</th><th>Supplier</th><th>Reference / method</th><th className="text-right">Amount</th><th>Status</th><th /></tr></thead><tbody>{(data.payments || []).map(item => <tr key={item.id} className="border-b border-slate-100"><td className="py-2">{item.payment_date}<br /><small>{item.invoice_number}</small></td><td>{item.supplier_name}</td><td>{item.reference || item.method}<br /><small>{item.payment_account_code}</small></td><td className="text-right">{money(item.amount)}</td><td>{item.status === 'reversal' ? `Reversal of ${item.reverses_payment_id}` : item.reversed ? 'Posted · reversed' : 'Posted'}</td><td className="text-right">{canManage && item.status === 'posted' && !item.reversed && <AccountingButton tone="secondary" onClick={() => setPaymentReversal({ paymentId: item.id, reversalDate: today(), reason: '' })}><RotateCcw size={13} />Reverse</AccountingButton>}</td></tr>)}</tbody></table>}</div></AccountingPanel>}

      {localAuthority && canManage && paymentReversal.paymentId && <AccountingPanel title="Reverse supplier payment" description="The original payment and journal remain intact. A different authorized manager must approve this dated reversal and reason."><form className="space-y-3" onSubmit={reversePayment}><p className="text-sm text-slate-600">Selected payment: {(data.payments || []).find(item => item.id === paymentReversal.paymentId)?.supplier_name} · {(data.payments || []).find(item => item.id === paymentReversal.paymentId)?.invoice_number} · {money((data.payments || []).find(item => item.id === paymentReversal.paymentId)?.amount)}</p><div className="grid gap-3 sm:grid-cols-2"><label className={labelClass}>Reversal date<input required type="date" className={inputClass} value={paymentReversal.reversalDate} onChange={e => setPaymentReversal({ ...paymentReversal, reversalDate: e.target.value })} /></label><label className={`${labelClass} sm:col-span-2`}>Reason for reversal<input required minLength="8" maxLength="500" className={inputClass} value={paymentReversal.reason} onChange={e => setPaymentReversal({ ...paymentReversal, reason: e.target.value })} /></label></div><div className="flex gap-2"><AccountingButton busy={busy === 'reverse-payment'} disabled={!/^\d{4,12}$/.test(approvalPin)} type="submit"><RotateCcw size={14} />Approve and reverse</AccountingButton><AccountingButton tone="secondary" type="button" onClick={() => setPaymentReversal({ paymentId: '', reversalDate: today(), reason: '' })}>Cancel</AccountingButton></div></form></AccountingPanel>}
      {localAuthority && canManage && <AccountingPanel title="Local approval queue" description="A manager who did not create the invoice must enter their PIN. Approval posts the invoice accrual atomically."><div className="space-y-2">{data.bills.filter(bill => bill.status === 'draft' || (bill.status === 'approved' && /** @type {number} */ (bill.outstanding) > 0)).length === 0 ? <EmptyState title="No invoices need local approval or payment" /> : data.bills.filter(bill => bill.status === 'draft' || (bill.status === 'approved' && /** @type {number} */ (bill.outstanding) > 0)).map(bill => <div key={bill.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3"><span><b>{bill.supplier_name} · {bill.bill_number}</b><br /><small>{bill.status} · Outstanding {money(bill.outstanding)}</small></span><span className="flex gap-2">{bill.status === 'draft' && <AccountingButton busy={busy === `approve:${bill.id}`} disabled={!/^\d{4,12}$/.test(approvalPin)} onClick={() => action('approve', bill)}><Check size={13} />Approve and post</AccountingButton>}{bill.status === 'approved' && <AccountingButton tone="amber" disabled={!/^\d{4,12}$/.test(approvalPin)} onClick={() => setPayment({ ...payment, billId: bill.id, amount: String(bill.outstanding) })}><CreditCard size={13} />Pay</AccountingButton>}</span></div>)}</div></AccountingPanel>}
      <div className="grid gap-4 xl:grid-cols-2">
        {canManage && <div className="space-y-4">{localAuthority
          ? <AccountingPanel title="Draft posting accounts" description="Choose accounts for the invoice draft. No ledger entry is created until the local independent approval workflow is connected."><div className="space-y-3"><label className={labelClass}>Payable liability<select required className={inputClass} value={settings.payableAccountId} onChange={e => setSettings({ ...settings, payableAccountId: e.target.value })}><option value="">Select liability account</option>{liabilities.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><label className={labelClass}>Input tax asset<select className={inputClass} value={settings.inputTaxAccountId} onChange={e => setSettings({ ...settings, inputTaxAccountId: e.target.value })}><option value="">Choose when invoice lines include tax</option>{assets.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label></div></AccountingPanel>
          : <AccountingPanel title="AP control accounts"><form className="space-y-3" onSubmit={saveSettings}><label className={labelClass}>Payable liability<select required className={inputClass} value={settings.payableAccountId} onChange={e => setSettings({ ...settings, payableAccountId: e.target.value })}><option value="">Select</option>{liabilities.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><label className={labelClass}>Input tax asset (optional)<select className={inputClass} value={settings.inputTaxAccountId} onChange={e => setSettings({ ...settings, inputTaxAccountId: e.target.value })}><option value="">None</option>{assets.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><AccountingButton busy={busy === 'settings'} type="submit">Save controls</AccountingButton></form></AccountingPanel>}
          <form className="space-y-4" onSubmit={create}><AccountingPanel title="Create supplier bill" description={localAuthority ? 'The local authority calculates invoice and tax totals from the line details. Drafts stay outside the ledger until approval.' : 'Attach a source reference and SHA-256 document hash when available. The server stores the evidence identity and rejects conflicting retries.'}><div className="grid gap-3 sm:grid-cols-2"><label className={labelClass}>Supplier{localAuthority ? <select required className={inputClass} value={form.supplierName} onChange={e => setForm({ ...form, supplierName: e.target.value })}><option value="">Select local supplier</option>{/** @type {ApSupplierExpectedView[]} */ (data.suppliers).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select> : <input required className={inputClass} value={form.supplierName} onChange={e => setForm({ ...form, supplierName: e.target.value })} />}</label><label className={labelClass}>Invoice number<input required className={inputClass} value={form.billNumber} onChange={e => setForm({ ...form, billNumber: e.target.value })} /></label><label className={labelClass}>Bill date<input required type="date" className={inputClass} value={form.billDate} onChange={e => setForm({ ...form, billDate: e.target.value })} /></label><label className={labelClass}>Due date<input required type="date" className={inputClass} value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>{!localAuthority && <><label className={labelClass}>Currency<input required maxLength="3" className={inputClass} value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value.toUpperCase() })} /></label><label className={labelClass}>Exchange rate<input required type="number" min="0.000001" step="0.000001" className={inputClass} value={form.exchangeRate} onChange={e => setForm({ ...form, exchangeRate: e.target.value })} /></label><label className={labelClass}>Tax code<input className={inputClass} value={form.taxCode} onChange={e => setForm({ ...form, taxCode: e.target.value })} /></label><label className={labelClass}>Notes<input className={inputClass} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></label><label className={labelClass}>Document reference<input className={inputClass} value={form.sourceDocumentRef} onChange={e => setForm({ ...form, sourceDocumentRef: e.target.value })} /></label><label className={labelClass}>Document SHA-256<input className={inputClass} placeholder="Required with reference" value={form.sourceDocumentHash} onChange={e => setForm({ ...form, sourceDocumentHash: e.target.value })} /></label></>}</div></AccountingPanel><LineEditor lines={form.lines} accounts={expenseAccounts} onChange={updateBillLine} onAdd={addBillLine} onRemove={removeBillLine} title={localAuthority ? 'Invoice lines' : 'Bill lines'} localAuthority={localAuthority} /><AccountingButton busy={busy === 'create'} type="submit"><FilePlus2 size={15} />Create draft</AccountingButton></form>
        </div>}

        {canManage && <form className="space-y-4" onSubmit={createCredit}><AccountingPanel title="Create evidenced credit note" description="Credit notes are corrections, not edits. They require a source-document hash, an independent approval, and a reversing AP journal."><label className={labelClass}>Bill<select required className={inputClass} value={credit.billId} onChange={e => setCredit({ ...credit, billId: e.target.value })}><option value="">Select recognized bill</option>{data.bills.filter(b => ['approved', 'partially_paid', 'overdue'].includes(b.status)).map(b => <option key={b.id} value={b.id}>{b.supplier_name} · {b.bill_number} · {money(b.outstanding)}</option>)}</select></label><div className="grid gap-3 sm:grid-cols-2"><label className={labelClass}>Credit-note number<input required className={inputClass} value={credit.noteNumber} onChange={e => setCredit({ ...credit, noteNumber: e.target.value })} /></label><label className={labelClass}>Date<input required type="date" className={inputClass} value={credit.noteDate} onChange={e => setCredit({ ...credit, noteDate: e.target.value })} /></label><label className={`${labelClass} sm:col-span-2`}>Reason<input required minLength="8" className={inputClass} value={credit.reason} onChange={e => setCredit({ ...credit, reason: e.target.value })} /></label><label className={labelClass}>Document reference<input required className={inputClass} value={credit.sourceDocumentRef} onChange={e => setCredit({ ...credit, sourceDocumentRef: e.target.value })} /></label><label className={labelClass}>Document SHA-256<input required className={inputClass} value={credit.sourceDocumentHash} onChange={e => setCredit({ ...credit, sourceDocumentHash: e.target.value })} /></label></div></AccountingPanel><LineEditor title="Credit-note lines" lines={credit.lines} accounts={expenseAccounts} onChange={updateCreditLine} onAdd={addCreditLine} onRemove={removeCreditLine} localAuthority={localAuthority} /><AccountingButton busy={busy === 'credit-create'} type="submit"><FileCheck2 size={15} />Create credit-note draft</AccountingButton></form>}
      </div>

      {localAuthority && canManage && <AccountingPanel title="Record local supplier payment" description="A different authorized manager must approve the operation. The authority checks current outstanding balance and posts the payment and ledger entry atomically."><form className="space-y-3" onSubmit={pay}><label className={labelClass}>Approved invoice<select required className={inputClass} value={payment.billId} onChange={e => setPayment({ ...payment, billId: e.target.value })}><option value="">Select approved bill</option>{payableBills.map(b => <option key={b.id} value={b.id}>{b.supplier_name} · {b.bill_number} · {money(b.outstanding)}</option>)}</select></label><label className={labelClass}>Payment date<input required type="date" className={inputClass} value={payment.paymentDate} onChange={e => setPayment({ ...payment, paymentDate: e.target.value })} /></label><label className={labelClass}>Amount<input required type="number" min="0.01" step="0.01" className={inputClass} value={payment.amount} onChange={e => setPayment({ ...payment, amount: e.target.value })} /></label><label className={labelClass}>Payment asset account<select required className={inputClass} value={payment.paymentAccountId} onChange={e => setPayment({ ...payment, paymentAccountId: e.target.value })}><option value="">Select cash or bank</option>{assets.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><label className={labelClass}>Payment method<select className={inputClass} value={payment.method} onChange={e => setPayment({ ...payment, method: e.target.value })}><option value="bank">Bank</option><option value="cash">Cash</option><option value="card">Card</option><option value="mobile_money">Mobile money</option><option value="other">Other</option></select></label><label className={labelClass}>Reference<input className={inputClass} value={payment.reference} onChange={e => setPayment({ ...payment, reference: e.target.value })} /></label><AccountingButton busy={busy === 'pay'} disabled={!/^\d{4,12}$/.test(approvalPin)} type="submit"><CreditCard size={15} />Record payment</AccountingButton></form></AccountingPanel>}
      {canPay && !localAuthority && <AccountingPanel title="Record approved bill payment" description="Selecting Pay above fills the recognized outstanding amount. Credit notes are included in the server-side overpayment check."><form className="space-y-3" onSubmit={pay}><label className={labelClass}>Bill<select required className={inputClass} value={payment.billId} onChange={e => setPayment({ ...payment, billId: e.target.value })}><option value="">Select approved bill</option>{payableBills.map(b => <option key={b.id} value={b.id}>{b.supplier_name} · {b.bill_number} · {money(b.outstanding)}</option>)}</select></label><label className={labelClass}>Payment date<input required type="date" className={inputClass} value={payment.paymentDate} onChange={e => setPayment({ ...payment, paymentDate: e.target.value })} /></label><label className={labelClass}>Amount<input required type="number" min="0.01" step="0.01" className={inputClass} value={payment.amount} onChange={e => setPayment({ ...payment, amount: e.target.value })} /></label><label className={labelClass}>Payment asset account<select required className={inputClass} value={payment.paymentAccountId} onChange={e => setPayment({ ...payment, paymentAccountId: e.target.value })}><option value="">Select cash or bank</option>{assets.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><label className={labelClass}>Reference<input className={inputClass} value={payment.reference} onChange={e => setPayment({ ...payment, reference: e.target.value })} /></label><AccountingButton busy={busy === 'pay'} type="submit"><CreditCard size={15} />Record payment</AccountingButton></form></AccountingPanel>}

      {data.bills.some(b => (b.credit_notes || []).length) && <AccountingPanel title="Credit-note approvals" description="A submitted credit note must be approved by a different operator before its reversal journal is posted."><div className="space-y-2">{data.bills.flatMap(b => (b.credit_notes || []).map(note => ({ ...note, supplier_name: b.supplier_name, bill_number: b.bill_number }))).map(note => <div key={note.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3"><span><b>{note.supplier_name} · {note.note_number}</b><br /><small>{note.reason} · {money(note.total)} · {note.status}</small></span><span className="flex gap-2">{canManage && note.status === 'draft' && <AccountingButton tone="secondary" busy={busy === `credit-submit:${note.id}`} onClick={() => creditAction('submit', note)}><Send size={13} />Submit</AccountingButton>}{canManage && note.status === 'submitted' && <AccountingButton busy={busy === `credit-approve:${note.id}`} disabled={localAuthority && !/^\d{4,12}$/.test(approvalPin)} onClick={() => creditAction('approve', note)}><Check size={13} />Approve</AccountingButton>}</span></div>)}</div></AccountingPanel>}
    </div>}
  </AccountingPage>
}
