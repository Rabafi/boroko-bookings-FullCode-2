// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Banknote, CheckCircle2, Clock3, LogIn, LogOut, RefreshCw, ShieldCheck, Users, WalletCards } from 'lucide-react'
import { HposButton, HposNotice, HposPageHero, HposStatusBadge } from './HposUi'
import HposDrawerMovements from './HposDrawerMovements'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { isBarOnlyMode } from '../../../../shared/propertyTypes'
import { clearCashupSubmissionRound, getCashupSubmissionRound } from '../../utils/cashupSubmission'
import { createDelegatedCashupApi } from './bar-local/hposDelegatedCashupApi.js'
import { useSelfHealingRetry } from '../../utils/selfHealingRetry'
import { createLocalHposDrawerApi } from './bar-local/hposDrawerApi.js'
import { createBarLocalWorkforceAttendanceApi } from '../restaurant/barLocalWorkforceAttendanceApi.js'
import { createLocalHposTillApi } from './bar-local/nativeTillApi.js'

/** @typedef {{message?: string}} SharedShiftCaughtErrorReadView */
// Expected UI read views below do not claim runtime validation of cloud IPC rows.
/** @typedef {{id: string, name?: string|null, email?: string|null, has_pin?: boolean, status?: string|null}} SharedShiftStaffReadView */
/** @typedef {{id: string, staff_user_id: string, staff_name?: string|null, outlet_id?: string|null, version?: number, attendance_id?: string|null}} SharedShiftAttendanceReadView */
/** @typedef {{id: string, name?: string|null, cash_model?: string|null}} SharedShiftOutletReadView */
/** @typedef {{id: string, outlet_id?: string|null, version?: number, attendance_id?: string|null}} SharedShiftPosReadView */
/** @typedef {{status?: string|null, review_notes?: string|null, counted_by_method?: {cash?: unknown}|null, idempotency_key?: string|null}} SharedShiftCashupSubmissionReadView */
/** @typedef {{shift_id: string, staff_id: string, shift_version: number, display_name: string, attendance_id?: string|null}} DelegatedCashupCandidateReadView */
/** @typedef {{kind: 'operation', operation_id: string, target_staff_id: string, payload: {shift_id: string, expected_shift_version: number, counted_cash: string, approval_id?: string|null, attendance_id?: string|null, notes?: unknown}}} DelegatedCashupRecoveryReadView */
/** @typedef {{key: string, command: 'drawer.period.handover', operation_id: string, target_staff_id?: string|null, payload: {shift_id: string, expected_shift_version: number, counted_cash: string, approval_id?: string|null, attendance_id?: string|null, notes?: unknown}}} SharedDrawerHandoverRecoveryReadView */

// Combined shared-terminal screen: Clock in/out (HposAttendanceKiosk) +
// Staff cash-up (HposSharedCashup) in one place with one name + one PIN.
//
// Financial rules preserved:
// - Blind count: the operator never sees the expected drawer total or variance.
// - Same authoritative RPCs + same stable idempotency keys as the two
//   separate pages (no new business model, no new queue contract).
// - Clock-out with an open Till shift still requires a submitted/approved
//   cash-up; the server + offline domain enforce this. The UI only offers
//   "clock out without cash-up" when no open Till shift was found.
export default function HposSharedShiftClose() {
  const { settings } = useSettings()
  return <CloudHposSharedShiftClose localAuthority={settings?.authority_mode === 'bar_local'} />
}

function CloudHposSharedShiftClose({ localAuthority = false }) {
  const { user } = useAuth()
  const { settings } = useSettings()
  const access = useAccess()
  const workforceEnabled = Array.isArray(access?.entitlement?.enterprise_addons)
    && access.entitlement.enterprise_addons.includes('bar_accounting_workforce')
  const canManageAttendance = localAuthority && workforceEnabled && canAccessCapability(access, 'staff.manage')
  const canRepairAttendance = canManageAttendance
  const canSelfAttendance = localAuthority && canAccessCapability(access, 'pos.view')
  const canDelegateCashup = canAccessCapability(access, 'pos.cashup')
  const barOnly = isBarOnlyMode(settings)
  const lodgeId = user?.lodge_id || ''
  const managerActorId = user?.id || ''
  const operatorScopeKey = JSON.stringify([localAuthority ? 'bar_local' : 'cloud', settings?.business_id || settings?.businessId || settings?.id || settings?.lodge_id || user?.lodge_id || '', settings?.outlet_id || '', user?.id || '', settings?.device_id || ''])
  const operatorScopeRef = useRef(operatorScopeKey)
  operatorScopeRef.current = operatorScopeKey
  const clearedOperatorScopeRef = useRef(operatorScopeKey)
  const refreshRequestRef = useRef(0)
  const localApiState = useMemo(() => {
    if (!localAuthority) return { api: null, error: '' }
    try {
      return { api: createDelegatedCashupApi(window.api?.barLocal, {
        businessId: settings?.lodge_id || user?.lodge_id || '', outletId: settings?.outlet_id || '', actorId: user?.id || '',
      }), error: '' }
    } catch (cause) {
      return { api: null, error: (/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (cause))?.message || 'The local manager session and outlet are not ready.' }
    }
  }, [localAuthority, settings?.lodge_id, settings?.outlet_id, user?.id, user?.lodge_id])
  const localApi = localApiState.api
  const localDrawerApiState = useMemo(() => {
    if (!localAuthority) return { api: null, error: '' }
    try {
      return { api: createLocalHposDrawerApi(window.api?.barLocal, {
        businessId: settings?.lodge_id || user?.lodge_id || '',
        outletId: settings?.outlet_id || '',
        actorId: user?.id || '',
        deviceId: settings?.device_id || '',
      }), error: '' }
    } catch (cause) {
      return { api: null, error: (/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (cause))?.message || 'The local shared drawer is not ready.' }
    }
  }, [localAuthority, settings?.lodge_id, settings?.outlet_id, settings?.device_id, user?.id, user?.lodge_id])
  const localDrawerApi = localDrawerApiState.api
  const localAttendanceApiState = useMemo(() => {
    if (!localAuthority) return { api: null, error: '' }
    try {
      return { api: createBarLocalWorkforceAttendanceApi(window.api?.barLocal, {
        businessId: settings?.lodge_id || user?.lodge_id || '', outletId: settings?.outlet_id || '', staffId: user?.id || ''
      }), error: '' }
    } catch (cause) {
      return { api: null, error: (/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (cause))?.message || 'The local attendance authority is not ready.' }
    }
  }, [localAuthority, settings?.lodge_id, settings?.outlet_id, user?.id, user?.lodge_id])
  const localAttendanceApi = localAttendanceApiState.api
  // The ordinary staff roster is available to a base Bar session. Attendance
  // repair and its broader workforce data remain separately capability gated.
  const localRosterApi = useMemo(() => localAuthority
    ? createLocalHposTillApi(window.api?.barLocal, user) : null, [localAuthority, user])

  const [selfShifts, setSelfShifts] = useState(/** @type {{id:string,staff_id:string}[]} */ ([]))
  const [selfPending, setSelfPending] = useState(/** @type {any} */ (null))
  const [selfStatus, setSelfStatus] = useState('loading')
  const [selfError, setSelfError] = useState('')
  const [selfPin, setSelfPin] = useState('')
  const [selfBusy, setSelfBusy] = useState(false)
  const selfRequestRef = useRef(0)

  const [staff, setStaff] = useState(/** @type {SharedShiftStaffReadView[]} */ ([]))
  const [handoverStaff, setHandoverStaff] = useState(/** @type {SharedShiftStaffReadView[]} */ ([]))
  const [shifts, setShifts] = useState(/** @type {SharedShiftAttendanceReadView[]} */ ([]))
  const [outlets, setOutlets] = useState(/** @type {SharedShiftOutletReadView[]} */ ([]))
  const [drawerOutletPick, setDrawerOutletPick] = useState('')
  // Single scrolling page: clock in/out + personal cash-up on top, shared
  // drawer below when the outlet counts one drawer. No tabs — one PIN in the
  // header proves clock-out and cash-up; drawer moves ask for the operator
  // PIN on the drawer card itself.
  const [staffId, setStaffId] = useState('')
  const [pin, setPin] = useState('')
  const [role, setRole] = useState(barOnly ? 'bar' : 'waiter')
  const [hours, setHours] = useState('8')
  const [posShift, setPosShift] = useState(/** @type {SharedShiftPosReadView|null} */ (null))
  const [submission, setSubmission] = useState(/** @type {SharedShiftCashupSubmissionReadView|null} */ (null))
  const [delegatedRecovery, setDelegatedRecovery] = useState(/** @type {DelegatedCashupRecoveryReadView|null} */ (null))
  const [drawerHandoverRecoveries, setDrawerHandoverRecoveries] = useState(/** @type {SharedDrawerHandoverRecoveryReadView[]} */ ([]))
  const [recoveryStaff, setRecoveryStaff] = useState(/** @type {{id:string,name:string}[]} */ ([]))
  const [handoverRecoveryStaffIds, setHandoverRecoveryStaffIds] = useState(/** @type {Record<string,string>} */ ({}))
  const [strandedRows,setStrandedRows]=useState(/** @type {Array<Record<string, unknown>>} */ ([]))
  const [strandedState,setStrandedState]=useState('')
  const [repairReasons,setRepairReasons]=useState(/** @type {Record<string,string>} */ ({}))
  const [repairTimes,setRepairTimes]=useState(/** @type {Record<string,string>} */ ({}))
  const [repairPin,setRepairPin]=useState('')
  const [repairBusyId,setRepairBusyId]=useState(/** @type {string|null} */ (null))
  const [cash, setCash] = useState('')
  const [resolvingShift, setResolvingShift] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Errors render above the card; the action buttons sit below it, so a new
  // error would otherwise stay hidden off-screen. Bring it to the user.
  const errorAnchorRef = useRef(/** @type {HTMLDivElement|null} */ (null))
  useEffect(() => {
    if (!error || !errorAnchorRef.current) return
    try {
      errorAnchorRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } catch {
      /* scroll is best-effort; focus below still moves assistive tech */
    }
    try {
      errorAnchorRef.current.focus?.({ preventScroll: true })
    } catch {
      /* older shells ignore focus options */
    }
  }, [error])

  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestRef.current
    const requestScopeKey = operatorScopeKey
    const isCurrentRequest = () => requestId === refreshRequestRef.current && requestScopeKey === operatorScopeRef.current
    setLoading(true)
    setError('')
    try {
      if (localAuthority) {
        if (!localApi || !localDrawerApi || (canRepairAttendance && !localAttendanceApi)) {
          throw new Error(localApiState.error || localDrawerApiState.error || localAttendanceApiState.error || 'The local handover is not ready. Sign in again and refresh.')
        }
        // candidates() and read() validate the local scope and each consumed field before resolving.
        const [candidates, saved, handovers, workforce, roster] = await Promise.all([
          /** @type {Promise<DelegatedCashupCandidateReadView[]>} */ (canDelegateCashup ? localApi.candidates() : Promise.resolve([])),
          /** @type {Promise<DelegatedCashupRecoveryReadView|null>} */ (localApi.read()),
          /** @type {Promise<SharedDrawerHandoverRecoveryReadView[]>} */ (localDrawerApi.listHandoverRecoveries()),
          /** @type {Promise<any>} */ (canRepairAttendance && localAttendanceApi ? localAttendanceApi.load(window.localStorage) : Promise.resolve(null)),
          localRosterApi ? localRosterApi.pos.getStaff().then(
            (rows) => ({ rows, error: '' }),
            (cause) => ({ rows: [], error: cause?.message || 'Could not verify the local staff roster. Refresh to retry.' }),
          ) : Promise.resolve({ rows: [], error: 'The local staff roster is unavailable. Refresh to retry.' }),
        ])
        if (!isCurrentRequest()) return
        const byShift = new Map(candidates.map((row) => [String(row.shift_id).toLowerCase(), row]))
        if (saved && !byShift.has(String(saved.payload.shift_id).toLowerCase())) {
          byShift.set(String(saved.payload.shift_id).toLowerCase(), {
            shift_id: saved.payload.shift_id, staff_id: saved.target_staff_id,
            shift_version: saved.payload.expected_shift_version, display_name: 'Previously selected staff member',
          })
        }
        const rows = [...byShift.values()]
        // The Staff member dropdown uses the existing local staff roster; the
        // handover dropdown keeps only staff with an open Till shift.
        setHandoverStaff(rows.map((row) => ({ id: row.staff_id, name: row.display_name })))
        setStaff(roster.rows.map((row) => ({ ...row, has_pin: true })))
        if (roster.error) setError(roster.error)
        setShifts(rows.map((row) => ({ id: row.shift_id, staff_user_id: row.staff_id, staff_name: row.display_name,
          version: row.shift_version, attendance_id: row.attendance_id || null, outlet_id: settings?.outlet_id || '' })))
        setOutlets([{ id: settings?.outlet_id || '', name: settings?.outlet_name || 'Bar outlet', cash_model: settings?.cash_model || null }])
        setDelegatedRecovery(saved)
        setDrawerHandoverRecoveries(handovers)
        setRecoveryStaff(Array.isArray(workforce?.staff) ? workforce.staff.map((row) => ({ id: row.id, name: row.name })) : [])
        // Stranded attendance diagnostic (R08): independent read; failure
        // here never blocks the handover list above.
        if (canRepairAttendance) {
          try {
            const strandedResult = await window.api.barLocal.query('workforce.attendance.stranded', {})
            if (isCurrentRequest() && strandedResult?.complete === true && Array.isArray(strandedResult.data)) {
              setStrandedRows(strandedResult.data); setStrandedState('ok')
            } else if (isCurrentRequest()) setStrandedState('failed')
          } catch { if (isCurrentRequest()) setStrandedState('failed') }
        } else setStrandedState('denied')
        setSubmission(null)
        setSubmitted(false)
        setCash(saved?.payload?.counted_cash == null ? '' : String(saved.payload.counted_cash))
        setStaffId((current) => saved?.target_staff_id || (rows.some((row) => row.staff_id === current) ? current : ''))
        return
      }
      const [staffRows, shiftRows, outletRows] = await Promise.all([
        window.api?.pos?.getStaff?.() || [],
        window.api?.pos?.getActiveShifts?.() || [],
        window.api?.outlets?.getAll?.().catch(() => []) || [],
      ])
      if (!isCurrentRequest()) return
      const activeStaff = (Array.isArray(staffRows) ? staffRows : []).filter(
        (row) => !['suspended', 'inactive'].includes(String(row.status || 'active').toLowerCase()),
      )
      setStaff(activeStaff)
      setHandoverStaff(activeStaff)
      setShifts(Array.isArray(shiftRows) ? shiftRows : [])
      setOutlets(Array.isArray(outletRows) ? outletRows : [])
    } catch (loadError) {
      if (!isCurrentRequest()) return
      if (localAuthority) {
        // Do not leave stale Till candidates and shift versions available for
        // another handover after any scoped local read fails. Saved recovery
        // records remain visible and are not cleared here.
        setStaff([]); setHandoverStaff([]); setShifts([]); setOutlets([])
        setPosShift(null); setSubmission(null); setSubmitted(false)
        setDrawerPeriod(undefined)
      }
      setError((/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (loadError))?.message || 'Could not load the shared shift screen.')
    } finally {
      if (isCurrentRequest()) setLoading(false)
    }
  }, [localAuthority, operatorScopeKey, localApi, localApiState.error, localDrawerApi, localDrawerApiState.error, localAttendanceApi, localAttendanceApiState.error, localRosterApi, settings?.cash_model, settings?.outlet_id, settings?.outlet_name, canDelegateCashup, canRepairAttendance])

  useEffect(() => {
    if (clearedOperatorScopeRef.current === operatorScopeKey) return
    clearedOperatorScopeRef.current = operatorScopeKey
    setStaff([]); setHandoverStaff([]); setShifts([]); setOutlets([]); setStaffId(''); setPin(''); setCash('')
    setPosShift(null); setSubmission(null); setDelegatedRecovery(null); setDrawerHandoverRecoveries([])
    setRecoveryStaff([]); setHandoverRecoveryStaffIds({}); setDrawerOutletPick('')
    setSubmitted(false); setResolvingShift(false); setError(''); setNotice(''); setDrawerPeriod(undefined)
  }, [operatorScopeKey])
  const refreshSelfAttendance = useCallback(async () => {
    const requestId = ++selfRequestRef.current
    const scope = operatorScopeKey
    const current = () => requestId === selfRequestRef.current && scope === operatorScopeRef.current
    if (!canSelfAttendance) return
    if (!localAttendanceApi) {
      setSelfShifts([]); setSelfPending(null); setSelfStatus('error')
      setSelfError(localAttendanceApiState.error || 'Your local attendance session is unavailable. Sign in again and refresh.')
      return
    }
    setSelfStatus('loading')
    setSelfError('')
    try {
      const result = await localAttendanceApi.loadSelf(window.localStorage)
      if (!current()) return
      if (result.shifts.length > 1) throw new Error('Your attendance has multiple open records. Ask a manager to review it.')
      setSelfShifts(result.shifts)
      setSelfPending(result.pending)
      setSelfStatus('ready')
    } catch (error) {
      if (!current()) return
      setSelfShifts([]); setSelfPending(null); setSelfStatus('error')
      setSelfError(/** @type {any} */ (error)?.message || 'Your attendance could not be checked. Refresh to retry.')
    }
  }, [canSelfAttendance, localAttendanceApi, localAttendanceApiState.error, operatorScopeKey])
  const refreshAll = useCallback(() => {
    void refresh()
    void refreshSelfAttendance()
  }, [refresh, refreshSelfAttendance])
  useEffect(() => {
    setSelfShifts([]); setSelfPending(null); setSelfPin(''); setSelfBusy(false); setSelfStatus('loading'); setSelfError('')
    void refreshSelfAttendance()
    return () => { ++selfRequestRef.current }
  }, [refreshSelfAttendance])
  useEffect(() => { refresh() }, [refresh])

  // Self-heal a failed first load until the operator starts interacting
  // (refresh rewrites cash/member state once they do).
  useSelfHealingRetry({ active: Boolean(error) && !saving && !staffId && !pin && !cash, retry: () => refresh() })

  // Cash model of the operator's outlet. Shared drawers reconcile
  // collectively below; personal outlets keep the personal cash-up above.
  // Unknown models stay unavailable; they must never be treated as personal.
  const [outletCashModel, setOutletCashModel] = useState(/** @type {'shared_drawer'|'personal_bank'|null} */ (null))
  useEffect(() => {
    let active = true
    if (localAuthority) {
      setOutletCashModel(settings?.cash_model === 'shared_drawer' ? 'shared_drawer' : settings?.cash_model === 'personal_bank' ? 'personal_bank' : null)
      return () => { active = false }
    }
    if (!posShift?.outlet_id) { setOutletCashModel(null); return undefined }
    window.api?.outlets?.getAll?.().then((rows) => {
      if (!active) return
      const found = (Array.isArray(rows) ? rows : []).find((row) => String(row.id) === String(posShift.outlet_id))
      setOutletCashModel(found?.cash_model === 'shared_drawer' ? 'shared_drawer' : found?.cash_model === 'personal_bank' || found?.cash_model === 'personal' ? 'personal_bank' : null)
    }).catch(() => { if (active) setOutletCashModel(null) })
    return () => { active = false }
  }, [localAuthority, settings?.cash_model, posShift?.outlet_id])

  const member = useMemo(() => [...staff, ...handoverStaff].find((row) => row.id === staffId) || null, [staff, handoverStaff, staffId])
  const activeShift = useMemo(() => shifts.find((row) => row.staff_user_id === staffId) || null, [shifts, staffId])
  // Drawer outlet without a Till shift: the drawer is per-outlet, so the Till
  // shift was only ever outlet context. One outlet resolves itself; several
  // get a picker. Shared model only — personal outlets keep the no-till
  // clock-out path unchanged, and a failed outlet read hides the card.
  const drawerOutletId = (!posShift && outlets.length === 1 ? outlets[0]?.id || '' : (!posShift ? drawerOutletPick : ''))
    || (localAuthority ? settings?.outlet_id || '' : '')
    || ''
  const drawerOutlet = useMemo(() => outlets.find((row) => String(row?.id || '') === String(drawerOutletId || '')) || null, [outlets, drawerOutletId])
  const showDrawerWithoutTill = Boolean(activeShift && !resolvingShift && !posShift && drawerOutletId && drawerOutlet?.cash_model === 'shared_drawer')
  // Single flow per outlet: the drawer exists only for shared outlets. The
  // no-Till branch must also prove the shared model — otherwise a personal
  // outlet grows a second "Shared drawer" flow next to its cash-up.
  const drawerOutletCashModel = drawerOutlet?.cash_model === 'shared_drawer' ? 'shared_drawer' : drawerOutlet?.cash_model === 'personal_bank' || drawerOutlet?.cash_model === 'personal' ? 'personal_bank' : null
  // The clock-in notice renders at the top while the drawer card sits below
  // the fold on small terminals: bring the card to the operator exactly once
  // when it appears, the same pattern as the error anchor above.
  const drawerAnchorRef = useRef(/** @type {HTMLDivElement|null} */ (null))
  const drawerWasVisibleRef = useRef(false)
  const drawerPromptedRef = useRef(false)
  // Drawer period for the scroll gate: undefined = not checked / unknown
  // (stay at clock-out), null = confirmed no open period (needs opening,
  // scroll once to the open prompt), object = period exists (already opened
  // or in review, stay at clock-out). The drawer card itself is always shown
  // below when the outlet counts one drawer — no tabs to hunt.
  const [drawerPeriod, setDrawerPeriod] = useState(/** @type {unknown} */ (undefined))
  const drawerVisible = Boolean(member && activeShift && !resolvingShift && ((posShift && outletCashModel === 'shared_drawer') || showDrawerWithoutTill))
  // The local handover owns an open Till shift and a shared-drawer outlet from
  // the signed-in session; expose the movement card there too, with a direct
  // settings.outlet_id fallback when no cloud outlet list is available.
  const localDrawerOutletId = posShift?.outlet_id || drawerOutletId || settings?.outlet_id || ''
  // First-day reachable: a verified shared-drawer outlet shows the drawer card
  // even with no Till-shift candidate yet, so the first opener can count the
  // float and open the period from this page.
  const localDrawerVisible = Boolean(localAuthority && !resolvingShift && (
    (member && activeShift && ((posShift && outletCashModel === 'shared_drawer') || showDrawerWithoutTill))
    || (settings?.cash_model === 'shared_drawer' && localDrawerOutletId)
  ))
  useEffect(() => {
    let active = true
    if (localAuthority) {
      if (!localDrawerVisible) { setDrawerPeriod(undefined); return () => { active = false } }
      localDrawerApi?.read().then((result) => {
        if (active) setDrawerPeriod(result?.period || null)
      }).catch(() => { if (active) setDrawerPeriod(undefined) })
      return () => { active = false }
    }
    if (!showDrawerWithoutTill) {
      if (active) setDrawerPeriod(undefined)
      return () => { active = false }
    }
    window.api?.pos?.getDrawerPeriodState?.(drawerOutletId)?.then((result) => {
      if (!active) return
      if (!result?.success) { setDrawerPeriod(undefined); return }
      setDrawerPeriod(result?.period || null)
    }).catch(() => { if (active) setDrawerPeriod(undefined) })
    return () => { active = false }
  }, [localAuthority, showDrawerWithoutTill, drawerOutletId, staffId, localDrawerVisible, localDrawerApi])
  useEffect(() => {
    // First opener scrolls once to the drawer open prompt — but only when the
    // drawer still needs opening. When the drawer is already open (or in
    // review) the clock-in stays at the top so a seller is never yanked to
    // Record movement. Unknown drawer state fails closed to clock-out.
    if (!(showDrawerWithoutTill && drawerPeriod === null)) {
      if (!showDrawerWithoutTill) drawerWasVisibleRef.current = false
      return undefined
    }
    if (drawerWasVisibleRef.current || drawerPromptedRef.current) return undefined
    const timer = setTimeout(() => {
      drawerWasVisibleRef.current = true
      drawerPromptedRef.current = true
      if (!drawerAnchorRef.current) return
      try {
        drawerAnchorRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
      } catch {
        /* scroll is best-effort; focus below still moves assistive tech */
      }
      try {
        drawerAnchorRef.current.focus?.({ preventScroll: true })
      } catch {
        /* older shells ignore focus options */
      }
    }, 500)
    return () => clearTimeout(timer)
  }, [showDrawerWithoutTill, drawerPeriod])

  // Resolve the open Till shift + existing cash-up whenever the person changes.
  useEffect(() => {
    let active = true
    setPosShift(null)
    setSubmission(null)
    setSubmitted(false)
    setCash(localAuthority && delegatedRecovery ? String(delegatedRecovery.payload.counted_cash) : '')
    setResolvingShift(Boolean(staffId && activeShift))
    if (!staffId || !activeShift) {
      setResolvingShift(false)
      return () => { active = false }
    }
    ;(async () => {
      try {
        if (localAuthority) {
          setPosShift({ ...activeShift, outlet_id: settings?.outlet_id || '' })
          setSubmission(delegatedRecovery ? { status: 'pending_local' } : null)
          setSubmitted(false)
          if (delegatedRecovery) setCash(String(delegatedRecovery.payload.counted_cash))
          return
        }
        const shift = await window.api?.pos?.getStaffOpenShift?.(staffId)
        if (!active) return
        setPosShift(shift || null)
        if (shift) {
          const existing = await window.api?.pos?.getStaffCashupSubmission?.(shift.id)
          if (!active) return
          const existingSubmission = existing?.submission || null
          setSubmission(existingSubmission)
          setSubmitted(['submitted', 'approved'].includes(existingSubmission?.status))
          if (['submitted', 'approved'].includes(existingSubmission?.status)) {
            clearCashupSubmissionRound({ lodgeId, shiftId: shift.id, actorId: managerActorId, submissionType: 'shared_terminal' })
          }
          setCash(String(existingSubmission?.counted_by_method?.cash ?? ''))
          if (existingSubmission?.status === 'rejected') {
            setNotice(`Cash-up returned for correction. Manager note: ${existingSubmission.review_notes || 'No note was recorded.'}`)
          }
        }
      } catch (shiftError) {
        if (active) setError((/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (shiftError))?.message || 'Could not load this Till shift.')
      } finally {
        if (active) setResolvingShift(false)
      }
    })()
    return () => { active = false }
  }, [localAuthority, staffId, activeShift, delegatedRecovery, settings?.outlet_id, lodgeId, managerActorId])

  /** @param {string} nextId */
  const pickStaff = (nextId) => {
    setStaffId(nextId)
    setPin('')
    setError('')
    setNotice('')
    setDrawerPeriod(undefined)
    drawerWasVisibleRef.current = false
    drawerPromptedRef.current = false
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const clockIn = async (event) => {
    event?.preventDefault?.()
    if (!member) { setError('Choose your name before continuing.'); return }
    if (!pin.trim()) { setError('Enter your private Staff PIN.'); return }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      if (localAuthority) {
        if (!localAttendanceApi) throw new Error(localAttendanceApiState.error || 'The local attendance authority is not ready. Sign in again and refresh.')
        const result = await localAttendanceApi.clockIn(window.localStorage, member.id, {
          pin, role, expectedHours: hours
        })
        if (result?.ok === false) throw new Error(result?.error?.message || 'The local authority refused this clock-in.')
        setNotice(`${member.name || member.email || 'Staff member'} is clocked in on this local outlet.`)
        setPin('')
        await refresh()
        return
      }
      const keyName = `hpos:pending-attendance:${member.id}:clock-in`
      const operationKey = localStorage.getItem(keyName) || crypto.randomUUID()
      localStorage.setItem(keyName, operationKey)
      const result = await window.api?.pos?.clockInStaffWithAttendancePin?.({
        staff_user_id: member.id,
        pin,
        role,
        expected_hours: Number(hours || 0) || null,
        idempotency_key: operationKey,
      })
      if (!result?.success) throw new Error(result?.error || 'Attendance could not be recorded.')
      localStorage.removeItem(keyName)
      setNotice(`${member.name || member.email || 'Staff member'} is clocked in.`)
      setPin('')
      // Keep the person selected: the first person on shift drops straight
      // into their closing view (and the drawer card) instead of picking
      // their name a second time. The PIN is still cleared — clock-out,
      // cash-up and movements all re-prove with it — so a selected-but-idle
      // terminal cannot move money or close anyone out.
      await refresh()
    } catch (clockInError) {
      setError((/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (clockInError))?.message || 'Attendance could not be recorded.')
    } finally {
      setSaving(false)
    }
  }

  /** @param {Record<string, unknown>} row */
  const submitRepair = async (row) => {
    const attendanceId = String(row.attendance_id || '')
    const reason = String(repairReasons[attendanceId] || '').trim()
    if (reason.length < 10) { setError('Enter a correction reason of at least 10 characters explaining the evidence.'); return }
    if (!/^\d{4,12}$/.test(repairPin)) { setError('Enter a different authorised manager PIN to approve this repair.'); return }
    const confirmedRaw = repairTimes[attendanceId] || String(row.shift_closed_at || '').slice(0, 16)
    const confirmed = new Date(confirmedRaw)
    if (Number.isNaN(confirmed.getTime())) { setError('Enter a valid confirmed clock-out time.'); return }
    setRepairBusyId(attendanceId); setError(''); setNotice('')
    try {
      const operationId = window.crypto?.randomUUID?.()
      if (!operationId) throw new Error('A safe approval reference could not be created. The attendance stays open.')
      const payload = { attendance_id: attendanceId, confirmed_clocked_out_at: confirmed.toISOString(), reason }
      const proof = await window.api.barLocal.requestApprovalForCommand({
        command: 'workforce.attendance.repair_clock_out', payload, pin: repairPin, operation_id: operationId,
      })
      if (!proof?.approval_id) throw new Error('Manager approval was not confirmed. The attendance stays open.')
      const result = await window.api.barLocal.command({
        command: 'workforce.attendance.repair_clock_out', operation_id: operationId,
        payload: { ...payload, approval_id: proof.approval_id },
      })
      if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The repair was not confirmed by the local authority. The attendance stays open.')
      setRepairPin('')
      setNotice(`Attendance for ${String(row.staff_name || 'staff member')} repaired and closed at the confirmed time. The original handover and count are unchanged; payroll was not edited.`)
      await refresh()
    } catch (repairError) {
      setError(/** @type {any} */ (repairError)?.message || 'The repair could not be confirmed.')
    } finally { setRepairBusyId(null) }
  }

  /** @param {boolean} [clockOutAttendance] */
  const submitCashup = async (clockOutAttendance) => {
    if (localAuthority) {
      // One derived intent (R08): when the verified candidate carries an
      // open attendance, every entry point (button, Enter, touch) submits
      // the paired handover+clock-out. The server also refuses an
      // attendance-less handover while attendance is open.
      const linkedAttendanceId = posShift?.attendance_id || null
      const withAttendance = clockOutAttendance ?? Boolean(linkedAttendanceId)
      if (outletCashModel === 'shared_drawer' && drawerHandoverRecoveries.length) {
        setError('Resolve the saved shared-drawer handover below before starting another Till handover.')
        return
      }
      if (!posShift?.id || saving || loading) return
      if (outletCashModel === 'shared_drawer') {
        if (!localDrawerApi) { setError(localDrawerApiState.error || 'The local shared drawer is not ready. Sign in again and refresh.'); return }
        if (!pin || cash === '') return
        setSaving(true)
        setError('')
        setNotice('')
        try {
          await localDrawerApi.handoverShift({
            shiftId: posShift.id,
            shiftVersion: posShift.version,
            countedCash: cash,
            notes: null,
            operatorStaffId: staffId,
            attendanceId: withAttendance ? linkedAttendanceId : null,
            pin,
          })
          setPin('')
          setCash('')
          setSubmitted(true)
          setNotice(withAttendance
            ? 'The Till shift, blind shared-drawer count and attendance clock-out were confirmed together in the original operation.'
            : 'The Till shift is closed and the blind shared-drawer count was recorded. The shared drawer stays open for the next operator; a manager reviews it in Cash & close.')
          await refresh()
        } catch (submitError) {
          setPin('')
          try { await refresh() } catch { /* keep the unresolved operation message visible */ }
          setError((/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (submitError))?.message || 'The local shared-drawer handover is not confirmed. Retry the saved handover with its original details.')
        } finally { setSaving(false) }
        return
      }
      if (outletCashModel !== 'personal_bank') { setError('The local cash model could not be confirmed. Refresh before handing over a shift.'); return }
      if (!localApi) { setError(localApiState.error || 'The local handover is not ready. Sign in again and refresh.'); return }
      if (!delegatedRecovery && (!pin || cash === '')) return
      setSaving(true)
      setError('')
      setNotice('')
      try {
        const record = delegatedRecovery || await localApi.prepare(
          { staff_id: staffId, shift_id: posShift.id, shift_version: posShift.version }, cash, { clockOut: withAttendance === true },
        )
        setDelegatedRecovery(record)
        const result = await localApi.submit(pin, () => setPin(''))
        setDelegatedRecovery(null)
        setPin('')
        setNotice(record.payload.attendance_id ? 'The cash-up, Till shift close and attendance clock-out were confirmed together. The local manager can review the blind count in Cash-ups.' : 'The blind cash count is recorded locally and the Till shift is closed. Attendance is unchanged; use Team to clock out.')
        await refresh()
        return result
      } catch (submitError) {
        setPin('')
        setError((/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (submitError))?.message || 'The local handover is not confirmed. Retry the saved operation.')
        try { setDelegatedRecovery(/** @type {DelegatedCashupRecoveryReadView|null} */ (await localApi.read())) } catch { /* keep the visible recovery state until the store can be read */ }
      } finally { setSaving(false) }
      return
    }
    if (!posShift?.id || !pin || cash === '') return
    setSaving(true)
    setError('')
    try {
      const submissionPayload = {
        shift_id: posShift.id,
        counted_by_method: { cash: Number(cash) },
        actor_id: managerActorId || null,
        operator_id: staffId || null,
        submission_type: 'shared_terminal',
      }
      const round = getCashupSubmissionRound({
        lodgeId,
        shiftId: posShift.id,
        actorId: managerActorId,
        operatorId: staffId,
        submissionType: 'shared_terminal',
        payload: submissionPayload,
        serverStatus: submission?.status,
        serverIdempotencyKey: submission?.idempotency_key,
      })
      if (round.conflict || !round.durable || !round.round) {
        throw new Error(round.error || 'The cash-up round was not durably saved. The server call was not sent.')
      }
      const replayPayload = round.round.payload || submissionPayload
      const result = await window.api?.pos?.submitCashupWithAttendancePin?.({
        ...replayPayload,
        pin,
        idempotency_key: round.round.idempotencyKey,
      })
      if (!result?.success) throw new Error(result?.error || 'Could not submit cash-up.')
      clearCashupSubmissionRound({ lodgeId, shiftId: posShift.id, actorId: managerActorId, submissionType: 'shared_terminal' })
      setSubmitted(true)
      setNotice(result?.offline
        ? 'Cash-up is saved on this device and queued. Staff can clock out; manager review is provisional until sync.'
        : 'Cash-up submitted. The staff member can now clock out with the same PIN; manager review happens later.')
    } catch (submitError) {
      setError((/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (submitError))?.message || 'Could not submit cash-up.')
    } finally {
      setSaving(false)
    }
  }

  const retrySharedDrawerHandover = async (record) => {
    if (!localDrawerApi || saving) return
    const targetStaffId = String(record?.target_staff_id || handoverRecoveryStaffIds[record?.key] || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetStaffId)) {
      setError('Select the original operator for this saved handover before retrying it.')
      return
    }
    if (!record?.payload?.approval_id && !/^\d{4,12}$/.test(pin.trim())) {
      setError('The original operator must enter their 4–12 digit Staff PIN to approve this same handover.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await localDrawerApi.recoverSavedAction({ key: record.key, pin: pin.trim(), approverStaffId: targetStaffId })
      if (!result?.success) throw new Error('The local service did not confirm the saved handover.')
      setNotice('The original shared-drawer handover was confirmed using its saved operation ID.')
      await refresh()
    } catch (recoveryError) {
      try { await refresh() } catch { /* retain the unresolved handover notice */ }
      setError((/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (recoveryError))?.message || 'The saved handover remains unresolved. Keep its original details and retry it.')
    } finally {
      setPin('')
      setSaving(false)
    }
  }

  const recordSelfAttendance = async () => {
    if (!localAttendanceApi || !canSelfAttendance || selfBusy || selfStatus !== 'ready') return
    const scope = operatorScopeKey
    const current = () => scope === operatorScopeRef.current
    const ownCommand = selfPending?.command === 'workforce.attendance.self.clock.in'
      || selfPending?.command === 'workforce.attendance.self.clock.out'
    if (selfPending && !ownCommand) { setSelfError('Resolve the saved attendance operation in its original workflow first.'); return }
    if ((!selfPending || !selfPending.payload?.approval_id) && !/^\d{4,12}$/.test(selfPin)) {
      setSelfError('Enter your own 4–12 digit Staff PIN.'); return
    }
    setSelfBusy(true); setSelfError('')
    try {
      if (selfPending) await localAttendanceApi.retry(window.localStorage, { pin: selfPin })
      else if (selfShifts[0]) await localAttendanceApi.clockOutSelf(window.localStorage, selfShifts[0].id, { pin: selfPin })
      else await localAttendanceApi.clockInSelf(window.localStorage, { pin: selfPin })
      if (!current()) return
      setSelfPin('')
      await refreshSelfAttendance()
      if (current()) setNotice('Your attendance was confirmed on this local outlet.')
    } catch (error) {
      if (!current()) return
      setSelfPin('')
      const message = /** @type {any} */ (error)?.message || 'Your attendance could not be confirmed. Refresh before retrying.'
      await refreshSelfAttendance()
      if (current()) setSelfError(message)
    } finally { if (current()) setSelfBusy(false) }
  }

  const clockOut = async () => {
    if (!activeShift?.id || !pin) return
    setSaving(true)
    setError('')
    try {
      const keyName = `hpos:pending-attendance:${staffId}:clock-out:${activeShift.id}`
      const operationKey = localStorage.getItem(keyName) || crypto.randomUUID()
      localStorage.setItem(keyName, operationKey)
      const result = await window.api?.pos?.clockOutStaffWithAttendancePin?.({
        shiftId: activeShift.id,
        pin,
        idempotency_key: operationKey,
      })
      if (!result?.success) throw new Error(result?.error || 'Could not clock out.')
      localStorage.removeItem(keyName)
      setNotice(`${member?.name || member?.email || 'Staff member'} is clocked out.${posShift ? ' Their cash-up awaits manager review.' : ''}`)
      setStaffId('')
      setPin('')
      setSubmitted(false)
      await refresh()
    } catch (clockOutError) {
      setError((/** @type {SharedShiftCaughtErrorReadView|null|undefined} */ (clockOutError))?.message || 'Could not clock out.')
    } finally {
      setSaving(false)
    }
  }

  // Existing Staff member dropdown + Clock in form, shared by the local and
  // hosted branches so both read the active staff roster from their authority.
  const clockInCard = <section className="hpos-attendance-card">
    <header>
      <span>{activeShift ? <WalletCards size={24} /> : <Users size={24} />}</span>
      <div>
        <p>Manager-assisted attendance</p>
        <h2>{member ? (activeShift ? `Closing ${member.name || member.email}` : `Clocking in ${member.name || member.email}`) : 'Choose a staff member'}</h2>
      </div>
      {activeShift && <HposStatusBadge tone="success">Currently on shift</HposStatusBadge>}
    </header>
    <form onSubmit={activeShift ? (event) => event.preventDefault() : clockIn}>
      <label>
        <span>Staff member</span>
        <select value={staffId} onChange={(event) => pickStaff(event.target.value)} disabled={loading || saving} aria-busy={loading}>
          <option value="">{loading ? 'Loading team…' : 'Choose staff member'}</option>
          {staff.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name || row.email}{row.has_pin ? '' : ' · PIN setup required'}
            </option>
          ))}
        </select>
      </label>
      {member && (
        <label className="hpos-attendance-pin">
          <span><ShieldCheck size={17} /> {activeShift ? 'Staff PIN' : 'Private Staff PIN'}</span>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={pin}
            onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 12))}
            placeholder={activeShift ? 'Operator enters PIN' : 'Enter your PIN'}
            disabled={!member || saving}
          />
          <small>The manager stays signed in. This one PIN proves clock-out and cash-up on this screen; drawer moves ask for the operator PIN on the drawer card itself.</small>
        </label>
      )}
      {member && !activeShift && (
        <div className="hpos-attendance-row">
          <label>
            <span>Service role</span>
            <select value={role} onChange={(event) => setRole(event.target.value)} disabled={saving}>
              {!barOnly && <option value="waiter">Waiter</option>}
              <option value="cashier">Cashier</option>
              <option value="bar">Bartender</option>
              {!barOnly && <option value="kitchen">Kitchen</option>}
              <option value="manager">Manager</option>
            </select>
          </label>
          <label>
            <span>Expected hours</span>
            <input type="number" min="1" max="24" step="0.5" value={hours} onChange={(event) => setHours(event.target.value)} disabled={saving} />
          </label>
        </div>
      )}
      {!activeShift ? (
        <HposButton tone="primary" icon={LogIn} type="submit" disabled={!member || !pin || saving}>
          {saving ? 'Recording…' : 'Clock in staff member'}
        </HposButton>
      ) : null}
    </form>
  </section>

  if (localAuthority) {
    const sharedDrawer = outletCashModel === 'shared_drawer'
    const needsOperatorPin = !delegatedRecovery?.payload?.approval_id
    return (
      <div className="hpos-attendance-kiosk hpos-shared-shift-close">
        <HposPageHero
          eyebrow="Staff and cash-up"
          title="Staff shift close"
          description="Hand over another staff member’s open Till shift with their blind cash count and private Staff PIN. You can close matching attendance in the same confirmed handover."
          actions={<HposButton icon={RefreshCw} onClick={refreshAll} disabled={loading || saving || selfBusy}>{loading ? 'Loading shifts…' : 'Refresh'}</HposButton>}
        />
        {error && <div ref={errorAnchorRef} tabIndex={-1} data-testid="shared-shift-close-error-anchor"><HposNotice tone="error">{error}</HposNotice></div>}
        {notice && <HposNotice>{notice}</HposNotice>}
        {canSelfAttendance && <section className="hpos-attendance-card" aria-label="Your attendance">
          <header><span><Clock3 size={24} /></span><div><p>Signed-in operator</p><h2>Your attendance</h2></div></header>
          <p>Clock in or out for your signed-in staff account at this outlet. If you have an open Till shift, complete its cash-up and handover first.</p>
          {selfStatus === 'loading' && <HposNotice>Checking your attendance…</HposNotice>}
          {selfError && <HposNotice tone="error">{selfError}</HposNotice>}
          {selfStatus === 'error' && <HposButton icon={RefreshCw} onClick={() => void refreshSelfAttendance()}>Refresh attendance</HposButton>}
          {selfStatus === 'ready' && <form onSubmit={(event) => { event.preventDefault(); void recordSelfAttendance() }}>
            {selfPending && <HposNotice tone="warning">A saved attendance operation needs recovery. Retry only the original operation.</HposNotice>}
            {(!selfPending || !selfPending.payload?.approval_id) && <label className="hpos-attendance-pin"><span>Your Staff PIN</span>
              <input type="password" inputMode="numeric" autoComplete="one-time-code" value={selfPin} onChange={(event) => setSelfPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={selfBusy} />
            </label>}
            <HposButton tone="primary" icon={LogIn} type="submit" disabled={selfBusy || ((!selfPending || !selfPending.payload?.approval_id) && !/^\d{4,12}$/.test(selfPin))}>
              {selfBusy ? 'Recording…' : selfPending ? 'Retry saved attendance' : selfShifts.length ? 'Clock out' : 'Clock in'}
            </HposButton>
          </form>}
        </section>}
        {canManageAttendance && clockInCard}
        {activeShift && !(posShift ? outletCashModel : drawerOutletCashModel) && <HposNotice tone="warning">The active outlet’s cash handling could not be confirmed. Refresh before submitting a count or clocking out.</HposNotice>}
        {drawerHandoverRecoveries.map((record) => {
          const targetStaffId = String(record.target_staff_id || handoverRecoveryStaffIds[record.key] || '')
          const originalStaff = recoveryStaff.find((row) => row.id === targetStaffId)
          const hasValidStaff = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetStaffId)
          const needsPin = !record.payload.approval_id
          return <HposNotice key={record.key} tone="warning">
            <strong>Unresolved shared-drawer handover.</strong> {originalStaff?.name || (hasValidStaff ? 'Original staff member' : 'Select the original staff member')} · counted {record.payload.counted_cash}. The saved operation ID is {record.operation_id}. Retry submits the same count and does not create another operation.
            {!record.target_staff_id && <label className="mt-3 block"><span>Original operator for this saved handover</span><select className="bb-input mt-1 block w-full max-w-sm" value={handoverRecoveryStaffIds[record.key] || ''} onChange={(event) => setHandoverRecoveryStaffIds((current) => ({ ...current, [record.key]: event.target.value }))} disabled={saving}><option value="">Choose the original operator</option>{recoveryStaff.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select><small>Choose the staff member whose Till shift was closed by this saved count. The service verifies their PIN against the original shift.</small></label>}
            {needsPin && <label className="mt-3 block"><span>Original operator’s 4–12 digit Staff PIN</span><input type="password" inputMode="numeric" autoComplete="one-time-code" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={saving} className="bb-input mt-1 w-48" /><small>The PIN is used only to approve this saved operation and is never saved.</small></label>}
            <button type="button" className="mt-3 rounded bg-amber-800 px-3 py-2 font-semibold text-white" onClick={() => void retrySharedDrawerHandover(record)} disabled={saving || !hasValidStaff || (needsPin && !/^\d{4,12}$/.test(pin.trim()))}>{saving ? 'Checking saved handover…' : 'Retry saved handover'}</button>
          </HposNotice>
        })}
        {canRepairAttendance && <section className="hpos-attendance-card" aria-label="Stranded attendance repair">
          <header>
            <span><ShieldCheck size={24} /></span>
            <div><p>Manager review</p><h2>Stranded attendance</h2></div>
          </header>
          {strandedState==='failed' && <HposNotice tone="warning">Could not check stranded attendance. Refresh to retry; handovers above are unaffected.</HposNotice>}
          {strandedState==='ok' && strandedRows.length===0 && <p className="text-sm">No stranded attendance found — every open attendance is paired with its Till shift.</p>}
          {strandedRows.map((row) => {
            const attendanceId = String(row.attendance_id || '')
            const blocked = row.has_other_open_shift === true || Number(row.open_tab_count || 0) > 0 || row.payroll_period_locked === true
            return <div key={attendanceId} className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
              <p><strong>{String(row.staff_name || 'Staff member')}</strong> · clocked in {String(row.clocked_in_at || '')} · Till shift closed {String(row.shift_closed_at || '')} · handover counted {String(row.handover_counted_cash ?? '—')}</p>
              {row.has_other_open_shift===true && <p className="font-semibold">Blocked: another open Till shift exists for this staff member.</p>}
              {Number(row.open_tab_count || 0)>0 && <p className="font-semibold">Blocked: {Number(row.open_tab_count)} open tab(s) still owned by this staff member.</p>}
              {row.payroll_period_locked===true && <p className="font-semibold">Blocked: this work date is in a finalised payroll period — surface it for payroll review instead.</p>}
              {!blocked && <>
                <label className="mt-2 block"><span>Correction reason (evidence)</span><input className="bb-input mt-1 block w-full" value={repairReasons[attendanceId]||''} onChange={(e)=>setRepairReasons((c)=>({...c,[attendanceId]:e.target.value}))} placeholder="Why is this confirmed clock-out time correct?" disabled={repairBusyId===attendanceId} /></label>
                <label className="mt-2 block"><span>Confirmed clock-out time</span><input type="datetime-local" className="bb-input mt-1 block" value={repairTimes[attendanceId] ?? String(row.shift_closed_at || '').slice(0,16)} onChange={(e)=>setRepairTimes((c)=>({...c,[attendanceId]:e.target.value}))} disabled={repairBusyId===attendanceId} /></label>
                <label className="mt-2 block"><span>Different manager PIN</span><input type="password" inputMode="numeric" autoComplete="one-time-code" className="bb-input mt-1 block w-48" value={repairPin} onChange={(e)=>setRepairPin(e.target.value.replace(/\D/g,'').slice(0,12))} disabled={repairBusyId===attendanceId} /></label>
                <button type="button" className="mt-3 rounded bg-amber-800 px-3 py-2 font-semibold text-white" disabled={repairBusyId===attendanceId || String(repairReasons[attendanceId]||'').trim().length<10 || !/^\d{4,12}$/.test(repairPin)} onClick={()=>void submitRepair(row)}>{repairBusyId===attendanceId?'Repairing…':'Repair attendance'}</button>
              </>}
            </div>
          })}
        </section>}

        {(canDelegateCashup || delegatedRecovery) && <section className="hpos-attendance-card" aria-label="Local staff cash-up handover">
          <header>
            <span><WalletCards size={24} /></span>
            <div><p>Blind cash-up handover</p><h2>{member ? `Closing Till shift for ${member.name}` : 'Choose an open Till shift'}</h2></div>
            {activeShift && <HposStatusBadge tone="warning">Open Till shift</HposStatusBadge>}
          </header>
          <form onSubmit={(event) => { event.preventDefault(); submitCashup() }}>
            {sharedDrawer && <HposNotice>This outlet counts one shared drawer. Closing a staff Till shift records that operator’s blind count in the open shared drawer and leaves the drawer open for the next operator. Open the drawer and record movements or handover counts on the shared drawer card below.</HposNotice>}
            {!delegatedRecovery && <label>
              <span>Staff member with an open Till shift</span>
              <select value={staffId} onChange={(event) => pickStaff(event.target.value)} disabled={loading || saving || Boolean(delegatedRecovery)} aria-busy={loading}>
                <option value="">{loading ? 'Loading open Till shifts…' : 'Choose staff member'}</option>
                {handoverStaff.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
            </label>}
            {!loading && !error && !handoverStaff.length && !delegatedRecovery && <HposNotice>No other open Till shifts were found. To close your own shift use My Cash-up. To hand over another staff member’s shift, have them take over the till with their PIN and open a shift, then refresh this page.</HposNotice>}
            {member && (outletCashModel === 'personal_bank' || outletCashModel === 'shared_drawer' || delegatedRecovery) && (
              <>
                {resolvingShift ? <HposNotice>Checking this Till shift…</HposNotice> : posShift ? <HposNotice>The count and shift are tied to this staff member, outlet and current shift version. Expected cash and variance stay hidden.</HposNotice> : <HposNotice>The selected Till shift is no longer open. Refresh before starting another handover.</HposNotice>}
                <label className="hpos-attendance-pin">
                  <span><ShieldCheck size={17} /> {delegatedRecovery?.payload?.approval_id ? 'Staff PIN approval saved' : 'Staff member’s private PIN'}</span>
                  <input
                    type="password" inputMode="numeric" autoComplete="one-time-code" value={pin}
                    onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 12))}
                    placeholder={delegatedRecovery?.payload?.approval_id ? 'Not needed to retry this saved approval' : 'Staff member enters their PIN'}
                    disabled={!member || saving || Boolean(delegatedRecovery?.payload?.approval_id)}
                  />
                  <small>{sharedDrawer
                    ? 'The staff member’s PIN approves their exact blind count of the shared drawer; the drawer stays open for the next operator.'
                    : 'The signed-in manager remains the operator. The staff member’s PIN approves this exact count and is never saved with the recovery record.'}</small>
                </label>
                <div className="hpos-my-cashup-figures"><article><small>Physical cash to count</small><strong>{sharedDrawer ? 'Enter from the shared drawer' : 'Enter from your cash bank'}</strong></article></div>
                <label>
                  <span><Banknote size={17} /> Physical cash counted</span>
                  <input type="number" min="0" step="0.01" inputMode="decimal" value={cash} onChange={(event) => setCash(event.target.value)} disabled={saving || Boolean(delegatedRecovery)} />
                  <small>This is a blind count. The local authority calculates expected cash and variance and records the manager and staff handover in its audit.</small>
                </label>
                {delegatedRecovery
                  ? <HposButton tone="primary" icon={RefreshCw} onClick={() => void submitCashup()} disabled={saving || (needsOperatorPin && !/^\d{4,12}$/.test(pin))}>{saving ? 'Recovering handover…' : 'Retry saved handover'}</HposButton>
                  : <HposButton tone="primary" icon={CheckCircle2} type="submit" disabled={!posShift || loading || !/^\d{4,12}$/.test(pin) || cash === '' || saving || !(outletCashModel === 'personal_bank' || outletCashModel === 'shared_drawer')}>{saving ? 'Saving handover…' : posShift?.attendance_id ? 'Hand over & clock out' : sharedDrawer ? 'Submit shared-drawer count' : 'Submit blind cash-up'}</HposButton>}
                {posShift?.attendance_id && !delegatedRecovery && <p className="text-sm text-[var(--bb-text-muted)]">This staff member is clocked in — the exit above closes their Till shift and clock-out together.</p>}
              </>
            )}
          </form>
        </section>}
        {localDrawerVisible && (
          <div ref={drawerAnchorRef} tabIndex={-1} data-testid="shared-shift-close-drawer-anchor">
            <HposDrawerMovements outletId={localDrawerOutletId} staffId={staffId} />
          </div>
        )}
        <nav aria-label="Related local staff workflows" className="mt-4 flex flex-wrap gap-3">
          <a className="hpos-button hpos-button-primary" href="#/hpos/team">Open Team and attendance</a>
          <a className="hpos-button" href="#/hpos/my-cashup">Open My Cash-up</a>
          {sharedDrawer && <a className="hpos-button" href="#/hpos/cash">Open Cash &amp; close</a>}
        </nav>
      </div>
    )
  }

  return (
    <div className="hpos-attendance-kiosk hpos-shared-shift-close">
      <HposPageHero
        eyebrow="Shared terminal"
        title="Staff shift close"
        description="Clock in, count the drawer once, then clock out — one name, one PIN. People who did not touch the till can clock out without a cash-up."
        actions={<HposButton icon={RefreshCw} onClick={refresh} disabled={loading || saving}>{loading ? 'Loading team…' : 'Refresh'}</HposButton>}
      />
      {error && <div ref={errorAnchorRef} tabIndex={-1} data-testid="shared-shift-close-error-anchor"><HposNotice tone="error">{error}</HposNotice></div>}
      {notice && <HposNotice>{notice}</HposNotice>}
      <section className="hpos-attendance-card">
        <header>
          <span>{activeShift ? <WalletCards size={24} /> : <Users size={24} />}</span>
          <div>
            <p>Verified handover</p>
            <h2>{member ? (activeShift ? `Closing ${member.name || member.email}` : `Clocking in ${member.name || member.email}`) : 'Who is using this terminal?'}</h2>
          </div>
          {activeShift && <HposStatusBadge tone="success">Currently on shift</HposStatusBadge>}
        </header>
        <form onSubmit={activeShift ? (event) => event.preventDefault() : clockIn}>
          <label>
            <span>Staff member</span>
            <select value={staffId} onChange={(event) => pickStaff(event.target.value)} disabled={loading || saving} aria-busy={loading}>
              <option value="">{loading ? 'Loading team…' : 'Choose staff member'}</option>
              {staff.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name || row.email}{row.has_pin ? '' : ' · PIN setup required'}
                </option>
              ))}
            </select>
          </label>

          {member && (
            <label className="hpos-attendance-pin">
              <span><ShieldCheck size={17} /> {activeShift ? 'Staff PIN' : 'Private Staff PIN'}</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 12))}
                placeholder={activeShift ? 'Operator enters PIN' : 'Enter your PIN'}
                disabled={!member || saving}
              />
              <small>The manager stays signed in. This one PIN proves clock-out and cash-up on this screen; drawer moves ask for the operator PIN on the drawer card itself.</small>
            </label>
          )}

          {member && !activeShift && (
            <div className="hpos-attendance-row">
              <label>
                <span>Service role</span>
                <select value={role} onChange={(event) => setRole(event.target.value)} disabled={saving}>
                  {!barOnly && <option value="waiter">Waiter</option>}
                  <option value="cashier">Cashier</option>
                  <option value="bar">Bartender</option>
                  {!barOnly && <option value="kitchen">Kitchen</option>}
                  <option value="manager">Manager</option>
                </select>
              </label>
              <label>
                <span>Expected hours</span>
                <input type="number" min="1" max="24" step="0.5" value={hours} onChange={(event) => setHours(event.target.value)} disabled={saving} />
              </label>
            </div>
          )}

          {activeShift && resolvingShift && <HposNotice>Loading this person’s Till shift…</HposNotice>}

          {/* Multi-outlet bars pick the drawer outlet once, above the clock-out. */}
          {activeShift && !resolvingShift && !posShift && outlets.length > 1 && (
            <label className="hpos-my-shift-outlet"><span>Shared drawer outlet</span><select value={drawerOutletPick} onChange={(event) => setDrawerOutletPick(event.target.value)} disabled={saving}><option value="">Choose outlet</option>{outlets.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          )}

          {activeShift && !resolvingShift && !posShift && drawerOutletCashModel === 'shared_drawer' && (
            <HposNotice>
              No Till sales for {member?.name || member?.email || 'this person'} — the shared drawer stays open. Just clock out.
            </HposNotice>
          )}

          {activeShift && !resolvingShift && !posShift && drawerOutletCashModel === 'personal_bank' && (
            <HposNotice>
              No open Till sales found for {member?.name || member?.email || 'this person'} — just clock out.
            </HposNotice>
          )}

          {activeShift && !resolvingShift && posShift && outletCashModel == null && (
            <HposNotice>
              Loading outlet cash model… cash-up and clock-out stay disabled until the outlet confirms shared drawer or separate pouches.
            </HposNotice>
          )}

          {activeShift && !resolvingShift && posShift && outletCashModel === 'shared_drawer' && (
            <HposNotice>
              Till sales go to one shared drawer below — no personal cash-up is needed here.
            </HposNotice>
          )}
          {activeShift && !resolvingShift && posShift && outletCashModel === 'personal_bank' && (
            <>
              <div className="hpos-my-cashup-figures">
                <article><small>Cash to count</small><strong>Enter from the drawer</strong></article>
              </div>
              <label>
                <span><Banknote size={17} /> Physical cash counted</span>
                <input type="number" min="0" step="0.01" value={cash} onChange={(event) => setCash(event.target.value)} disabled={saving || submitted} />
                <small>Cash tips kept from all-cash sales remain excluded from the handover. Expected totals and variances are intentionally withheld from the operator.</small>
              </label>
              {!submitted && (
                <HposButton tone="primary" icon={CheckCircle2} onClick={() => void submitCashup()} disabled={!posShift || !pin || cash === '' || saving}>
                  {saving ? 'Submitting…' : 'Submit cash-up'}
                </HposButton>
              )}
              {submitted && (
                <HposNotice>Cash-up submitted. Clock out below with the same PIN; manager review happens later.</HposNotice>
              )}
              <p className="hpos-attendance-cashup-note">
                Till sales exist for this shift, so clock-out stays blocked until the cash-up is submitted.
              </p>
            </>
          )}

          {/* Single action below: clock-out never hides behind supplementary
            content, so submitting a cash-up offline (or opening the drawer)
            can never hide the way home. */}
          {!activeShift ? (
            <HposButton tone="primary" icon={LogIn} type="submit" disabled={!member || !pin || saving}>
              {saving ? 'Recording…' : 'Clock in'}
            </HposButton>
          ) : !resolvingShift && !posShift ? (
            <HposButton tone="primary" icon={LogOut} onClick={clockOut} disabled={!pin || saving}>
              {saving ? 'Clocking out…' : 'Clock out'}
            </HposButton>
          ) : !resolvingShift && posShift ? (
            <HposButton tone="primary" icon={LogOut} onClick={clockOut} disabled={!pin || saving || outletCashModel == null || (outletCashModel !== 'shared_drawer' && !submitted)}>
              {saving ? 'Clocking out…' : outletCashModel == null ? 'Loading outlet…' : (submitted || outletCashModel === 'shared_drawer') ? 'Clock out' : 'Submit cash-up first'}
            </HposButton>
          ) : null}
        </form>
      </section>
      {drawerVisible && (
        <div ref={drawerAnchorRef} tabIndex={-1} data-testid="shared-shift-close-drawer-anchor">
          {posShift && outletCashModel === 'shared_drawer' && (
            <HposDrawerMovements outletId={posShift.outlet_id} staffId={staffId} />
          )}
          {showDrawerWithoutTill && (
            <HposDrawerMovements outletId={drawerOutletId} staffId={staffId} />
          )}
          {!posShift && !showDrawerWithoutTill && !drawerOutletId && (
            <HposNotice>Choose an outlet above to see its shared drawer.</HposNotice>
          )}
        </div>
      )}
      <section className="hpos-attendance-active">
        <div><Clock3 size={18} /><strong>On shift now</strong><span>{shifts.length} active</span></div>
        {shifts.length
          ? <p>{shifts.map((shift) => shift.staff_name || 'Staff member').join(' · ')}</p>
          : <p>No staff are currently clocked in.</p>}
      </section>
    </div>
  )
}
