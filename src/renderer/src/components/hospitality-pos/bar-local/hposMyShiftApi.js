// @ts-check

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0

/** @param {any} bridge @param {{businessId?: string|null, outletId?: string|null, staffId?: string|null, deviceId?: string|null}} scope */
export function createLocalHposMyShiftApi(bridge, scope = {}) {
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function'
    || typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') {
    throw new TypeError('The local Bar shift bridge is incomplete.')
  }
  const businessId = typeof scope.businessId === 'string' ? scope.businessId : null
  const outletId = typeof scope.outletId === 'string' ? scope.outletId : null
  const staffId = typeof scope.staffId === 'string' ? scope.staffId : null
  const deviceId = typeof scope.deviceId === 'string' ? scope.deviceId : null
  const readMine = async () => {
    if (!businessId || !outletId || !staffId) throw new Error('Your local business, staff and outlet scope is unavailable. Refresh the Bar session.')
    const response = await bridge.query('cashup.mine', { outlet_id: outletId })
    if (!isRecord(response) || response.complete !== true || response.pagination?.has_more !== false || !isRecord(response.scope)
      || response.scope.business_id !== businessId || response.scope.outlet_id !== outletId
      || response.scope.actor_staff_id !== staffId || (deviceId && response.scope.device_id !== deviceId)) {
      throw new Error('The local service did not return a complete shift for your staff and outlet. No cloud data was used.')
    }
    if (!isRecord(response.data)) throw new Error('The local service returned no shift data. Refresh before taking payment.')
    const row = response.data.shift
    const submission = response.data.submission
    if (row === null || row === undefined) return { shift: null, submission: submission || null }
    if (!isRecord(row) || !['open', 'closed'].includes(row.status) || row.staff_id !== staffId || !nonEmpty(row.id)
      || !nonEmpty(row.opening_float) || !nonEmpty(row.opened_at) || !Number.isSafeInteger(row.version) || row.version < 1) {
      throw new Error('The local service returned an incomplete shift. Refresh before taking payment.')
    }
    // cashup.mine deliberately returns the most recent closed shift when no
    // shift is open so My Cash-up can show its review status. It is not an
    // active shift, and must not prevent My Shift from offering a new one.
    if (row.status === 'closed') {
      return { shift: null, submission: submission || null }
    }
    return { shift: {
      id: row.id,
      outlet_id: outletId,
      cashier_id: staffId,
      status: 'open',
      opening_float: row.opening_float,
      opened_at: row.opened_at,
      business_date: row.business_date,
      version: row.version
    }, submission: submission || null }
  }
  const openShift = async ({ openingFloat, operationId, legacyAttempt = false }) => {
    if (!outletId || !staffId) throw new Error('Your local staff and outlet scope is unavailable. Refresh the Bar session.')
    if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(openingFloat ?? '')) || !nonEmpty(operationId)) {
      throw new Error('Enter a valid non-negative opening float and keep the saved operation ID.')
    }
    const confirmOpenShift = async (result) => {
      try {
        const { shift } = await readMine()
        const expectedId = result?.result?.shift_id || result?.receipt?.shift_id
        if (shift && nonEmpty(expectedId) && shift.id === expectedId) return shift
      } catch { /* The committed operation is retained for reconciliation. */ }
      throw Object.assign(new Error('The shift-start operation was confirmed, but the current shift could not be verified. Refresh My Shift before taking payments; retry only the saved operation if needed.'), { outcome: 'committed_unverified' })
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('Saved local operations could not be checked. Restore the operation journal before starting a shift.')
    if (open.length) {
      const prior = open.length === 1 && open[0]?.command === 'shift.open' ? open[0] : null
      if (!prior || prior.operation_id !== operationId) throw new Error('Resolve the saved shift-start operation before starting another shift.')
      const recovered = await bridge.retryOperation(operationId)
      if (recovered?.outcome !== 'committed_local') throw Object.assign(new Error(recovered?.error?.message || 'The saved shift start is unresolved. Retry the same operation.'), { outcome: recovered?.outcome || 'unknown' })
      return confirmOpenShift(recovered)
    }
    if (legacyAttempt) throw new Error('The older saved shift start has no recoverable amount or open journal entry. Refresh My Shift and ask a manager to verify the original operation before starting another shift.')
    const result = await bridge.command({ command: 'shift.open', operation_id: operationId, payload: { opening_float: String(openingFloat) } })
    if (result?.outcome !== 'committed_local') throw Object.assign(new Error(result?.error?.message || 'The local service did not confirm the shift start. Check saved operations before trying again.'), { outcome: result?.outcome || 'unknown' })
    return confirmOpenShift(result)
  }
  const changeOwnPin = async ({ currentPin, newPin, operationId }) => {
    if (!outletId || !staffId) throw new Error('Your local staff and outlet scope is unavailable. Refresh the Bar session.')
    if (!/^\d{4,12}$/.test(String(currentPin || '')) || !/^\d{4,12}$/.test(String(newPin || '')) || currentPin === newPin) {
      throw new Error('Enter your current PIN and a different new PIN of 4–12 digits.')
    }
    const id = operationId === undefined ? globalThis.crypto?.randomUUID?.() : operationId
    if (!nonEmpty(id) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      throw new Error('A stable local PIN-change operation ID could not be created. No change was submitted.')
    }
    const result = await bridge.command({
      command: 'staff.pin.change_own',
      operation_id: id,
      payload: { current_pin: String(currentPin), pin: String(newPin) }
    })
    if (result?.outcome === 'committed_local') return result
    if (result?.outcome === 'refused') {
      throw Object.assign(new Error(result?.error?.message || 'The local Bar service refused the PIN change. No change was made.'), { operationId: id, outcomeUnknown: false })
    }
    throw Object.assign(new Error(result?.error?.message || 'The PIN-change outcome is not confirmed. Keep both PIN entries unchanged and retry this saved operation.'), { operationId: id, outcomeUnknown: true })
  }
  return { readMine, openShift, changeOwnPin }
}
