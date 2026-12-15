// @ts-check

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PIN = /^\d{4,12}$/
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const COMMANDS = [
  'workforce.clock.in', 'workforce.clock.out',
  'workforce.attendance.self.clock.in', 'workforce.attendance.self.clock.out'
]
const SELF_COMMANDS = ['workforce.attendance.self.clock.in', 'workforce.attendance.self.clock.out']
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const stripApproval = (/** @type {Record<string, any>} */ payload) =>
  Object.fromEntries(Object.entries(payload || {}).filter(([field]) => field !== 'approval_id'))
const withoutApproval = (/** @type {Record<string, any>} */ payload) => JSON.stringify(
  Object.fromEntries(Object.entries(stripApproval(payload)).sort(([a], [b]) => a.localeCompare(b)))
)

/** Local adapter for the original restaurant attendance board. The local
 * service authorizes recording attendance through the current operator's
 * staff.manage capability and outlet scope. The target staff member's own PIN
 * is consumed by the atomic clock command, bound to the exact operation.
 * The authoritative recovery record lives in the encrypted controlRecovery
 * store; the legacy localStorage key is a non-authoritative synchronous read
 * view so the existing screens can render their pending banner without a
 * second IPC round trip.
 * @param {any} bridge
 * @param {{businessId?: string|null, outletId?: string|null, staffId?: string|null}} expectedScope
 */
export function createBarLocalWorkforceAttendanceApi(bridge, expectedScope) {
  const scope = {
    business_id: String(expectedScope?.businessId || ''),
    outlet_id: String(expectedScope?.outletId || ''),
    actor_staff_id: String(expectedScope?.staffId || '')
  }
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function'
    || typeof bridge.requestApprovalForCommand !== 'function' || typeof bridge.getOpenIntents !== 'function'
    || typeof bridge.retryOperation !== 'function' || typeof bridge.getControlRecovery !== 'function'
    || typeof bridge.setControlRecovery !== 'function' || typeof bridge.clearControlRecovery !== 'function'
    || Object.values(scope).some((value) => !UUID.test(value))) {
    throw new Error('A verified local Bar, outlet and staff session is required for attendance.')
  }

  const storageKey = `bar-local:workforce-attendance:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}:pending`
  const recoveryKey = `attendance:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}`

  const readMirror = (storage) => {
    try {
      const value = JSON.parse(storage?.getItem(storageKey) || 'null')
      if (value === null) return null
      if (!isRecord(value) || !UUID.test(String(value.operation_id || ''))
        || !COMMANDS.includes(value.command)
        || !isRecord(value.payload) || !isRecord(value.base_payload)) throw new Error()
      return value
    } catch {
      throw new Error('The saved attendance recovery record is unreadable. Stop and contact support before recording another change.')
    }
  }
  const writeMirror = (storage, record) => {
    try {
      storage.setItem(storageKey, JSON.stringify({
        command: record.command, operation_id: record.operation_id,
        payload: record.payload, base_payload: record.base_payload || record.payload
      }))
    } catch {
      throw new Error('The attendance change could not be saved for safe retry. Nothing was sent.')
    }
  }
  const readRecovery = async () => {
    const value = await bridge.getControlRecovery(recoveryKey)
    if (value == null) return null
    if (!isRecord(value) || value.kind !== 'operation' || !COMMANDS.includes(String(value.command || ''))
      || !UUID.test(String(value.operation_id || '')) || !isRecord(value.payload)) {
      throw new Error('The saved attendance recovery record is unreadable. Stop and contact support before recording another change.')
    }
    return { command: String(value.command), operation_id: String(value.operation_id), payload: value.payload }
  }
  const writeRecovery = async (record) => {
    await bridge.setControlRecovery({ key: recoveryKey, record: {
      kind: 'operation', operation_id: record.operation_id, command: record.command, payload: record.payload
    } })
  }
  const clearBoth = async (storage, operationId, expectedState) => {
    await bridge.clearControlRecovery({ key: recoveryKey, operation_id: operationId, expected_state: expectedState })
    storage.removeItem(storageKey)
  }
  const reconcileRecovery = async (storage) => {
    const recovery = await readRecovery()
    const mirror = readMirror(storage)
    if (recovery) {
      if (!mirror || mirror.operation_id !== recovery.operation_id || mirror.command !== recovery.command) {
        writeMirror(storage, { ...recovery, base_payload: recovery.payload })
      }
    } else if (mirror) {
      storage.removeItem(storageKey)
    }
    return recovery || mirror
  }
  const mapAttendanceRows = (rows, { selfOnly = false } = {}) => {
    const attendanceStaff = new Set()
    return rows.map((row) => {
      if (!isRecord(row) || !UUID.test(String(row.attendance_id || '')) || !UUID.test(String(row.staff_id || ''))
        || typeof row.display_name !== 'string' || !row.display_name.trim() || row.status !== 'open'
        || !ISO_DATE_TIME.test(String(row.clocked_in_at || '')) || !Number.isFinite(Date.parse(row.clocked_in_at))
        || attendanceStaff.has(row.staff_id) || (selfOnly && row.staff_id !== scope.actor_staff_id)) {
        throw new Error('The local attendance snapshot contains an invalid, out-of-scope or duplicate open shift.')
      }
      attendanceStaff.add(row.staff_id)
      return { id: row.attendance_id, staff_id: row.staff_id, staff_name: row.display_name,
        role: String(row.staff_role || 'staff'), clock_in: row.clocked_in_at }
    })
  }
  const assertSnapshot = (result) => {
    if (!isRecord(result) || !isRecord(result.scope) || result.scope.business_id !== scope.business_id
      || result.scope.outlet_id !== scope.outlet_id || result.scope.actor_staff_id !== scope.actor_staff_id
      || result.complete !== true || !Array.isArray(result.data) || !Array.isArray(result.unavailable)
      || result.unavailable.length !== 0 || !Number.isSafeInteger(result.snapshot_watermark)
      || result.snapshot_watermark < 0 || typeof result.pagination?.has_more !== 'boolean') {
      throw new Error('The local attendance snapshot is incomplete or belongs to a different outlet session. Refresh before relying on it.')
    }
    if (result.pagination.has_more) throw new Error('The local attendance result exceeds its safe limit. Refresh before continuing.')
  }

  const dispatch = async (storage, record, existing) => {
    const result = existing
      ? await bridge.retryOperation(record.operation_id)
      : await bridge.command({ command: record.command, operation_id: record.operation_id, payload: record.payload })
    if (result?.outcome === 'committed_local') {
      await clearBoth(storage, record.operation_id, 'committed_local')
      return result
    }
    if (result?.outcome === 'refused') {
      await clearBoth(storage, record.operation_id, 'terminal_refusal')
      throw new Error(result.error?.message || 'The local Bar service refused this attendance change.')
    }
    throw new Error('The attendance result is uncertain. Retry the same saved operation before making another change.')
  }

  const send = async (storage, command, payload, approval) => {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function'
      || typeof storage.removeItem !== 'function') throw new Error('Durable attendance recovery is unavailable. No change was sent.')
    const mirror = readMirror(storage)
    const recovery = await readRecovery()
    if (mirror && recovery && (mirror.operation_id !== recovery.operation_id || mirror.command !== recovery.command)) {
      throw new Error('The saved attendance recovery records disagree. Keep them and contact support before recording another change.')
    }
    const active = recovery || mirror
    if (active && (active.command !== command
      || withoutApproval(active.base_payload || active.payload) !== withoutApproval(payload))) {
      throw new Error('A different attendance change is unresolved. Retry that exact operation before continuing.')
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No attendance change was sent.')
    if (active) {
      const own = open.find((item) => item?.operation_id === active.operation_id)
      if (own && own.command !== command) throw new Error('The saved attendance operation does not match its journal. Contact support.')
      if (open.some((item) => item?.operation_id !== active.operation_id)) throw new Error('Resolve the other local operation before changing attendance.')
      let record = { command: active.command, operation_id: active.operation_id,
        payload: { ...payload, ...(active.payload?.approval_id ? { approval_id: active.payload.approval_id } : {}) } }
      if (approval && !record.payload.approval_id) {
        if (own) throw new Error('The saved attendance operation is already journaled without its PIN approval. Keep it and contact support; do not create another clock-in or clock-out.')
        if (!PIN.test(String(approval.pin || ''))) throw new Error('The staff member must enter their own 4–12 digit Staff PIN.')
        const approverStaffId = String(approval.approverStaffId || '')
        if (!UUID.test(approverStaffId)) throw new Error('The original staff member could not be verified for this attendance retry.')
        const saved = await bridge.requestApprovalForCommand({
          command, operation_id: active.operation_id, payload: record.payload, pin: String(approval.pin),
          approver_staff_id: approverStaffId
        })
        if (!UUID.test(String(saved?.approval_id || ''))) throw new Error('The staff PIN approval was not confirmed. The saved operation is unchanged.')
        record = { ...record, payload: { ...record.payload, approval_id: saved.approval_id } }
        await writeRecovery(record)
        writeMirror(storage, { ...record, base_payload: payload })
      }
      return dispatch(storage, record, Boolean(own))
    }
    if (open.length) throw new Error('Resolve the existing local operation before changing attendance.')
    const operation_id = globalThis.crypto?.randomUUID?.()
    if (!UUID.test(String(operation_id || ''))) throw new Error('A stable attendance operation ID could not be created. No change was sent.')
    let record = { command, operation_id, payload }
    await writeRecovery(record)
    writeMirror(storage, { ...record, base_payload: payload })

    if (approval) {
      if (!record.payload.approval_id) {
        if (!PIN.test(String(approval.pin || ''))) throw new Error('The staff member must enter their own 4–12 digit Staff PIN.')
        const saved = await bridge.requestApprovalForCommand({
          command, operation_id, payload: record.payload, pin: String(approval.pin),
          ...(approval.approverStaffId ? { approver_staff_id: approval.approverStaffId } : {})
        })
        if (!UUID.test(String(saved?.approval_id || ''))) throw new Error('The staff PIN approval was not confirmed. Nothing was recorded.')
        record = { ...record, payload: { ...record.payload, approval_id: saved.approval_id } }
        await writeRecovery(record)
        writeMirror(storage, { ...record, base_payload: payload })
      }
    }

    return dispatch(storage, record, false)
  }

  return {
    pending(storage) { return readMirror(storage) },
    async load(storage) {
      const pending = await reconcileRecovery(storage)
      const [staffResult, attendanceResult] = await Promise.all([
        bridge.query('staff.list', { include_suspended: false }),
        bridge.query('workforce.attendance.current', { outlet_id: scope.outlet_id })
      ])
      assertSnapshot(staffResult)
      assertSnapshot(attendanceResult)
      if (staffResult.snapshot_watermark !== attendanceResult.snapshot_watermark) {
        throw new Error('Local workforce data changed while the attendance board was loading. Refresh before relying on it.')
      }
      const staff = staffResult.data.map((row) => {
        if (!isRecord(row) || !UUID.test(String(row.staff_id || '')) || typeof row.display_name !== 'string'
          || !row.display_name.trim() || !['active', 'suspended'].includes(row.status)) {
          throw new Error('The local service returned an invalid staff record.')
        }
        return { id: row.staff_id, name: row.display_name, role: String(row.role || 'staff'), status: row.status }
      }).filter((row) => row.status === 'active')
      const shifts = mapAttendanceRows(attendanceResult.data)
      return { staff, shifts, snapshot_watermark: staffResult.snapshot_watermark, pending }
    },
    async loadSelf(storage) {
      const pending = await reconcileRecovery(storage)
      const result = await bridge.query('workforce.attendance.self', {})
      assertSnapshot(result)
      return {
        staff: [],
        shifts: mapAttendanceRows(result.data, { selfOnly: true }),
        snapshot_watermark: result.snapshot_watermark,
        pending
      }
    },
    clockIn(storage, staffId, options) {
      const staff_id = String(staffId || '')
      if (!UUID.test(staff_id)) throw new Error('Choose an active local staff member before recording attendance.')
      const pin = String(options?.pin || '')
      if (!PIN.test(pin)) throw new Error('The selected staff member must enter their own 4–12 digit Staff PIN to clock in.')
      const payload = { staff_id }
      const role = String(options?.role || '').trim()
      if (role) payload.role = role.slice(0, 40)
      const expectedHours = String(options?.expectedHours ?? '').trim()
      if (expectedHours) {
        if (!/^\d{1,2}(\.\d{1,2})?$/.test(expectedHours) || Number(expectedHours) <= 0 || Number(expectedHours) > 24) {
          throw new Error('Expected hours must be greater than zero and at most 24.')
        }
        payload.expected_hours = expectedHours
      }
      return send(storage, 'workforce.clock.in', payload, { pin, approverStaffId: staff_id })
    },
    clockOut(storage, attendanceId, options) {
      const attendance_id = String(attendanceId || '')
      if (!UUID.test(attendance_id)) throw new Error('Refresh the local attendance list before clocking out.')
      const pin = String(options?.pin || '')
      if (!PIN.test(pin)) throw new Error('The staff member must enter their own 4–12 digit Staff PIN to clock out.')
      const target = String(options?.staffId || '').trim()
      return send(storage, 'workforce.clock.out', { attendance_id },
        { pin, approverStaffId: UUID.test(target) ? target : null })
    },
    clockInSelf(storage, options) {
      const pin = String(options?.pin || '')
      if (!PIN.test(pin)) throw new Error('Enter your own 4–12 digit Staff PIN to clock in.')
      const tradingShiftId = options?.tradingShiftId == null ? '' : String(options.tradingShiftId)
      if (tradingShiftId && !UUID.test(tradingShiftId)) throw new Error('Refresh your Till shift before recording attendance.')
      return send(storage, 'workforce.attendance.self.clock.in', {
        ...(tradingShiftId ? { trading_shift_id: tradingShiftId } : {})
      }, { pin, approverStaffId: scope.actor_staff_id })
    },
    clockOutSelf(storage, attendanceId, options) {
      const id = String(attendanceId || '')
      if (!UUID.test(id)) throw new Error('Refresh your local attendance status before clocking out.')
      const pin = String(options?.pin || '')
      if (!PIN.test(pin)) throw new Error('Enter your own 4–12 digit Staff PIN to clock out.')
      return send(storage, 'workforce.attendance.self.clock.out', { attendance_id: id },
        { pin, approverStaffId: scope.actor_staff_id })
    },
    async retry(storage, options = {}) {
      const recovery = await readRecovery()
      const mirror = readMirror(storage)
      const active = recovery || mirror
      if (!active) throw new Error('There is no saved attendance operation to retry.')
      const basePayload = stripApproval(active.base_payload || active.payload)
      const needsApproval = !active.payload?.approval_id
      if (needsApproval && !PIN.test(String(options?.pin || ''))) {
        throw new Error('The saved attendance operation still needs the staff member’s PIN. Enter it to approve this same operation; the PIN is never saved.')
      }
      const approverStaffId = String(options?.staffId || (SELF_COMMANDS.includes(active.command)
        ? scope.actor_staff_id
        : active.command === 'workforce.clock.in' ? basePayload.staff_id : ''))
      if (needsApproval && !UUID.test(approverStaffId)) {
        throw new Error('The original staff member could not be matched to this saved attendance operation. Refresh before retrying.')
      }
      const approval = needsApproval ? { pin: String(options.pin), approverStaffId } : null
      return send(storage, active.command, basePayload, approval)
    }
  }
}
