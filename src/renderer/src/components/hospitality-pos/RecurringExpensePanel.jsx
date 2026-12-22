import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRecurringExpenseApi } from './bar-local/hposRecurringExpenseApi.js'
import { businessDateAt, configuredBusinessTimezone } from '../../../../shared/businessDate.js'
import { HposNotice } from './HposUi'

export default function RecurringExpensePanel({ bridge, businessId, outletId, staffId, expenseAccounts, paymentAccounts }) {
  const api = useMemo(() => createRecurringExpenseApi(bridge, { businessId, outletId, staffId }, window.localStorage), [bridge, businessId, outletId, staffId])
  const [context, setContext] = useState(null), [templates, setTemplates] = useState([]), [occurrences, setOccurrences] = useState([])
  const [suppliers, setSuppliers] = useState([])
  const attempted = useRef(new Set())
  const [form, setForm] = useState(null), [review, setReview] = useState(null), [discard, setDiscard] = useState(null)
  const [suggestion, setSuggestion] = useState(''), [appliedSuggestion, setAppliedSuggestion] = useState('')
  const [pending, setPending] = useState(() => api.pending()), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const load = useCallback(async () => {
    const bootstrap = await bridge.query('bootstrap', {})
    const business = bootstrap?.data?.business
    const timezone = configuredBusinessTimezone(bootstrap)
    if (bootstrap?.complete !== true || bootstrap.scope?.business_id !== businessId || bootstrap.scope?.outlet_id !== outletId
      || bootstrap.scope?.actor_staff_id !== staffId || business?.id !== businessId || !/^[A-Z]{3}$/.test(business?.currency || '') || !timezone) {
      throw new Error('The local business date and currency could not be verified.')
    }
    const today = businessDateAt(bootstrap.as_of, { timeZone: timezone, cutoff: '00:00' })
    if (!today) throw new Error('The authority business date is unavailable.')
    const [a, b, c] = await Promise.all([api.read('templates'), api.read('occurrences'), api.read('suppliers')])
    if (a.watermark !== b.watermark || a.watermark !== c.watermark) throw new Error('Recurring expenses changed while loading. Refresh before continuing.')
    setContext({ today, currency: business.currency, timezone })
    setTemplates(a.rows); setSuppliers(c.rows); setOccurrences(b.rows.sort((x, y) => String(x.due_date).localeCompare(String(y.due_date))))
    setPending(api.pending())
  }, [api, bridge, businessId, outletId, staffId])
  useEffect(() => { void load().catch(cause => setError(cause.message)) }, [load])
  useEffect(() => {
    setSuggestion('')
    if (!form?.category?.trim()) return
    let active = true
    const timer = window.setTimeout(() => {
      void api.read('classification', { category: form.category.trim(), ...(form.supplier_id ? { supplier_id: form.supplier_id } : {}) })
        .then(({ rows }) => {
          if (active && rows.length === 1 && expenseAccounts.some(a => a.account_code === rows[0].account_code)) setSuggestion(rows[0].account_code)
        }).catch(() => {})
    }, 250)
    return () => { active = false; window.clearTimeout(timer) }
  }, [api, form?.category, form?.supplier_id, expenseAccounts])
  useEffect(() => {
    if (!context || busy || pending) return
    const due = templates.filter(row => row.active && !attempted.current.has(`${row.id}:${row.version}:${context.today}`))
    if (!due.length) return
    for (const row of due) attempted.current.add(`${row.id}:${row.version}:${context.today}`)
    setBusy(true)
    void (async () => {
      try {
        for (const row of due) await api.submit({ action: 'generate', template_id: row.id, expected_version: row.version })
        await load()
      } catch (cause) { setError(cause?.message || 'Draft preparation needs review.'); setPending(api.pending()) }
      finally { setBusy(false) }
    })()
  }, [api, context, templates, busy, pending, load])
  const run = async payload => {
    setBusy(true); setError(''); setNotice('')
    try {
      if (payload) await api.submit(payload)
      else await api.retry()
      setForm(null); setReview(null); setDiscard(null)
      setNotice('The local authority confirmed the recurring expense action.')
      await load()
    } catch (cause) { setError(cause?.message || 'The result is unresolved. Retry the saved action.'); setPending(api.pending()) }
    finally { setBusy(false) }
  }
  const blank = () => ({ effective_on: context.today, first_due: context.today, end_on: '', cadence: 'monthly', amount_policy: 'review', amount: '',
    currency: context.currency, category: '', description: '', source_reference: '', supplier_id: '', expense_account_code: '', payment_account_code: '', receipt_required: false, active: true })
  const edit = row => {
    const v = row.definition
    setForm({ ...v, template_id: row.id, expected_version: row.version, effective_on: context.today,
      first_due: v.first_due, end_on: v.end_on || '', amount: v.amount || '', supplier_id: v.supplier_id || '', active: row.active })
  }
  const field = (name, value) => {
    setForm(old => ({ ...old, [name]: value, ...(['category', 'supplier_id'].includes(name) && appliedSuggestion
      && old.expense_account_code === appliedSuggestion ? { expense_account_code: '' } : {}) }))
    if (['category', 'supplier_id', 'expense_account_code'].includes(name)) setAppliedSuggestion('')
  }
  const submitTemplate = event => {
    event.preventDefault()
    const { template_id, expected_version, effective_on, first_due, end_on, cadence, amount_policy, amount, currency,
      category, description, source_reference, supplier_id, expense_account_code, payment_account_code, receipt_required, active } = form
    void run({ action: 'save', ...(template_id ? { template_id } : {}), expected_version: expected_version || 0,
      effective_on, first_due, ...(end_on ? { end_on } : {}), cadence, amount_policy,
      ...(amount_policy === 'fixed' ? { amount } : {}), currency, category: category.trim(), description: description.trim(),
      source_reference: source_reference.trim(), ...(supplier_id.trim() ? { supplier_id: supplier_id.trim() } : {}),
      expense_account_code, payment_account_code, receipt_required, active })
  }
  const openReview = row => setReview({ row, date: context.today, amount: row.snapshot.amount || '', reference: '' })
  const submitReview = event => {
    event.preventDefault()
    const s = review.row.snapshot
    void run({ action: 'post', occurrence_id: review.row.id, expected_version: review.row.version,
      currency: s.currency, expense_date: review.date, category: s.category, description: s.description, amount: review.amount,
      expense_account_code: s.expense_account_code, payment_account_code: s.payment_account_code,
      ...(s.supplier_id ? { supplier_id: s.supplier_id } : {}), ...(review.reference.trim() ? { reference: review.reference.trim() } : {}) })
  }
  return <section className="hpos-expense-form" aria-label="Recurring expense drafts">
    <h2>Recurring expense drafts</h2>
    <p>Prepare overdue occurrences for review. Preparation never posts an expense. Dates use {context?.timezone || 'the verified business timezone'}.</p>
    {error && <HposNotice tone="error">{error}</HposNotice>}{notice && <p role="status">{notice}</p>}
    {pending && <button type="button" disabled={busy} onClick={() => void run(null)}>Retry saved recurring action</button>}
    {context && <>
      <button type="button" disabled={busy || !!pending} onClick={() => setForm(blank())}>New recurring template</button>
      <ul>{templates.map(row => <li key={row.id}>
        <b>{row.definition.category}</b> · {row.definition.cadence} · version {row.version} · {row.active ? 'active' : 'suspended'}{' '}
        <button type="button" disabled={busy || !!pending} onClick={() => edit(row)}>Edit</button>{' '}
        <button type="button" disabled={busy || !!pending || !row.active} onClick={() => void run({ action: 'generate', template_id: row.id, expected_version: row.version })}>Prepare due drafts</button>
      </li>)}</ul>
      {form && <form onSubmit={submitTemplate}>
        <h3>{form.template_id ? 'New template version' : 'Create template'}</h3>
        <label>Effective from<input required type="date" value={form.effective_on} onChange={e => field('effective_on', e.target.value)} /></label>
        <label>First due date<input required type="date" value={form.first_due} onChange={e => field('first_due', e.target.value)} /></label>
        <label>End date (optional)<input type="date" value={form.end_on} onChange={e => field('end_on', e.target.value)} /></label>
        <label>Cadence<select value={form.cadence} onChange={e => field('cadence', e.target.value)}><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></label>
        <label>Amount policy<select value={form.amount_policy} onChange={e => field('amount_policy', e.target.value)}><option value="review">Enter at review</option><option value="fixed">Fixed amount</option></select></label>
        {form.amount_policy === 'fixed' && <label>Amount ({context.currency})<input required inputMode="decimal" value={form.amount} onChange={e => field('amount', e.target.value)} /></label>}
        <label>Category<input required maxLength={80} value={form.category} onChange={e => field('category', e.target.value)} /></label>
        <label>Description<input required maxLength={500} value={form.description} onChange={e => field('description', e.target.value)} /></label>
        <label>Source reference<input required maxLength={240} value={form.source_reference} onChange={e => field('source_reference', e.target.value)} /></label>
        <label>Supplier (optional)<select value={form.supplier_id} onChange={e => field('supplier_id', e.target.value)}><option value="">No supplier</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Expense account<select required value={form.expense_account_code} onChange={e => field('expense_account_code', e.target.value)}><option value="">Select account</option>{expenseAccounts.map(a => <option key={a.account_code} value={a.account_code}>{a.account_code} — {a.name}</option>)}</select>
          {suggestion && !form.expense_account_code && <button type="button" onClick={() => { setForm(old => ({ ...old, expense_account_code: suggestion })); setAppliedSuggestion(suggestion) }}>Used last time · {suggestion}</button>}
        </label>
        <label>Payment account<select required value={form.payment_account_code} onChange={e => field('payment_account_code', e.target.value)}><option value="">Select account</option>{paymentAccounts.map(a => <option key={a.account_code} value={a.account_code}>{a.account_code} — {a.name}</option>)}</select></label>
        <label><input type="checkbox" checked={form.receipt_required} onChange={e => field('receipt_required', e.target.checked)} /> Require receipt reference at posting</label>
        <label><input type="checkbox" checked={form.active} onChange={e => field('active', e.target.checked)} /> Active</label>
        <button disabled={busy || !!pending}>Save version</button><button type="button" onClick={() => setForm(null)}>Cancel</button>
      </form>}
      <h3>Occurrences</h3>
      <p>Monthly and yearly dates use the original day, shortened to the last day of shorter months. Missed dates remain separate drafts.</p>
      <ul>{occurrences.map(row => <li key={row.id}>{row.due_date} · {row.snapshot?.category} · {row.status}{' '}
        {row.status === 'draft' && <><button type="button" disabled={busy || !!pending} onClick={() => openReview(row)}>Review</button>{' '}
          <button type="button" disabled={busy || !!pending} onClick={() => setDiscard({ row, reason: '' })}>Discard</button></>}
      </li>)}</ul>
      {review && <form onSubmit={submitReview}>
        <h3>Review {review.row.due_date}</h3><p>{review.row.snapshot.description} · {review.row.snapshot.expense_account_code} / {review.row.snapshot.payment_account_code}</p>
        <label>Expense date<input required type="date" max={context.today} value={review.date} onChange={e => setReview({ ...review, date: e.target.value })} /></label>
        <label>Amount ({context.currency})<input required readOnly={review.row.snapshot.amount_policy === 'fixed'} inputMode="decimal" value={review.amount} onChange={e => setReview({ ...review, amount: e.target.value })} /></label>
        <label>Receipt reference<input required={review.row.snapshot.receipt_required} maxLength={120} value={review.reference} onChange={e => setReview({ ...review, reference: e.target.value })} /></label>
        <button disabled={busy || !!pending}>Confirm and post expense</button><button type="button" onClick={() => setReview(null)}>Cancel</button>
      </form>}
      {discard && <form onSubmit={e => { e.preventDefault(); void run({ action: 'discard', occurrence_id: discard.row.id, expected_version: discard.row.version, reason: discard.reason.trim() }) }}>
        <label>Reason for discarding<input required minLength={8} maxLength={500} value={discard.reason} onChange={e => setDiscard({ ...discard, reason: e.target.value })} /></label>
        <button disabled={busy || !!pending}>Discard draft</button><button type="button" onClick={() => setDiscard(null)}>Cancel</button>
      </form>}
    </>}
  </section>
}
