// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, CircleDollarSign, ClipboardList, Clock3, KeyRound, LogIn, LogOut, MessageSquareHeart, RefreshCw, ShieldCheck, Store, WalletCards, ShieldAlert } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { isBarOnlyMode } from '../../../../shared/propertyTypes'
import { classifyPosTransaction } from '../../../../shared/posFinancialTruth'
import { summarizeWasteMovements } from '../../../../shared/wasteSummary'
import { unpackTransport } from '../../transportUnpack'
import { HposButton, HposNotice, HposPageHero, HposStatusBadge } from './HposUi'
import { createLocalHposMyShiftApi } from './bar-local/hposMyShiftApi.js'
import { useSelfHealingRetry } from '../../utils/selfHealingRetry'
import { createLocalHposOpenChecksApi } from './bar-local/hposOpenChecksApi'
import { deriveSurfaceWorkAction } from './bar-local/workAction.js'
import BarLocalWorkActionBanner from './bar-local/BarLocalWorkActionBanner.jsx'
import { createBarLocalWorkforceAttendanceApi } from '../restaurant/barLocalWorkforceAttendanceApi.js'

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Error and API read views below document consumer shapes; cloud IPC values remain unvalidated. */
/** @typedef {{message: string}} CaughtErrorMessageReadView */
/** @typedef {{id: string, name?: string, cash_model?: string|null}} MyShiftOutletReadView */
/** @typedef {{id: string, status?: string|null, cashier_name?: string|null, opened_at?: string|null, opening_float?: unknown, outlet_id?: string|null, outlet_name?: string|null, cashier_id?: string|null, business_date?: string|null, version?: number}} MyShiftReadView */
/** @typedef {{status?: string|null}} MyShiftCashupSubmissionReadView */
/** @typedef {{id: string, staff_id?: string, clock_in?: string|null}} MyShiftAttendanceReadView */
/** @typedef {{status?: string|null}} MyShiftDailyOpeningReadView */
/** @typedef {{salesCount: number, salesReady: boolean, tabs: Array<{name: string, waiter: string}>|null, tabsReady: boolean, wasteText: string, wasteReady: boolean}} MyShiftHandoverView */

/** @param {string|number|null|undefined} value */
function formatTime(value) {
  if (!value) return '—'
  return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** @param {{localAuthority?: boolean, outletId?: string|null, staffId?: string|null}} props */
function MyStaffPinCard(props = {}) {
  const { user } = useAuth()
  const { settings } = useSettings()
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true
  let localPinApi = null
  const staffId = localAuthority ? props.staffId || user?.id : user?.id
  if (localAuthority && settings?.outlet_id && staffId) {
    try {
      localPinApi = createLocalHposMyShiftApi(window.api.barLocal, {
        businessId: settings?.lodge_id || settings?.id, outletId: settings?.outlet_id,
        staffId, deviceId: settings?.device_id
      })
    } catch { localPinApi = null }
  }
  const [hasPin, setHasPin] = useState(null)
  const [currentPin, setCurrentPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [savingPin, setSavingPin] = useState(false)
  const [pinError, setPinError] = useState('')
  const [pinNotice, setPinNotice] = useState('')
  // A PIN change that ended in an unknown outcome stays in the local operation
  // journal and blocks every later operation. It may only be resolved by
  // replaying that exact operation - never by starting a new one.
  const [savedPinChange, setSavedPinChange] = useState(/** @type {{operationId: string}|null} */ (null))

  const loadSavedPinChange = useCallback(async () => {
    if (!localAuthority) { setSavedPinChange(null); return }
    try {
      const open = await window.api?.barLocal?.getOpenIntents?.()
      const saved = Array.isArray(open) ? open.find((entry) => entry?.command === 'staff.pin.change_own') : null
      setSavedPinChange(saved && saved.operation_id ? { operationId: String(saved.operation_id) } : null)
    } catch { setSavedPinChange(null) }
  }, [localAuthority])

  useEffect(() => { loadSavedPinChange() }, [loadSavedPinChange])

  const retrySavedPinChange = async () => {
    if (savingPin || !savedPinChange?.operationId) return
    setSavingPin(true)
    setPinError('')
    setPinNotice('')
    try {
      const result = await window.api.barLocal.retryOperation(savedPinChange.operationId)
      if (result?.outcome === 'committed_local') {
        setPinNotice('The saved PIN change was completed. Your current PIN is the one entered in that attempt.')
        setSavedPinChange(null)
        setCurrentPin(''); setNewPin(''); setConfirmPin('')
      } else if (result?.outcome === 'refused') {
        setPinError(result?.error?.message || 'The saved PIN change was refused. Nothing was changed.')
      } else {
        setPinError('The saved PIN change is still unconfirmed. Keep this record and retry it; do not start another change.')
      }
    } catch (error) {
      setPinError(error?.message || 'The saved PIN change could not be retried.')
    } finally {
      setSavingPin(false)
    }
  }

  useEffect(() => {
    let active = true
    if (localAuthority) { setHasPin(null); return () => { active = false } }
    window.api?.pos?.getStaff?.().then((rows) => {
      if (!active) return
      const list = Array.isArray(rows) ? rows : []
      const self = list.find((row) => row?.id === user?.id) || null
      setHasPin(self ? self.has_pin !== false : null)
    }).catch(() => { if (active) setHasPin(null) })
    return () => { active = false }
  }, [localAuthority, user?.id])

  useEffect(() => {
    if (String(window.location.hash || '').includes('my-staff-pin')) {
      const timer = window.setTimeout(() => {
        document.getElementById('my-staff-pin')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 150)
      return () => window.clearTimeout(timer)
    }
    return undefined
  }, [])

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const submitPin = async (event) => {
    event.preventDefault()
    if (savingPin) return
    setPinError('')
    setPinNotice('')
    const next = String(newPin || '').trim()
    const confirm = String(confirmPin || '').trim()
    const current = String(currentPin || '').trim()
    // Local Bar PINs are 4–12 digits (the owner set one during commissioning);
    // the cloud workspace keeps its 4–6 digit limit.
    const pinLimit = localAuthority ? 12 : 6
    if (!new RegExp(`^[0-9]{4,${pinLimit}}$`).test(next)) { setPinError(`Staff PIN must be 4–${pinLimit} digits.`); return }
    if (next !== confirm) { setPinError('The new PIN entries do not match.'); return }
    if (hasPin !== false && !current) { setPinError('Enter your current Staff PIN to set a new one. If you forgot it, ask an admin to reset it in Staff Management.'); return }
    if (hasPin !== false && current === next) { setPinError('The new PIN must be different from the current PIN.'); return }
    if (localAuthority && !localPinApi) {
      setPinError('Your local Bar PIN service is unavailable. Sign in again to this Bar and retry; your PIN was not changed and no cloud PIN service was used.');
      return
    }
    if (!localPinApi && typeof window.api?.users?.changeOwnPin !== 'function') {
      setPinError('This app build cannot change your PIN yet. Close and reopen the app fully (not just refresh), then try again.');
      return
    }
    setSavingPin(true)
    try {
      if (localPinApi) {
        await localPinApi.changeOwnPin({ currentPin: current, newPin: next })
        setCurrentPin(''); setNewPin(''); setConfirmPin('')
        setHasPin(true)
        setPinNotice('Your Staff PIN was updated. Use the new PIN at the Till from now on.')
        return
      }
      const result = await window.api.users.changeOwnPin({ current_pin: current || null, new_pin: next })
      if (!result?.success) throw new Error(result?.error || 'Could not change your Staff PIN.')
      setCurrentPin(''); setNewPin(''); setConfirmPin('')
      setHasPin(true)
      setPinNotice('Your Staff PIN was updated. Use the new PIN at the Till from now on.')
    } catch (pinSaveError) {
      setPinError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (pinSaveError))?.message || 'Could not change your Staff PIN.')
    } finally {
      setSavingPin(false)
    }
  }

  return <section className="hpos-my-shift-card" aria-label="My Staff PIN" id="my-staff-pin">
    <div className="hpos-my-shift-status">
      <span><KeyRound size={24} /></span>
      <div><p>Personal account</p><h2>My Staff PIN</h2></div>
      <HposStatusBadge tone={hasPin === false ? 'warning' : 'neutral'}>{hasPin === false ? 'No PIN yet' : 'Private to you'}</HposStatusBadge>
    </div>
    <form onSubmit={submitPin} style={{ display: 'grid', gap: '12px', padding: '8px 24px 26px' }}>
      <p style={{ margin: 0, color: '#7f6e76', fontSize: '12px', lineHeight: 1.55 }}>
        {user?.name ? `${user.name}, set` : 'Set'} your own Till PIN here while signed in. Admins keep the right to reset it in Staff Management.
        If you forgot your current PIN, ask an admin to reset it — never share PINs.
      </p>
      {pinError && <HposNotice tone="error">{pinError}</HposNotice>}
      {pinNotice && <HposNotice>{pinNotice}</HposNotice>}
      {savedPinChange && <HposNotice tone="warning">
        <span>A saved PIN change must be finished first (operation {savedPinChange.operationId.slice(0, 8)}…). Retrying completes that exact attempt - it keeps the PIN you entered then.</span>
        <div style={{ marginTop: '8px' }}>
          <HposButton icon={RefreshCw} onClick={retrySavedPinChange} disabled={savingPin}>{savingPin ? 'Retrying…' : 'Retry saved PIN change'}</HposButton>
        </div>
      </HposNotice>}
      {hasPin !== false && <label style={{ display: 'grid', gap: '7px', color: '#613e36', fontSize: '13px', fontWeight: 800 }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}><ShieldCheck size={15} /> Current PIN</span><input type="password" inputMode="numeric" autoComplete="off" value={currentPin} onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, '').slice(0, localAuthority ? 12 : 6))} disabled={savingPin} placeholder="Enter current PIN" style={{ minHeight: '48px', border: '1px solid rgba(104,66,74,.2)', borderRadius: '11px', background: '#fff', padding: '0 12px', fontSize: '18px', letterSpacing: '.14em', textAlign: 'center' }} /></label>}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
        <label style={{ display: 'grid', gap: '7px', color: '#613e36', fontSize: '13px', fontWeight: 800 }}><span>New PIN (4–{localAuthority ? 12 : 6} digits)</span><input type="password" inputMode="numeric" autoComplete="new-password" value={newPin} onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, localAuthority ? 12 : 6))} disabled={savingPin} placeholder="New PIN" style={{ minHeight: '48px', border: '1px solid rgba(104,66,74,.2)', borderRadius: '11px', background: '#fff', padding: '0 12px', fontSize: '18px', letterSpacing: '.14em', textAlign: 'center' }} /></label>
        <label style={{ display: 'grid', gap: '7px', color: '#613e36', fontSize: '13px', fontWeight: 800 }}><span>Confirm new PIN</span><input type="password" inputMode="numeric" autoComplete="new-password" value={confirmPin} onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, '').slice(0, localAuthority ? 12 : 6))} disabled={savingPin} placeholder="Repeat new PIN" style={{ minHeight: '48px', border: '1px solid rgba(104,66,74,.2)', borderRadius: '11px', background: '#fff', padding: '0 12px', fontSize: '18px', letterSpacing: '.14em', textAlign: 'center' }} /></label>
      </div>
      <HposButton tone="primary" type="submit" icon={KeyRound} disabled={savingPin || !newPin || !confirmPin || (hasPin !== false && !currentPin)}>{savingPin ? 'Saving…' : savedPinChange?.operationId ? 'Retry saved PIN change' : hasPin === false ? 'Set my PIN' : 'Change my PIN'}</HposButton>
      <small style={{ color: '#7f6e76', fontSize: '11px', lineHeight: 1.5 }}>Your PIN is verified and stored by the local Bar service. PINs are never included in audit entries.</small>
    </form>
  </section>
}

export default function HposMyShift({ localAuthority: localAuthorityProp = false }) {
  const { user } = useAuth()
  const { settings } = useSettings()
  const localAuthority = localAuthorityProp || settings?.authority_mode === 'bar_local' || user?.localAuthority === true
  const businessId = settings?.lodge_id || settings?.id || user?.lodge_id || ''
  const outletId = settings?.outlet_id || ''
  const scope = JSON.stringify([localAuthority, businessId, outletId, settings?.device_id || '', user?.id || ''])
  const [principal, setPrincipal] = useState(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!localAuthority) return
    let active = true
    Promise.resolve().then(() => window.api?.barLocal?.getServingPrincipal?.()).then((result) => {
      if (!active) return
      if (!result?.staff_id || !['base', 'operator'].includes(result.kind) || result.business_id !== businessId
        || result.outlet_id !== outletId || (result.kind === 'base' && result.staff_id !== user?.id)) {
        setPrincipal({ scope, failed: true }); return
      }
      setPrincipal({ scope, staffId: result.staff_id })
    }).catch(() => { if (active) setPrincipal({ scope, failed: true }) })
    return () => { active = false }
  }, [localAuthority, scope, retry, businessId, outletId, user?.id])
  if (localAuthority && (principal?.scope !== scope || !principal?.staffId)) {
    return <section className="hpos-my-shift-card" role="status">{principal?.scope === scope && principal?.failed
      ? <>Your local serving session could not be verified. Unlock Till again or <button type="button" onClick={() => { setPrincipal(null); setRetry((value) => value + 1) }}>retry</button>.</>
      : 'Checking your local serving session…'}</section>
  }
  return <HposMyShiftContent localAuthority={localAuthority} servingStaffId={localAuthority ? principal?.staffId : null} />
}

function HposMyShiftContent({ localAuthority: localAuthorityProp = false, servingStaffId = null }) {
  const { user: baseUser } = useAuth()
  const user = localAuthorityProp && servingStaffId && baseUser ? { ...baseUser, id: servingStaffId } : baseUser
  const { settings } = useSettings()
  const barOnly = isBarOnlyMode(settings)
  const localAuthority = localAuthorityProp || settings?.authority_mode === 'bar_local'
  const localScopeKey = JSON.stringify([localAuthority ? 'bar_local' : 'cloud', settings?.business_id || settings?.businessId || settings?.id || settings?.lodge_id || user?.lodge_id || '', settings?.outlet_id || '', user?.id || '', settings?.device_id || ''])
  const localScopeRef = useRef(localScopeKey)
  localScopeRef.current = localScopeKey
  const clearedScopeRef = useRef(localScopeKey)
  const refreshRequestRef = useRef(0)
  const access = useAccess()
  const canManagePos = canAccessCapability(access, 'pos.manage')
  let localShiftApi = null
  let localAttendanceApi = null
  if (localAuthority && settings?.outlet_id && user?.id) {
    try {
      localShiftApi = createLocalHposMyShiftApi(window.api.barLocal, {
        businessId: settings?.lodge_id || settings?.id, outletId: settings?.outlet_id,
        staffId: user?.id, deviceId: settings?.device_id
      })
    } catch { localShiftApi = null }
    try {
      localAttendanceApi = createBarLocalWorkforceAttendanceApi(window.api.barLocal, {
        businessId: settings?.lodge_id || settings?.id, outletId: settings?.outlet_id, staffId: user?.id
      })
    } catch { localAttendanceApi = null }
  }
  const [outlets, setOutlets] = useState([])
  const [outletId, setOutletId] = useState('')
  const [shift, setShift] = useState(null)
  const [cashupSubmission, setCashupSubmission] = useState(null)
  const [attendance, setAttendance] = useState(null)
  const [attendanceState, setAttendanceState] = useState('unknown')
  const [shiftState, setShiftState] = useState('unknown')
  const [startPin, setStartPin] = useState('')
  const [openingFloat, setOpeningFloat] = useState('')
  const [clockOutPin, setClockOutPin] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Errors render above the cards while the action buttons sit below them:
  // bring a new error into view and focus so it is never missed off-screen.
  const errorAnchorRef = useRef(/** @type {HTMLDivElement|null} */ (null))
  useEffect(() => {
    if (!error || !errorAnchorRef.current) return
    try { errorAnchorRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' }) } catch { /* best-effort */ }
    try { errorAnchorRef.current.focus?.({ preventScroll: true }) } catch { /* best-effort */ }
  }, [error])
  const [dailyOpening, setDailyOpening] = useState(/** @type {MyShiftDailyOpeningReadView|null} */ (null))
  const [feedback, setFeedback] = useState({ rating: '5', channel: 'in_store', message: '' })
  const [feedbackSaving, setFeedbackSaving] = useState(false)
  // Handover at a glance for the open shift. Counts and names only: blind
  // cash-up hides expected takings from the operator, so money never
  // appears here. Every figure fails soft to Unavailable, never estimates.
  const [handover, setHandover] = useState(/** @type {MyShiftHandoverView|null} */ (null))
  const canHandoverWaste = canAccessCapability(access, 'inventory.view')
  const canViewPos = canAccessCapability(access, 'pos.view')
  const canManageAttendance = canAccessCapability(access, 'staff.manage')
  const localEntitlementReady = !localAuthority || access?.entitlement?.local_entitlement_status === 'verified'
  const attendanceEntitlementKnown = localEntitlementReady && Array.isArray(access?.entitlement?.enterprise_addons)
  const attendanceRequired = attendanceEntitlementKnown && access.entitlement.enterprise_addons.includes('bar_accounting_workforce')
  const [attendancePending, setAttendancePending] = useState(/** @type {{command?: string, operation_id?: string, payload?: Record<string, unknown>}|null} */ (null))
  const [attendancePin, setAttendancePin] = useState('')
  const [attendanceError, setAttendanceError] = useState('')

  useEffect(() => {
    if (clearedScopeRef.current === localScopeKey) return
    clearedScopeRef.current = localScopeKey
    setOutlets([]); setOutletId(''); setShift(null); setCashupSubmission(null); setAttendance(null)
    setAttendancePending(null); setAttendanceState(localAuthority && !canViewPos ? 'restricted' : 'checking')
    setAttendanceError(''); setHandover(null); setDailyOpening(null); setOpeningFloat('')
    setStartPin(''); setClockOutPin(''); setAttendancePin(''); setSaving(false)
    setError(''); setNotice('')
  }, [canViewPos, localAuthority, localScopeKey])

  const refresh = useCallback(async (preferredOutletId = outletId) => {
    const requestId = ++refreshRequestRef.current
    const requestScopeKey = localScopeKey
    const isCurrentRequest = () => requestId === refreshRequestRef.current && requestScopeKey === localScopeRef.current
    setLoading(true)
    setError('')
    if (localAuthority) {
      setAttendanceState(canViewPos ? 'checking' : 'restricted')
      setAttendanceError('')
    }
    try {
      if (localAuthority && !localShiftApi) throw new Error('Your local Bar shift service is unavailable. Sign in again to this Bar and refresh; no cloud shift data was used.')
      if (localShiftApi) {
        const nextOutletId = String(settings?.outlet_id || '')
        setOutlets(nextOutletId ? [{ id: nextOutletId, name: settings?.outlet_name || 'Bar outlet' }] : [])
        setOutletId(nextOutletId)
        // Independent typed reads (R05): a failed attendance read is
        // 'failed', never conflated with verified-none, and does not
        // discard a verified shift (or vice versa).
        let mineError = null
        try {
          const mine = await localShiftApi.readMine()
          if (!isCurrentRequest()) return
          setShift(mine.shift)
          setCashupSubmission(mine.submission)
          setShiftState(mine.shift ? 'verified-open' : 'verified-none')
        } catch (mineErr) {
          if (!isCurrentRequest()) return
          mineError = mineErr
          setShiftState('failed')
        }
        if (!canViewPos) {
          setAttendance(null)
          setAttendanceState('restricted')
        } else if (!attendanceEntitlementKnown) {
          setAttendance(null)
          setAttendanceState('failed')
        } else if (!attendanceRequired) {
          setAttendance(null)
          setAttendancePending(null)
          setAttendanceState('verified-none')
        } else if (localAttendanceApi) {
          try {
            const loaded = await localAttendanceApi.loadSelf(window.localStorage)
            if (!isCurrentRequest()) return
            const row = (Array.isArray(loaded?.shifts) ? loaded.shifts : []).find((entry) => entry.staff_id === user?.id) || null
            setAttendance(row)
            setAttendancePending(loaded?.pending || null)
            setAttendanceState(row ? 'verified-open' : 'verified-none')
          } catch {
            if (!isCurrentRequest()) return
            setAttendance(null)
            setAttendanceState('failed')
          }
        } else {
          setAttendanceState('failed')
        }
        if (mineError) throw mineError
        return
      }
      const rows = await window.api?.outlets?.getAll?.() || []
      if (!isCurrentRequest()) return
      const nextOutlets = Array.isArray(rows) ? rows : []
      const nextOutletId = preferredOutletId && nextOutlets.some((outlet) => outlet.id === preferredOutletId)
        ? preferredOutletId
        : nextOutlets[0]?.id || ''
      setOutlets(nextOutlets)
      setOutletId(nextOutletId)
      const nextShift = nextOutletId ? await window.api?.pos?.getCurrentShift?.(nextOutletId, user?.id || null) : null
      if (!isCurrentRequest()) return
      setShift(nextShift)
      const cashupResult = nextShift ? await window.api?.pos?.getMyCashupSubmission?.(nextShift.id) : null
      if (!isCurrentRequest()) return
      setCashupSubmission(cashupResult?.submission || null)
      const active = await window.api?.pos?.getActiveShifts?.() || []
      if (!isCurrentRequest()) return
      const activeAttendance = (Array.isArray(active) ? active : []).find((row) => row.staff_user_id === user?.id) || null
      setAttendance(activeAttendance)
      setAttendancePending(null)
      setAttendanceState('verified')
      if (canManagePos && !barOnly) {
        const checklists = await window.api?.pos?.getChecklists?.() || []
        if (!isCurrentRequest()) return
        const today = new Date().toLocaleDateString('en-CA')
        setDailyOpening((Array.isArray(checklists) ? checklists : []).find((row) => String(row.checklist_type || row.type || '') === 'daily_opening' && new Date(row.checklist_date || row.created_at || 0).toLocaleDateString('en-CA') === today) || null)
      }
    } catch (loadError) {
      if (!isCurrentRequest()) return
      if (localAuthority) {
        setShift(null); setCashupSubmission(null); setAttendance(null); setAttendanceState(canManageAttendance ? 'unavailable' : 'restricted')
        setAttendancePending(null)
        setAttendanceError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (loadError))?.message || '')
        setOutlets([]); setOutletId('')
      }
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (loadError))?.message || 'Could not load your shift. Refresh and try again.')
    } finally {
      if (isCurrentRequest()) setLoading(false)
    }
  }, [attendanceEntitlementKnown, attendanceRequired, barOnly, canManageAttendance, canManagePos, canViewPos, localAuthority, localScopeKey, outletId, settings?.cash_model, settings?.lodge_id, settings?.id, settings?.outlet_id, settings?.outlet_name, user?.id, user?.lodge_id])

  useEffect(() => { refresh() }, [refresh])

  // Self-heal a failed first load instead of stranding the operator on a
  // manual Refresh (and a misleading "not clocked in" form).
  useSelfHealingRetry({ active: Boolean(error) && !saving && !shift, retry: () => refresh() })

  useEffect(() => {
    if (!shift?.id) { setHandover(null); return }
    if (localAuthority) {
      setHandover({ salesCount: 0, salesReady: false, tabs: null, tabsReady: false, wasteText: '', wasteReady: false })
      return
    }
    let active = true
    const openedAt = shift.opened_at || null
    const openDate = String(openedAt || '').slice(0, 10) || new Date().toLocaleDateString('en-CA')
    const today = new Date().toLocaleDateString('en-CA')
    if (localAuthority) {
      ;(async () => {
        try {
          const bridge = window.api.barLocal
          const businessId = String(settings?.lodge_id || settings?.id || '')
          const outletId = String(settings?.outlet_id || '')
          const summary = await bridge.query('reports.sales_summary', { from: openDate, to: today, shift_id: shift.id })
          const saleCount = Number(summary?.data?.totals?.sale_count)
          if (summary?.complete !== true || !Array.isArray(summary?.unavailable) || summary.unavailable.length !== 0
            || summary?.scope?.business_id !== businessId || summary?.scope?.outlet_id !== outletId
            || !Number.isSafeInteger(saleCount) || saleCount < 0) {
            throw new Error('The local shift sales summary could not be verified.')
          }
          const tabsApi = createLocalHposOpenChecksApi(bridge, { businessId, outletId, actorStaffId: user?.id })
          const tabRows = await tabsApi.listActiveTabs()
          if (!active) return
          setHandover({
            salesCount: saleCount, salesReady: true,
            tabs: tabRows
              .filter((row) => !row.outlet_id || !shift.outlet_id || String(row.outlet_id) === String(shift.outlet_id))
              .map((row) => ({ name: String(row.tab_name || row.table_name || 'Tab'), waiter: String(row.waiter_name || row.cashier_name || '') })),
            tabsReady: true,
            // No local stock-movement query was identified; never show a cloud figure.
            wasteText: 'Unavailable on this Bar', wasteReady: false
          })
        } catch {
          if (active) setHandover({ salesCount: 0, salesReady: false, tabs: null, tabsReady: false, wasteText: '', wasteReady: false })
        }
      })()
      return () => { active = false }
    }
    setHandover(null)
    Promise.all([
      window.api?.pos?.getCertifiedReportHistory?.(openDate, today).catch(() => null),
      window.api?.pos?.getTabs?.({ status: 'active' }).catch(() => null),
      canHandoverWaste
        ? window.api?.inventory?.getMovementsWithReadStatus?.({ start_date: openDate, end_date: today, limit: 500 }).catch(() => null)
        : Promise.resolve(null),
    ]).then(([history, tabRows, movements]) => {
      if (!active) return
      const historyRecord = isRecord(history) ? history : null
      const unpackedOrders = unpackTransport(historyRecord?.orders)
      const allOrders = Array.isArray(unpackedOrders) ? unpackedOrders.filter(isRecord) : []
      const shiftOrders = allOrders.filter((order) => order?.shift_id
        ? String(order.shift_id) === String(shift.id)
        : openedAt && String(order?.created_at || '') >= String(openedAt))
      const tabs = (Array.isArray(tabRows) ? tabRows.filter(isRecord) : [])
        .filter((row) => !['closed', 'paid', 'cancelled', 'voided'].includes(String(row.status || '').toLowerCase()))
        .filter((row) => !row.outlet_id || !shift.outlet_id || String(row.outlet_id) === String(shift.outlet_id))
        .map((row) => ({
          name: String(row.tab_name || row.table_name || 'Tab'),
          waiter: String(row.waiter_name || row.cashier_name || ''),
        }))
      let wasteText = 'None recorded'
      let wasteReady = false
      const movementRecord = isRecord(movements) ? movements : null
      if (canHandoverWaste && movementRecord?.complete === true && movementRecord?.source === 'server') {
        const movementRows = Array.isArray(movementRecord.rows) ? movementRecord.rows.filter(isRecord) : []
        const rows = movementRows.filter((row) => !openedAt || String(row.created_at || '') >= String(openedAt))
        const summary = summarizeWasteMovements(rows)
        wasteReady = true
        wasteText = summary.totalEntries
          ? summary.items.slice(0, 3).map((item) => `${item.quantity} ${item.unit} ${item.label}`).join(' · ') +
            (summary.items.length > 3 ? ` +${summary.items.length - 3} more` : '')
          : 'None recorded'
      }
      setHandover({
        salesCount: shiftOrders.filter((order) => classifyPosTransaction(order) === 'sale').length,
        salesReady: historyRecord?.complete === true && historyRecord?.source === 'server',
        tabs,
        tabsReady: Array.isArray(tabRows),
        wasteText,
        wasteReady,
      })
    }).catch(() => {
      if (active) setHandover({ salesCount: 0, salesReady: false, tabs: null, tabsReady: false, wasteText: '', wasteReady: false })
    })
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localAuthority, shift])

  /** @param {string} nextOutletId */
  const changeOutlet = async (nextOutletId) => {
    if (localAuthority) return
    setOutletId(nextOutletId)
    setLoading(true)
    setError('')
    try {
      if (localAuthority && !localShiftApi) throw new Error('Your local Bar shift service is unavailable. Sign in again to this Bar and refresh; no cloud shift data was used.')
      if (localShiftApi) {
        const mine = await localShiftApi.readMine()
        setShift(mine.shift)
        setCashupSubmission(mine.submission)
        return
      }
      const nextShift = await window.api?.pos?.getCurrentShift?.(nextOutletId, user?.id || null) || null; setShift(nextShift); setCashupSubmission(nextShift ? (await window.api?.pos?.getMyCashupSubmission?.(nextShift.id))?.submission || null : null); const active = await window.api?.pos?.getActiveShifts?.() || []; setAttendance((Array.isArray(active) ? active : []).find((row) => row.staff_user_id === user?.id) || null) }
    catch (loadError) { setError(loadError?.message || 'Could not load that outlet shift.') }
    finally { setLoading(false) }
  }

  const startShift = async (sharedFloat = null) => {
    if (!outletId || saving) return
    if (!localEntitlementReady) {
      setError('The local Bar package is still being verified. Refresh before starting a shift.')
      return
    }
    const requestedFloat = sharedFloat === '0.00' ? sharedFloat : openingFloat
    const isCurrentScope = () => localScopeRef.current === localScopeKey
    if (localAuthority && String(requestedFloat).trim() && !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(requestedFloat))) {
      setError('Enter a non-negative opening float with at most two decimal places.'); return
    }
    // The float is explicit every shift: an empty value never defaults.
    if (String(requestedFloat ?? '').trim() === '') { setError('Enter the opening cash float to start the shift (0.00 when you have no cash float).'); return }
    setSaving(true)
    setError('')
    setNotice('')
    let localAttemptStorageKey = null
    let localAttemptRaw = null
    try {
      if (localAuthority && !localShiftApi) throw new Error('Your local Bar shift service is unavailable. Sign in again to this Bar and retry; no cloud shift was started.')
      if (localShiftApi) {
        // Staged combined start (R05): attendance first only when required
        // and verified absent, under the operator's own PIN. A later shift
        // failure leaves attendance honestly in place and says so.
        let clockedInNow = false
        if (workAction?.attendanceAction === 'clock-in-then-start') {
          if (!localAttendanceApi) throw new Error('Local attendance is unavailable. Your Till shift was not started.')
          if (!/^\d{4,12}$/.test(String(startPin || ''))) throw new Error('Enter your Staff PIN to clock in, then start selling.')
          await localAttendanceApi.clockInSelf(window.localStorage, { pin: String(startPin) })
          clockedInNow = true
          if (!isCurrentScope()) return
          setStartPin('')
          setAttendanceState('verified-open')
        }
        const attemptStorageKey = `hpos:pending-shift:${user?.id || 'current'}:${outletId}`
        const previousOperationId = localStorage.getItem(attemptStorageKey)
        const operationId = previousOperationId || crypto.randomUUID()
        localAttemptStorageKey = attemptStorageKey
        localAttemptRaw = operationId
        if (!previousOperationId) localStorage.setItem(attemptStorageKey, operationId)
        try {
          const openedShift = await localShiftApi.openShift({ openingFloat: String(requestedFloat), operationId, legacyAttempt: Boolean(previousOperationId) })
          if (localStorage.getItem(attemptStorageKey) === operationId) localStorage.removeItem(attemptStorageKey)
          if (!isCurrentScope()) return
          setShift(openedShift)
          setShiftState('verified-open')
          setOpeningFloat('')
          setNotice(clockedInNow
            ? 'Clocked in and Till shift started. You can now take payments.'
            : 'Till shift started. You can now take payments. Record attendance separately from Team if required.')
          await refresh(outletId)
        } catch (shiftError) {
          if (clockedInNow && isCurrentScope()) setNotice('Clocked in · Start selling still needed — retry with the same float.')
          throw shiftError
        }
        return
      }
      const attemptStorageKey = `hpos:pending-shift:${user?.id || 'current'}:${outletId}`
      const attemptKey = localStorage.getItem(attemptStorageKey) || crypto.randomUUID()
      localStorage.setItem(attemptStorageKey, attemptKey)
      const attendanceResult = await window.api?.pos?.clockInSelfForPos?.({ role: user?.role || (barOnly ? 'bar' : 'waiter'), idempotency_key: `${attemptKey}:attendance` })
      if (attendanceResult?.success === false) throw new Error(attendanceResult.error || 'Could not start attendance.')
      const active = await window.api?.pos?.getActiveShifts?.() || []
      const activeAttendance = (Array.isArray(active) ? active : []).find((row) => row.staff_user_id === user?.id) || null
      setAttendance(activeAttendance)
      const result = await window.api?.pos?.openShift?.({
        outlet_id: outletId,
        cashier_id: user?.id || null,
        cashier_name: user?.name || user?.email || null,
        opening_float: Number(openingFloat || 0),
        idempotency_key: `${attemptKey}:pos-shift`,
      })
      if (result?.success === false) throw new Error(result.error || 'Could not start your shift.')
      const linked = await window.api?.pos?.linkMyShiftAttendance?.({ pos_shift_id: result?.shift?.id, attendance_shift_id: activeAttendance?.id })
      if (linked?.success === false) throw new Error(linked.error || 'Could not link your Till shift to attendance.')
      setShift(result?.shift || await window.api?.pos?.getCurrentShift?.(outletId, user?.id || null) || null)
      localStorage.removeItem(attemptStorageKey)
      setOpeningFloat('')
      setNotice(result?.already_open ? 'Your shift was already open.' : result?.offline ? 'Attendance and Till shift are saved on this device. You can take payments offline; they remain provisional until sync.' : 'Attendance and Till shift started. You can now take payments in Till.')
    } catch (saveError) {
      if (localAuthority && saveError?.outcome === 'refused' && localAttemptStorageKey && localStorage.getItem(localAttemptStorageKey) === localAttemptRaw) localStorage.removeItem(localAttemptStorageKey)
      if (!isCurrentScope()) return
      if (localAuthority && localAttendanceApi) {
        try { setAttendancePending(localAttendanceApi.pending(window.localStorage)) } catch { /* Keep the protected recovery record. */ }
      }
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (saveError))?.message || 'Could not start your shift.')
    } finally {
      if (isCurrentScope()) setSaving(false)
    }
  }

  const clockOut = async () => {
    if (!attendance?.id || saving) return
    if (localAuthority) {
      if (!localAttendanceApi) { setError('Local attendance is unavailable. Refresh and try again.'); return }
      if (!canViewPos) { setError('Your local POS permission could not be verified. No attendance change was sent.'); return }
      if (shift) { setError('Close your Till shift through My Cash-up or Staff shift close before clocking out.'); return }
      if (cashupSubmission?.status === 'rejected') {
        setError('A manager returned your Till cash-up. Correct and resubmit it in My Cash-up before clocking out.'); return
      }
      if (!/^\d{4,12}$/.test(String(clockOutPin || ''))) { setError('Enter your Staff PIN to clock out.'); return }
      const isCurrentScope = () => localScopeRef.current === localScopeKey
      setSaving(true); setError(''); setNotice('')
      try {
        await localAttendanceApi.clockOutSelf(window.localStorage, attendance.id, { pin: clockOutPin })
        if (!isCurrentScope()) return
        setAttendance(null); setClockOutPin(''); setAttendanceState('verified-none'); setAttendancePending(null)
        setNotice('You are clocked out. Your submitted cash-up remains with the manager for review.')
        await refresh(outletId)
      } catch (localError) {
        if (!isCurrentScope()) return
        try { setAttendancePending(await localAttendanceApi.pending(window.localStorage)) } catch { /* Preserve protected recovery. */ }
        setError(localError?.message || 'Could not clock out. Refresh and retry the saved attendance operation.')
      } finally { if (isCurrentScope()) setSaving(false) }
      return
    }
    // Shared drawers reconcile collectively at period close: the server lets
    // attendance close while the drawer stays open. Personal outlets keep the
    // handover-first rule (unknown models fail closed to it).
    if (shift && activeOutlet?.cash_model !== 'shared_drawer' && !['submitted', 'approved'].includes(cashupSubmission?.status)) { setError('Submit My Cash-up before clocking out. A manager can review it after your attendance is closed.'); return }
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await window.api?.pos?.clockOutStaff?.({ shiftId: attendance.id })
      if (result?.success === false) throw new Error(result.error || 'Could not clock out.')
      setAttendance(null)
      setNotice('You are clocked out of attendance. Cash-up remains a separate Till reconciliation step.')
    } catch (clockOutError) {
      if (localAuthority && canViewPos) {
        try { setAttendancePending(localAttendanceApi ? await localAttendanceApi.pending(window.localStorage) : null) } catch { /* preserve the visible error; protected recovery remains untouched */ }
      }
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (clockOutError))?.message || 'Could not clock out. Refresh and retry the saved attendance operation.')
    } finally { setSaving(false) }
  }

  const clockInAttendance = async () => {
    if (!localAuthority || !canViewPos || !localAttendanceApi || attendanceState !== 'verified-none' || attendance || saving) return
    const isCurrentScope = () => localScopeRef.current === localScopeKey
    setSaving(true); setError(''); setNotice('')
    try {
      await localAttendanceApi.clockInSelf(window.localStorage, {
        pin: attendancePin,
        tradingShiftId: shift?.id || null
      })
      if (!isCurrentScope()) return
      setAttendancePin('')
      setAttendancePending(null)
      setNotice('Your attendance was recorded by the local Bar database after your Staff PIN was verified.')
      await refresh(outletId)
    } catch (clockInError) {
      if (!isCurrentScope()) return
      try { setAttendancePending(localAttendanceApi ? await localAttendanceApi.pending(window.localStorage) : null) } catch { /* preserve the error and encrypted operation record */ }
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (clockInError))?.message || 'Could not clock in. Retry only the saved attendance operation.')
    } finally { if (isCurrentScope()) setSaving(false) }
  }

  const retryAttendance = async () => {
    if (!localAuthority || !canViewPos || !localAttendanceApi || !attendancePending || saving) return
    const isCurrentScope = () => localScopeRef.current === localScopeKey
    setSaving(true); setError(''); setNotice('')
    try {
      const workforceApi = localAttendanceApi
      await workforceApi.retry(window.localStorage, { pin: attendancePin, staffId: user?.id })
      if (!isCurrentScope()) return
      setAttendancePending(null); setAttendancePin(''); setAttendanceState('checking')
      setNotice('The saved attendance operation was confirmed by the local Bar database.')
      await refresh(outletId)
    } catch (retryError) {
      if (!isCurrentScope()) return
      try { setAttendancePending(localAttendanceApi ? await localAttendanceApi.pending(window.localStorage) : null) } catch { /* leave protected recovery intact */ }
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (retryError))?.message || 'The saved attendance result is still unknown. Keep its exact details and retry again.')
    } finally { if (isCurrentScope()) setSaving(false) }
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const submitFeedback = async (event) => {
    event.preventDefault()
    if (localAuthority) { setError('Guest feedback cannot be sent from a local Bar. Your message was not sent.'); return }
    if (feedbackSaving || !feedback.message.trim()) return
    setFeedbackSaving(true); setError(''); setNotice('')
    try {
      const result = await window.api?.pos?.submitStaffFeedback?.({ ...feedback, rating: Number(feedback.rating), message: feedback.message.trim() })
      if (!result?.success) throw new Error(result?.error || 'Could not submit guest feedback.')
      setFeedback({ rating: '5', channel: 'in_store', message: '' })
      setNotice('Guest feedback has been sent to management for follow-up.')
    } catch (submitError) { setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (submitError))?.message || 'Could not submit guest feedback.') }
    finally { setFeedbackSaving(false) }
  }

  const activeOutlet = outlets.find((outlet) => outlet.id === outletId)
  const sharedDrawerOutlet = activeOutlet?.cash_model === 'shared_drawer' || settings?.cash_model === 'shared_drawer'
  const workAction = localAuthority ? deriveSurfaceWorkAction({
    authorityReachable: true,
    sessionVerified: Boolean(user?.id && settings?.outlet_id),
    unresolvedMine: false,
    canTrade: canManagePos,
    cashModel: settings?.cash_model === 'shared_drawer' ? 'shared_drawer' : settings?.cash_model === 'personal_bank' ? 'personal_bank' : null,
    attendanceRequired,
    attendanceState: attendanceEntitlementKnown && !attendanceRequired ? 'verified-none' : attendanceState,
    shiftState,
    drawerState: 'verified-none',
    openTabCount: handover?.tabsReady ? handover.tabs.length : 0,
    returnedPending: cashupSubmission?.status === 'rejected',
  }, 'my-shift') : null

  if (!localEntitlementReady) return <section className="hpos-my-shift-card" role="status">
    <h2>Verifying the local Bar package</h2>
    <p>Shift and attendance requirements will be available when the local package is verified.</p>
    <HposButton icon={RefreshCw} onClick={() => { void access?.refreshEntitlement?.() }}>Refresh local package</HposButton>
  </section>

  return <div className="hpos-my-shift">
    <HposPageHero
      eyebrow="My service shift"
      title={shift ? 'Till shift open' : attendance ? 'Attendance active' : localAuthority && attendanceState === 'restricted' ? 'Your Till shift' : 'Start your shift'}
      description={shift ? 'Your Till payments are being attributed to this open shift.' : attendance ? 'Attendance and the Till shift are separate. Open your Till shift when you are ready; complete any required cash-up before clocking out.' : localAuthority && attendanceState === 'restricted' ? 'Your local attendance status is managed from the existing Staff attendance board.' : localAuthority && attendanceState === 'unavailable' ? 'Your Till shift is available, but attendance could not be verified.' : 'Record your opening float before taking payments so cash-up stays accurate.'}
      actions={<HposButton icon={RefreshCw} onClick={() => refresh(outletId)} disabled={loading || saving}>Refresh</HposButton>}
    />
    {error && <div ref={errorAnchorRef} tabIndex={-1} data-testid="my-shift-error-anchor"><HposNotice tone="error">{error}</HposNotice></div>}
    {notice && <HposNotice>{notice}</HposNotice>}
    {workAction && <BarLocalWorkActionBanner decision={workAction} />}
    {!barOnly && canManagePos && !loading && dailyOpening?.status !== 'completed' && <section className="hpos-shift-readiness-reminder"><ClipboardList size={20}/><div><strong>{dailyOpening ? 'Opening checklist still has work to complete' : 'Opening checklist has not been started today'}</strong><p>Check service readiness before the shift begins. This reminder does not block an urgent operational start.</p></div><HposButton onClick={() => { window.location.hash = '/hpos/control' }}>Open checks</HposButton></section>}
    <section className="hpos-my-shift-card">
      <div className="hpos-my-shift-status">
        <span className={shift || attendance ? 'is-open' : ''}><Clock3 size={24} /></span>
        <div><p>{localAuthority && attendanceState === 'checking' ? 'Checking attendance' : shift ? 'Till shift open' : attendance ? 'Attendance active' : localAuthority && attendanceState === 'restricted' ? 'Attendance manager view' : localAuthority && attendanceState === 'unavailable' ? 'Attendance unavailable' : 'Not clocked in'}</p><h2>{user?.name || user?.email || 'Service team member'}</h2></div>
        <HposStatusBadge tone={localAuthority && attendanceState === 'checking' ? 'warning' : shift || attendance ? 'success' : localAuthority && attendanceState !== 'verified' ? 'warning' : 'neutral'}>{localAuthority && attendanceState === 'checking' ? 'Checking attendance' : shift ? 'Till shift open' : attendance ? (localAuthority && shift ? 'Close Till shift first' : 'Clock out when finished') : localAuthority && attendanceState === 'restricted' ? 'Check with manager' : localAuthority && attendanceState === 'unavailable' ? 'Refresh attendance' : 'Start before payments'}</HposStatusBadge>
      </div>
      <label className="hpos-my-shift-outlet"><Store size={17}/><span>Service outlet</span><select value={outletId} onChange={(event) => changeOutlet(event.target.value)} disabled={loading || saving || Boolean(shift)}>{outlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}</select></label>
      {!outlets.length && !loading && <div className="hpos-my-shift-warning">No service outlet is assigned to this account. Ask an administrator to assign one in Staff Management.</div>}
{shift || (!localAuthority && attendance) ? <div className="hpos-my-shift-open-details"><div><small>Started</small><strong>{formatTime(shift?.opened_at || attendance?.clock_in)}</strong></div><div><small>Opening float</small><strong>{shift ? Number(shift.opening_float || 0).toFixed(2) : '—'}</strong></div><div><small>Outlet</small><strong>{activeOutlet?.name || shift?.outlet_name || 'Assigned outlet'}</strong></div>{workAction?.finishBlockers?.length>0 && <div className="hpos-my-shift-manager-note">Before finishing: {({ 'unresolved-payment': 'resolve the previous payment result', 'unsettled-basket': 'settle the current basket', 'open-tabs': 'settle or transfer open tabs', 'returned-count': 'correct the returned cash-up', 'handover-with-attendance': 'hand over with your attendance' })[workAction.finishBlockers[0]] || workAction.finishBlockers[0]}{workAction.finishBlockers.length>1?` (+${workAction.finishBlockers.length-1} more)`:''}.</div>}<div className="hpos-my-shift-manager-note">{shift ? cashupSubmission?.status === 'submitted' ? 'Cash-up submitted. You can clock out attendance while a manager reviews the handover.' : activeOutlet?.cash_model === 'shared_drawer' ? 'This outlet counts one shared drawer — no personal cash-up is needed. Record handovers in Staff shift close.' : 'Submit My Cash-up before clocking out. A supervisor or manager reviews it later.' : 'Your Till shift is closed. You can now clock out of attendance.'}</div>{shift && <><HposButton tone="primary" icon={ArrowRight} onClick={() => { window.location.hash = '/hpos/pos' }}>Go to Till</HposButton><HposButton icon={ShieldAlert} onClick={() => { window.location.hash = '/hpos/sale-correction' }}>Request sale correction</HposButton>{activeOutlet?.cash_model === 'shared_drawer' ? <HposButton icon={WalletCards} onClick={() => { window.location.hash = '/hpos/shift-close' }}>Go to Staff shift close</HposButton> : <HposButton icon={WalletCards} onClick={() => { window.location.hash = '/hpos/my-cashup' }}>Go to My Cash-up</HposButton>}</>}{attendance && <span style={{ display: 'inline-flex', gap: '8px', alignItems: 'center' }}>{localAuthority && <input type="password" inputMode="numeric" autoComplete="off" value={clockOutPin} onChange={(event) => setClockOutPin(event.target.value.replace(/\D/g, '').slice(0, 12))} placeholder="Staff PIN" maxLength={12} disabled={saving} style={{ minHeight: '40px', width: '110px', border: '1px solid rgba(104,66,74,.2)', borderRadius: '10px', padding: '0 10px', textAlign: 'center', letterSpacing: '.12em' }} />}<HposButton icon={LogOut} onClick={clockOut} disabled={saving || (localAuthority && Boolean(shift))}>{saving ? 'Clocking out…' : 'Clock out attendance'}</HposButton></span>}</div> : localAuthority && workAction?.action === 'check-status' ? <div className="hpos-my-shift-warning">Your {workAction.failedSections.join(' and ')} status could not be verified. Refresh — nothing was started, and a failed read is never treated as “not clocked in”.</div> : localAuthority && workAction?.action === 'resolve-recount' ? <div className="hpos-my-shift-start"><p>The shared drawer count was returned for correction. Resolve the recount before starting work under it.</p><HposButton tone="primary" icon={WalletCards} onClick={() => { window.location.hash = '/hpos/shift-close' }}>Go to Staff shift close</HposButton></div> : sharedDrawerOutlet ? <div className="hpos-my-shift-start"><p>This outlet counts one shared drawer. Open the drawer in Staff shift close before trading. Your personal Till shift carries 0.00 float.</p>{workAction?.attendanceAction === 'clock-in-then-start' && <label><KeyRound size={18}/><span>Staff PIN to clock in first</span><input type="password" inputMode="numeric" autoComplete="off" value={startPin} onChange={(event) => setStartPin(event.target.value.replace(/\D/g, '').slice(0, 12))} placeholder="Your PIN" disabled={loading || saving} /></label>}<HposButton tone="primary" icon={LogIn} onClick={() => startShift('0.00')} disabled={loading || saving || !outletId}>{saving ? 'Starting shift…' : 'Start my shift'}</HposButton><HposButton icon={WalletCards} onClick={() => { window.location.hash = '/hpos/shift-close' }}>Go to Staff shift close</HposButton></div> : <div className="hpos-my-shift-start">{workAction?.attendanceAction === 'clock-in-then-start' && <label><KeyRound size={18}/><span>Staff PIN to clock in first</span><input type="password" inputMode="numeric" autoComplete="off" value={startPin} onChange={(event) => setStartPin(event.target.value.replace(/\D/g, '').slice(0, 12))} placeholder="Your PIN" disabled={loading || saving} /><small>Attendance is recorded first, then your Till shift starts. If starting fails afterwards, you stay clocked in and can retry selling.</small></label>}<label><CircleDollarSign size={18}/><span>Opening cash float</span><input type="number" min="0" step="0.01" inputMode="decimal" value={openingFloat} onChange={(event) => setOpeningFloat(event.target.value)} placeholder="0.00" disabled={loading || saving || !outletId}/></label><p>Enter the float explicitly each shift — type 0.00 when you have no cash float. You cannot take payment until this shift is open.</p><HposButton tone="primary" icon={LogIn} onClick={startShift} disabled={loading || saving || !outletId || String(openingFloat ?? '').trim() === ''}>{saving ? 'Starting shift…' : (!attendanceRequired || workAction?.action === 'start-selling') ? 'Start selling' : 'Start my shift'}</HposButton></div>}
    </section>
    {localAuthority && attendance && !shift && cashupSubmission?.status === 'rejected' && <section className="hpos-my-shift-card" aria-label="Returned Till cash-up">
      <div className="hpos-my-shift-manager-note">Your previous Till cash-up was returned for correction. Resolve it before opening another Till shift.</div>
      <HposButton tone="primary" icon={WalletCards} onClick={() => { window.location.hash = '/hpos/my-cashup' }}>Open My Cash-up</HposButton>
    </section>}
    {localAuthority && attendance && !shift && cashupSubmission?.status !== 'rejected' && <section className="hpos-my-shift-card" aria-label="Start Till shift">
      <div className="hpos-my-shift-manager-note">Your attendance is active. Open your Till shift when you are ready to accept payments; attendance and the Till cash drawer are recorded separately.</div>
      <label className="hpos-my-shift-outlet"><CircleDollarSign size={18}/><span>Opening cash float</span><input type="number" min="0" step="0.01" inputMode="decimal" value={openingFloat} onChange={(event) => setOpeningFloat(event.target.value)} placeholder="0.00" disabled={loading || saving || !outletId}/></label>
      <p>Enter the float explicitly for this Till shift. Type 0.00 when you have no cash float.</p>
      <HposButton tone="primary" icon={LogIn} onClick={startShift} disabled={loading || saving || !outletId || String(openingFloat ?? '').trim() === ''}>{saving ? 'Starting shift…' : 'Start my shift'}</HposButton>
    </section>}
    {localAuthority && attendancePending && <section className="hpos-my-shift-card" aria-label="Saved attendance operation">
      <HposNotice tone="warning">An attendance operation is saved. Resolve that exact operation before recording another change.</HposNotice>
      {attendancePending.command?.startsWith('workforce.attendance.self.') ? <>
        {!attendancePending.payload?.approval_id && <label className="hpos-my-shift-outlet"><ShieldCheck size={17}/><span>Your Staff PIN</span><input type="password" inputMode="numeric" autoComplete="off" value={attendancePin} onChange={(event) => setAttendancePin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={saving} /></label>}
        <HposButton icon={RefreshCw} onClick={retryAttendance} disabled={saving || (!attendancePending.payload?.approval_id && !/^\d{4,12}$/.test(attendancePin))}>{saving ? 'Retrying…' : 'Retry saved attendance'}</HposButton>
      </> : <HposButton icon={WalletCards} onClick={() => { window.location.hash = '/hpos/shift-close' }}>Open Staff shift close</HposButton>}
    </section>}
    {localAuthority && attendanceRequired && attendanceState === 'verified-none' && !attendance && !attendancePending && canViewPos && <section className="hpos-my-shift-card" aria-label="My attendance">
      <div className="hpos-my-shift-manager-note">Clocking into attendance records your work time under your signed-in local staff account. It is separate from opening the Till and uses your own PIN.</div>
      <label className="hpos-my-shift-outlet"><ShieldCheck size={17}/><span>Your Staff PIN</span><input type="password" inputMode="numeric" autoComplete="off" value={attendancePin} onChange={(event) => setAttendancePin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={saving} placeholder="4–12 digit PIN" /></label>
      <HposButton tone="primary" icon={LogIn} onClick={clockInAttendance} disabled={saving || !/^\d{4,12}$/.test(attendancePin)}>{saving ? 'Clocking in…' : 'Clock in for attendance'}</HposButton>
    </section>}
    {shift && <section className="hpos-my-shift-card" aria-label="Shift handover">
      <div className="hpos-my-shift-open-details">
        <div><small>Sales completed</small><strong>{handover ? (handover.salesReady ? handover.salesCount : 'Unavailable') : '…'}</strong></div>
        <div><small>Open tabs</small><strong>{handover ? (handover.tabsReady ? handover.tabs.length : 'Unavailable') : '…'}</strong></div>
        <div><small>Waste this shift</small><strong>{!canHandoverWaste ? 'Needs stock permission' : handover ? (handover.wasteReady ? handover.wasteText : 'Unavailable') : '…'}</strong></div>
        <div><small>Cash-up</small><strong>{!cashupSubmission ? 'Not submitted' : cashupSubmission.status === 'approved' ? 'Approved' : cashupSubmission.status === 'submitted' ? 'Submitted' : String(cashupSubmission.status || 'In progress')}</strong></div>
        {handover && handover.tabsReady && handover.tabs.length > 0 && <div className="hpos-my-shift-manager-note">Open now: {handover.tabs.map((tab) => tab.waiter ? `${tab.name} (${tab.waiter})` : tab.name).join(' · ')}</div>}
      </div>
    </section>}
    {!barOnly && <section className="hpos-staff-feedback-card">
      <div><span><MessageSquareHeart size={20}/></span><div><p>Guest voice</p><h2>Log guest feedback</h2><small>Send a compliment, concern or request to the manager follow-up queue.</small></div></div>
      <form onSubmit={submitFeedback}><label>Rating<select value={feedback.rating} onChange={(event) => setFeedback({ ...feedback, rating: event.target.value })}>{[5, 4, 3, 2, 1].map((rating) => <option key={rating} value={rating}>{rating} / 5</option>)}</select></label><label>Channel<select value={feedback.channel} onChange={(event) => setFeedback({ ...feedback, channel: event.target.value })}>{['in_store', 'phone', 'online', 'delivery_platform'].map((channel) => <option key={channel} value={channel}>{channel.replaceAll('_', ' ')}</option>)}</select></label><label className="is-wide">What did the guest say?<textarea required rows="3" value={feedback.message} onChange={(event) => setFeedback({ ...feedback, message: event.target.value })} placeholder="Keep it factual so the manager can follow up." /></label><HposButton tone="primary" type="submit" disabled={feedbackSaving || !feedback.message.trim()}>{feedbackSaving ? 'Sending…' : 'Send to manager'}</HposButton></form>
    </section>}
    <MyStaffPinCard localAuthority={localAuthority} outletId={settings?.outlet_id || settings?.outletId || null} staffId={user?.id || null} />
  </div>
}
