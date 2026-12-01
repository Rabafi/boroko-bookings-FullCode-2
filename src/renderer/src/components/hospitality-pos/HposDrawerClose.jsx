// @ts-check
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDownToLine, Banknote, CheckCircle2, HandCoins, RefreshCw, ShieldCheck, WalletCards, XCircle } from 'lucide-react'
import { useAuth, useSettings } from '../../app-context'
import { HposButton, HposNotice } from './HposUi'
import { ErrorNotice } from '../shared/ErrorNotice'
import {
  clearDrawerAttemptKey, clearDrawerSubmissionRound, drawerAttemptFingerprint,
  getDrawerAttemptKey, getDrawerSubmissionRound
} from '../../utils/drawerPeriodSubmission'
import { createLocalHposDrawerApi } from './bar-local/hposDrawerApi.js'

const money = (value, currency) => `${currency} ${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const MOVEMENT_LABELS = {
  drop_to_safe: 'Drop to safe',
  paid_out: 'Paid out',
  float_topup: 'Float top-up',
  pouch_to_drawer: 'Pouch banked in',
  drawer_to_pouch: 'Drawer paid to pouch',
}

const drawerRecoveryName = (command) => command === 'drawer.period.open' ? 'drawer opening'
  : command === 'drawer.period.movement' ? 'drawer movement'
    : command === 'drawer.period.count' ? 'handover count'
      : command === 'drawer.period.submit' ? 'closing count'
        : command === 'drawer.period.review' ? 'manager review'
          : command === 'drawer.period.handover' ? 'staff shift handover' : 'drawer action'

const drawerRecoveryDetail = (action, currency) => {
  const payload = action?.payload || {}
  if (action?.command === 'drawer.period.open') return `opening float ${money(payload.opening_float, currency)}`
  if (action?.command === 'drawer.period.movement') return `${String(payload.movement_type || 'movement')} · ${money(payload.amount, currency)}`
  if (['drawer.period.count', 'drawer.period.submit', 'drawer.period.handover'].includes(action?.command)) return `counted ${money(payload.counted_cash, currency)}`
  if (action?.command === 'drawer.period.review') return `${String(payload.decision || 'review')}${payload.notes ? ` · ${String(payload.notes)}` : ''}`
  return ''
}

// Manager surface for one shared drawer: blind closing count, then review
// against the server-derived expectation. The count screen never shows
// expected cash — not even to managers. Who counted and who approved are
// recorded separately, including honest self-review.
export default function HposDrawerClose({ outletId }) {
  const { user } = useAuth()
  const { settings } = useSettings()
  const currency = settings?.currency || 'P'
  const lodgeId = settings?.lodge_id || user?.lodge_id || ''
  const localAuthority = settings?.authority_mode === 'bar_local'
  const localApiState = useMemo(() => {
    if (!localAuthority) return { api: null, error: '' }
    try {
      return { api: createLocalHposDrawerApi(window.api?.barLocal, { outletId, actorId: user?.id }), error: '' }
    } catch (cause) {
      return { api: null, error: (/** @type {{message?: string}|null|undefined} */ (cause))?.message || 'The local drawer is not ready. Sign in again and refresh.' }
    }
  }, [localAuthority, outletId, user?.id])
  const localApi = localApiState.api
  const [state, setState] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [counted, setCounted] = useState('')
  const [notes, setNotes] = useState('')
  const [pin, setPin] = useState('')
  const [reviewNotes, setReviewNotes] = useState('')
  const [managerPin, setManagerPin] = useState('')
  const [reviewDecision, setReviewDecision] = useState(null)
  // Open / movement / handover-count controls live here so Cash & close is
  // self-contained: no need to open the drawer from another terminal first.
  const [movementType, setMovementType] = useState('drop_to_safe')
  const [movementAmount, setMovementAmount] = useState('')
  const [movementReason, setMovementReason] = useState('')
  const [handoverCount, setHandoverCount] = useState('')
  const [handoverNote, setHandoverNote] = useState('')
  const [operatorPin, setOperatorPin] = useState('')
  const [recoveryPins, setRecoveryPins] = useState(/** @type {Record<string, string>} */ ({}))

  const refresh = useCallback(async () => {
    if (!outletId) { setState(null); setLoading(false); return }
    setLoading(true)
    setError('')
    setState(null)
    try {
      if (localAuthority && !localApi) throw new Error(localApiState.error || 'The local drawer is not ready. Sign in again and refresh.')
      const result = localAuthority
        ? await /** @type {any} */ (localApi).read()
        : await window.api?.pos?.getDrawerPeriodState?.(outletId)
      if (!result?.success) throw new Error(result?.error || 'Could not load the drawer period.')
      setState(result)
      const savedKeys = new Set((Array.isArray(result.pendingActions) ? result.pendingActions : []).map((action) => action.key))
      setRecoveryPins((current) => Object.fromEntries(Object.entries(current).filter(([key]) => savedKeys.has(key))))
      const period = result?.period || null
      if (period && ['approved'].includes(period.status)) {
        clearDrawerSubmissionRound({ lodgeId, periodId: period.id })
      }
      if (!period || period.status === 'rejected') {
        const rejected = period?.status === 'rejected'
        setCounted('')
        setNotes(rejected ? '' : notes)
        if (rejected) setNotice(`Cash-up returned for correction.${period.review_notes ? ` Manager note: ${period.review_notes}` : ''} Count again and resubmit.`)
      }
    } catch (loadError) {
      setError(loadError?.message || 'Could not load the drawer period. Refresh and try again.')
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outletId, lodgeId, localAuthority, localApi, localApiState.error])

  useEffect(() => { refresh() }, [refresh])

  const requireOperatorPin = () => {
    if (!/^\d{4,12}$/.test(operatorPin)) {
      setError('Enter the operator’s own 4–12 digit Staff PIN. The local authority verifies it against this exact drawer action.')
      return false
    }
    return true
  }
  const attemptKey = (scope, keyPrefix, intent) => {
    const attempt = getDrawerAttemptKey({ scope, keyPrefix, fingerprint: drawerAttemptFingerprint(intent) })
    if (attempt.error || !attempt.durable || !attempt.key) {
      throw new Error(attempt.error || 'The retry key could not be durably saved. The server call was not sent.')
    }
    return attempt.key
  }

  const openPeriod = async () => {
    if (saving) return
    if (handoverCount === '' || !Number.isFinite(Number(handoverCount)) || Number(handoverCount) < 0) {
      setError('Count the starting change and enter it before opening the drawer (0.00 starts empty).')
      return
    }
    setSaving(true); setError(''); setNotice('')
    try {
      if (localAuthority) {
        if (!localApi) throw new Error(localApiState.error || 'The local drawer is not ready. Sign in again and refresh.')
        await localApi.openDrawer({ openingFloat: handoverCount, notes: handoverNote.trim() || null })
      } else {
        const scope = `drawer-open:${outletId}`
        const key = attemptKey(scope, 'pos-drawer-open', {
          lodge_id: lodgeId, outlet_id: outletId, opening_float: Number(handoverCount), notes: handoverNote.trim() || null
        })
        const result = await window.api?.pos?.openDrawerPeriod?.({
          outlet_id: outletId, opening_float: Number(handoverCount), notes: handoverNote.trim() || null, idempotency_key: key
        })
        if (!result?.success) throw new Error(result?.error || 'Could not open the drawer period.')
        clearDrawerAttemptKey({ scope })
      }
      setHandoverCount(''); setHandoverNote('')
      setNotice('Drawer period opened. Record drops, paid-outs and handover counts here through the day.')
      await refresh()
    } catch (cause) {
      const message = cause?.message || 'Could not open the drawer period.'
      if (localAuthority) { try { await refresh() } catch { /* keep exact-operation error visible */ } }
      setError(message)
    } finally { setSaving(false) }
  }

  const recordMovement = async () => {
    if (!period || saving) return
    if (movementAmount === '' || !Number.isFinite(Number(movementAmount)) || Number(movementAmount) <= 0) {
      setError('Enter the amount of cash moved.')
      return
    }
    if (movementType === 'paid_out' && !movementReason.trim()) { setError('Say what the paid-out cash was for.'); return }
    if (!requireOperatorPin()) return
    setSaving(true); setError(''); setNotice('')
    try {
      if (localAuthority) {
        if (!localApi) throw new Error(localApiState.error || 'The local drawer is not ready. Sign in again and refresh.')
        await localApi.recordMovement({
          periodId: period.id, movementType, amountValue: movementAmount,
          notes: movementReason.trim() || null, operatorStaffId: user?.id, pin: operatorPin
        })
      } else {
        const scope = `cash-movement:${period.id}`
        const key = attemptKey(scope, 'pos-cash-movement', {
          lodge_id: lodgeId, outlet_id: outletId, period_id: period.id,
          movement_type: movementType, amount: Number(movementAmount), notes: movementReason.trim() || null
        })
        const result = await window.api?.pos?.recordCashMovement?.({
          outlet_id: outletId, movement_type: movementType, amount: Number(movementAmount),
          notes: movementReason.trim() || null, pin: operatorPin, idempotency_key: key
        })
        if (!result?.success) throw new Error(result?.error || 'Could not record the cash movement.')
        clearDrawerAttemptKey({ scope })
      }
      setMovementAmount(''); setMovementReason(''); setOperatorPin('')
      setNotice(`${MOVEMENT_LABELS[movementType] || 'Movement'} recorded in the shared drawer.`)
      await refresh()
    } catch (cause) {
      const message = cause?.message || 'Could not record the cash movement.'
      if (localAuthority) { try { await refresh() } catch { /* keep exact-operation error visible */ } }
      setError(message)
    } finally { setOperatorPin(''); setSaving(false) }
  }

  const recordHandover = async () => {
    if (!period || saving) return
    if (handoverCount === '' || !Number.isFinite(Number(handoverCount)) || Number(handoverCount) < 0) {
      setError('Count the drawer and enter what is in it.')
      return
    }
    if (!requireOperatorPin()) return
    setSaving(true); setError(''); setNotice('')
    try {
      if (localAuthority) {
        if (!localApi) throw new Error(localApiState.error || 'The local drawer is not ready. Sign in again and refresh.')
        await localApi.recordHandoverCount({
          periodId: period.id, countedCash: handoverCount,
          notes: handoverNote.trim() || null, operatorStaffId: user?.id, pin: operatorPin
        })
      } else {
        const scope = `cash-count:${period.id}`
        const key = attemptKey(scope, 'pos-cash-count', {
          lodge_id: lodgeId, period_id: period.id, count_type: 'handover',
          counted_cash: Number(handoverCount), notes: handoverNote.trim() || null
        })
        const result = await window.api?.pos?.recordCashCount?.({
          period_id: period.id, count_type: 'handover', counted_cash: Number(handoverCount),
          notes: handoverNote.trim() || null, pin: operatorPin, idempotency_key: key
        })
        if (!result?.success) throw new Error(result?.error || 'Could not record the handover count.')
        clearDrawerAttemptKey({ scope })
      }
      setHandoverCount(''); setHandoverNote(''); setOperatorPin('')
      setNotice('Handover count recorded. This count changes no balances — it narrows any later variance to a time window.')
      await refresh()
    } catch (cause) {
      const message = cause?.message || 'Could not record the handover count.'
      if (localAuthority) { try { await refresh() } catch { /* keep exact-operation error visible */ } }
      setError(message)
    } finally { setOperatorPin(''); setSaving(false) }
  }

  const period = state?.period || null
  const pendingActions = localAuthority
    ? (Array.isArray(state?.pendingActions) ? state.pendingActions : state?.pendingAction ? [state.pendingAction] : [])
    : []
  const hasPendingActions = pendingActions.length > 0
  const pendingNeedsPin = (action) => Boolean(action
    && ['drawer.period.movement', 'drawer.period.count', 'drawer.period.review', 'drawer.period.handover'].includes(action.command)
    && !action.payload?.approval_id)
  const expected = state?.expected || null
  const movements = Array.isArray(state?.movements) ? state.movements : []
  const counts = Array.isArray(state?.counts) ? state.counts : []

  const retrySavedDrawerAction = async (action) => {
    if (!localAuthority || !localApi || !action || action.command === 'drawer.period.handover' || saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await localApi.recoverSavedAction({
        key: action.key,
        pin: String(recoveryPins[action.key] || '').trim(),
        approverStaffId: user?.id || null
      })
      setNotice('The original saved drawer action was confirmed. No new operation was created.')
      await refresh()
    } catch (recoveryError) {
      const message = recoveryError?.message || 'The original drawer action remains unresolved. Keep its saved details and retry it.'
      try { await refresh() } catch { /* retain the unresolved action message */ }
      setError(message)
    } finally {
      setRecoveryPins((current) => ({ ...current, [action.key]: '' }))
      setSaving(false)
    }
  }

  const submit = async () => {
    if (!period || saving) return
    const count = Number(counted)
    if (counted === '' || !Number.isFinite(count) || count < 0) { setError('Count the drawer and enter what is in it.'); return }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      if (localAuthority) {
        if (!localApi) throw new Error(localApiState.error || 'The local drawer is not ready. Sign in again and refresh.')
        await localApi.submitCount({ periodId: period.id, countedCash: counted, notes: notes.trim() || null })
        setCounted('')
        setNotes('')
        setPin('')
        setNotice('Count submitted. Review it below against the server total.')
        await refresh()
        return
      }
      const submissionPayload = { period_id: period.id, counted_cash: count, notes: notes.trim() || null, actor_id: user?.id || null }
      const round = getDrawerSubmissionRound({
        lodgeId, periodId: period.id, actorId: user?.id,
        payload: submissionPayload, serverStatus: period.status,
      })
      if (round.conflict || !round.durable || !round.round) throw new Error(round.error || 'The count was not durably saved. The server call was not sent.')
      const result = await window.api?.pos?.submitDrawerPeriodCashup?.({
        ...(round.round.payload || submissionPayload),
        pin: pin.trim() || null,
        idempotency_key: round.round.idempotencyKey,
      })
      if (!result?.success) throw new Error(result?.error || 'Could not submit the drawer cash-up.')
      clearDrawerSubmissionRound({ lodgeId, periodId: period.id })
      setCounted('')
      setNotes('')
      setPin('')
      setNotice(result?.offline
        ? 'Count saved on this device and queued. Review stays provisional until sync.'
        : 'Count submitted. Review it below against the server total.')
      await refresh()
    } catch (submitError) {
      const message = submitError?.message || 'Could not submit the drawer cash-up.'
      if (localAuthority) { try { await refresh() } catch { /* keep exact-operation error visible */ } }
      setError(message)
    } finally {
      setPin('')
      setSaving(false)
    }
  }

  const review = async () => {
    if (!period || !reviewDecision || saving) return
    if (!localAuthority && !managerPin.trim()) { setError('Enter the reviewing manager PIN.'); return }
    if (reviewDecision === 'reject' && !reviewNotes.trim()) { setError('Enter a correction note before returning this cash-up.'); return }
    setSaving(true)
    setError('')
    try {
      if (localAuthority) {
        if (!localApi) throw new Error(localApiState.error || 'The local drawer is not ready. Sign in again and refresh.')
        await localApi.reviewCount({ periodId: period.id, decision: reviewDecision, notes: reviewNotes.trim() || null, pin: managerPin.trim() })
        setNotice(reviewDecision === 'approve' ? 'Drawer period approved and closed.' : 'Cash-up returned for a fresh count.')
        setReviewDecision(null)
        setReviewNotes('')
        setManagerPin('')
        await refresh()
        return
      }
      const result = await window.api?.pos?.reviewDrawerPeriodCashup?.({
        period_id: period.id,
        decision: reviewDecision,
        notes: reviewNotes.trim() || null,
        manager_pin: managerPin.trim(),
      })
      if (!result?.success) throw new Error(result?.error || 'Cash-up review could not be saved.')
      setNotice(reviewDecision === 'approve' ? 'Drawer period approved and closed.' : 'Cash-up returned for a fresh count.')
      setReviewDecision(null)
      setReviewNotes('')
      setManagerPin('')
      await refresh()
    } catch (reviewError) {
      const message = reviewError?.message || 'Cash-up review could not be saved.'
      if (localAuthority) { try { await refresh() } catch { /* keep exact-operation error visible */ } }
      setError(message)
    } finally {
      setManagerPin('')
      setSaving(false)
    }
  }

  if (!outletId) return null
  const variance = expected && expected.success !== false && period?.counted_cash != null
    ? Number(period.counted_cash) - Number(expected.expected_cash_drawer || 0)
    : null

  return (
    <section className="hpos-cashup-review" aria-label="Shared drawer close">
      <div>
        <p className="hpos-eyebrow">Shared drawer</p>
        <h2>{period ? `Drawer · ${period.business_date || 'today'}` : 'Drawer not opened'}</h2>
        <p>One blind count for the whole drawer. Expected cash is derived by the server and appears only at review.</p>
      </div>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {notice && <HposNotice>{notice}</HposNotice>}
      {pendingActions.map((action) => {
        const isHandover = action.command === 'drawer.period.handover'
        const needsPin = !isHandover && pendingNeedsPin(action)
        const savedPin = String(recoveryPins[action.key] || '')
        return <HposNotice key={action.key} tone="warning">
          <strong>Unresolved {drawerRecoveryName(action.command)}.</strong> {drawerRecoveryDetail(action, currency)}. Operation ID: {action.operation_id}. {isHandover ? 'Recover this saved handover in Staff shift close, where the original staff member can be selected.' : 'Retry uses this exact saved action; do not enter another count or movement.'}
          {needsPin && <label className="mt-3 block"><span>{action.command === 'drawer.period.review' ? 'Manager PIN for the saved review' : 'Staff PIN for the saved operation'}</span><input type="password" inputMode="numeric" autoComplete="one-time-code" value={savedPin} onChange={(event) => setRecoveryPins((current) => ({ ...current, [action.key]: event.target.value.replace(/\D/g, '').slice(0, 12) }))} disabled={saving} className="bb-input mt-1 w-48" /><small>The PIN is used only to approve the saved operation and is never saved.</small></label>}
          {!isHandover && <button type="button" className="mt-3 rounded bg-amber-800 px-3 py-2 font-semibold text-white" onClick={() => void retrySavedDrawerAction(action)} disabled={saving || (needsPin && !/^\d{4,12}$/.test(savedPin.trim()))}>{saving ? 'Checking saved action…' : 'Retry saved drawer action'}</button>}
        </HposNotice>
      })}
      {loading ? (
        <div className="hpos-service-loading"><RefreshCw className="is-spinning" size={22} /><span>Loading the drawer…</span></div>
      ) : !period ? (
        <div className="hpos-cashup-review-list" aria-label="Open shared drawer">
          <article>
            <header><div><strong>Drawer not opened</strong><span>Count the starting change once to open today’s period.</span></div></header>
            <label className="hpos-my-cashup-count"><span>Starting change counted</span><input type="number" min="0" step="0.01" value={handoverCount} onChange={(event) => setHandoverCount(event.target.value)} disabled={saving} placeholder="0.00" /></label>
            <label className="hpos-my-cashup-notes"><span>Note (optional)</span><input value={handoverNote} onChange={(event) => setHandoverNote(event.target.value)} disabled={saving} placeholder="Float counted by…" /></label>
            <footer className="hpos-cashup-review-actions"><HposButton icon={RefreshCw} onClick={refresh} disabled={loading || saving}>Refresh</HposButton><HposButton tone="primary" icon={CheckCircle2} onClick={openPeriod} disabled={saving || loading || hasPendingActions}>{saving ? 'Opening…' : 'Open drawer'}</HposButton></footer>
          </article>
        </div>
      ) : (
        <div className="hpos-cashup-review-list">
          {period.status === 'open' && (
            <article>
              <header><div><strong>Drawer activity</strong><span>Money moves and counts take effect in the open period.</span></div></header>
              <label><span>Record money moved</span>
                <select value={movementType} onChange={(event) => setMovementType(event.target.value)} disabled={saving}>
                  <option value="drop_to_safe">Move cash to safe</option>
                  <option value="paid_out">Pay an expense from drawer</option>
                  <option value="float_topup">Add change to drawer</option>
                </select>
              </label>
              <label className="hpos-my-cashup-count"><span><Banknote size={17} /> Amount</span><input type="number" min="0" step="0.01" value={movementAmount} onChange={(event) => setMovementAmount(event.target.value)} disabled={saving} placeholder="0.00" /></label>
              <label className="hpos-my-cashup-notes"><span>Why {movementType === 'paid_out' ? '(required)' : '(optional)'}</span><input value={movementReason} onChange={(event) => setMovementReason(event.target.value)} disabled={saving} placeholder="Ice, airtime…" /></label>
              <label className="hpos-my-cashup-notes"><span><HandCoins size={17} /> Handover count (changes nothing)</span><input type="number" min="0" step="0.01" value={handoverCount} onChange={(event) => setHandoverCount(event.target.value)} disabled={saving} placeholder="Counted drawer" /></label>
              <label className="hpos-my-cashup-notes"><span>Handover note (optional)</span><input value={handoverNote} onChange={(event) => setHandoverNote(event.target.value)} disabled={saving} placeholder="Handing to…" /></label>
              <label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Operator Staff PIN</span><input type="password" inputMode="numeric" autoComplete="one-time-code" value={operatorPin} onChange={(event) => setOperatorPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={saving} placeholder="Proves this action" /><small>The operator’s own 4–12 digit PIN approves each movement or count and is never saved with the recovery record.</small></label>
              <footer className="hpos-cashup-review-actions">
                <HposButton icon={ArrowDownToLine} onClick={recordMovement} disabled={saving || loading || hasPendingActions}>{saving ? 'Recording…' : 'Record movement'}</HposButton>
                <HposButton icon={CheckCircle2} onClick={recordHandover} disabled={saving || loading || hasPendingActions}>{saving ? 'Recording…' : 'Record handover count'}</HposButton>
              </footer>
            </article>
          )}
          <article>
            <header>
              <div><strong>Period status</strong><span>{period.status === 'approved' ? 'Closed' : period.status === 'submitted' ? 'Awaiting review' : period.status === 'rejected' ? 'Returned for correction' : 'Open'}</span></div>
              <span className={variance !== null && Math.abs(variance) < 0.01 ? 'is-balanced' : 'is-variance'}>
                {period.status === 'approved' && variance !== null
                  ? (Math.abs(variance) < 0.01 ? 'Balanced' : `${variance > 0 ? 'Over' : 'Short'} ${money(Math.abs(variance), currency)}`)
                  : money(period.opening_float, currency)}
              </span>
            </header>
            <div className="hpos-cashup-review-values">
              <span>Opening float<strong>{money(period.opening_float, currency)}</strong></span>
              <span>Movements<strong>{movements.length}</strong></span>
              <span>Counts<strong>{counts.length}</strong></span>
            </div>
            {(period.status === 'open' || period.status === 'rejected') && (
              <>
                <label className="hpos-my-cashup-count"><span>Physical cash counted (blind — expected stays hidden)</span><input type="number" min="0" step="0.01" value={counted} onChange={(event) => setCounted(event.target.value)} disabled={saving} placeholder="0.00" /><small>Type the counted cash here — the note box below adds words only and never counts.</small></label>
                <label className="hpos-my-cashup-notes"><span>Count note (optional)</span><textarea rows="2" value={notes} onChange={(event) => setNotes(event.target.value)} disabled={saving} /></label>
                {!localAuthority && <label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Staff PIN (when counting for an operator)</span><input type="password" inputMode="numeric" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))} disabled={saving} placeholder="Optional" /></label>}
                <footer className="hpos-cashup-review-actions"><HposButton icon={RefreshCw} onClick={refresh} disabled={loading || saving}>Refresh</HposButton><HposButton tone="primary" icon={CheckCircle2} onClick={submit} disabled={saving || loading || hasPendingActions}>{saving ? 'Submitting…' : 'Submit count for review'}</HposButton></footer>
              </>
            )}
            {period.status === 'submitted' && (
              <>
                <div className="hpos-cashup-review-values">
                  <span>Expected cash<strong>{expected && expected.success !== false ? money(expected.expected_cash_drawer, currency) : 'Unavailable'}</strong></span>
                  <span>Counted cash<strong>{period.counted_cash != null ? money(period.counted_cash, currency) : 'Unavailable'}</strong></span>
                  <span>Variance<strong>{variance === null ? 'Unavailable' : money(variance, currency)}</strong></span>
                </div>
                {movements.length > 0 && (
                  <div style={{ display: 'grid', gap: '6px', fontSize: '13px', color: '#613e36' }}>
                    {movements.map((row) => (
                      <p key={row.id} style={{ margin: 0, display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                        <span>{MOVEMENT_LABELS[row.movement_type] || row.movement_type}{row.notes ? ` · ${row.notes}` : ''}</span>
                        <strong>{money(row.amount, currency)}</strong>
                      </p>
                    ))}
                  </div>
                )}
                {!reviewDecision ? (
                  <footer className="hpos-cashup-review-actions">
                    <HposButton icon={XCircle} onClick={() => { setReviewDecision('reject'); setError(''); }} disabled={saving || loading || hasPendingActions}>Return for correction</HposButton>
                    <HposButton tone="primary" icon={CheckCircle2} onClick={() => { setReviewDecision('approve'); setError('') }} disabled={saving || loading || hasPendingActions || !expected || expected.success === false}>Approve & close</HposButton>
                  </footer>
                ) : (
                  <>
                    <label className="hpos-my-cashup-notes"><span>{reviewDecision === 'reject' ? 'Correction note (required)' : 'Approval note (optional)'}</span><textarea rows="3" value={reviewNotes} onChange={(event) => setReviewNotes(event.target.value)} disabled={saving} /></label>
                    <label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Manager PIN</span><input type="password" inputMode="numeric" value={managerPin} onChange={(event) => setManagerPin(event.target.value.replace(/\D/g, '').slice(0, 6))} disabled={saving} /></label>
                    <footer className="hpos-cashup-review-actions"><HposButton onClick={() => setReviewDecision(null)} disabled={saving}>Cancel</HposButton><HposButton tone="primary" icon={reviewDecision === 'reject' ? XCircle : CheckCircle2} onClick={review} disabled={saving || loading || hasPendingActions}>{saving ? 'Saving…' : reviewDecision === 'reject' ? 'Return for correction' : 'Approve & close'}</HposButton></footer>
                  </>
                )}
              </>
            )}
            {period.status === 'approved' && (
              <p style={{ color: '#7f6e76', fontSize: '13px' }}>
                Closed{period.reviewed_at ? ` ${new Date(period.reviewed_at).toLocaleString('en-GB')}` : ''}.
                Counted {period.counted_cash != null ? money(period.counted_cash, currency) : '—'} against expected {expected && expected.success !== false ? money(expected.expected_cash_drawer, currency) : 'unavailable'}.
              </p>
            )}
          </article>
        </div>
      )}
    </section>
  )
}
