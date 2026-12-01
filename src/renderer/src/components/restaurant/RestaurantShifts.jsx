// @ts-check
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { isBarOnlyMode } from '../../../../shared/propertyTypes'
import { canAccessCapability } from '../../../../shared/accessControl.js'
import { ErrorNotice } from '../shared/ErrorNotice'
import { createBarLocalWorkforceAttendanceApi } from './barLocalWorkforceAttendanceApi.js'

/**
 * Expected row view for the existing get_active_shifts RPC/cache and the local
 * attendance adapter. IPC/cache rows are not validated by this component.
 * @typedef {{id: string, staff_id?: string|null, staff_name?: string|null, role?: string|null, clock_in?: string|null}} RestaurantShiftExpectedView
 */
/**
 * Expected view for the safe POS staff RPC/cache and the validated local
 * adapter projection. Missing fields reflect differences between those two
 * existing sources; this view does not validate IPC/cache contents.
 * @typedef {{id: string, name?: string|null, email?: string|null, role?: string|null, has_pin?: boolean, status?: string|null}} RestaurantStaffExpectedView
 */
/** @typedef {'workforce.clock.in'|'workforce.clock.out'|'workforce.attendance.self.clock.in'|'workforce.attendance.self.clock.out'} AttendanceCommandExpectedView */
/** @typedef {{command: AttendanceCommandExpectedView, operation_id: string, payload: Record<string, unknown>, base_payload?: Record<string, unknown>}} PendingAttendanceExpectedView */
/** @typedef {{shifts: RestaurantShiftExpectedView[], staff: RestaurantStaffExpectedView[], pending: PendingAttendanceExpectedView|null}} LocalAttendanceSnapshotExpectedView */
/**
 * The current POS RPC returns JSON with these fields and the main fallback
 * returns `{success:false,error:string}`. This is an expected view only; the
 * result is not runtime-validated here.
 * @typedef {{success?: unknown, error?: string|null, duplicate?: unknown}|null|undefined} PosAttendanceClockInResultExpectedView
 */
/**
 * The local adapter and main invoke paths throw message-bearing errors. This
 * expected view preserves the existing direct `.message` reads; it does not
 * validate or normalize thrown values.
 * @typedef {{message?: string}} RestaurantAttendanceErrorExpectedView
 */

export default function RestaurantShifts() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const access = useAccess()
  const barOnly = isBarOnlyMode(settings)
  const localAuthority = user?.localAuthority === true || settings?.authority_mode === 'bar_local'
  const canManageLocal = canAccessCapability(access, 'staff.manage')
  const localApi = useMemo(() => {
    if (!localAuthority) return null
    try {
      return createBarLocalWorkforceAttendanceApi(window.api?.barLocal, {
        businessId: settings?.lodge_id || user?.lodge_id,
        outletId: settings?.outlet_id,
        staffId: user?.id
      })
    } catch { return null }
  }, [localAuthority, settings?.lodge_id, settings?.outlet_id, user?.id, user?.lodge_id])
  const [shifts, setShifts] = useState(/** @type {RestaurantShiftExpectedView[]} */ ([]))
  const [staff, setStaff] = useState(/** @type {RestaurantStaffExpectedView[]} */ ([]))
  const [pending, setPending] = useState(/** @type {PendingAttendanceExpectedView|null} */ (null))
  const [loading, setLoading] = useState(true)
  const [staffUserId, setStaffUserId] = useState('')
  const [role, setRole] = useState(barOnly ? 'bar' : 'waiter')
  const [attendancePin, setAttendancePin] = useState('')
  const [clockOutPins, setClockOutPins] = useState(/** @type {Record<string, string>} */ ({}))
  const [expectedHours, setExpectedHours] = useState('8')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyId, setBusyId] = useState(/** @type {string|null} */ (null))

  const loadShifts = useCallback(async () => {
    try {
      setLoading(true)
      setError('')
      if (localAuthority) {
        if (!canManageLocal || !localApi) throw new Error('Your local staff-management permission or session could not be verified.')
        const snapshot = /** @type {LocalAttendanceSnapshotExpectedView} */ (await localApi.load(window.localStorage))
        setShifts(snapshot.shifts)
        setStaff(snapshot.staff)
        setPending(snapshot.pending)
        return
      }
      const [data, users] = /** @type {[unknown, unknown]} */ (await Promise.all([window.api.pos.getActiveShifts(), window.api.pos.getStaff()]))
      setShifts(Array.isArray(data) ? /** @type {RestaurantShiftExpectedView[]} */ (data) : [])
      setStaff((Array.isArray(users) ? /** @type {RestaurantStaffExpectedView[]} */ (users) : []).filter((user) => user?.id && String(user.status || 'active').toLowerCase() === 'active'))
    } catch (err) {
      if (localAuthority) { setShifts([]); setStaff([]); setPending(null) }
      console.error('Failed to load shifts:', err)
      setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'Could not load active shifts.')
    } finally {
      setLoading(false)
    }
  }, [canManageLocal, localApi, localAuthority])

  useEffect(() => { void loadShifts() }, [loadShifts])

  async function clockIn() {
    if (!staffUserId) { setError('Choose a staff member from the active team list.'); return }
    if (localAuthority) {
      if (!/^\d{4,12}$/.test(attendancePin.trim())) { setError('The staff member must enter their own 4–12 digit attendance PIN.'); return }
      try {
        if (!canManageLocal || !localApi) throw new Error('Your local staff-management permission or session could not be verified.')
        setBusyId('clock-in')
        setError('')
        setNotice('')
        await localApi.clockIn(window.localStorage, staffUserId, { pin: attendancePin.trim(), role, expectedHours })
        const selected = staff.find((user) => user.id === staffUserId)
        setStaffUserId('')
        setAttendancePin('')
        setNotice(`${selected?.name || 'Staff member'} attendance recorded on this local outlet.`)
        await loadShifts()
      } catch (err) {
        try { setPending(localApi?.pending(window.localStorage) || null); setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'Could not clock in staff member.') }
        catch (recoveryError) { setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (recoveryError)).message || (/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'Could not recover the saved attendance operation.') }
      } finally {
        setAttendancePin('')
        setBusyId(null)
      }
      return
    }
    const selectedStaff = staff.find((user) => user.id === staffUserId)
    if (!selectedStaff?.has_pin) { setError('This staff member needs an approval PIN before using shared-terminal attendance. Set one in Staff Management, then try again.'); return }
    if (!attendancePin.trim()) { setError('The staff member must enter their private attendance PIN.'); return }
    try {
      setBusyId('clock-in')
      setError('')
      setNotice('')
      const result = /** @type {PosAttendanceClockInResultExpectedView} */ (await window.api.pos.clockInStaffWithAttendancePin({
        staff_user_id: staffUserId,
        pin: attendancePin,
        role,
        expected_hours: Number(expectedHours || 0) || null,
        idempotency_key: crypto.randomUUID()
      }))
      if (result?.success === false) throw new Error(result.error || 'Could not clock in staff member.')
      const selected = staff.find((user) => user.id === staffUserId)
      setStaffUserId('')
      setAttendancePin('')
      setNotice(result?.duplicate ? 'That clock-in was already recorded; no duplicate shift was created.' : `${selected?.name || 'Staff member'} clocked in.`)
      await loadShifts()
    } catch (err) {
      console.error('Failed to clock in:', err)
      setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'Could not clock in staff member.')
    } finally {
      setBusyId(null)
    }
  }

  /** @param {string} shiftId @param {string|null|undefined} [targetStaffId] */
  async function clockOut(shiftId, pin = '', targetStaffId = '') {
    if (!window.confirm('Clock this staff member out now?')) return
    if (localAuthority) {
      if (!/^\d{4,12}$/.test(pin.trim())) { setError('The staff member must enter their own 4–12 digit attendance PIN to clock out.'); return }
      try {
        if (!canManageLocal || !localApi) throw new Error('Your local staff-management permission or session could not be verified.')
        setBusyId(shiftId)
        setError('')
        setNotice('')
        await localApi.clockOut(window.localStorage, shiftId, { pin: pin.trim(), staffId: targetStaffId })
        setClockOutPins((current) => ({ ...current, [shiftId]: '' }))
        setNotice('Staff attendance closed on this local outlet. A Till shift with an unsubmitted cash-up must be closed through the atomic handover first.')
        await loadShifts()
      } catch (err) {
        try { setPending(localApi?.pending(window.localStorage) || null); setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'Could not clock out staff member.') }
        catch (recoveryError) { setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (recoveryError)).message || (/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'Could not recover the saved attendance operation.') }
      } finally {
        setClockOutPins((current) => ({ ...current, [shiftId]: '' }))
        setBusyId(null)
      }
      return
    }
    try {
      setBusyId(shiftId)
      setError('')
      setNotice('')
      const result = await window.api.pos.clockOutStaff({ shiftId })
      if (result?.success === false) throw new Error(result.error || 'Could not clock out staff member.')
      setNotice('Staff member clocked out.')
      await loadShifts()
    } catch (err) {
      console.error('Failed to clock out:', err)
      setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'Could not clock out staff member.')
    } finally {
      setBusyId(null)
    }
  }

  async function retryAttendance() {
    if (!localAuthority || !localApi || !pending || busyId) return
    try {
      setBusyId('retry')
      setError('')
      const payload = pending.base_payload || pending.payload || {}
      const targetStaffId = pending.command === 'workforce.clock.in'
        ? String(payload.staff_id || '')
        : String(shifts.find((shift) => shift.id === payload.attendance_id)?.staff_id || '')
      await localApi.retry(window.localStorage, { pin: attendancePin.trim(), staffId: targetStaffId })
      setAttendancePin('')
      await loadShifts()
    } catch (err) {
      try { setPending(localApi.pending(window.localStorage)); setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'The same saved attendance operation remains unresolved.') }
      catch (recoveryError) { setError((/** @type {RestaurantAttendanceErrorExpectedView} */ (recoveryError)).message || (/** @type {RestaurantAttendanceErrorExpectedView} */ (err)).message || 'Could not recover the saved attendance operation.') }
    } finally {
      setAttendancePin('')
      setBusyId(null)
    }
  }

  return (
    <div className="restaurant-native-page">
      <div className="restaurant-native-hero">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Shifts</h1>
          <p className="text-sm text-gray-500 mt-1">{localAuthority ? 'Local outlet attendance: an operator with staff-management access runs the board while each staff member enters their own private PIN, verified by the local authority.' : barOnly ? 'Shared-terminal attendance for cashiers and bartenders: the manager keeps the board open while each operator enters their private PIN.' : 'Shared-terminal attendance: a floor manager runs the board while each team member enters their own private PIN.'}</p>
        </div>
        <button onClick={loadShifts} className="bb-btn-outline text-sm">Refresh</button>
      </div>

      {error && <ErrorNotice className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</ErrorNotice>}
      {notice && <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
      {localAuthority && pending && <div role="status" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        An attendance change is unresolved. Retry that exact saved operation before making another change.
        {!pending.payload?.approval_id && <label className="ml-2 inline-flex items-center gap-2">Staff PIN<input type="password" inputMode="numeric" autoComplete="one-time-code" value={attendancePin} onChange={(event) => setAttendancePin(event.target.value.replace(/\D/g, '').slice(0, 12))} className="bb-input w-36" aria-label="Staff PIN for the saved attendance operation" /><span className="sr-only">The PIN is not saved with the operation.</span></label>}
        <button className="ml-2 rounded bg-amber-800 px-3 py-1 font-semibold text-white" onClick={() => void retryAttendance()} disabled={Boolean(busyId) || (!pending.payload?.approval_id && !/^\d{4,12}$/.test(attendancePin.trim()))}>Retry same operation</button>
        {!pending.payload?.approval_id && <span className="ml-2">The PIN is used only to request this operation’s approval and is not saved.</span>}
      </div>}

      <div className="bb-card p-5 mb-6">
        <h2 className="font-semibold mb-1">Clock in a service team member</h2>
        <p className="mb-3 text-sm text-gray-500">{localAuthority ? 'Choose the person, then hand the device to them to enter their own attendance PIN. The local authority verifies that PIN against this exact clock-in; the PIN is never saved with the recovery record.' : 'Choose the person, then hand them the device to enter their attendance PIN. The PIN is never displayed or stored here.'}</p>
        <div className="flex flex-wrap gap-3">
          <label className="min-w-[240px] flex-1 text-sm font-semibold text-gray-700">Staff member
            <select value={staffUserId} onChange={e => setStaffUserId(e.target.value)} className="bb-input mt-1 w-full">
              <option value="">Choose active staff member</option>
              {staff.map((user) => <option key={user.id} value={user.id}>{user.name || user.email} · {user.role || 'staff'}{!localAuthority && !user.has_pin ? ' · PIN setup required' : ''}</option>)}
            </select>
          </label>
          <select value={role} onChange={e => setRole(e.target.value)} className="bb-input" aria-label="Service role">
            {!barOnly && <option value="waiter">Waiter</option>}
            <option value="cashier">Cashier</option>
            {!barOnly && <option value="kitchen">Kitchen</option>}
            <option value="bar">Bartender</option>
            <option value="manager">Manager</option>
          </select>
          <label className="min-w-[160px] text-sm font-semibold text-gray-700">Expected hours
            <input type="number" min="1" max="24" step="0.5" value={expectedHours} onChange={e => setExpectedHours(e.target.value)} className="bb-input mt-1 w-full" />
          </label>
          <label className="min-w-[220px] flex-1 text-sm font-semibold text-gray-700">Staff attendance PIN
            <input type="password" inputMode="numeric" autoComplete="one-time-code" value={attendancePin} onChange={e => setAttendancePin(localAuthority ? e.target.value.replace(/\D/g, '').slice(0, 12) : e.target.value)} placeholder="Entered by staff member" className="bb-input mt-1 w-full" />
          </label>
          <button onClick={clockIn} className="bb-btn-primary self-end px-5" disabled={!staffUserId || !attendancePin || (localAuthority && !canManageLocal) || Boolean(pending) || busyId === 'clock-in'}>
            {busyId === 'clock-in' ? 'Clocking in…' : 'Clock In'}
          </button>
        </div>
        {!loading && staff.length === 0 && <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">No active staff accounts are available. Add or reactivate staff in Staff Management before clocking them in.</p>}
      </div>

      <div className="bb-card">
        <div className="p-4 border-b">
          <h2 className="font-semibold">Active Shifts ({shifts.length})</h2>
        </div>
        {loading ? (
          <div className="restaurant-native-loading min-h-[140px]">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#174c3a] border-t-transparent" />
          </div>
        ) : shifts.length === 0 ? (
          <div className="restaurant-native-empty">No active shifts</div>
        ) : (
          <div className="divide-y">
            {shifts.map(s => {
              const duration = s.clock_in ? Math.round((Date.now() - new Date(s.clock_in).getTime()) / 60000) : 0
              return (
                <div key={s.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <span className="font-medium text-sm">{s.staff_name}</span>
                    <span className="ml-2 text-xs px-2 py-0.5 rounded bg-gray-100 text-gray-600">{s.role}</span>
                    <div className="text-xs text-gray-500 mt-0.5">
                      In: {s.clock_in ? new Date(s.clock_in).toLocaleTimeString() : '-'}
                      {duration > 0 && <span className="ml-2">{Math.floor(duration / 60)}h {duration % 60}m</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {localAuthority && <input type="password" inputMode="numeric" autoComplete="one-time-code" aria-label={`${s.staff_name || 'Staff member'} attendance PIN for clock-out`} value={clockOutPins[s.id] || ''} onChange={e => setClockOutPins((current) => ({ ...current, [s.id]: e.target.value.replace(/\D/g, '').slice(0, 12) }))} placeholder="Staff PIN" className="bb-input w-32 text-sm" />}
                    <button onClick={() => clockOut(s.id, clockOutPins[s.id] || '', s.staff_id)} disabled={busyId === s.id || (localAuthority && !canManageLocal) || Boolean(pending)} className="bb-btn-outline text-xs px-3">{busyId === s.id ? 'Clocking out…' : 'Clock Out'}</button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
