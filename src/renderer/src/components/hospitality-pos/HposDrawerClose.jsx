// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Banknote, CheckCircle2, HandCoins, RefreshCw, ShieldCheck, WalletCards, XCircle } from 'lucide-react'
import { useAuth, useSettings } from '../../app-context'
import { HposButton, HposNotice } from './HposUi'
import { ErrorNotice } from '../shared/ErrorNotice'
import { clearDrawerAttemptKey, clearDrawerSubmissionRound, drawerAttemptFingerprint, getDrawerAttemptKey, getDrawerSubmissionRound } from '../../utils/drawerPeriodSubmission'
import { createLocalHposDrawerApi } from './bar-local/hposDrawerApi'
import { createLocalHposOpenChecksApi } from './bar-local/hposOpenChecksApi'
import { deriveDrawerCloseBlockers } from './bar-local/drawerCloseBlockers'
import { loadCompleteBarList } from '../../../../shared/barLocalPagination.js'

const money = (value, currency) => `${currency} ${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// Stable retry keys per drawer attempt (same contract as Drawer Movements):
// an identical retry after an ambiguous timeout reuses the same idempotency
// key; a changed intent rotates to a fresh key.
function resolveDrawerAttemptKey(scope, keyPrefix, intent) {
  const attempt = getDrawerAttemptKey({ scope, keyPrefix, fingerprint: drawerAttemptFingerprint(intent) })
  if (attempt.error || !attempt.durable || !attempt.key) {
    throw new Error(attempt.error || 'The retry key could not be durably saved. The server call was not sent.')
  }
  return attempt.key
}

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
  const currency = settings?.currency || ''
  const lodgeId = settings?.lodge_id || user?.lodge_id || ''
  const isLocalBar = user?.localAuthority === true || user?.authority_mode === 'bar_local'
  const localScopeKey = [lodgeId, outletId, user?.id || '', settings?.device_id || ''].join('|')
  const currentLocalScopeKey = useRef(localScopeKey)
  currentLocalScopeKey.current = localScopeKey
  const drawerApi = () => createLocalHposDrawerApi(window.api.barLocal, { businessId: lodgeId, outletId, actorId: user?.id, deviceId: settings?.device_id })
  const [state, setState] = useState(null)
  const [stateScopeKey, setStateScopeKey] = useState('')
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
  // Before-close evaluation (R09): verified reads only. A section that
  // failed or has not loaded for this scope stays 'unknown' — never a
  // verified zero. The server re-checks the same blockers at submit.
  const [closeChecks, setCloseChecks] = useState({ openTabState: 'unknown', openTabCount: 0, openShiftState: 'unknown', openShiftCount: 0 })
  const [closeChecksScopeKey, setCloseChecksScopeKey] = useState('')
  const [movementType, setMovementType] = useState('drop_to_safe')
  const [movementAmount, setMovementAmount] = useState('')
  const [movementReason, setMovementReason] = useState('')
  const [handoverCount, setHandoverCount] = useState('')
  const [handoverNote, setHandoverNote] = useState('')
  const [operatorPin, setOperatorPin] = useState('')
  const [recoveryPins, setRecoveryPins] = useState(/** @type {Record<string, string>} */ ({}))

  const refresh = useCallback(async () => {
    if (!outletId) { setState(null); setLoading(false); return }
    const requestedScopeKey = localScopeKey
    setLoading(true)
    setError('')
    setState(null)
    try {
      const result = isLocalBar
        ? await createLocalHposDrawerApi(window.api.barLocal, { businessId: lodgeId, outletId, actorId: user?.id, deviceId: settings?.device_id }).read()
        : await window.api?.pos?.getDrawerPeriodState?.(outletId)
      if (currentLocalScopeKey.current !== requestedScopeKey) return
      if (!result?.success) throw new Error(result?.error || 'Could not load the drawer period.')
      setState(result)
      setStateScopeKey(requestedScopeKey)
      const period = result?.period || null
      if (!isLocalBar && period && ['approved'].includes(period.status)) {
        clearDrawerSubmissionRound({ lodgeId, periodId: period.id })
      }
      if (!period || period.status === 'rejected') {
        const rejected = period?.status === 'rejected'
        setCounted('')
        setNotes(rejected ? '' : notes)
        if (rejected) setNotice(`Cash-up returned for correction.${period.review_notes ? ` Manager note: ${period.review_notes}` : ''} Count again and resubmit.`)
      }
      if (isLocalBar) {
        // Verified before-close reads for this outlet. Each section settles
        // independently; a failed read is 'failed', never a verified zero.
        const bridge = window.api.barLocal
        const tabsRead = createLocalHposOpenChecksApi(bridge, {
          businessId: lodgeId, outletId, actorStaffId: user?.id,
        }).listActiveTabs().then((rows) => ({ state: 'verified', count: rows.length }))
        const shiftsRead = (async () => {
          const verifyPage = (page, queryName) => {
            if (!page || page.complete !== true || !Array.isArray(page.unavailable) || page.unavailable.length
              || page.scope?.business_id !== lodgeId || page.scope?.outlet_id !== outletId) {
              throw new Error(`The ${queryName} read is incomplete or outside this outlet.`)
            }
            return page
          }
          const others = await loadCompleteBarList(
            (name, filters) => bridge.query(name, filters).then((page) => verifyPage(page, 'open Till shifts')),
            'drawer.open_shifts', { outlet_id: outletId },
          )
          const ownPage = verifyPage(await bridge.query('shift.current', {}), 'current Till shift')
          const own = ownPage.data?.status === 'open' && ownPage.scope?.outlet_id === outletId ? 1 : 0
          return { state: 'verified', count: others.length + own }
        })()
        const [tabsOutcome, shiftsOutcome] = await Promise.allSettled([tabsRead, shiftsRead])
        if (currentLocalScopeKey.current !== requestedScopeKey) return
        setCloseChecks({
          openTabState: tabsOutcome.status === 'fulfilled' ? 'verified' : 'failed',
          openTabCount: tabsOutcome.status === 'fulfilled' ? tabsOutcome.value.count : 0,
          openShiftState: shiftsOutcome.status === 'fulfilled' ? 'verified' : 'failed',
          openShiftCount: shiftsOutcome.status === 'fulfilled' ? shiftsOutcome.value.count : 0,
        })
        setCloseChecksScopeKey(requestedScopeKey)
      }
    } catch (loadError) {
      if (currentLocalScopeKey.current === requestedScopeKey) {
        setState(null)
        setStateScopeKey('')
        setCloseChecksScopeKey('')
        setError(loadError?.message || 'Could not load the drawer period. Refresh and try again.')
      }
    } finally {
      if (currentLocalScopeKey.current === requestedScopeKey) setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outletId, lodgeId, user?.id, settings?.device_id, localScopeKey, isLocalBar])

  useEffect(() => { refresh() }, [refresh])

  const scopedState = isLocalBar && stateScopeKey !== localScopeKey ? null : state
  const period = scopedState?.period || null
  const expected = scopedState?.expected || null
  const movements = Array.isArray(scopedState?.movements) ? scopedState.movements : []
  const counts = Array.isArray(scopedState?.counts) ? scopedState.counts : []
  const localPendingActions = isLocalBar && Array.isArray(scopedState?.pendingActions) ? scopedState.pendingActions : []
  const pendingActions = localPendingActions
  const hasPendingActions = pendingActions.length > 0
  const closeChecksCurrent = !isLocalBar || closeChecksScopeKey === localScopeKey
  const closeEvaluation = deriveDrawerCloseBlockers({
    savedActionPending: localPendingActions.length > 0,
    openTabState: closeChecksCurrent ? closeChecks.openTabState : 'unknown',
    openTabCount: closeChecksCurrent ? closeChecks.openTabCount : 0,
    openShiftState: closeChecksCurrent ? closeChecks.openShiftState : 'unknown',
    openShiftCount: closeChecksCurrent ? closeChecks.openShiftCount : 0,
  })
  const closeBlocker = closeEvaluation.first
  const recounting = period?.status === 'rejected'

  const retrySavedDrawerAction = async (action) => {
    if (!isLocalBar || !action || action.command === 'drawer.period.handover' || saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await drawerApi().recoverSavedAction({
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

  const requireOperatorPin = () => {
    if (!/^\d{4,12}$/.test(operatorPin)) {
      setError('Enter the operator’s own 4–12 digit Staff PIN here. The local authority verifies it against this exact movement or count.')
      return false
    }
    return true
  }

  const openPeriod = async () => {
    if (saving) return
    if (handoverCount === '' || !Number.isFinite(Number(handoverCount)) || Number(handoverCount) < 0) {
      setError('Count the starting change and enter it before opening the drawer (0.00 starts empty).')
      return
    }
    setSaving(true); setError(''); setNotice('')
    try {
      if (isLocalBar) {
        await drawerApi().openDrawer({ openingFloat: handoverCount, notes: handoverNote.trim() || null })
      } else {
        const scope = `drawer-open:${outletId}`
        const key = resolveDrawerAttemptKey(scope, 'pos-drawer-open', {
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
      if (isLocalBar) { try { await refresh() } catch { /* keep exact-operation error visible */ } }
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
      if (isLocalBar) {
        await drawerApi().recordMovement({
          periodId: period.id, movementType, amountValue: movementAmount,
          notes: movementReason.trim() || null, operatorStaffId: user?.id, pin: operatorPin
        })
      } else {
        const scope = `cash-movement:${period.id}`
        const key = resolveDrawerAttemptKey(scope, 'pos-cash-movement', {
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
      if (isLocalBar) { try { await refresh() } catch { /* keep exact-operation error visible */ } }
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
      if (isLocalBar) {
        await drawerApi().recordHandoverCount({
          periodId: period.id, countedCash: handoverCount,
          notes: handoverNote.trim() || null, operatorStaffId: user?.id, pin: operatorPin
        })
      } else {
        const scope = `cash-count:${period.id}`
        const key = resolveDrawerAttemptKey(scope, 'pos-cash-count', {
          lodge_id: lodgeId, period_id: period.id, count_type: 'handover',
          counted_cash: Number(handoverCount), notes: handoverNote.trim() || null
        })
        const result = await window.api?.pos?.recordCashCount?.({
          period_id: period.id, count_type: 'handover',
          counted_cash: Number(handoverCount), notes: handoverNote.trim() || null, pin: operatorPin, idempotency_key: key
        })
        if (!result?.success) throw new Error(result?.error || 'Could not record the handover count.')
        clearDrawerAttemptKey({ scope })
      }
      setHandoverCount(''); setHandoverNote(''); setOperatorPin('')
      setNotice('Handover count recorded. This count changes no balances — it narrows any later variance to a time window.')
      await refresh()
    } catch (cause) {
      const message = cause?.message || 'Could not record the handover count.'
      if (isLocalBar) { try { await refresh() } catch { /* keep exact-operation error visible */ } }
      setError(message)
    } finally { setOperatorPin(''); setSaving(false) }
  }

  const submit = async () => {
    if (!period || saving) return
    if (isLocalBar && (stateScopeKey !== localScopeKey || currentLocalScopeKey.current !== localScopeKey)) {
      setError('The signed-in Bar, outlet or operator changed. No drawer count was sent; refresh the current outlet.')
      return
    }
    if (isLocalBar && localPendingActions.length) {
      setError('Recover the saved shared-drawer action below before entering another count.')
      return
    }
    if (isLocalBar && closeBlocker) {
      // Draft stays untouched; the server re-checks the same blockers.
      setError(closeBlocker.repair)
      return
    }
    const count = Number(counted)
    if (counted === '' || !Number.isFinite(count) || count < 0) { setError('Count the drawer and enter what is in it.'); return }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      let result
      if (isLocalBar) {
        result = await createLocalHposDrawerApi(window.api.barLocal, { businessId: lodgeId, outletId, actorId: user?.id, deviceId: settings?.device_id })
          .submitCount({ periodId: period.id, countedCash: counted, notes: notes.trim() || null })
      } else {
        const submissionPayload = { period_id: period.id, counted_cash: count, notes: notes.trim() || null, actor_id: user?.id || null }
        const round = getDrawerSubmissionRound({
          lodgeId, periodId: period.id, actorId: user?.id,
          payload: submissionPayload, serverStatus: period.status,
        })
        if (round.conflict || !round.durable || !round.round) throw new Error(round.error || 'The count was not durably saved. The server call was not sent.')
        result = await window.api?.pos?.submitDrawerPeriodCashup?.({
          ...(round.round.payload || submissionPayload),
          pin: pin.trim() || null,
          idempotency_key: round.round.idempotencyKey,
        })
        if (!result?.success) throw new Error(result?.error || 'Could not submit the drawer cash-up.')
        clearDrawerSubmissionRound({ lodgeId, periodId: period.id })
      }
      setCounted('')
      setNotes('')
      setPin('')
      setNotice(isLocalBar ? 'The physical count was submitted to the local Bar authority for manager review.' : result?.offline
        ? 'Count saved on this device and queued. Review stays provisional until sync.'
        : 'Count submitted. Review it below against the server total.')
      await refresh()
    } catch (submitError) {
      setError(submitError?.message || 'Could not submit the drawer cash-up.')
      if (isLocalBar) await refresh()
    } finally {
      setPin('')
      setSaving(false)
    }
  }

  const review = async () => {
    if (!period || !reviewDecision || saving) return
    if (isLocalBar && (stateScopeKey !== localScopeKey || currentLocalScopeKey.current !== localScopeKey)) {
      setError('The signed-in Bar, outlet or operator changed. No drawer decision was sent; refresh the current outlet.')
      return
    }
    if (isLocalBar && localPendingActions.length) {
      setError('Recover the saved shared-drawer action below before approving or returning this count.')
      return
    }
    if (!managerPin.trim()) { setError('Enter the reviewing manager PIN.'); return }
    if (reviewDecision === 'reject' && !reviewNotes.trim()) { setError('Enter a correction note before returning this cash-up.'); return }
    setSaving(true)
    setError('')
    try {
      if (isLocalBar) {
        await createLocalHposDrawerApi(window.api.barLocal, { businessId: lodgeId, outletId, actorId: user?.id, deviceId: settings?.device_id }).reviewCount({
          periodId: period.id,
          decision: reviewDecision === 'approve' ? 'approve' : 'reject',
          notes: reviewNotes.trim() || null,
          pin: managerPin.trim()
        })
      } else {
        const result = await window.api?.pos?.reviewDrawerPeriodCashup?.({
          period_id: period.id,
          decision: reviewDecision,
          notes: reviewNotes.trim() || null,
          manager_pin: managerPin.trim(),
        })
        if (!result?.success) throw new Error(result?.error || 'Cash-up review could not be saved.')
      }
      setNotice(reviewDecision === 'approve' ? 'Drawer period approved and closed.' : 'Cash-up returned for a fresh count.')
      setReviewDecision(null)
      setReviewNotes('')
      setManagerPin('')
      await refresh()
    } catch (reviewError) {
      setError(reviewError?.message || 'Cash-up review could not be saved.')
      if (isLocalBar) await refresh()
    } finally {
      setSaving(false)
    }
  }

  const recoverLocalDrawerAction = async (key) => {
    if (!isLocalBar || saving) return
    if (stateScopeKey !== localScopeKey || currentLocalScopeKey.current !== localScopeKey) {
      setError('The signed-in Bar, outlet or operator changed. No saved drawer action was retried; refresh this outlet.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await createLocalHposDrawerApi(window.api.barLocal, { businessId: lodgeId, outletId, actorId: user?.id, deviceId: settings?.device_id }).recoverSavedAction({
        key,
        pin: managerPin.trim() || null
      })
      setManagerPin('')
      setNotice('The original shared-drawer operation was confirmed. No new drawer action was created.')
      await refresh()
    } catch (recoveryError) {
      setError(recoveryError?.message || 'The saved drawer outcome is still unresolved. Keep its original action and retry it only after checking the local service.')
      await refresh()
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
        <p>One blind count for the whole drawer. Expected cash is derived by the server and appears only at review. This final closing count is different from a handover observation: a handover count only observes the cash when an operator changes over — it never closes the drawer.</p>
      </div>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {notice && <HposNotice>{notice}</HposNotice>}
      {localPendingActions.length > 0 && <div className="hpos-cashup-review-note" role="status">
        <strong>Saved shared-drawer action needs recovery</strong>
        <p>Use the original saved operation below. It will not start a second count, movement, or review.</p>
        {localPendingActions.map((action) => <div key={action.key} className="hpos-cashup-review-actions">
          <span>{action.command} · {action.operation_id}</span>
          {['drawer.period.movement', 'drawer.period.count', 'drawer.period.review', 'drawer.period.handover'].includes(action.command)
            && <label className="hpos-cashup-review-pin"><span>Staff or manager PIN if approval was not saved</span><input type="password" inputMode="numeric" autoComplete="off" value={managerPin} onChange={(event) => setManagerPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={saving} /></label>}
          <HposButton tone="primary" onClick={() => void recoverLocalDrawerAction(action.key)} disabled={saving || loading}>Recover exact saved action</HposButton>
        </div>)}
      </div>}
      {loading ? (
        <div className="hpos-service-loading"><RefreshCw className="is-spinning" size={22} /><span>Loading the drawer…</span></div>
      ) : !scopedState?.success ? (
        <HposNotice tone="warning">Drawer state is unavailable. No “no period” or balanced status is assumed. Refresh after the service connection is restored.</HposNotice>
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
                {isLocalBar && closeBlocker && <HposNotice tone="warning"><strong>Before this drawer can close:</strong> {closeBlocker.count != null ? `${closeBlocker.count} ` : ''}{closeBlocker.repair} Your count draft is kept. {closeBlocker.repairHash && <HposButton onClick={() => { window.location.hash = closeBlocker.repairHash }}>{closeBlocker.kind === 'open-tabs' ? 'Review open tabs' : 'Go to Staff shift close'}</HposButton>}</HposNotice>}
                {isLocalBar && !closeBlocker && closeEvaluation.unverifiedSections.length > 0 && <HposNotice tone="warning">Open {closeEvaluation.unverifiedSections.join(' and ')} could not be verified yet, so no all-clear is shown. The local server re-checks these before closing — refresh if this persists.</HposNotice>}
                {recounting && <p className="hpos-cashup-review-note">This count was returned for correction{period.review_notes ? ` (“${period.review_notes}”)` : ''}. Count the physical cash again: the recount is checked against the original drawer boundary, and every earlier attempt stays preserved in the period history.</p>}
                <label className="hpos-my-cashup-count"><span>{recounting ? 'Physical cash counted again (recount — blind, expected stays hidden)' : 'Physical cash counted (blind — expected stays hidden)'}</span><input type="number" min="0" step="0.01" value={counted} onChange={(event) => setCounted(event.target.value)} disabled={saving} placeholder="0.00" /><small>Type the counted cash here — the note box below adds words only and never counts.</small></label>
                <label className="hpos-my-cashup-notes"><span>Count note (optional)</span><textarea rows="2" value={notes} onChange={(event) => setNotes(event.target.value)} disabled={saving} /></label>
                {!isLocalBar && <label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Staff PIN (when counting for an operator)</span><input type="password" inputMode="numeric" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))} disabled={saving} placeholder="Optional" /></label>}
                <footer className="hpos-cashup-review-actions"><HposButton icon={RefreshCw} onClick={refresh} disabled={loading || saving}>Refresh</HposButton><HposButton tone="primary" icon={CheckCircle2} onClick={submit} disabled={saving || localPendingActions.length > 0 || (isLocalBar && Boolean(closeBlocker)) || (isLocalBar && stateScopeKey !== localScopeKey)}>{saving ? 'Submitting…' : recounting ? 'Submit recount for review' : 'Submit count for review'}</HposButton></footer>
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
                    <HposButton icon={XCircle} onClick={() => { setReviewDecision('reject'); setError(''); }} disabled={saving || localPendingActions.length > 0 || (isLocalBar && stateScopeKey !== localScopeKey)}>Return for correction</HposButton>
                    <HposButton tone="primary" icon={CheckCircle2} onClick={() => { setReviewDecision('approve'); setError('') }} disabled={saving || !expected || expected.success === false || localPendingActions.length > 0 || (isLocalBar && stateScopeKey !== localScopeKey)}>Approve & close</HposButton>
                  </footer>
                ) : (
                  <>
                    <label className="hpos-my-cashup-notes"><span>{reviewDecision === 'reject' ? 'Correction note (required)' : 'Approval note (optional)'}</span><textarea rows="3" value={reviewNotes} onChange={(event) => setReviewNotes(event.target.value)} disabled={saving} /></label>
                    <label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Manager PIN</span><input type="password" inputMode="numeric" value={managerPin} onChange={(event) => setManagerPin(event.target.value.replace(/\D/g, '').slice(0, 6))} disabled={saving} /></label>
                    <footer className="hpos-cashup-review-actions"><HposButton onClick={() => setReviewDecision(null)} disabled={saving}>Cancel</HposButton><HposButton tone="primary" icon={reviewDecision === 'reject' ? XCircle : CheckCircle2} onClick={review} disabled={saving || (isLocalBar && stateScopeKey !== localScopeKey)}>{saving ? 'Saving…' : reviewDecision === 'reject' ? 'Return for correction' : 'Approve & close'}</HposButton></footer>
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
