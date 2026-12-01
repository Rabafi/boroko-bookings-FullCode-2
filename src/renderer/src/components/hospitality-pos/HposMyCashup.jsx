// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, CheckCircle2, LogOut, RefreshCw, Send, WalletCards, XCircle } from 'lucide-react'
import { useAuth, useSettings } from '../../app-context'
import { HposButton, HposNotice, HposPageHero, HposStatusBadge } from './HposUi'
import HposCashupProofs from './HposCashupProofs'
import { clearCashupSubmissionRound, getCashupSubmissionRound } from '../../utils/cashupSubmission'
import { createLocalHposMyCashupApi } from './bar-local/hposCashupApi.js'

/** The cloud and local shift projections read by this page; these views describe existing producers and do not validate IPC/query data.
 * @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopPosCurrentShiftReadView | {
 *   id: string, staff_id: string, status?: string|null, version: number, opening_float?: string|null
 * }} HposCashupShiftReadView
 */
/** @typedef {{id?: string, status?: string, counted_by_method?: {cash?: unknown}|null, notes?: string|null, review_notes?: string|null, idempotency_key?: string|null}} HposCashupSubmissionReadView */
/** @typedef {{id?: string, status: string, counted_by_method?: {cash?: string|null}|null, notes?: string|null, review_notes?: string|null}} HposLocalCashupSubmissionReadView */
/** @typedef {{opening_float?: unknown}} HposCashupSummaryReadView */
/** @typedef {{id: string, staff_user_id?: string|null}} HposAttendanceReadView */
/** Cloud outlets include nullable virtual ids; local settings may omit its selected id. React's select value type excludes null, so the JSX assertions preserve the existing values without coercion.
 * @typedef {{id: string|null|undefined, name: string, cash_model?: string|null}} HposOutletReadView
 */
/** @typedef {{operation_id: string, command: string, state?: string, created_at?: string}} HposOpenOperationReadView */
/** @typedef {{shift_id: string, business_date: string, review_notes: string}} HposReturnedCashupReadView */
/** @typedef {{id: string, staff_id: string, status?: string|null, version: number, opening_float?: string|null}} HposLocalShiftReadView */
/** @typedef {{shift: HposLocalShiftReadView|null, submission: HposLocalCashupSubmissionReadView|null}} HposLocalCashupStateReadView */
/** These signatures follow hposCashupApi.js, cashup.mine/returned_mine SQL projections and getOpenIntents(); they describe expected data, not runtime validation.
 * @typedef {{
 *   openOperations: () => Promise<HposOpenOperationReadView[]>,
 *   listReturned: () => Promise<HposReturnedCashupReadView[]>,
 *   readMine: (shiftId?: string|null) => Promise<HposLocalCashupStateReadView>,
 *   submit: (request: {shiftId: string, shiftVersion: unknown, countedCash: string, notes: string, operationId: string}) => Promise<unknown>,
 *   recover: (operationId: string) => Promise<unknown>
 * }} HposMyCashupApi
 */
/** Main cash-up and attendance handlers return RPC/cache outcomes without renderer-side validation.
 * @typedef {{success?: unknown, error?: string|null, submission?: HposCashupSubmissionReadView|null, offline?: boolean}} HposCloudCashupReadResult
 * @typedef {{success?: unknown, error?: string|null, offline?: boolean}} HposCashupMutationReadResult
 */
/** clearCashupSubmissionRound ignores actorId but existing callers still supply it; retain that call object shape.
 * @typedef {{lodgeId: string, shiftId: string, actorId?: string|null, submissionType: 'cashier'}} HposClearCashupRoundRequest
 */
/** Existing catch paths read `message`/`outcome` directly; this view does not validate thrown values.
 * @typedef {{message?: string, outcome?: string}} HposThrownErrorReadView
 */

/** @param {unknown} value @param {string} currency */
const money = (value, currency) => `${currency} ${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export default function HposMyCashup() {
  const { user } = useAuth(); const { settings } = useSettings(); const currency = settings?.currency || 'P'
  const [outlets, setOutlets] = useState(/** @type {HposOutletReadView[]} */ ([])); const [outletId, setOutletId] = useState(/** @type {string|null|undefined} */ ('')); const [shift, setShift] = useState(/** @type {HposCashupShiftReadView|null} */ (null)); const [attendance, setAttendance] = useState(/** @type {HposAttendanceReadView|null} */ (null)); const [summary, setSummary] = useState(/** @type {HposCashupSummaryReadView|null} */ (null)); const [submission, setSubmission] = useState(/** @type {HposCashupSubmissionReadView|null} */ (null)); const [cashCount, setCashCount] = useState(''); const [notes, setNotes] = useState(''); const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('')
  const lodgeId = settings?.lodge_id || user?.lodge_id || ''
  const localAuthority = settings?.authority_mode === 'bar_local'
  const localApi = useMemo(() => localAuthority ? /** @type {HposMyCashupApi} */ (createLocalHposMyCashupApi(window.api.barLocal, {
    outletId: settings?.outlet_id, staffId: user?.id
  })) : null, [localAuthority, settings?.outlet_id, user?.id])
  const [localOperations, setLocalOperations] = useState(/** @type {HposOpenOperationReadView[]} */ ([]))
  const [localHandoverId, setLocalHandoverId] = useState('')
  const [returnedCashups, setReturnedCashups] = useState(/** @type {HposReturnedCashupReadView[]} */ ([]))
  const [selectedReturnedShift, setSelectedReturnedShift] = useState('')
  const refreshCloud = useCallback(async (preferred = outletId) => { setLoading(true); setError(''); try { const rows = /** @type {HposOutletReadView[]} */ (await window.api?.outlets?.getAll?.() || []); const next = preferred && rows.some((row) => row.id === preferred) ? preferred : rows[0]?.id || ''; setOutlets(Array.isArray(rows) ? rows : []); setOutletId(next); const [current, activeAttendance] = await Promise.all([next ? window.api?.pos?.getCurrentShift?.(next, user?.id || null) : null, window.api?.pos?.getActiveShifts?.() || []]); setShift(current || null); setAttendance((Array.isArray(activeAttendance) ? /** @type {HposAttendanceReadView[]} */ (activeAttendance) : []).find((row) => row.staff_user_id === user?.id) || null); if (!current) { setSummary(null); setSubmission(null); return }; const existing = /** @type {HposCloudCashupReadResult|undefined} */ (await window.api?.pos?.getMyCashupSubmission?.(current.id)); if (existing?.success === false) throw new Error(existing.error || 'Could not load this cash-up.'); const existingSubmission = existing?.submission || null; setSummary({ opening_float: current.opening_float }); setSubmission(existingSubmission); if (['submitted', 'approved'].includes(existingSubmission?.status)) clearCashupSubmissionRound(/** @type {HposClearCashupRoundRequest} */ ({ lodgeId, shiftId: current.id, actorId: user?.id, submissionType: 'cashier' })); if (!existingSubmission || existingSubmission.status === 'rejected') { setCashCount(existingSubmission?.counted_by_method?.cash == null ? '' : String(Number(existingSubmission.counted_by_method.cash).toFixed(2))); setNotes(existingSubmission?.notes || '') } } catch (e) { setError(/** @type {HposThrownErrorReadView} */ (e)?.message || 'Could not load your cash-up. Refresh and try again.') } finally { setLoading(false) } }, [lodgeId, outletId, user?.id])
  const refresh = useCallback(async (preferred = outletId) => {
    if (!localAuthority) return refreshCloud(preferred)
    setLoading(true)
    setError('')
    try {
      const operations = await (/** @type {HposMyCashupApi} */ (localApi)).openOperations()
      setLocalOperations(operations)
      const saved = operations.find((record) => record.command === 'cashup.handover')
      if (saved) setLocalHandoverId(saved.operation_id)
      const [returned, state] = await Promise.all([(/** @type {HposMyCashupApi} */ (localApi)).listReturned(), (/** @type {HposMyCashupApi} */ (localApi)).readMine(selectedReturnedShift || null)])
      setReturnedCashups(returned)
      setOutlets([{ id: settings.outlet_id, name: settings.outlet_name || 'Bar outlet', cash_model: settings.cash_model || null }])
      setOutletId(settings.outlet_id)
      setShift(state.shift)
      setSubmission(state.submission)
      setAttendance(null)
      setSummary(state.shift ? { opening_float: state.shift.opening_float } : null)
      if (!state.submission || state.submission.status === 'rejected') {
        setCashCount(state.submission?.counted_by_method?.cash ?? '')
        setNotes(state.submission?.notes || '')
      }
    } catch (cause) {
      setShift(null); setSubmission(null); setSummary(null); setOutlets([]); setOutletId(''); setReturnedCashups([])
      setError(/** @type {HposThrownErrorReadView} */ (cause)?.message || 'Your local cash-up could not be loaded. Restore the local service and refresh.')
    } finally { setLoading(false) }
  }, [localAuthority, localApi, refreshCloud, outletId, selectedReturnedShift, settings?.outlet_id, settings?.outlet_name, settings?.cash_model])
  useEffect(() => { refresh() }, [refresh])
  // Errors render above the card while the buttons sit below it: bring a new
  // error into view and focus so it is never missed off-screen.
  const errorAnchorRef = useRef(/** @type {HTMLDivElement|null} */ (null))
  useEffect(() => {
    if (!error || !errorAnchorRef.current) return
    try { errorAnchorRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' }) } catch { /* best-effort */ }
    try { errorAnchorRef.current.focus?.({ preventScroll: true }) } catch { /* best-effort */ }
  }, [error])
  // This is intentionally a blind count. The cashier must not receive the
  // server's expected drawer, tender totals, or variance before submitting.
  // The RPC also sanitises the payload to the cash count only.
  const count = Number(cashCount || 0); const status = submission?.status
  const outletCashModel = outlets.find((o) => o.id === outletId)?.cash_model
  const cashModelVerified = !localAuthority || outletCashModel === 'shared_drawer' || outletCashModel === 'personal_bank'
  const sharedDrawer = outletCashModel === 'shared_drawer'
  const submitCloud = async () => { if (!shift?.id || saving) return; if (sharedDrawer) { setError('This outlet counts one shared drawer, not personal shifts. Record a handover in Staff shift close instead of a personal cash-up.'); return } if (cashCount === '' || !Number.isFinite(count) || count < 0) { setError('Enter the physical cash count before submitting.'); return } setSaving(true); setError(''); try { const submissionPayload = { shift_id: shift.id, counted_by_method: { cash: count }, notes: notes.trim() || null, actor_id: user?.id || null, submission_type: 'cashier' }; const round = getCashupSubmissionRound({ lodgeId, shiftId: shift.id, actorId: user?.id, submissionType: 'cashier', payload: submissionPayload, serverStatus: status, serverIdempotencyKey: submission?.idempotency_key }); if (round.conflict || !round.durable || !round.round) throw new Error(round.error || 'The cash-up round was not durably saved. The server call was not sent.'); const replayPayload = round.round.payload || submissionPayload; const result = /** @type {HposCashupMutationReadResult|undefined} */ (await window.api?.pos?.submitCashup?.({ ...replayPayload, idempotency_key: round.round.idempotencyKey })); if (!result?.success) throw new Error(result?.error || 'Could not submit cash-up.'); clearCashupSubmissionRound(/** @type {HposClearCashupRoundRequest} */ ({ lodgeId, shiftId: shift.id, actorId: user?.id, submissionType: 'cashier' })); setNotice(result?.offline ? 'Cash-up is saved on this device and queued. You can clock out; manager review remains provisional until sync.' : 'Cash-up submitted. You can now clock out; a supervisor or manager reviews the handover later.'); await refresh(outletId) } catch (e) { setError(/** @type {HposThrownErrorReadView} */ (e)?.message || 'Could not submit cash-up.') } finally { setSaving(false) } }
  const clockOut = async () => { if (!attendance?.id || saving) return; setSaving(true); setError(''); try { const result = /** @type {HposCashupMutationReadResult|undefined} */ (await window.api?.pos?.clockOutStaff?.({ shiftId: attendance.id })); if (result?.success === false) throw new Error(result.error || 'Could not clock out.'); setAttendance(null); setNotice('You are clocked out. Your submitted cash-up remains with the manager for review.') } catch (e) { setError(/** @type {HposThrownErrorReadView} */ (e)?.message || 'Could not clock out. Refresh and try again.') } finally { setSaving(false) } }
  /** @param {string} operationId @param {() => Promise<unknown>} action */
  const completeLocalHandover = async (operationId, action) => {
    setSaving(true)
    setError('')
    let failure = ''
    try {
      await action()
      setLocalHandoverId('')
      setNotice('Your cash count is saved locally and your Till shift is handed over for manager review.')
    } catch (cause) {
      failure = /** @type {HposThrownErrorReadView} */ (cause)?.message || 'The local handover is not confirmed. Retry its saved operation.'
      if ((/** @type {HposThrownErrorReadView} */ (cause))?.outcome === 'refused') setLocalHandoverId('')
      else if ((/** @type {HposThrownErrorReadView} */ (cause))?.outcome !== 'unknown') {
        try {
          const records = await (/** @type {HposMyCashupApi} */ (localApi)).openOperations()
          if (!records.some((record) => record.operation_id === operationId)) setLocalHandoverId('')
        } catch { /* Keep the original operation while the journal is unavailable. */ }
      }
    } finally {
      await refresh(outletId)
      if (failure) setError(failure)
      setSaving(false)
    }
  }
  const submit = async () => {
    if (!localAuthority) return submitCloud()
    if (!shift?.id || saving) return
    if (sharedDrawer) { setError('This outlet uses a shared drawer. Submit its handover through Staff shift close.'); return }
    if (!cashModelVerified) { setError('This outlet’s cash handling could not be confirmed. Refresh before submitting a cash-up.'); return }
    if (!/^[0-9]{1,12}(\.[0-9]{1,2})?$/.test(cashCount)) {
      setError('Enter a non-negative physical cash count with up to two decimal places.')
      return
    }
    const operationId = localHandoverId || crypto.randomUUID()
    const recovering = Boolean(localHandoverId)
    setLocalHandoverId(operationId)
    await completeLocalHandover(operationId, () => recovering ? (/** @type {HposMyCashupApi} */ (localApi)).recover(operationId) : (/** @type {HposMyCashupApi} */ (localApi)).submit({
      shiftId: shift.id, shiftVersion: shift.version, countedCash: cashCount, notes, operationId
    }))
  }
  /** @param {string} operationId */
  const recoverHandover = async (operationId) => {
    if (saving) return
    setLocalHandoverId(operationId)
    await completeLocalHandover(operationId, () => (/** @type {HposMyCashupApi} */ (localApi)).recover(operationId))
  }
  const submittedResult = status === 'submitted' || status === 'approved'
  return <div className="hpos-my-cashup"><HposPageHero eyebrow="My shift close" title="My cash-up" description="Count your drawer without seeing the expected total, then submit it for supervisor review." actions={<HposButton icon={RefreshCw} onClick={() => refresh(outletId)} disabled={loading || saving}>{loading ? 'Loading shift…' : 'Refresh'}</HposButton>}/>{error && <div ref={errorAnchorRef} tabIndex={-1} data-testid="my-cashup-error-anchor"><HposNotice tone="error">{error}</HposNotice></div>}{notice && <HposNotice>{notice}</HposNotice>}
     {localAuthority && !cashModelVerified && <HposNotice tone="warning">This outlet’s cash handling could not be confirmed. Refresh before submitting a cash-up.</HposNotice>}
     {localAuthority && localHandoverId && <section className="hpos-cashup-review" aria-label="Saved cash-up handover"><h2>Confirm your saved handover</h2><p>Your count has a saved operation. Recover this operation before entering another count.</p><HposButton onClick={() => recoverHandover(localHandoverId)} disabled={saving}>Retry saved handover</HposButton></section>}
    {localAuthority && localOperations.some((operation) => operation.command !== 'cashup.handover') && <HposNotice tone="warning">Earlier saved local work must be recovered from its original workflow before submitting another cash-up.</HposNotice>}
    {localAuthority && (returnedCashups.length > 0 || selectedReturnedShift) && <section className="hpos-cashup-review" aria-label="Returned cash-ups">
      <h2>Returned cash-ups</h2>
      <p>Select a returned count to correct it, including one from an earlier shift.</p>
      {returnedCashups.map((item) => <div key={item.shift_id} className="hpos-cashup-review-actions">
        <span>{item.business_date}{item.review_notes ? ` · ${item.review_notes}` : ''}</span>
        <HposButton onClick={() => setSelectedReturnedShift(item.shift_id)} disabled={loading || saving || Boolean(localHandoverId) || selectedReturnedShift === item.shift_id}>Open returned count</HposButton>
      </div>)}
      {selectedReturnedShift && <HposButton onClick={() => setSelectedReturnedShift('')} disabled={loading || saving || Boolean(localHandoverId)}>Back to current shift</HposButton>}
    </section>}
    <section className="hpos-my-cashup-card"><div className="hpos-my-cashup-head"><span><WalletCards size={24}/></span><div><p>{shift ? (shift.status === 'closed' ? 'Handed-over shift' : 'Open shift') : 'No open shift'}</p><h2>{user?.name || user?.email || 'Service team member'}</h2></div><HposStatusBadge tone={status === 'approved' ? 'success' : status === 'submitted' ? 'warning' : status === 'rejected' ? 'error' : 'neutral'}>{status === 'approved' ? 'Closed' : status === 'submitted' ? 'Awaiting review' : status === 'rejected' ? 'Returned for correction' : 'Ready to count'}</HposStatusBadge></div><label className="hpos-my-shift-outlet"><span>Service outlet</span><select value={/** @type {string|undefined} */ (outletId)} onChange={(e) => { setOutletId(e.target.value); refresh(e.target.value) }} disabled={loading || saving || Boolean(shift)} aria-busy={loading}>{loading ? <option value="">Loading outlets…</option> : outlets.map((o) => <option key={o.id} value={/** @type {string|undefined} */ (o.id)}>{o.name}</option>)}</select></label>{loading ? <div className="hpos-service-loading" role="status" aria-live="polite"><RefreshCw className="is-spinning" size={22}/><span>Preparing your cash-up — loading outlet, shift and cash-up…</span></div> : !shift ? <div className="hpos-my-cashup-empty"><p>Start your shift before taking payments or submitting a cash-up.</p><HposButton tone="primary" icon={ArrowRight} onClick={() => { window.location.hash = '/hpos/my-shift' }}>Go to My Shift</HposButton></div> : <div className="hpos-my-cashup-body"><div className="hpos-my-cashup-figures"><article><small>Opening float</small><strong>{money(summary?.opening_float, currency)}</strong></article><article><small>Cash to count</small><strong>Enter from the drawer</strong></article></div>{submittedResult ? <div className={`hpos-my-cashup-result ${status === 'approved' ? 'is-approved' : ''}`}><CheckCircle2 size={20}/><div><strong>{status === 'approved' ? 'Cash-up approved and shift closed' : 'Cash-up submitted for review'}</strong><p>{status === 'approved' ? 'This shift is closed. Start a new shift before accepting further payments.' : 'Your cash-up has been handed over. A supervisor or manager reviews it later; this does not keep you clocked in.'}</p>{status === 'submitted' && (attendance ? <HposButton tone="primary" icon={LogOut} onClick={clockOut} disabled={saving}>{saving ? 'Clocking out…' : 'Clock out attendance'}</HposButton> : <HposButton icon={ArrowRight} onClick={() => { window.location.hash = '/hpos/my-shift' }}>Go to My Shift</HposButton>)}{submission?.review_notes && <small>Review note: {submission.review_notes}</small>}<HposCashupProofs submissionId={submission?.id} canUpload={status === 'submitted' && !localAuthority} localAuthority={localAuthority} /></div></div> : sharedDrawer ? <div className="hpos-my-cashup-empty"><p>This outlet counts one shared drawer, not personal shifts. Record drops and handover counts in Staff shift close — the manager closes the drawer once in Cash & close.</p><HposButton tone="primary" icon={ArrowRight} onClick={() => { window.location.hash = '/hpos/shift-close' }}>Go to Staff shift close</HposButton></div> : <form onSubmit={(e) => { e.preventDefault(); submit() }}>{status === 'rejected' && <div className="hpos-my-cashup-result is-rejected"><XCircle size={20}/><div><strong>Cash-up returned for correction</strong><p>Review the manager note, correct the amount, and submit it again.</p>{submission?.review_notes && <small>Manager note: {submission.review_notes}</small>}</div></div>}<label className="hpos-my-cashup-count"><span>Physical cash counted ({currency})</span><input autoFocus type="number" min="0" step="0.01" inputMode="decimal" value={cashCount} onChange={(e) => setCashCount(e.target.value)} placeholder="0.00" disabled={saving || Boolean(localHandoverId)}/><small>{localAuthority ? 'Count the cash held after recorded drawer movements and authorised tip payouts. Record payouts before submitting; expected totals and variances are withheld from this blind count.' : 'Cash tips kept from all-cash sales remain excluded from the handover. Expected totals and variances are intentionally withheld until a supervisor reviews the handover.'}</small></label><label className="hpos-my-cashup-notes"><span>Cash-up note <em>optional</em></span><textarea rows="3" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Explain a variance or handover note" disabled={saving || Boolean(localHandoverId)}/></label><HposButton tone="primary" icon={Send} type="submit" disabled={saving || Boolean(localHandoverId) || cashCount === ''}>{saving ? 'Submitting…' : status === 'rejected' ? 'Resubmit cash-up for review' : 'Submit cash-up for review'}</HposButton><p className="hpos-my-cashup-footnote">Submitting hands over the money and lets you clock out. A supervisor or manager reviews the server-calculated figures separately.</p></form>}</div>}</section></div>
}
