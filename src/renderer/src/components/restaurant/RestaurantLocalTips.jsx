// @ts-check
// Local Bar tips on the original Tips & Payouts page. Allocation, payout and
// reversal stay one authoritative local operation each. Payouts and reversals
// require a different approver; uncertain outcomes keep the same operation ID.
import { useCallback, useEffect, useRef, useState } from 'react'
import { HandCoins, RefreshCw } from 'lucide-react'
import { createLocalTipsApi } from './barLocalTipsApi.js'

const money = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? number.toFixed(2) : '—'
}

/** @param {{businessId:string, outletId:string, staffId:string, canManageStaff:boolean, canReadSales:boolean, canCashup:boolean, refreshKey?:number}} props */
export default function RestaurantLocalTips({ businessId, outletId, staffId, canManageStaff, canReadSales, canCashup, refreshKey = 0 }) {
  const [mode, setMode] = useState('payout')
  const [payouts, setPayouts] = useState(/** @type {Array<Record<string, unknown>>} */ ([]))
  const [openShifts, setOpenShifts] = useState(/** @type {Array<Record<string, unknown>>} */ ([]))
  const [staff, setStaff] = useState(/** @type {Array<Record<string, unknown>>} */ ([]))
  const [sales, setSales] = useState(/** @type {Array<Record<string, unknown>>} */ ([]))
  const [currentShift, setCurrentShift] = useState(/** @type {Record<string, unknown>|null} */ (null))
  const [pending, setPending] = useState(/** @type {Record<string, Record<string, unknown>|null>} */ ({}))
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ staff_id: '', sale_id: '', amount: '', points: '', payout_id: '', recovery_shift_id: '', reason: '', pin: '' })
  const requestSequence = useRef(0)

  const api = useCallback(() => createLocalTipsApi(window.api?.barLocal, { businessId, outletId, staffId }), [businessId, outletId, staffId])

  const load = useCallback(async () => {
    const requestId = ++requestSequence.current
    setStatus('loading')
    setError('')
    setWarning('')
    if (!canCashup) {
      setStatus('loaded')
      setWarning('Tip allocation and payouts require the local cash-up permission. No tip records were loaded.')
      return
    }
    try {
      const client = api()
      const [payoutRows, shiftRows, staffRows, shift] = await Promise.all([
        client.listPayouts(),
        client.listOpenShifts(),
        canManageStaff ? client.listStaff() : Promise.resolve([]),
        client.currentShift().catch(() => null)
      ])
      if (requestId !== requestSequence.current) return
      setPayouts(payoutRows)
      setOpenShifts(shiftRows)
      setStaff(staffRows)
      setCurrentShift(shift)
      setPending(client.pending())
      if (canReadSales) {
        try {
          const saleRows = await client.listSales()
          if (requestId === requestSequence.current) setSales(saleRows)
        } catch (cause) {
          if (requestId === requestSequence.current) {
            setSales([])
            setWarning(cause instanceof Error ? cause.message : 'Recent sales could not be verified. Allocation is paused.')
          }
        }
      } else {
        setSales([])
      }
      setStatus('loaded')
    } catch (cause) {
      if (requestId !== requestSequence.current) return
      setStatus('error')
      setError(cause instanceof Error ? cause.message : 'Tip records could not be verified. No tip action is available.')
    }
  }, [api, canCashup, canManageStaff, canReadSales])

  useEffect(() => {
    void load()
    return () => { requestSequence.current += 1 }
  }, [load, refreshKey])

  const activeStaff = staff.filter((row) => String(row.status || '') === 'active')
  const paidPayouts = payouts.filter((row) => String(row.status || '') === 'paid')
  const shiftFor = (id) => {
    if (currentShift && String(currentShift.status) === 'open' && String(currentShift.staff_id) === id) return currentShift
    return openShifts.find((row) => String(row.staff_id) === id) || null
  }
  const selectedShift = shiftFor(form.staff_id)
  const selectedPayout = paidPayouts.find((row) => String(row.id) === form.payout_id) || null
  const pendingEntry = Object.entries(pending).find(([, value]) => value)
  const fenced = busy || status !== 'loaded' || Boolean(pendingEntry) || !canCashup

  const run = async (action) => {
    if (fenced) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await action()
      if (result?.outcome === 'committed_local') {
        setNotice('The local authority committed the tip operation.')
        setForm((current) => ({ ...current, amount: '', points: '', reason: '', pin: '', payout_id: '', recovery_shift_id: '', sale_id: '' }))
        await load()
      } else if (result?.outcome === 'refused') {
        setError(result.error || 'The local authority refused the tip operation. Nothing was changed.')
      } else {
        setError('The tip operation was not confirmed. Keep the saved operation and retry it.')
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The tip operation could not be confirmed. Keep the saved operation and retry it.')
      try { setPending(api().pending()) } catch { /* the next load will surface recovery */ }
    } finally {
      setForm((current) => ({ ...current, pin: '' }))
      setBusy(false)
    }
  }

  const retryPending = () => run(async () => {
    const key = pendingEntry?.[0]
    if (!key) throw new Error('No saved tip operation is waiting.')
    return api().retry(key)
  })

  const submit = (event) => {
    event.preventDefault()
    if (mode === 'allocate') {
      return run(() => api().allocate({ staff_id: form.staff_id, sale_id: form.sale_id, amount: form.amount, points: form.points }))
    }
    if (mode === 'payout') {
      if (!selectedShift) return setError('The selected staff member has no verified open shift in this outlet. Open their shift before paying tips.')
      return run(() => api().payout({ staff_id: form.staff_id, shift_id: String(selectedShift.shift_id), amount: form.amount, reason: form.reason, pin: form.pin }))
    }
    if (selectedPayout && String(selectedPayout.shift_status) !== 'open' && !form.recovery_shift_id) {
      return setError('The original payout drawer is closed. Choose a different open drawer to record this correction.')
    }
    return run(() => api().reverse({ payout_id: form.payout_id, reason: form.reason, recovery_shift_id: form.recovery_shift_id, pin: form.pin }))
  }

  const input = 'bb-input mt-1 w-full'

  return <section className="bb-card p-5 lg:col-span-2" aria-label="Local tip allocation, payouts and reversals">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-2 font-bold"><HandCoins size={18} /> Tip allocations, payouts and reversals</h2>
        <p className="mt-1 text-xs text-slate-500">The local authority checks the retained sale tip and the available staff balance. Payouts use the recipient’s open shift and require a different approver. A reversal of a payout from a closed drawer needs another open drawer.</p>
      </div>
      <button type="button" className="bb-btn-outline" onClick={() => void load()} disabled={busy || status === 'loading'}>
        <RefreshCw size={14} /> {status === 'loading' ? 'Checking…' : 'Refresh'}
      </button>
    </div>
    {error && <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
    {warning && <div role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{warning}</div>}
    {notice && <div role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
    {pendingEntry && <div role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      A saved {pendingEntry[0]} tip operation is unresolved. Retry that same operation before starting another.
      <button type="button" className="bb-btn-outline ml-3" onClick={() => void retryPending()} disabled={busy}>Retry saved operation</button>
    </div>}
    {!canManageStaff && canCashup && <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">Staff-management permission is required to list staff and pay tips from this screen. Existing payout history remains visible.</div>}
    <form onSubmit={submit} className="mt-4">
      <fieldset disabled={fenced} className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs">Action<select className={input} value={mode} onChange={(event) => { setMode(event.target.value); setForm((current) => ({ ...current, pin: '', recovery_shift_id: '', payout_id: '', sale_id: '' })); setError('') }}>
          <option value="payout">Pay out tips</option>
          {canReadSales && canManageStaff && <option value="allocate">Allocate a sale tip</option>}
          <option value="reverse">Reverse a payout</option>
        </select></label>
        {mode !== 'reverse' && <label className="text-xs">Staff member<select required className={input} value={form.staff_id} onChange={(event) => setForm((current) => ({ ...current, staff_id: event.target.value }))}>
          <option value="">Choose active staff member</option>
          {activeStaff.map((row) => <option key={String(row.staff_id)} value={String(row.staff_id)}>{String(row.display_name)}</option>)}
        </select></label>}
        {mode === 'payout' && form.staff_id && <div className="text-xs text-slate-600 sm:col-span-2">
          {selectedShift ? `Open shift found (${String(selectedShift.business_date || 'current business date')}).` : 'No open shift is visible for this staff member. Open their shift before paying tips.'}
        </div>}
        {mode === 'allocate' && <label className="text-xs">Recent sale (latest 50)<select required className={input} value={form.sale_id} onChange={(event) => setForm((current) => ({ ...current, sale_id: event.target.value }))}>
          <option value="">Choose receipt with a tip</option>
          {sales.filter((row) => !row.original_sale_id && (row.status === 'completed' || row.status === 'returned') && Number(row.tip) > 0).map((row) => <option key={String(row.sale_id)} value={String(row.sale_id)}>Receipt {String(row.receipt_number)} · tip {money(row.tip)}{row.status === 'returned' ? ' · items returned' : ''}</option>)}
        </select></label>}
        {mode !== 'reverse' && <label className="text-xs">Amount<input required inputMode="decimal" className={input} value={form.amount} onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value.trim() }))} /></label>}
        {mode === 'allocate' && <label className="text-xs">Allocation points (optional)<input inputMode="decimal" maxLength={13} className={input} value={form.points} onChange={(event) => setForm((current) => ({ ...current, points: event.target.value.trim() }))} /></label>}
        {mode === 'reverse' && <label className="text-xs sm:col-span-2">Paid payout<select required className={input} value={form.payout_id} onChange={(event) => setForm((current) => ({ ...current, payout_id: event.target.value }))}>
          <option value="">Choose a paid payout</option>
          {paidPayouts.map((row) => <option key={String(row.id)} value={String(row.id)}>{String(row.display_name)} · {money(row.amount)} · {String(row.paid_at)} · drawer {String(row.shift_status)}</option>)}
        </select></label>}
        {mode === 'reverse' && selectedPayout && String(selectedPayout.shift_status) !== 'open' && <label className="text-xs sm:col-span-2">Recovery drawer (required when the original drawer is closed)<select required className={input} value={form.recovery_shift_id} onChange={(event) => setForm((current) => ({ ...current, recovery_shift_id: event.target.value }))}>
          <option value="">Choose an open drawer</option>
          {openShifts.map((row) => <option key={String(row.shift_id)} value={String(row.shift_id)}>{String(row.display_name)} · opened {String(row.opened_at)}</option>)}
        </select></label>}
        {mode !== 'allocate' && <label className="text-xs sm:col-span-2">Reason<input required maxLength={500} className={input} value={form.reason} onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))} /></label>}
        {mode !== 'allocate' && <label className="text-xs">Different authorised approver PIN<input required type="password" inputMode="numeric" autoComplete="off" maxLength={12} className={input} value={form.pin} onChange={(event) => setForm((current) => ({ ...current, pin: event.target.value.replace(/\D/g, '') }))} /></label>}
        <button className="bb-btn-primary mt-4 w-full sm:col-span-2" disabled={fenced || (mode !== 'reverse' && !form.staff_id)}>
          {busy ? 'Submitting…' : mode === 'allocate' ? 'Allocate tip' : mode === 'payout' ? 'Approve tip payout' : 'Approve payout reversal'}
        </button>
      </fieldset>
    </form>
    <div className="mt-5 overflow-x-auto">
      <h3 className="text-sm font-bold text-slate-800">Recent tip payouts</h3>
      {status === 'loading' ? <p className="p-3 text-sm text-slate-500">Loading tip records…</p> : payouts.length === 0 ? <p className="p-3 text-sm text-slate-500">No tip payouts have been recorded for this outlet.</p> : <table className="mt-2 w-full text-left text-sm">
        <thead><tr className="border-b text-xs text-slate-500"><th className="p-2">Staff</th><th className="p-2">Amount</th><th className="p-2">Status</th><th className="p-2">Paid</th><th className="p-2">Reason</th></tr></thead>
        <tbody>{payouts.map((row) => <tr key={String(row.id)} className="border-b">
          <td className="p-2">{String(row.display_name)}</td>
          <td className="p-2">{money(row.amount)}</td>
          <td className="p-2">{String(row.status)}</td>
          <td className="p-2">{String(row.paid_at || '—')}</td>
          <td className="p-2">{String(row.reason || '—')}</td>
        </tr>)}</tbody>
      </table>}
    </div>
  </section>
}
