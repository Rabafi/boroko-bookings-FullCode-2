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
import { createBarLocalWorkforceAttendanceApi } from '../restaurant/barLocalWorkforceAttendanceApi.js'
import { prepareLocalShiftAttempt, readLocalShiftAttempt } from './bar-local/hposShiftAttempt.js'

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
  const localAuthority = props.localAuthority === true || user?.localAuthority === true
  const [hasPin, setHasPin] = useState(/** @type {boolean|null} */ (null))
  const [currentPin, setCurrentPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [savingPin, setSavingPin] = useState(false)
  const [pinError, setPinError] = useState('')
  const [pinNotice, setPinNotice] = useState('')
  const [pendingPinOperationId, setPendingPinOperationId] = useState('')

  useEffect(() => {
    let active = true
    if (localAuthority) {
      // A local PIN sign-in already establishes that this identity has a PIN.
      // Do not load the cloud POS staff list from a local-authority screen.
      setHasPin(true)
      return () => { active = false }
    }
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
    const validPin = localAuthority ? /^[0-9]{4,12}$/ : /^[0-9]{4,6}$/
    if (!validPin.test(next)) { setPinError(localAuthority ? 'Local Staff PIN must be 4–12 digits.' : 'Staff PIN must be 4–6 digits.'); return }
    if (next !== confirm) { setPinError('The new PIN entries do not match.'); return }
    if (hasPin !== false && !current) { setPinError('Enter your current Staff PIN to set a new one. If you forgot it, ask an admin to reset it in Staff Management.'); return }
    if (hasPin !== false && current === next) { setPinError('The new PIN must be different from the current PIN.'); return }
    if (localAuthority) {
      if (!current) { setPinError('Enter your current local Staff PIN. If you forgot it, ask an admin to reset it in Staff Management.'); return }
      const operationId = pendingPinOperationId || globalThis.crypto?.randomUUID?.()
      if (typeof operationId !== 'string') { setPinError('A secure local operation ID could not be created. No PIN change was submitted.'); return }
      setPendingPinOperationId(operationId)
      setSavingPin(true)
      try {
        const localApi = createLocalHposMyShiftApi(window.api?.barLocal, { outletId: props.outletId, staffId: props.staffId || user?.id })
        await localApi.changeOwnPin({ currentPin: current, newPin: next, operationId })
        setPendingPinOperationId('')
        setCurrentPin(''); setNewPin(''); setConfirmPin('')
        setHasPin(true)
        setPinNotice('Your PIN change was committed by the local Bar database. The current Till session stays open; use your new PIN next time you sign in.')
      } catch (pinSaveError) {
        const error = /** @type {CaughtErrorMessageReadView & {operationId?: string, outcomeUnknown?: boolean}|null|undefined} */ (pinSaveError)
        if (error?.outcomeUnknown === true) {
          setPendingPinOperationId(error.operationId || operationId)
          setPinError('The service reply was lost or could not be verified. Keep these exact PIN entries and retry the saved change; do not start a different PIN change.')
        } else {
          setPendingPinOperationId('')
          setCurrentPin(''); setNewPin(''); setConfirmPin('')
          setPinError(error?.message || 'Could not change your local Staff PIN. No cloud request was sent.')
        }
      } finally {
        setSavingPin(false)
      }
      return
    }
    if (typeof window.api?.users?.changeOwnPin !== 'function') {
      setPinError('This app build cannot change your PIN yet. Close and reopen the app fully (not just refresh), then try again.');
      return
    }
    setSavingPin(true)
    try {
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
      {hasPin !== false && <label style={{ display: 'grid', gap: '7px', color: '#613e36', fontSize: '13px', fontWeight: 800 }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}><ShieldCheck size={15} /> Current PIN</span><input type="password" inputMode="numeric" autoComplete="off" value={currentPin} onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, '').slice(0, localAuthority ? 12 : 6))} disabled={savingPin || Boolean(pendingPinOperationId)} placeholder="Enter current PIN" style={{ minHeight: '48px', border: '1px solid rgba(104,66,74,.2)', borderRadius: '11px', background: '#fff', padding: '0 12px', fontSize: '18px', letterSpacing: '.14em', textAlign: 'center' }} /></label>}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
        <label style={{ display: 'grid', gap: '7px', color: '#613e36', fontSize: '13px', fontWeight: 800 }}><span>New PIN ({localAuthority ? '4–12' : '4–6'} digits)</span><input type="password" inputMode="numeric" autoComplete="new-password" value={newPin} onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, localAuthority ? 12 : 6))} disabled={savingPin || Boolean(pendingPinOperationId)} placeholder="New PIN" style={{ minHeight: '48px', border: '1px solid rgba(104,66,74,.2)', borderRadius: '11px', background: '#fff', padding: '0 12px', fontSize: '18px', letterSpacing: '.14em', textAlign: 'center' }} /></label>
        <label style={{ display: 'grid', gap: '7px', color: '#613e36', fontSize: '13px', fontWeight: 800 }}><span>Confirm new PIN</span><input type="password" inputMode="numeric" autoComplete="new-password" value={confirmPin} onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, '').slice(0, localAuthority ? 12 : 6))} disabled={savingPin || Boolean(pendingPinOperationId)} placeholder="Repeat new PIN" style={{ minHeight: '48px', border: '1px solid rgba(104,66,74,.2)', borderRadius: '11px', background: '#fff', padding: '0 12px', fontSize: '18px', letterSpacing: '.14em', textAlign: 'center' }} /></label>
      </div>
      <HposButton tone="primary" type="submit" icon={KeyRound} disabled={savingPin || !newPin || !confirmPin || (hasPin !== false && !currentPin)}>{savingPin ? 'Saving…' : pendingPinOperationId ? 'Retry saved PIN change' : hasPin === false ? 'Set my PIN' : 'Change my PIN'}</HposButton>
      <small style={{ color: '#7f6e76', fontSize: '11px', lineHeight: 1.5 }}>Your PIN is verified and stored by the local Bar service. PINs are never included in audit entries.</small>
    </form>
  </section>
}

export default function HposMyShift({ localAuthority: localAuthorityProp = false }) {
  const { user } = useAuth()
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
  const canViewPos = canAccessCapability(access, 'pos.view')
  const canManageAttendance = canAccessCapability(access, 'staff.manage')
  const [outlets, setOutlets] = useState(/** @type {MyShiftOutletReadView[]} */ ([]))
  const [outletId, setOutletId] = useState('')
  const [shift, setShift] = useState(/** @type {MyShiftReadView|null} */ (null))
  const [cashupSubmission, setCashupSubmission] = useState(/** @type {MyShiftCashupSubmissionReadView|null} */ (null))
  const [attendance, setAttendance] = useState(/** @type {MyShiftAttendanceReadView|null} */ (null))
  const [attendanceState, setAttendanceState] = useState(/** @type {'checking'|'verified'|'restricted'|'unavailable'} */ ('checking'))
  const [attendanceError, setAttendanceError] = useState('')
  const [attendancePending, setAttendancePending] = useState(/** @type {{command?: string, operation_id?: string, payload?: Record<string, unknown>}|null} */ (null))
  const [attendancePin, setAttendancePin] = useState('')
  const [openingFloat, setOpeningFloat] = useState('')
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

  useEffect(() => {
    if (clearedScopeRef.current === localScopeKey) return
    clearedScopeRef.current = localScopeKey
    setOutlets([]); setOutletId(''); setShift(null); setCashupSubmission(null); setAttendance(null)
    setAttendancePending(null); setAttendanceState(localAuthority && !canViewPos ? 'restricted' : 'checking')
    setAttendanceError(''); setHandover(null); setDailyOpening(null); setOpeningFloat('')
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
      if (localAuthority) {
        const localOutletId = String(settings?.outlet_id || '')
        const localOutletName = String(settings?.outlet_name || 'Bar')
        if (!localOutletId || !user?.id) throw new Error('Your local outlet or staff identity is unavailable. Sign in again before starting a shift.')
        const localApi = createLocalHposMyShiftApi(window.api?.barLocal, {
          businessId: settings?.business_id || settings?.businessId || settings?.id || settings?.lodge_id || user?.lodge_id,
          outletId: localOutletId, staffId: user.id, deviceId: settings?.device_id
        })
        const mine = await localApi.readMine()
        if (!isCurrentRequest()) return
        // A receipt and matching current shift prove a prior saved start was
        // committed, including when its first read-back failed. Preserve every
        // other saved record for explicit recovery.
        try {
          const key = `hpos:pending-local-shift:${user.id}:${localOutletId}`
          const pending = readLocalShiftAttempt(localStorage, key)
          if (pending && !mine.shift && pending.openingFloat !== null) setOpeningFloat(pending.openingFloat)
          if (pending && mine.shift && typeof window.api?.barLocal?.getOperation === 'function') {
            const status = await window.api.barLocal.getOperation(pending.operationId)
            if (!isCurrentRequest()) return
            const result = status?.result || status?.receipt
            if (status?.status === 'committed' && result?.shift_id === mine.shift.id && localStorage.getItem(key) === pending.raw) localStorage.removeItem(key)
          }
        } catch { /* A failed status read or damaged record remains saved for recovery. */ }
        setOutlets([{ id: localOutletId, name: localOutletName, cash_model: settings?.cash_model || null }])
        setOutletId(localOutletId); setShift(mine.shift); setCashupSubmission(mine.submission)
        setAttendance(null); setAttendanceError(''); setAttendancePin(''); setDailyOpening(null)
        if (canViewPos) {
          try {
            const workforceApi = createBarLocalWorkforceAttendanceApi(window.api?.barLocal, {
              businessId: String(settings?.lodge_id || user?.lodge_id || ''), outletId: localOutletId, staffId: user.id
            })
            const workforce = canManageAttendance
              ? await workforceApi.load(window.localStorage)
              : await workforceApi.loadSelf(window.localStorage)
            if (!isCurrentRequest()) return
            const self = workforce.shifts.find((row) => row.staff_id === user.id) || null
            setAttendance(self ? { id: self.id, staff_id: self.staff_id, clock_in: self.clock_in } : null)
            setAttendancePending(workforce.pending || null)
            setAttendanceState('verified')
          } catch (attendanceReadError) {
            setAttendance(null)
            setAttendancePending(null)
            setAttendanceState('unavailable')
            setAttendanceError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (attendanceReadError))?.message || 'Local attendance could not be verified. Refresh or ask a manager to check the Staff attendance board.')
          }
        } else {
          // Do not issue the self-only attendance query without its required
          // POS capability or present an unverified absence as clocked out.
          setAttendanceState('restricted')
          setAttendancePending(null)
        }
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
  }, [barOnly, canManageAttendance, canManagePos, canViewPos, localAuthority, localScopeKey, outletId, settings?.cash_model, settings?.lodge_id, settings?.id, settings?.outlet_id, settings?.outlet_name, user?.id, user?.lodge_id])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    if (!shift?.id) { setHandover(null); return }
    if (localAuthority) {
      setHandover({ salesCount: 0, salesReady: false, tabs: null, tabsReady: false, wasteText: '', wasteReady: false })
      return
    }
    let active = true
    setHandover(null)
    const openedAt = shift.opened_at || null
    const openDate = String(openedAt || '').slice(0, 10) || new Date().toLocaleDateString('en-CA')
    const today = new Date().toLocaleDateString('en-CA')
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
    try { const nextShift = await window.api?.pos?.getCurrentShift?.(nextOutletId, user?.id || null) || null; setShift(nextShift); setCashupSubmission(nextShift ? (await window.api?.pos?.getMyCashupSubmission?.(nextShift.id))?.submission || null : null); const active = await window.api?.pos?.getActiveShifts?.() || []; setAttendance((Array.isArray(active) ? active : []).find((row) => row.staff_user_id === user?.id) || null) }
    catch (loadError) { setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (loadError))?.message || 'Could not load that outlet shift.') }
    finally { setLoading(false) }
  }

  const startShift = async () => {
    if (!outletId || saving) return
    // The float is explicit every shift: an empty value never defaults.
    if (String(openingFloat ?? '').trim() === '') { setError('Enter the opening cash float to start the shift (0.00 when you have no cash float).'); return }
    setSaving(true)
    setError('')
    setNotice('')
    let localAttemptStorageKey = null
    let localAttemptRaw = null
    try {
      if (localAuthority) {
        if (!user?.id || !outletId) throw new Error('Your local staff or outlet scope is unavailable. Refresh before starting a shift.')
        const selectedOutlet = outlets.find((row) => String(row.id) === String(outletId))
        if (!['shared_drawer', 'personal_bank'].includes(String(selectedOutlet?.cash_model || ''))) {
          throw new Error('This outlet’s cash handling could not be confirmed. Refresh local outlet settings before starting a shift.')
        }
        localAttemptStorageKey = `hpos:pending-local-shift:${user.id}:${outletId}`
        const attempt = prepareLocalShiftAttempt(localStorage, localAttemptStorageKey, String(openingFloat), () => crypto.randomUUID())
        localAttemptRaw = attempt.raw
        const localApi = createLocalHposMyShiftApi(window.api?.barLocal, { outletId, staffId: user.id })
        const opened = await localApi.openShift({ openingFloat: attempt.openingFloat, operationId: attempt.operationId, legacyAttempt: attempt.legacy })
        setShift(opened); setAttendance(null); setCashupSubmission(null)
        if (localStorage.getItem(localAttemptStorageKey) === localAttemptRaw) localStorage.removeItem(localAttemptStorageKey)
        setOpeningFloat('')
        setNotice('Your shift was opened by the local Bar database. You can now take payments in Till.')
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
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (saveError))?.message || 'Could not start your shift.')
    } finally {
      setSaving(false)
    }
  }

  const clockOut = async () => {
    if (!attendance?.id || saving) return
    if (localAuthority && shift) {
      setError(activeOutlet?.cash_model === 'shared_drawer'
        ? 'Close your Till shift through the shared-drawer handover first. That atomic handover can close attendance with the Till cash-up.'
        : 'Finish and submit your Till cash-up first. Then return here to clock out with your own Staff PIN.')
      return
    }
    // Shared drawers reconcile collectively at period close: the server lets
    // attendance close while the drawer stays open. Personal outlets keep the
    // handover-first rule (unknown models fail closed to it).
    if (shift && activeOutlet?.cash_model !== 'shared_drawer' && !['submitted', 'approved'].includes(cashupSubmission?.status)) { setError('Submit My Cash-up before clocking out. A manager can review it after your attendance is closed.'); return }
    setSaving(true); setError(''); setNotice('')
    try {
      if (localAuthority) {
        if (!canViewPos) throw new Error('Your local POS permission could not be verified. No attendance change was sent.')
        if (cashupSubmission?.status === 'rejected') {
          throw new Error('A manager returned your Till cash-up. Correct and resubmit it in My Cash-up before clocking out.')
        }
        const workforceApi = createLocalWorkforceAttendanceApi()
        await workforceApi.clockOutSelf(window.localStorage, attendance.id, { pin: attendancePin })
        setAttendance(null); setAttendancePin(''); setAttendanceState('verified')
        setAttendancePending(null)
        setNotice('The local Bar recorded your clock-out after checking your Staff PIN. Till cash-up remains a separate reconciliation step.')
        await refresh(outletId)
        return
      }
      const result = await window.api?.pos?.clockOutStaff?.({ shiftId: attendance.id })
      if (result?.success === false) throw new Error(result.error || 'Could not clock out.')
      setAttendance(null)
      setNotice('You are clocked out of attendance. Cash-up remains a separate Till reconciliation step.')
    } catch (clockOutError) {
      if (localAuthority && canViewPos) {
        try { setAttendancePending(await createLocalWorkforceAttendanceApi().pending(window.localStorage)) } catch { /* preserve the visible error; protected recovery remains untouched */ }
      }
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (clockOutError))?.message || 'Could not clock out. Refresh and retry the saved attendance operation.')
    } finally { setSaving(false) }
  }

  const clockInAttendance = async () => {
    if (!localAuthority || !canViewPos || attendanceState !== 'verified' || attendance || saving) return
    setSaving(true); setError(''); setNotice('')
    try {
      await createLocalWorkforceAttendanceApi().clockInSelf(window.localStorage, {
        pin: attendancePin,
        tradingShiftId: shift?.id || null
      })
      setAttendancePin('')
      setAttendancePending(null)
      setNotice('Your attendance was recorded by the local Bar database after your Staff PIN was verified.')
      await refresh(outletId)
    } catch (clockInError) {
      try { setAttendancePending(await createLocalWorkforceAttendanceApi().pending(window.localStorage)) } catch { /* preserve the error and encrypted operation record */ }
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (clockInError))?.message || 'Could not clock in. Retry only the saved attendance operation.')
    } finally { setSaving(false) }
  }

  const retryAttendance = async () => {
    if (!localAuthority || !canViewPos || !attendancePending || saving) return
    setSaving(true); setError(''); setNotice('')
    try {
      const workforceApi = createLocalWorkforceAttendanceApi()
      await workforceApi.retry(window.localStorage, { pin: attendancePin, staffId: user?.id })
      setAttendancePending(null); setAttendancePin(''); setAttendanceState('verified')
      setNotice('The saved attendance operation was confirmed by the local Bar database.')
      await refresh(outletId)
    } catch (retryError) {
      try { setAttendancePending(await createLocalWorkforceAttendanceApi().pending(window.localStorage)) } catch { /* leave protected recovery intact */ }
      setError((/** @type {CaughtErrorMessageReadView|null|undefined} */ (retryError))?.message || 'The saved attendance result is still unknown. Keep its exact details and retry again.')
    } finally { setSaving(false) }
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const submitFeedback = async (event) => {
    event.preventDefault()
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
  const selfAttendancePending = attendancePending && (
    String(attendancePending.command || '').startsWith('workforce.attendance.self.')
    || (attendancePending.command === 'workforce.clock.in' && attendancePending.payload?.staff_id === user?.id)
    || (attendancePending.command === 'workforce.clock.out' && attendancePending.payload?.attendance_id === attendance?.id
      && attendance?.staff_id === user?.id)
  )

  const createLocalWorkforceAttendanceApi = () => createBarLocalWorkforceAttendanceApi(window.api?.barLocal, {
    businessId: String(settings?.lodge_id || user?.lodge_id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(user?.id || '')
  })

  return <div className="hpos-my-shift">
    <HposPageHero
      eyebrow="My service shift"
      title={shift ? 'Till shift open' : attendance ? 'Attendance active' : localAuthority && attendanceState === 'restricted' ? 'Your Till shift' : 'Start your shift'}
      description={shift ? 'Your Till payments are being attributed to this open shift.' : attendance ? 'Attendance and the Till shift are separate. Open your Till shift when you are ready; complete any required cash-up before clocking out.' : localAuthority && attendanceState === 'restricted' ? 'Your local attendance status is managed from the existing Staff attendance board.' : localAuthority && attendanceState === 'unavailable' ? 'Your Till shift is available, but attendance could not be verified.' : 'Record your opening float before taking payments so cash-up stays accurate.'}
      actions={<HposButton icon={RefreshCw} onClick={() => refresh(outletId)} disabled={loading || saving}>Refresh</HposButton>}
    />
    {error && <div ref={errorAnchorRef} tabIndex={-1} data-testid="my-shift-error-anchor"><HposNotice tone="error">{error}</HposNotice></div>}
    {notice && <HposNotice>{notice}</HposNotice>}
    {!barOnly && canManagePos && !loading && dailyOpening?.status !== 'completed' && <section className="hpos-shift-readiness-reminder"><ClipboardList size={20}/><div><strong>{dailyOpening ? 'Opening checklist still has work to complete' : 'Opening checklist has not been started today'}</strong><p>Check service readiness before the shift begins. This reminder does not block an urgent operational start.</p></div><HposButton onClick={() => { window.location.hash = '/hpos/control' }}>Open checks</HposButton></section>}
    <section className="hpos-my-shift-card">
      <div className="hpos-my-shift-status">
        <span className={shift || attendance ? 'is-open' : ''}><Clock3 size={24} /></span>
        <div><p>{localAuthority && attendanceState === 'checking' ? 'Checking attendance' : shift ? 'Till shift open' : attendance ? 'Attendance active' : localAuthority && attendanceState === 'restricted' ? 'Attendance manager view' : localAuthority && attendanceState === 'unavailable' ? 'Attendance unavailable' : 'Not clocked in'}</p><h2>{user?.name || user?.email || 'Service team member'}</h2></div>
        <HposStatusBadge tone={localAuthority && attendanceState === 'checking' ? 'warning' : shift || attendance ? 'success' : localAuthority && attendanceState !== 'verified' ? 'warning' : 'neutral'}>{localAuthority && attendanceState === 'checking' ? 'Checking attendance' : shift ? 'Till shift open' : attendance ? (localAuthority && shift ? 'Close Till shift first' : 'Clock out when finished') : localAuthority && attendanceState === 'restricted' ? 'Check with manager' : localAuthority && attendanceState === 'unavailable' ? 'Refresh attendance' : 'Start before payments'}</HposStatusBadge>
      </div>
      <label className="hpos-my-shift-outlet"><Store size={17}/><span>Service outlet</span><select value={outletId} onChange={(event) => changeOutlet(event.target.value)} disabled={loading || saving || Boolean(shift)}>{outlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}</select></label>
      {!outlets.length && !loading && <div className="hpos-my-shift-warning">{localAuthority && error ? 'Local shift information is unavailable. Refresh before starting a shift.' : 'No service outlet is assigned to this account. Ask an administrator to assign one in Staff Management.'}</div>}
      {localAuthority && attendanceState === 'unavailable' && <HposNotice tone="warning">Attendance status is unknown, not confirmed empty. {attendanceError}</HposNotice>}
      {localAuthority && attendanceState === 'restricted' && <HposNotice tone="info">Your local POS attendance permission could not be verified. Ask an authorised manager to check your status on the existing Staff attendance page; this screen does not assume you are clocked out.</HposNotice>}
      {localAuthority && attendanceState === 'unavailable' && canManageAttendance && <HposButton icon={RefreshCw} onClick={() => { window.location.hash = '/hpos/attendance' }}>Open Staff attendance</HposButton>}
      {localAuthority && attendance && !shift && canManageAttendance && <HposButton icon={ArrowRight} onClick={() => { window.location.hash = '/hpos/attendance' }}>Open Staff attendance</HposButton>}
      {localAuthority && attendancePending && !selfAttendancePending && <HposNotice tone="warning">A saved Staff attendance action belongs to the manager attendance workflow. Keep its exact operation ID and resolve it through the original Staff attendance page; it will not be replaced by a self-service action.</HposNotice>}
      {localAuthority && attendancePending && !selfAttendancePending && canManageAttendance && <HposButton icon={ArrowRight} onClick={() => { window.location.hash = '/hpos/attendance' }}>Open Staff attendance</HposButton>}
      {localAuthority && selfAttendancePending && canViewPos && <div className="hpos-my-shift-start"><HposNotice tone="warning">A saved local attendance action needs an explicit retry. It keeps its original operation ID and never stores the PIN.</HposNotice>{!attendancePending.payload?.approval_id && <label><ShieldCheck size={17}/><span>Enter your own PIN to approve this saved action</span><input type="password" inputMode="numeric" autoComplete="off" value={attendancePin} onChange={(event) => setAttendancePin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={saving} placeholder="4–12 digit Staff PIN" /></label>}<HposButton tone="primary" onClick={retryAttendance} disabled={saving || (!attendancePending.payload?.approval_id && !/^\d{4,12}$/.test(attendancePin))}>{saving ? 'Checking saved action…' : 'Retry saved attendance action'}</HposButton></div>}
      {shift || attendance ? <div className="hpos-my-shift-open-details"><div><small>Started</small><strong>{formatTime(shift?.opened_at || attendance?.clock_in)}</strong></div><div><small>Opening float</small><strong>{shift ? Number(shift.opening_float || 0).toFixed(2) : '—'}</strong></div><div><small>Outlet</small><strong>{activeOutlet?.name || shift?.outlet_name || 'Assigned outlet'}</strong></div><div className="hpos-my-shift-manager-note">{shift ? localAuthority ? activeOutlet?.cash_model === 'shared_drawer' ? 'This outlet uses one shared drawer. Complete the atomic handover in Staff shift close before attendance closes.' : 'Close and submit your Till cash-up first. Then use your Staff PIN below to close attendance.' : cashupSubmission?.status === 'submitted' ? 'Cash-up submitted. You can clock out attendance while a manager reviews the handover.' : activeOutlet?.cash_model === 'shared_drawer' ? 'This outlet counts one shared drawer — no personal cash-up is needed. Record handovers in Staff shift close.' : 'Submit My Cash-up before clocking out. A supervisor or manager reviews it later.' : cashupSubmission?.status === 'rejected' ? 'Your previous Till cash-up was returned. Correct and resubmit it before clocking out of attendance.' : 'Your Till shift is closed. You can now clock out of attendance.'}</div>{shift && <><HposButton tone="primary" icon={ArrowRight} onClick={() => { window.location.hash = '/hpos/pos' }}>Go to Till</HposButton><HposButton icon={ShieldAlert} onClick={() => { window.location.hash = '/hpos/sale-correction' }}>Request sale correction</HposButton>{activeOutlet?.cash_model === 'shared_drawer' ? <HposButton icon={WalletCards} onClick={() => { window.location.hash = '/hpos/shift-close' }}>Go to Staff shift close</HposButton> : <HposButton icon={WalletCards} onClick={() => { window.location.hash = '/hpos/my-cashup' }}>Go to My Cash-up</HposButton>}</>}{attendance && localAuthority && !shift && canViewPos && cashupSubmission?.status !== 'rejected' && <div className="hpos-my-shift-start"><label><ShieldCheck size={17}/><span>Enter your own Staff PIN to clock out</span><input type="password" inputMode="numeric" autoComplete="off" value={attendancePin} onChange={(event) => setAttendancePin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={saving} placeholder="4–12 digit Staff PIN" /></label><p>The local service checks this PIN and refuses clock-out while a Till shift or cash-up remains open. Uncertain replies keep the same operation for retry.</p><HposButton tone="primary" icon={LogOut} onClick={clockOut} disabled={saving || !/^\d{4,12}$/.test(attendancePin)}>{saving ? 'Clocking out…' : 'Clock out attendance'}</HposButton></div>}{attendance && !localAuthority && <HposButton icon={LogOut} onClick={clockOut} disabled={saving}>{saving ? 'Clocking out…' : 'Clock out attendance'}</HposButton>}</div> : localAuthority && cashupSubmission?.status === 'rejected' ? <div className="hpos-my-shift-start"><p>Your previous cash-up was returned for correction. Resubmit the count before starting another shift here.</p><HposButton tone="primary" icon={WalletCards} onClick={() => { window.location.hash = '/hpos/my-cashup' }}>Open My Cash-up</HposButton></div> : <div className="hpos-my-shift-start"><label><CircleDollarSign size={18}/><span>Opening cash float</span><input type="number" min="0" step="0.01" inputMode="decimal" value={openingFloat} onChange={(event) => setOpeningFloat(event.target.value)} placeholder="0.00" disabled={loading || saving || !outletId}/></label><p>Enter the float explicitly each shift — type 0.00 when you have no cash float. You cannot take payment until this shift is open.</p><HposButton tone="primary" icon={LogIn} onClick={startShift} disabled={loading || saving || !outletId || String(openingFloat ?? '').trim() === ''}>{saving ? 'Starting shift…' : 'Start my shift'}</HposButton></div>}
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
    {localAuthority && attendanceState === 'verified' && !attendance && !attendancePending && canViewPos && <section className="hpos-my-shift-card" aria-label="My attendance">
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
