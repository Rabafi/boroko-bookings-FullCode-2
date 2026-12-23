import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, CreditCard, FileCheck2, FilePlus2, FileText, Plus, RefreshCw, RotateCcw, Send, Trash2 } from 'lucide-react'
import { useAccess } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { AccountingButton, AccountingExportButton, AccountingLoading, AccountingNotice, AccountingPage, AccountingPanel, EmptyState, accountingInvoke, inputClass, labelClass, money, runIdempotent, today, unwrap, useLocalAccountingScope } from './RestaurantAccountingUi'
import { createBarLocalAccountsPayableApi } from './barLocalAccountsPayableApi.js'
import { isCurrentLocalApScope, runConfirmedLocalApOperation } from './apConfirmedOperation.js'
import { compareLocalApInvoice, hasPendingLocalInvoiceRetry } from './apInvoiceComparison.js'
import { useAccountingPrompt } from './AccountingPromptDialog'

/** These imported helpers permit omitted props in their implementation; this local component view reflects those runtime defaults/conditionals. */
/** @typedef {{eyebrow?: string, title: string, description: string, actions?: import('react').ReactNode, children: import('react').ReactNode, localAuthorityReady?: boolean}} ApPageProps */
/** @typedef {{title?: string, description?: string, actions?: import('react').ReactNode, children: import('react').ReactNode, className?: string}} ApPanelProps */
/** @typedef {{fileName: string, data?: unknown, disabled?: boolean, exportOperation: string, exportArgs?: unknown[], onError: (message: string) => void}} ApExportButtonProps */
/** @typedef {{title: string, description?: string}} ApEmptyStateProps */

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
  const access = useAccess()
  const local = useLocalAccountingScope()
  const localAuthority = local.isLocalBar
  const localApi = useMemo(() => {
    if (!local.isLocalBar || !local.localScopeVerified) return null
    try { return createBarLocalAccountsPayableApi(window.api.barLocal, local.localScope) } catch { return null }
  }, [local.isLocalBar, local.localScopeVerified, local.localScopeKey])
  const { promptText, dialog: promptDialog } = useAccountingPrompt()
  const canManage = canAccessCapability(access, 'accounting.manage')
  // The local payment command requires accounting.manage and an independent
  // accounting.approve PIN. Hosted accounting retains its own pay capability.
  const canPay = canAccessCapability(access, local.isLocalBar ? 'accounting.manage' : 'accounting.ap_pay')
  const canExport = canAccessCapability(access, 'export.manage')
  const [accounts, setAccounts] = useState(/** @type {ApAccountExpectedView[]} */ ([]))
  const [data, setData] = useState(/** @type {ApWorkspaceExpectedView} */ ({ bills: [], suppliers: [], summary: {}, controls: {} }))
  const [form, setForm] = useState(/** @type {() => ApBillDraftExpectedView} */ (blank))
  const [credit, setCredit] = useState(/** @type {() => ApCreditDraftExpectedView} */ (blankCredit))
  const [settings, setSettings] = useState({ payableAccountId: '', inputTaxAccountId: '' })
  const [payment, setPayment] = useState({ billId: '', paymentDate: today(), amount: '', paymentAccountId: '', reference: '', notes: '' })
  const [payments, setPayments] = useState([])
  const [reversal, setReversal] = useState({ paymentId: '', reversalDate: today(), reason: '' })
  const [paymentMethod, setPaymentMethod] = useState('bank')
  const [localSuppliers, setLocalSuppliers] = useState([])
  const [localBill, setLocalBill] = useState({ supplierId: '', invoiceNumber: '', invoiceDate: today(), dueDate: today(), payableAccountCode: '', taxAccountCode: '' })
  const [localLines, setLocalLines] = useState(() => [blankLine()])
  const [loadedLocalScope, setLoadedLocalScope] = useState('')
  const scopeRef = useRef('')
  const actionScopeRef = useRef(null)
  const loadGeneration = useRef(0)
  const scopeKey = `${local.isLocalBar ? 'bar' : 'cloud'}:${local.localScopeKey}`
  scopeRef.current = scopeKey
  actionScopeRef.current = { scopeKey, loadedScope: loadedLocalScope, verified: local.localScopeVerified, canManage, canPay }
  const requireCurrentApScope = (permission) => {
    const current = actionScopeRef.current
    if (!isCurrentLocalApScope(current, scopeKey, permission)) {
      throw new Error('The local Accounts Payable scope or access changed. Refresh and review the invoice before continuing.')
    }
  }
  const [selectedSupplier, setSelectedSupplier] = useState('')
const [dueFilter, setDueFilter] = useState('all')
  const [statement, setStatement] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    if (scopeRef.current !== scopeKey) return
    const request = ++loadGeneration.current
    const current = () => request === loadGeneration.current && scopeRef.current === scopeKey
    setLoadedLocalScope('')
    setLoading(true); setError('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local Accounts Payable adapters are unavailable. Sign in again to this Bar; no cloud accounting request was made.')
        const loaded = await localApi.load()
        if (!current()) return
        setAccounts(loaded.accounts); setLocalSuppliers(loaded.suppliers); setPayments(Array.isArray(loaded.payments) ? loaded.payments : [])
        setData({ bills: loaded.bills, summary: loaded.summary, controls: loaded.controls })
        setLoadedLocalScope(scopeKey)
      } else {
        const [a, workspace] = await Promise.all([accountingInvoke('getAccounts'), accountingInvoke('getAp')])
        if (!current()) return
        const hostedWorkspace = unwrap(workspace, { bills: [], summary: {}, controls: {} })
        setAccounts(unwrap(a, [])); setData(hostedWorkspace); setPayments(Array.isArray(hostedWorkspace.payments) ? hostedWorkspace.payments : [])
      }
    } catch (e) { if (current()) setError(e.message) } finally { if (current()) setLoading(false) }
  }, [local.isLocalBar, localApi, scopeKey])
  useEffect(() => { load() }, [load])

  const invoiceComparison = useMemo(() => {
    if (!local.isLocalBar || loadedLocalScope !== scopeKey) return { exact: [], similar: [] }
    return compareLocalApInvoice({ supplierId: localBill.supplierId, invoiceNumber: localBill.invoiceNumber,
      invoiceDate: localBill.invoiceDate, lines: localLines, bills: data.bills })
  }, [local.isLocalBar, loadedLocalScope, scopeKey, localBill, localLines, data.bills])

  const suppliers = useMemo(() => [...new Set(data.bills.map(b => b.supplier_name).filter(Boolean))].sort(), [data.bills])
  const statementBills = local.isLocalBar ? data.bills : null
  const statementSuppliers = local.isLocalBar ? localSuppliers : null
  useEffect(() => { if (!selectedSupplier && suppliers[0]) setSelectedSupplier(suppliers[0]) }, [selectedSupplier, suppliers])
  useEffect(() => {
    let cancelled = false
    setStatement(null)
    if (!selectedSupplier) { setStatement(null); return undefined }
    if (local.isLocalBar) {
      if (!localApi || loadedLocalScope !== scopeKey) { setStatement(null); return undefined }
      const supplierRow = statementBills.find(b => b.supplier_name === selectedSupplier)
      const supplierId = supplierRow?.supplier_id || statementSuppliers.find(s => s.name === selectedSupplier)?.id || ''
      if (!supplierId) { setStatement(null); return undefined }
      localApi.statement(supplierId).then(result => { if (!cancelled) setStatement(result) }).catch(e => { if (!cancelled) setError(e.message) })
    } else {
      accountingInvoke('getApSupplierStatement', selectedSupplier).then(result => { if (!cancelled) setStatement(unwrap(result, null)) }).catch(e => { if (!cancelled) setError(e.message) })
    }
    return () => { cancelled = true }
  }, [selectedSupplier, local.isLocalBar, localApi, loadedLocalScope, scopeKey, statementBills, statementSuppliers])

  /** @template {ApBillDraftExpectedView|ApCreditDraftExpectedView} Draft @param {import('react').Dispatch<import('react').SetStateAction<Draft>>} setter @returns {(index: number, key: keyof ApInvoiceLineDraftExpectedView, value: string) => void} */
  const updateLine = (setter) => (index, key, value) => setter(current => ({ ...current, lines: current.lines.map((line, i) => i === index ? { ...line, [key]: value } : line) }))
  const updateBillLine = updateLine(setForm)
  const updateLocalLine = (index, key, value) => setLocalLines(current => current.map((line, i) => i === index ? { ...line, [key]: value } : line))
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
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local Accounts Payable adapters are unavailable. Sign in again to this Bar.')
        requireCurrentApScope('canManage')
        const retry = hasPendingLocalInvoiceRetry(window.localStorage, window.sessionStorage, localBill.supplierId, localBill.invoiceNumber)
        if (!retry && loadedLocalScope !== scopeKey) throw new Error('Refresh the scoped supplier bills before creating a new invoice.')
        if (!retry && invoiceComparison.exact.length) throw new Error('An invoice with this supplier and number is already visible. Review the existing invoice before creating another.')
        await runConfirmedLocalApOperation(runIdempotent, `bill:${localBill.supplierId}:${localBill.invoiceNumber}`, operationKey => localApi.createDraft({
          supplier_id: localBill.supplierId, invoice_number: localBill.invoiceNumber, invoice_date: localBill.invoiceDate,
          due_date: localBill.dueDate || null, payable_account_code: localBill.payableAccountCode,
          tax_account_code: localBill.taxAccountCode || null, lines: localLines,
        }, operationKey))
        setLocalBill({ supplierId: '', invoiceNumber: '', invoiceDate: today(), dueDate: today(), payableAccountCode: '', taxAccountCode: '' }); setLocalLines([blankLine()])
      } else {
        await runIdempotent(`bill:${form.supplierName}:${form.billNumber}`, operationKey => accountingInvoke('createBill', { ...form, operationKey, lines: normalizeLines(form.lines) }))
        setForm(blank())
      }
      setNotice('Draft bill and its complete line set were created atomically. It is excluded from AP liability until independently approved.'); await load()
    } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  /** @param {'submit'|'approve'} name @param {ApBillExpectedView} bill */
  const action = async (name, bill) => {
    setBusy(`${name}:${bill.id}`); setError(''); setNotice('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local Accounts Payable adapters are unavailable. Sign in again to this Bar.')
        const pin = await promptText({ kind: 'pin', title: 'Approve bill', label: 'Enter a different authorised manager PIN to approve this bill', confirmLabel: 'Approve' })
        if (!pin) return
        requireCurrentApScope('canManage')
        await runConfirmedLocalApOperation(runIdempotent, `bill-approval:${bill.id}`, key => localApi.approveInvoice(bill.id, pin, key))
        setNotice('Bill approved and accrued to the ledger.'); await load(); return
      }
      if (name === 'submit') await runIdempotent(`bill-submit:${bill.id}`, () => accountingInvoke('submitBill', bill.id))
      else await runIdempotent(`bill-approval:${bill.id}`, key => accountingInvoke('approveBill', bill.id, key))
      setNotice(name === 'submit' ? 'Bill submitted for independent approval.' : 'Bill approved and accrued to the ledger.'); await load()
    } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const pay = async (event) => {
    event.preventDefault(); setBusy('pay'); setError(''); setNotice('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local Accounts Payable adapters are unavailable. Sign in again to this Bar.')
        const pin = await promptText({ kind: 'pin', title: 'Approve payment', label: 'Enter a different authorised manager PIN to approve this payment', confirmLabel: 'Approve payment' })
        if (!pin) return
        requireCurrentApScope('canPay')
        await runConfirmedLocalApOperation(runIdempotent, `bill-payment:${payment.billId}:${payment.reference || payment.paymentDate}`, operationKey => localApi.postPayment({
          invoice_id: payment.billId, payment_date: payment.paymentDate, amount: payment.amount,
          payment_account_code: payment.paymentAccountId, method: paymentMethod, reference: payment.reference,
        }, pin, operationKey))
      } else {
        await runIdempotent(`bill-payment:${payment.billId}:${payment.reference || payment.paymentDate}`, operationKey => accountingInvoke('payBill', { ...payment, amount: Number(payment.amount), operationKey }))
      }
      setPayment({ billId: '', paymentDate: today(), amount: '', paymentAccountId: '', reference: '', notes: '' }); setNotice('Payment was recorded once and posted to the ledger.'); await load()
    } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  // A3: surface the adapter's reversePayment like sibling actions — explicit
  // payment/date/reason form, then a different operator's approval PIN; the
  // server consumes accounting.approve and refuses self-approval/duplicates.
  const reversePayment = async (event) => {
    event.preventDefault(); setBusy('reverse-payment'); setError(''); setNotice('')
    try {
      if (!local.isLocalBar) throw new Error('Supplier payment reversal is available on a local Bar only.')
      local.requireLocalScope()
      if (!localApi) throw new Error('Local Accounts Payable adapters are unavailable. Sign in again to this Bar.')
      const pin = await promptText({ kind: 'pin', title: 'Approve payment reversal', label: 'Enter a different authorised manager PIN to reverse this payment', confirmLabel: 'Reverse payment' })
      if (!pin) return
      requireCurrentApScope('canManage')
      await runConfirmedLocalApOperation(runIdempotent, `bill-payment-reversal:${reversal.paymentId}:${reversal.reversalDate}`, operationKey => localApi.reversePayment({
        payment_id: reversal.paymentId, reversal_date: reversal.reversalDate, reason: reversal.reason,
      }, pin, operationKey))
      setReversal({ paymentId: '', reversalDate: today(), reason: '' }); setNotice('Payment reversed once and posted to the ledger. The original payment remains in the audit trail.'); await load()
    } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  const saveSettings = async (event) => {
    event.preventDefault(); setBusy('settings'); setError('')
    try { await accountingInvoke('setApSettings', settings); setNotice('AP control accounts saved.') } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const createCredit = async (event) => {
    event.preventDefault(); setBusy('credit-create'); setError(''); setNotice('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local Accounts Payable adapters are unavailable. Sign in again to this Bar.')
        requireCurrentApScope('canManage')
        await runConfirmedLocalApOperation(runIdempotent, `credit-note:${credit.billId}:${credit.noteNumber}`, operationKey => localApi.createCredit({
          invoice_id: credit.billId, note_number: credit.noteNumber, note_date: credit.noteDate, reason: credit.reason,
          source_document_ref: credit.sourceDocumentRef, source_document_hash: credit.sourceDocumentHash, lines: credit.lines,
        }, operationKey))
        setCredit(blankCredit()); setNotice('Credit note draft was created with immutable document evidence.'); await load(); return
      }
      const result = await runIdempotent(`credit-note:${credit.billId}:${credit.noteNumber}`, operationKey => accountingInvoke('createCreditNote', { ...credit, operationKey, lines: normalizeLines(credit.lines) }))
      const created = unwrap(result, {}); setCredit(blankCredit()); setNotice(`Credit note draft ${created.id || ''} was created with immutable document evidence.`); await load()
    } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  /** @param {'submit'|'approve'} name @param {ApCreditNoteExpectedView} note */
  const creditAction = async (name, note) => {
    setBusy(`credit-${name}:${note.id}`); setError(''); setNotice('')
    try {
      if (local.isLocalBar) {
        local.requireLocalScope()
        if (!localApi) throw new Error('Local Accounts Payable adapters are unavailable. Sign in again to this Bar.')
        requireCurrentApScope('canManage')
        if (name === 'submit') {
          await runConfirmedLocalApOperation(runIdempotent, `credit-note-submit:${note.id}`, key => localApi.submitCredit(note.id, note.version, key))
          setNotice('Credit note submitted for independent approval.')
        } else {
          const pin = await promptText({ kind: 'pin', title: 'Approve credit note', label: 'Enter a different authorised manager PIN to approve this credit note', confirmLabel: 'Approve' })
          if (!pin) return
          requireCurrentApScope('canManage')
          await runConfirmedLocalApOperation(runIdempotent, `credit-note-approval:${note.id}`, key => localApi.approveCredit(note.id, note.version, pin, key))
          setNotice('Credit note approved and posted as an AP reversal.')
        }
        await load(); return
      }
      if (name === 'submit') await runIdempotent(`credit-note-submit:${note.id}`, () => accountingInvoke('submitCreditNote', note.id))
      else await runIdempotent(`credit-note-approval:${note.id}`, key => accountingInvoke('approveCreditNote', note.id, key))
      setNotice(name === 'submit' ? 'Credit note submitted for independent approval.' : 'Credit note approved and posted as an AP reversal.'); await load()
    } catch (e) { setError((/** @type {Error} */ (e)).message) } finally { setBusy('') }
  }

  const liabilities = accounts.filter(a => a.is_active && a.account_type === 'liability')
  const assets = accounts.filter(a => a.is_active && a.account_type === 'asset')
  const expenseAccounts = accounts.filter(a => a.is_active && ['asset', 'expense'].includes(a.account_type))
  const payableBills = data.bills.filter(b => ['approved', 'partially_paid', 'overdue'].includes(b.status) && Number(b.outstanding ?? (Number(b.total) - Number(b.amount_paid))) > 0)
  const reversiblePayments = payments.filter(p => p.status === 'posted' && !p.reversed)
  const dueFilteredBills = data.bills.filter(b => {
    if (dueFilter === 'all') return true
    if (!['approved', 'partially_paid', 'overdue'].includes(b.status)) return false
    if (dueFilter === 'due-in-seven-days') return b.due_bucket === 'today' || b.due_bucket === 'due-in-seven-days'
    return b.due_bucket === dueFilter
  })

  if (local.isLocalBar && (!local.localScopeVerified || loadedLocalScope !== scopeKey)) {
    return <AccountingPage title="Accounts payable" description="Verify the current Bar’s supplier invoices before continuing." localReadiness={local.localReadiness}>
      {error ? <AccountingNotice type="error">{error}</AccountingNotice> : <AccountingNotice>Checking the current Bar’s Accounts Payable records.</AccountingNotice>}
      <AccountingButton tone="secondary" onClick={load}><RefreshCw size={15}/>Refresh</AccountingButton>
      {promptDialog}
    </AccountingPage>
  }
  return <AccountingPage title="Accounts payable" description="Capture complete supplier invoices, recognize liability only after independent approval, reconcile supplier statements, and correct recognized AP with evidenced credit notes." localReadiness={local.localReadiness} actions={<>{/* Export: no governed local export contract exists for AP (records and
      supplier-statement queries are accounting.read; only outbox bundles and
      payroll exports carry export.manage locally), so no local AP export
      button is offered instead of an ungoverned download. */}
      {!local.isLocalBar && <AccountingExportButton fileName="accounts-payable" exportOperation="exportAp" onError={setError} />}<AccountingButton tone="secondary" onClick={load}><RefreshCw size={15} />Refresh</AccountingButton></>}>
    <AccountingNotice>Draft and submitted bills are not AP liability. Posted credit notes reduce the payable balance before payment. Purchasing/PO/GRN matching is deliberately not asserted because this installation has no authoritative purchasing source tables.</AccountingNotice>
    {local.isLocalBar && <AccountingNotice type="warning">Export is unavailable on a local Bar for accounts payable: there is no governed local export contract under export.manage for AP bills, payments or supplier statements. No AP file is downloaded.</AccountingNotice>}
    {error && <AccountingNotice type="error">{error}</AccountingNotice>}{notice && <AccountingNotice type="success">{notice}</AccountingNotice>}
    {loading ? <AccountingLoading /> : <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-4"><AccountingPanel title="Open recognized bills"><b className="text-2xl">{data.summary.open_bills || 0}</b></AccountingPanel><AccountingPanel title="Outstanding"><b className="text-2xl">{money(data.summary.total_outstanding)}</b></AccountingPanel><AccountingPanel title="Overdue"><b className="text-2xl text-rose-700">{money(data.summary.overdue_outstanding)}</b></AccountingPanel><AccountingPanel title="Unrecognized drafts"><b className="text-2xl">{data.summary.unrecognized_bills || 0}</b></AccountingPanel></div>
      {local.isLocalBar && data.summary.business_date && <div className="grid gap-3 md:grid-cols-3"><AccountingPanel title="Due today"><b className="text-2xl">{money(data.summary.due_today_outstanding)}</b></AccountingPanel><AccountingPanel title="Due in seven days (incl. today)"><b className="text-2xl">{money(data.summary.due_in_seven_days_outstanding)}</b></AccountingPanel><AccountingPanel title="No due date"><b className="text-2xl">{money(data.summary.missing_due_date_outstanding)}</b></AccountingPanel></div>}

      <AccountingPanel title="Supplier statement and reconciliation" description="A statement is built from recognized bills, payments, and approved credit notes, then compared with the AP control account. A mismatch is an exception, not a rounded-away adjustment.">
        <div className="flex flex-wrap items-end gap-3"><label className={labelClass}>Supplier<select className={`${inputClass} min-w-64`} value={selectedSupplier} onChange={e => setSelectedSupplier(e.target.value)}><option value="">Select supplier</option>{suppliers.map(s => <option key={s} value={s}>{s}</option>)}</select></label>{statement && <span className={`rounded-full px-3 py-2 text-sm font-semibold ${statement.reconciliation?.status === 'reconciled' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{statement.reconciliation?.status === 'reconciled' ? 'Reconciled' : 'Exception'} · Difference {money(statement.reconciliation?.difference)}</span>}</div>
        {statement && <div className="mt-4 space-y-3"><div className="grid gap-3 md:grid-cols-4"><div><small>Opening</small><p className="font-bold">{money(statement.opening_balance)}</p></div><div><small>Recognized bills</small><p className="font-bold">{money(statement.control_totals?.recognized_bills)}</p></div><div><small>Payments / credits</small><p className="font-bold">{money(Number(statement.control_totals?.payments || 0) + Number(statement.control_totals?.credit_notes || 0))}</p></div><div><small>Subledger balance</small><p className="font-bold">{money(statement.control_totals?.outstanding)}</p></div></div><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Date</th><th>Type / reference</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th className="text-right">Balance</th></tr></thead><tbody>{(statement.rows || []).map(row => <tr key={`${row.event_type}-${row.event_id}`} className="border-b border-slate-100"><td className="py-2">{row.event_date}</td><td>{row.event_type} · {row.reference || row.event_id}</td><td className="text-right">{money(row.debit)}</td><td className="text-right">{money(row.credit)}</td><td className="text-right">{money(row.balance)}</td></tr>)}</tbody></table></div></div>}
      </AccountingPanel>

      {local.isLocalBar && <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter bills by due date">{[['all','All bills'],['overdue','Overdue'],['today','Today'],['due-in-seven-days','Due in seven days'],['missing-date','No due date']].map(([value,label]) => <button key={value} type="button" aria-pressed={dueFilter===value} onClick={() => setDueFilter(value)} className={`rounded-full border px-3 py-1.5 text-xs font-bold ${dueFilter===value ? 'border-[#713f35] bg-[#713f35] text-white' : 'border-slate-300 bg-white text-slate-700'}`}>{label}</button>)}{data.summary.business_date && <span className="text-xs text-slate-500">Business date {data.summary.business_date} · “Due in seven days” covers today through +6 days.</span>}</div>}
      <AccountingPanel title="Supplier bills"><div className="overflow-x-auto">{dueFilteredBills.length === 0 ? <EmptyState title="No supplier bills" /> : <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Supplier / invoice</th><th>Dates / evidence</th><th className="text-right">Total</th><th className="text-right">Outstanding</th><th>Status</th><th /></tr></thead><tbody>{dueFilteredBills.map(b => <tr key={b.id} className="border-b border-slate-100 align-top"><td className="py-2"><b>{b.supplier_name}</b><br /><small>{b.bill_number} · {b.currency || 'BWP'}</small><br /><small>{b.items?.length || 0} line(s)</small></td><td>{b.bill_date}<br /><small>Due {b.due_date}</small><br /><small>{b.evidence?.length || 0} evidence file(s)</small></td><td className="text-right">{money(b.total, b.currency || 'BWP')}<br /><small>Credits {money(b.credited_amount, b.currency || 'BWP')}</small></td><td className="text-right">{money(b.outstanding, b.currency || 'BWP')}</td><td>{b.status}</td><td className="text-right"><div className="flex flex-col items-end gap-2">{canManage && !local.isLocalBar && b.status === 'draft' && <AccountingButton tone="secondary" busy={busy === `submit:${b.id}`} onClick={() => action('submit', b)}><Send size={13} />Submit</AccountingButton>}{canManage && (local.isLocalBar ? b.status === 'draft' : b.status === 'submitted') && <AccountingButton busy={busy === `approve:${b.id}`} onClick={() => action('approve', b)}><Check size={13} />Approve</AccountingButton>}{canPay && payableBills.some(x => x.id === b.id) && <AccountingButton tone="amber" onClick={() => setPayment({ ...payment, billId: b.id, amount: String(b.outstanding ?? Number(b.total) - Number(b.amount_paid)) })}><CreditCard size={13} />Pay</AccountingButton>}{canManage && ['approved', 'partially_paid', 'overdue'].includes(b.status) && <AccountingButton tone="secondary" onClick={() => setCredit({ ...blankCredit(), billId: b.id })}><FileCheck2 size={13} />Credit note</AccountingButton>}</div></td></tr>)}</tbody></table>}</div></AccountingPanel>

      {localAuthority && <AccountingPanel title="Local supplier payment history" description="A reversal creates a new linked ledger entry; it never edits or deletes the original payment."><div className="overflow-x-auto">{(data.payments || []).length === 0 ? <EmptyState title="No supplier payments" description="Confirmed payments will appear here with their original invoice and audit status." /> : <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2">Date / invoice</th><th>Supplier</th><th>Reference / method</th><th className="text-right">Amount</th><th>Status</th><th /></tr></thead><tbody>{(data.payments || []).map(item => <tr key={item.id} className="border-b border-slate-100"><td className="py-2">{item.payment_date}<br /><small>{item.invoice_number}</small></td><td>{item.supplier_name}</td><td>{item.reference || item.method}<br /><small>{item.payment_account_code}</small></td><td className="text-right">{money(item.amount)}</td><td>{item.status === 'reversal' ? `Reversal of ${item.reverses_payment_id}` : item.reversed ? 'Posted · reversed' : 'Posted'}</td><td className="text-right">{canManage && item.status === 'posted' && !item.reversed && <AccountingButton tone="secondary" onClick={() => setReversal({ paymentId: item.id, reversalDate: today(), reason: '' })}><RotateCcw size={13} />Reverse</AccountingButton>}</td></tr>)}</tbody></table>}</div></AccountingPanel>}

      {localAuthority && canManage && <AccountingPanel title="Local approval queue" description="A manager who did not create the invoice must enter their PIN. Approval posts the invoice accrual atomically."><div className="space-y-2">{data.bills.filter(bill => bill.status === 'draft' || (bill.status === 'approved' && /** @type {number} */ (bill.outstanding) > 0)).length === 0 ? <EmptyState title="No invoices need local approval or payment" /> : data.bills.filter(bill => bill.status === 'draft' || (bill.status === 'approved' && /** @type {number} */ (bill.outstanding) > 0)).map(bill => <div key={bill.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3"><span><b>{bill.supplier_name} · {bill.bill_number}</b><br /><small>{bill.status} · Outstanding {money(bill.outstanding)}</small></span><span className="flex gap-2">{bill.status === 'draft' && <AccountingButton busy={busy === `approve:${bill.id}`} onClick={() => action('approve', bill)}><Check size={13} />Approve and post</AccountingButton>}{bill.status === 'approved' && <AccountingButton tone="amber" onClick={() => setPayment({ ...payment, billId: bill.id, amount: String(bill.outstanding) })}><CreditCard size={13} />Pay</AccountingButton>}</span></div>)}</div></AccountingPanel>}
      <div className="grid gap-4 xl:grid-cols-2">
        {local.isLocalBar && canManage && (invoiceComparison.exact.length > 0 || invoiceComparison.similar.length > 0) &&
          <AccountingPanel title="Review supplier invoice matches" className="xl:col-span-2">
            {invoiceComparison.exact.length > 0 && <p role="alert" className="text-sm text-amber-800">
              This supplier and invoice number already appear in the loaded bills. Review the existing invoice before creating a new one.
            </p>}
            {invoiceComparison.similar.length > 0 && <p className="text-sm text-slate-600">
              Other bills share this date and amount. They may be legitimate separate invoices.
            </p>}
            {[...invoiceComparison.exact, ...invoiceComparison.similar].map(bill => <details key={bill.id} className="mt-2 text-sm">
              <summary>Review {bill.bill_number} · {bill.bill_date} · {money(bill.total)}</summary>
              <p>{bill.supplier_name} · {bill.status} · Outstanding {money(bill.outstanding)}</p>
              <p className="text-xs text-slate-500">Bill reference {bill.id}</p>
            </details>)}
          </AccountingPanel>}
        {canManage && <div className="space-y-4">{!local.isLocalBar && <AccountingPanel title="AP control accounts"><form className="space-y-3" onSubmit={saveSettings}><label className={labelClass}>Payable liability<select required className={inputClass} value={settings.payableAccountId} onChange={e => setSettings({ ...settings, payableAccountId: e.target.value })}><option value="">Select</option>{liabilities.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><label className={labelClass}>Input tax asset (optional)<select className={inputClass} value={settings.inputTaxAccountId} onChange={e => setSettings({ ...settings, inputTaxAccountId: e.target.value })}><option value="">None</option>{assets.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><AccountingButton busy={busy === 'settings'} type="submit">Save controls</AccountingButton></form></AccountingPanel>}
          <form className="space-y-4" onSubmit={create}><AccountingPanel title="Create supplier bill" description="Attach a source reference and SHA-256 document hash when available. The server stores the evidence identity and rejects conflicting retries.">{local.isLocalBar && <div className="grid gap-3 sm:grid-cols-2"><label className={labelClass}>Supplier<select required className={inputClass} value={localBill.supplierId} onChange={e => setLocalBill({ ...localBill, supplierId: e.target.value })}><option value="">Select supplier</option>{localSuppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label><label className={labelClass}>Invoice number<input required className={inputClass} value={localBill.invoiceNumber} onChange={e => setLocalBill({ ...localBill, invoiceNumber: e.target.value })} /></label><label className={labelClass}>Bill date<input required type="date" className={inputClass} value={localBill.invoiceDate} onChange={e => setLocalBill({ ...localBill, invoiceDate: e.target.value })} /></label><label className={labelClass}>Due date<input type="date" className={inputClass} value={localBill.dueDate} onChange={e => setLocalBill({ ...localBill, dueDate: e.target.value })} /></label><label className={labelClass}>Payable account<select required className={inputClass} value={localBill.payableAccountCode} onChange={e => setLocalBill({ ...localBill, payableAccountCode: e.target.value })}><option value="">Select</option>{liabilities.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label><label className={labelClass}>Input tax account (optional)<select className={inputClass} value={localBill.taxAccountCode} onChange={e => setLocalBill({ ...localBill, taxAccountCode: e.target.value })}><option value="">None</option>{assets.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label></div>}
          {!local.isLocalBar && (<div className="grid gap-3 sm:grid-cols-2"><label className={labelClass}>Supplier<input required className={inputClass} value={form.supplierName} onChange={e => setForm({ ...form, supplierName: e.target.value })} /></label><label className={labelClass}>Invoice number<input required className={inputClass} value={form.billNumber} onChange={e => setForm({ ...form, billNumber: e.target.value })} /></label><label className={labelClass}>Bill date<input required type="date" className={inputClass} value={form.billDate} onChange={e => setForm({ ...form, billDate: e.target.value })} /></label><label className={labelClass}>Due date<input required type="date" className={inputClass} value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label><label className={labelClass}>Currency<input required maxLength="3" className={inputClass} value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value.toUpperCase() })} /></label><label className={labelClass}>Exchange rate<input required type="number" min="0.000001" step="0.000001" className={inputClass} value={form.exchangeRate} onChange={e => setForm({ ...form, exchangeRate: e.target.value })} /></label><label className={labelClass}>Tax code<input className={inputClass} value={form.taxCode} onChange={e => setForm({ ...form, taxCode: e.target.value })} /></label><label className={labelClass}>Notes<input className={inputClass} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></label><label className={labelClass}>Document reference<input className={inputClass} value={form.sourceDocumentRef} onChange={e => setForm({ ...form, sourceDocumentRef: e.target.value })} /></label><label className={labelClass}>Document SHA-256<input className={inputClass} placeholder="Required with reference" value={form.sourceDocumentHash} onChange={e => setForm({ ...form, sourceDocumentHash: e.target.value })} /></label></div>)}</AccountingPanel><LineEditor lines={local.isLocalBar ? localLines : form.lines} accounts={expenseAccounts} onChange={local.isLocalBar ? updateLocalLine : updateBillLine} onAdd={local.isLocalBar ? () => setLocalLines(current => [...current, blankLine()]) : addBillLine} onRemove={local.isLocalBar ? (index) => setLocalLines(current => current.filter((_, i) => i !== index)) : removeBillLine} /><AccountingButton busy={busy === 'create'} type="submit"><FilePlus2 size={15} />Create draft</AccountingButton></form>
        </div>}

        {canManage && <form className="space-y-4" onSubmit={createCredit}><AccountingPanel title="Create evidenced credit note" description="Credit notes are corrections, not edits. They require a source-document hash, an independent approval, and a reversing AP journal."><label className={labelClass}>Bill<select required className={inputClass} value={credit.billId} onChange={e => setCredit({ ...credit, billId: e.target.value })}><option value="">Select recognized bill</option>{data.bills.filter(b => ['approved', 'partially_paid', 'overdue'].includes(b.status)).map(b => <option key={b.id} value={b.id}>{b.supplier_name} · {b.bill_number} · {money(b.outstanding)}</option>)}</select></label><div className="grid gap-3 sm:grid-cols-2"><label className={labelClass}>Credit-note number<input required className={inputClass} value={credit.noteNumber} onChange={e => setCredit({ ...credit, noteNumber: e.target.value })} /></label><label className={labelClass}>Date<input required type="date" className={inputClass} value={credit.noteDate} onChange={e => setCredit({ ...credit, noteDate: e.target.value })} /></label><label className={`${labelClass} sm:col-span-2`}>Reason<input required minLength="8" className={inputClass} value={credit.reason} onChange={e => setCredit({ ...credit, reason: e.target.value })} /></label><label className={labelClass}>Document reference<input required className={inputClass} value={credit.sourceDocumentRef} onChange={e => setCredit({ ...credit, sourceDocumentRef: e.target.value })} /></label><label className={labelClass}>Document SHA-256<input required className={inputClass} value={credit.sourceDocumentHash} onChange={e => setCredit({ ...credit, sourceDocumentHash: e.target.value })} /></label></div></AccountingPanel><LineEditor title="Credit-note lines" lines={credit.lines} accounts={expenseAccounts} onChange={updateCreditLine} onAdd={addCreditLine} onRemove={removeCreditLine} localAuthority={localAuthority} /><AccountingButton busy={busy === 'credit-create'} type="submit"><FileCheck2 size={15} />Create credit-note draft</AccountingButton></form>}
      </div>

      {canPay && <AccountingPanel title="Record approved bill payment" description="Selecting Pay above fills the recognized outstanding amount. Credit notes are included in the server-side overpayment check."><form className="space-y-3" onSubmit={pay}><label className={labelClass}>Bill<select required className={inputClass} value={payment.billId} onChange={e => setPayment({ ...payment, billId: e.target.value })}><option value="">Select approved bill</option>{payableBills.map(b => <option key={b.id} value={b.id}>{b.supplier_name} · {b.bill_number} · {money(b.outstanding)}</option>)}</select></label><label className={labelClass}>Payment date<input required type="date" className={inputClass} value={payment.paymentDate} onChange={e => setPayment({ ...payment, paymentDate: e.target.value })} /></label><label className={labelClass}>Amount<input required type="number" min="0.01" step="0.01" className={inputClass} value={payment.amount} onChange={e => setPayment({ ...payment, amount: e.target.value })} /></label><label className={labelClass}>Payment asset account<select required className={inputClass} value={payment.paymentAccountId} onChange={e => setPayment({ ...payment, paymentAccountId: e.target.value })}><option value="">Select cash or bank</option>{assets.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}</select></label>{local.isLocalBar && <label className={labelClass}>Method<select className={inputClass} value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>{['bank', 'cash', 'card', 'mobile_money', 'other'].map(method => <option key={method} value={method}>{method}</option>)}</select></label>}<label className={labelClass}>Reference<input className={inputClass} value={payment.reference} onChange={e => setPayment({ ...payment, reference: e.target.value })} /></label><AccountingButton busy={busy === 'pay'} type="submit"><CreditCard size={15} />Record payment</AccountingButton></form></AccountingPanel>}

      {local.isLocalBar && canManage && <AccountingPanel title="Reverse a supplier payment" description="Reversing posts a new compensating journal; the original payment stays in the audit trail. A different operator must approve with their PIN, and a payment can be reversed only once."><form className="space-y-3" onSubmit={reversePayment}><label className={labelClass}>Posted payment<select required className={inputClass} value={reversal.paymentId} onChange={e => setReversal({ ...reversal, paymentId: e.target.value })}><option value="">Select a posted payment</option>{reversiblePayments.map(p => <option key={p.id} value={p.id}>{p.supplier_name} · {p.invoice_number} · {p.payment_date} · {money(p.amount)} · {p.reference || 'No reference'}</option>)}</select></label><label className={labelClass}>Reversal date<input required type="date" className={inputClass} value={reversal.reversalDate} onChange={e => setReversal({ ...reversal, reversalDate: e.target.value })} /></label><label className={labelClass}>Reason (at least 8 characters)<input required minLength="8" maxLength="500" className={inputClass} value={reversal.reason} onChange={e => setReversal({ ...reversal, reason: e.target.value })} placeholder="Why is this payment being reversed?" /></label><AccountingButton busy={busy === 'reverse-payment'} disabled={reversiblePayments.length === 0}><RotateCcw size={15} />Reverse payment</AccountingButton>{reversiblePayments.length === 0 && <p className="text-xs text-slate-500">No posted, unreversed supplier payments are available in this outlet snapshot.</p>}</form></AccountingPanel>}

      {data.bills.some(b => (b.credit_notes || []).length) && <AccountingPanel title="Credit-note approvals" description="A submitted credit note must be approved by a different operator before its reversal journal is posted."><div className="space-y-2">{data.bills.flatMap(b => (b.credit_notes || []).map(note => ({ ...note, supplier_name: b.supplier_name, bill_number: b.bill_number }))).map(note => <div key={note.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3"><span><b>{note.supplier_name} · {note.note_number}</b><br /><small>{note.reason} · {money(note.total)} · {note.status}</small></span><span className="flex gap-2">{canManage && note.status === 'draft' && <AccountingButton tone="secondary" busy={busy === `credit-submit:${note.id}`} onClick={() => creditAction('submit', note)}><Send size={13} />Submit</AccountingButton>}{canManage && note.status === 'submitted' && <AccountingButton busy={busy === `credit-approve:${note.id}`} onClick={() => creditAction('approve', note)}><Check size={13} />Approve</AccountingButton>}</span></div>)}</div></AccountingPanel>}
    </div>}{promptDialog}
  </AccountingPage>
}
