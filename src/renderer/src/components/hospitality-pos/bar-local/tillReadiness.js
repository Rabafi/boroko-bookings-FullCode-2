// Read only after PIN activation. The local service establishes the actor scope.
export async function readLocalTillReadiness(bridge, { businessId, outletId, staffId, deviceId, attendanceRequired }) {
  if (typeof bridge?.query !== 'function' || !businessId || !outletId || !staffId || !deviceId) {
    throw new Error('The local serving scope is unavailable. Unlock Till again.')
  }
  const read = async (name, filters) => {
    const result = await bridge.query(name, filters)
    if (result?.complete !== true || result.pagination?.has_more !== false
      || !Array.isArray(result.unavailable) || result.unavailable.length
      || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
      || result.scope?.business_id !== businessId || result.scope?.outlet_id !== outletId
      || result.scope?.actor_staff_id !== staffId || result.scope?.device_id !== deviceId) {
      throw new Error('The local service could not verify this operator’s shift. Open My Shift before taking payments.')
    }
    return result.data
  }
  const mine = await read('cashup.mine', { outlet_id: outletId })
  if (!mine || typeof mine !== 'object' || Array.isArray(mine)) throw new Error('The local Till shift could not be verified.')
  const shift = mine.shift
  if (shift != null && (typeof shift !== 'object' || shift.staff_id !== staffId || !shift.id
    || !['open', 'closed'].includes(shift.status))) throw new Error('The local Till shift is incomplete.')
  if (attendanceRequired) {
    const rows = await read('workforce.attendance.self', {})
    if (!Array.isArray(rows) || rows.length > 1 || rows.some(row => !row?.attendance_id || row.staff_id !== staffId || row.status !== 'open')) {
      throw new Error('The local attendance status could not be verified.')
    }
    if (!rows.length) return { ready: false, reason: 'attendance' }
  }
  return shift?.status === 'open' ? { ready: true, shift } : { ready: false, reason: 'shift' }
}
