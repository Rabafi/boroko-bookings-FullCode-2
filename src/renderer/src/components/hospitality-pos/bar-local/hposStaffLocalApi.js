// @ts-check

const PENDING_KEY_PREFIX = 'hpos:bar-local:staff.create:'
const ROLES = new Set(['manager', 'cashier'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const STATUS_VALUES = new Set(['active', 'suspended'])
const validCapabilities = (value) => Array.isArray(value) && value.length <= 40
  && value.every((capability) => typeof capability === 'string' && /^[a-z][a-z0-9_.]{1,79}$/.test(capability))
  && new Set(value).size === value.length

/** @param {any} bridge @param {{businessId?:string, outletId?:string, staffId?:string}} scope */
export function createLocalStaffApi(bridge, scope = {}) {
  const businessId = typeof scope.businessId === 'string' ? scope.businessId : ''
  const outletId = typeof scope.outletId === 'string' ? scope.outletId : ''
  const staffId = typeof scope.staffId === 'string' ? scope.staffId : ''
  if (!bridge || !businessId || !outletId || !staffId) throw new Error('Local business, outlet, or staff scope is unavailable. Sign in again before managing staff.')
  for (const name of ['command', 'retryOperation', 'getOperation', 'getOpenIntents', 'requestApprovalForCommand', 'getControlRecovery', 'setControlRecovery', 'clearControlRecovery']) {
    if (typeof bridge[name] !== 'function') throw new Error('The protected local staff recovery store is unavailable. No account was changed.')
  }
  const pendingKey = `${PENDING_KEY_PREFIX}${businessId}:${staffId}`
  const recoveryKey = `staff:create:${businessId}:${staffId}`
  const statusKey = (targetStaffId) => `staff:status:${businessId}:${staffId}:${targetStaffId}`
  const updateKey = (targetStaffId) => `staff:update:${businessId}:${staffId}:${targetStaffId}`

  // Non-authoritative synchronous read view for the original Staff screen's
  // pending banner. The encrypted controlRecovery record is authoritative for
  // retry; the PIN is never saved in either record.
  const readMirror = (storage) => {
    try {
      const value = JSON.parse(storage?.getItem(pendingKey) || 'null')
      return record(value) && value.business_id === businessId && value.staff_id === staffId && UUID.test(String(value.operation_id))
        ? { business_id: businessId, staff_id: staffId, operation_id: String(value.operation_id), command: value.command || 'staff.create' }
        : null
    } catch { return null }
  }
  const writeMirror = (storage, pending) => {
    try { storage?.setItem(pendingKey, JSON.stringify(pending)) }
    catch { throw new Error('The staff change could not be saved for safe retry. Nothing was sent.') }
  }
  const readRecovery = async () => {
    const value = await bridge.getControlRecovery(recoveryKey)
    if (value == null) return null
    if (!record(value) || value.kind !== 'operation' || value.command !== 'staff.create'
      || !UUID.test(String(value.operation_id || '')) || !record(value.payload)) {
      throw new Error('The saved local staff recovery record is unreadable. Keep the saved records and contact support.')
    }
    return value
  }
  const readStatusRecovery = async (targetStaffId) => {
    const value = await bridge.getControlRecovery(statusKey(targetStaffId))
    if (value == null) return null
    const payload = value?.payload
    if (!record(value) || value.kind !== 'operation' || value.command !== 'staff.status'
      || !UUID.test(String(value.operation_id || '')) || !record(payload)
      || payload.staff_id !== targetStaffId || !STATUS_VALUES.has(payload.status)
      || typeof payload.reason !== 'string' || !payload.reason.trim() || payload.reason.length > 500
      || (payload.approval_id != null && !UUID.test(String(payload.approval_id)))
      || Object.keys(payload).some((field) => !['staff_id', 'status', 'reason', 'approval_id'].includes(field) || /pin|password|secret/i.test(field))) {
      throw new Error('The saved local staff-status action is unreadable. Keep it and contact support before changing access.')
    }
    return { key: statusKey(targetStaffId), command: 'staff.status', operation_id: value.operation_id, payload }
  }
  const readUpdateRecovery = async (targetStaffId) => {
    const value = await bridge.getControlRecovery(updateKey(targetStaffId))
    if (value == null) return null
    const payload = value?.payload
    if (!record(value) || value.kind !== 'operation' || value.command !== 'staff.update'
      || !UUID.test(String(value.operation_id || '')) || !record(payload) || typeof value.pin_required !== 'boolean'
      || payload.staff_id !== targetStaffId || !Number.isSafeInteger(payload.expected_version) || payload.expected_version < 1
      || typeof payload.display_name !== 'string' || !payload.display_name.trim() || payload.display_name.length > 120
      || !ROLES.has(payload.role) || typeof payload.reason !== 'string' || payload.reason.trim().length < 8 || payload.reason.length > 500
      || (payload.capabilities !== undefined && (!validCapabilities(payload.capabilities)
        || !payload.capabilities.includes('pos.view')
        || JSON.stringify([...payload.capabilities].sort()) !== JSON.stringify(payload.capabilities)))
      || (payload.approval_id != null && !UUID.test(String(payload.approval_id)))
      || Object.keys(payload).some((field) => !['staff_id', 'expected_version', 'display_name', 'role', 'capabilities', 'reason', 'approval_id'].includes(field) || /pin|password|secret/i.test(field))) {
      throw new Error('The saved local staff-profile update is unreadable. Keep it and contact support before editing staff access.')
    }
    return { key: updateKey(targetStaffId), command: 'staff.update', operation_id: value.operation_id,
      payload, pin_required: value.pin_required }
  }
  const clearBoth = async (storage, operationId, expectedState) => {
    await bridge.clearControlRecovery({ key: recoveryKey, operation_id: operationId, expected_state: expectedState })
    storage?.removeItem(pendingKey)
  }
  const settle = async (storage, operationId, result) => {
    if (result?.outcome === 'committed_local') {
      await clearBoth(storage, operationId, 'committed_local')
      return result
    }
    if (result?.outcome === 'refused') {
      await clearBoth(storage, operationId, 'terminal_refusal')
      throw new Error(result.error?.message || 'The local Bar authority refused the staff change. No account was created.')
    }
    throw new Error('The staff operation is unresolved. Retry the saved operation; do not create the account again.')
  }
  const syncMirror = async (storage) => {
    const saved = await readRecovery()
    const mirror = readMirror(storage)
    if (saved) {
      if (!mirror || mirror.operation_id !== saved.operation_id) {
        writeMirror(storage, { business_id: businessId, staff_id: staffId, operation_id: saved.operation_id, command: saved.command })
      }
    } else if (mirror) {
      storage?.removeItem(pendingKey)
    }
  }
  const queryStaff = async () => {
    const result = await bridge.query('staff.list', { include_suspended: true })
    if (!record(result) || result.complete !== true || result.pagination?.has_more !== false || !Number.isSafeInteger(result.snapshot_watermark)
      || !record(result.scope) || result.scope.business_id !== businessId || result.scope.outlet_id !== outletId
      || result.scope.actor_staff_id !== staffId || !Array.isArray(result.data)) {
      throw new Error('The local staff list is incomplete or belongs to another Bar session. No hosted staff data was used.')
    }
    return result.data.map((row) => {
      if (!record(row) || !UUID.test(String(row.staff_id || '')) || typeof row.display_name !== 'string'
        || !ROLES.has(row.role) && !['owner', 'stock', 'finance'].includes(row.role)
        || !['active', 'suspended'].includes(row.status) || !Number.isSafeInteger(row.version) || row.version < 1
        || !Array.isArray(row.capabilities)) throw new Error('The local service returned an invalid staff identity.')
      return { id: row.staff_id, name: row.display_name, email: '', role: row.role, status: row.status,
        capabilities: Array.isArray(row.capabilities) ? row.capabilities.map(String) : [],
        created_at: row.created_at, capability_overrides: {}, allowed_outlet_ids: [outletId], version: row.version,
        local_capabilities: row.capabilities }
    })
  }
  // Adapter pre-check mirroring the Staff screen derivation and the service
  // rule: suspending the last active owner is refused before any saved
  // recovery action, approval request or command is created. The service
  // still re-checks under lock, so this can never weaken the authoritative
  // guard; it only stops a doomed action from being saved for retry.
  const assertCanSuspendStaff = (staffRows, targetStaffId, nextStatus) => {
    if (nextStatus !== 'suspended') return
    const target = staffRows.find((row) => row.id === targetStaffId)
    if (!target) throw new Error('The staff member to suspend could not be verified in the local staff list. No status was changed.')
    if (String(target.role || '').toLowerCase() !== 'owner' || target.status !== 'active') return
    const activeOwners = staffRows.filter((row) => String(row.role || '').toLowerCase() === 'owner' && row.status === 'active').length
    if (activeOwners <= 1) throw new Error('At least one active owner must remain. This staff member is the last active owner, so their access cannot be suspended. No status was changed.')
  }
  const pendingStatusActions = async (staffRows) => {
    const actions = []
    for (const target of staffRows) {
      if (target.id === staffId) continue
      const action = await readStatusRecovery(target.id)
      if (action) actions.push({ ...action, target_staff_id: target.id, target_name: target.name })
    }
    if (actions.length > 1) throw new Error('More than one local staff-status action is awaiting recovery. Resolve the saved actions before changing access.')
    return actions
  }
  const pendingUpdateActions = async (staffRows) => {
    const actions = []
    for (const target of staffRows) {
      if (target.id === staffId) continue
      const action = await readUpdateRecovery(target.id)
      if (action) actions.push({ ...action, target_staff_id: target.id, target_name: target.name })
    }
    if (actions.length > 1) throw new Error('More than one local staff-profile update is awaiting recovery. Resolve the saved actions before editing staff.')
    return actions
  }
  const dispatchStatus = async (saved, pin) => {
    const current = await readStatusRecovery(saved.payload.staff_id)
    if (!current || current.operation_id !== saved.operation_id || current.command !== saved.command
      || ['staff_id', 'status', 'reason', 'approval_id'].some((field) => current.payload[field] !== saved.payload[field])) {
      throw new Error('The saved staff-status action changed before dispatch. Refresh the Staff page and retry the saved action.')
    }
    let action = current
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal cannot be checked. Keep the saved status action and contact support.')
    const own = open.find((entry) => entry?.operation_id === action.operation_id)
    if (own && own.command !== action.command) throw new Error('The saved staff-status action does not match its journal. Keep it and contact support.')
    if (open.some((entry) => entry?.operation_id !== action.operation_id)) throw new Error('Resolve the earlier local operation before changing staff access.')
    if (own && !action.payload.approval_id) throw new Error('The status operation is journaled without its approval. Keep the saved action and contact support.')
    if (!action.payload.approval_id) {
      if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('Enter the approving manager’s 4–12 digit PIN for this staff-status change.')
      const approval = await bridge.requestApprovalForCommand({
        command: action.command, operation_id: action.operation_id, payload: action.payload, pin: String(pin)
      })
      if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('The independent staff-status approval was not confirmed. The saved action is unchanged.')
      action = { ...action, payload: { ...action.payload, approval_id: approval.approval_id } }
      await bridge.setControlRecovery({ key: action.key, record: {
        kind: 'operation', operation_id: action.operation_id, command: action.command, payload: action.payload
      } })
    }
    const result = own
      ? await bridge.retryOperation(action.operation_id)
      : await bridge.command({ command: action.command, operation_id: action.operation_id, payload: action.payload })
    if (result?.outcome === 'committed_local') {
      await bridge.clearControlRecovery({ key: action.key, operation_id: action.operation_id, expected_state: 'committed_local' })
      return { success: true, result: result.result || result.receipt || null, replayed: result.replayed === true }
    }
    if (result?.outcome === 'refused') {
      await bridge.clearControlRecovery({ key: action.key, operation_id: action.operation_id, expected_state: 'terminal_refusal' })
      throw new Error(result?.error?.message || 'The local Bar authority refused the staff-status change.')
    }
    throw new Error(result?.error?.message || 'The staff-status result is uncertain. Retry the same saved action; do not create another operation.')
  }
  const dispatchUpdate = async (saved, input) => {
    const current = await readUpdateRecovery(saved.payload.staff_id)
    if (!current || current.operation_id !== saved.operation_id || current.command !== saved.command
      || current.pin_required !== saved.pin_required
      || ['staff_id', 'expected_version', 'display_name', 'role', 'reason', 'approval_id'].some((field) => current.payload[field] !== saved.payload[field])
      || JSON.stringify(current.payload.capabilities ?? null) !== JSON.stringify(saved.payload.capabilities ?? null)) {
      throw new Error('The saved staff-profile update changed before dispatch. Refresh the Staff page and retry the saved action.')
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal cannot be checked. Keep the saved staff update and contact support.')
    const own = open.find((entry) => entry?.operation_id === current.operation_id)
    if (own && own.command !== current.command) throw new Error('The saved staff update does not match its operation journal. Keep it and contact support.')
    if (open.some((entry) => entry?.operation_id !== current.operation_id)) throw new Error('Resolve the earlier local operation before editing staff.')
    if (own) {
      const result = await bridge.retryOperation(current.operation_id)
      if (result?.outcome === 'committed_local' || result?.outcome === 'refused') {
        await bridge.clearControlRecovery({ key: current.key, operation_id: current.operation_id,
          expected_state: result.outcome === 'committed_local' ? 'committed_local' : 'terminal_refusal' })
        if (result.outcome === 'refused') throw new Error(result?.error?.message || 'The local authority refused this staff update.')
        return { success: true, result: result.result || result.receipt || null, replayed: result.replayed === true }
      }
      throw new Error('The staff update remains unresolved. Retry the same saved operation; do not create another update.')
    }

    // A command can finish just before the UI persists its terminal marker.
    // Read the authoritative receipt before asking for another approval.
    try {
      const status = await bridge.getOperation(current.operation_id)
      if (status?.status === 'committed' || status?.status === 'refused') {
        await bridge.clearControlRecovery({ key: current.key, operation_id: current.operation_id,
          expected_state: status.status === 'committed' ? 'committed_local' : 'terminal_refusal' })
        if (status.status === 'refused') throw new Error(status?.error?.message || 'The local authority refused this staff update.')
        return { success: true, result: status.result || status.receipt || null, replayed: true }
      }
      if (status?.status === 'executing') {
        const result = await bridge.retryOperation(current.operation_id)
        if (result?.outcome === 'committed_local' || result?.outcome === 'refused') {
          await bridge.clearControlRecovery({ key: current.key, operation_id: current.operation_id,
            expected_state: result.outcome === 'committed_local' ? 'committed_local' : 'terminal_refusal' })
          if (result.outcome === 'refused') throw new Error(result?.error?.message || 'The local authority refused this staff update.')
          return { success: true, result: result.result || result.receipt || null, replayed: true }
        }
        throw new Error('The staff update remains unresolved. Retry the same saved operation.')
      }
    } catch (cause) {
      if (cause?.code !== 'OPERATION_NOT_FOUND') throw cause
    }

    const pin = typeof input?.pin === 'string' ? input.pin : ''
    const approverPin = typeof input?.approverPin === 'string' ? input.approverPin : ''
    if (current.pin_required && !/^\d{4,12}$/.test(pin)) throw new Error('Re-enter the target staff member’s new 4–12 digit PIN to resume this saved update.')
    const commandPayload = { ...current.payload, ...(current.pin_required ? { pin } : {}) }
    let action = current
    if (!action.payload.approval_id) {
      if (!/^\d{4,12}$/.test(approverPin)) throw new Error('Enter a different authorised manager PIN to approve this staff update.')
      const approval = await bridge.requestApprovalForCommand({ command: action.command,
        operation_id: action.operation_id, payload: commandPayload, pin: approverPin })
      if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('Independent approval was not confirmed. The saved update remains available.')
      action = { ...action, payload: { ...action.payload, approval_id: approval.approval_id } }
      await bridge.setControlRecovery({ key: action.key, record: {
        kind: 'operation', operation_id: action.operation_id, command: action.command,
        payload: action.payload, pin_required: action.pin_required
      } })
    }
    const result = await bridge.command({ command: action.command, operation_id: action.operation_id,
      payload: { ...commandPayload, approval_id: action.payload.approval_id } })
    if (result?.outcome === 'committed_local' || result?.outcome === 'refused') {
      await bridge.clearControlRecovery({ key: action.key, operation_id: action.operation_id,
        expected_state: result.outcome === 'committed_local' ? 'committed_local' : 'terminal_refusal' })
      if (result.outcome === 'refused') throw new Error(result?.error?.message || 'The local authority refused this staff update.')
      return { success: true, result: result.result || result.receipt || null, replayed: result.replayed === true }
    }
    throw new Error(result?.error?.message || 'The staff update result is uncertain. Retry the same saved operation; do not start another update.')
  }
  return {
    async list() {
      await syncMirror(typeof window !== 'undefined' ? window.localStorage : null)
      return queryStaff()
    },
    async listPendingStatusActions(staffRows) { return pendingStatusActions(Array.isArray(staffRows) ? staffRows : await queryStaff()) },
    async listPendingUpdateActions(staffRows) { return pendingUpdateActions(Array.isArray(staffRows) ? staffRows : await queryStaff()) },
    pending(storage) { return readMirror(storage) },
    async create(storage, input) {
      if (readMirror(storage)) throw new Error('Resolve the saved staff operation before creating another local account.')
      if (await readRecovery()) throw new Error('Resolve the saved staff operation before creating another local account.')
      if ((await pendingStatusActions(await queryStaff())).length) throw new Error('Retry the saved staff-status action before creating another local account.')
      if ((await pendingUpdateActions(await queryStaff())).length) throw new Error('Retry the saved staff-profile update before creating another local account.')
      const name = typeof input?.display_name === 'string' ? input.display_name.trim() : ''
      const role = typeof input?.role === 'string' ? input.role : ''
      const pin = typeof input?.pin === 'string' ? input.pin : ''
      if (!name || name.length > 120) throw new Error('Enter a staff name of 1–120 characters.')
      if (!ROLES.has(role)) throw new Error('Choose Manager or Cashier for this local Bar account.')
      if (!/^\d{4,12}$/.test(pin)) throw new Error('Set a private staff PIN between 4 and 12 digits.')
      const operation_id = globalThis.crypto?.randomUUID?.()
      if (!UUID.test(String(operation_id || ''))) throw new Error('A stable operation ID could not be created. No staff account was submitted.')
      await bridge.setControlRecovery({ key: recoveryKey, record: {
        kind: 'operation', operation_id, command: 'staff.create', payload: { display_name: name, role }
      } })
      writeMirror(storage, { business_id: businessId, staff_id: staffId, operation_id, command: 'staff.create' })
      return settle(storage, operation_id, await bridge.command({ command: 'staff.create', operation_id, payload: { display_name: name, role, pin } }))
    },
    async retry(storage) {
      const saved = await readRecovery()
      const mirror = readMirror(storage)
      if (!saved && !mirror) throw new Error('There is no saved local staff operation to retry.')
      const operation_id = saved?.operation_id || mirror.operation_id
      return settle(storage, operation_id, await bridge.retryOperation(operation_id))
    },
    async changeStatus(input) {
      const targetStaffId = String(input?.targetStaffId || '')
      const status = String(input?.status || '')
      const reason = typeof input?.reason === 'string' ? input.reason.trim() : ''
      if (!UUID.test(targetStaffId) || targetStaffId === staffId) throw new Error('Choose another local staff member. You cannot change your own status.')
      if (!STATUS_VALUES.has(status)) throw new Error('Choose Active or Suspended for the staff status.')
      if (!reason || reason.length > 500) throw new Error('Enter a reason of 1–500 characters for this access change.')
      if (await readRecovery()) throw new Error('Retry the saved staff-creation action before changing staff access.')
      const staffRows = await queryStaff()
      assertCanSuspendStaff(staffRows, targetStaffId, status)
      const pending = await pendingStatusActions(staffRows)
      const existing = pending.find((action) => action.target_staff_id === targetStaffId)
      const payload = { staff_id: targetStaffId, status, reason }
      let saved = await readStatusRecovery(targetStaffId)
      if (saved) {
        if (saved.payload.staff_id !== payload.staff_id || saved.payload.status !== payload.status || saved.payload.reason !== payload.reason) {
          throw new Error('A different staff-status action is saved. Retry that exact action before changing the reason or status.')
        }
      } else {
        if (pending.length || existing) throw new Error('Retry the saved staff-status action before changing another staff member’s access.')
        const open = await bridge.getOpenIntents()
        if (!Array.isArray(open)) throw new Error('The local operation journal cannot be checked. No staff status was changed.')
        if (open.length) throw new Error('Resolve the earlier local operation before changing staff access.')
        saved = { key: statusKey(targetStaffId), command: 'staff.status', operation_id: globalThis.crypto?.randomUUID?.(), payload }
        if (!UUID.test(String(saved.operation_id || ''))) throw new Error('A stable operation ID could not be created. No status change was sent.')
        await bridge.setControlRecovery({ key: saved.key, record: {
          kind: 'operation', operation_id: saved.operation_id, command: saved.command, payload: saved.payload
        } })
      }
      return dispatchStatus(saved, input?.pin)
    },
    async retryStatus(input) {
      const targetStaffId = String(input?.targetStaffId || '')
      if (!UUID.test(targetStaffId) || targetStaffId === staffId) throw new Error('The saved staff-status target could not be verified.')
      const saved = await readStatusRecovery(targetStaffId)
      if (!saved) throw new Error('There is no saved staff-status action for this identity. Refresh before continuing.')
      // Re-check against the current staff list before dispatch: a saved
      // suspension must not run if its target has since become the last
      // active owner. The saved action stays intact for a later retry
      // once another owner is active; nothing is cleared or consumed.
      if (saved.payload.status === 'suspended') {
        assertCanSuspendStaff(await queryStaff(), targetStaffId, saved.payload.status)
      }
      return dispatchStatus(saved, input?.pin)
    },
    async update(input) {
      const targetStaffId = String(input?.targetStaffId || '')
      const displayName = typeof input?.displayName === 'string' ? input.displayName.trim() : ''
      const role = typeof input?.role === 'string' ? input.role : ''
      const reason = typeof input?.reason === 'string' ? input.reason.trim() : ''
      const pin = typeof input?.newPin === 'string' ? input.newPin : ''
      const capabilities = input?.capabilities
      const expectedVersion = Number(input?.expectedVersion)
      if (!UUID.test(targetStaffId) || targetStaffId === staffId) throw new Error('Choose another local staff member. You cannot edit your own access here.')
      if (!displayName || displayName.length > 120) throw new Error('Enter a staff name of 1–120 characters.')
      if (!ROLES.has(role)) throw new Error('Choose Manager or Cashier for this local Bar account.')
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new Error('The staff profile version is unavailable. Refresh the Staff page before editing.')
      if (reason.length < 8 || reason.length > 500) throw new Error('Enter a reason of 8–500 characters for this staff change.')
      if (pin && !/^\d{4,12}$/.test(pin)) throw new Error('A new local staff PIN must contain 4–12 digits.')
      if (!validCapabilities(capabilities) || !capabilities.includes('pos.view')) throw new Error('Keep View POS enabled and choose a valid, unique set of local permissions before saving this profile.')
      if (await readRecovery()) throw new Error('Retry the saved staff-creation action before editing a staff member.')
      const otherPending = [...await pendingStatusActions(await queryStaff()), ...await pendingUpdateActions(await queryStaff())]
      const saved = await readUpdateRecovery(targetStaffId)
      const basePayload = { staff_id: targetStaffId, expected_version: expectedVersion,
        display_name: displayName, role, capabilities: [...capabilities].sort(), reason }
      let action = saved
      if (action) {
        if (['staff_id', 'expected_version', 'display_name', 'role', 'reason'].some((field) => action.payload[field] !== basePayload[field])
          || JSON.stringify(action.payload.capabilities ?? null) !== JSON.stringify(basePayload.capabilities)
          || action.pin_required !== Boolean(pin)) {
          throw new Error('A different staff-profile update is saved. Retry that exact update before changing its details.')
        }
      } else {
        if (otherPending.length) throw new Error('Retry the saved staff operation before changing another staff member’s access.')
        const open = await bridge.getOpenIntents()
        if (!Array.isArray(open)) throw new Error('The local operation journal cannot be checked. No staff profile was changed.')
        if (open.length) throw new Error('Resolve the earlier local operation before editing staff.')
        action = { key: updateKey(targetStaffId), command: 'staff.update',
          operation_id: globalThis.crypto?.randomUUID?.(), payload: basePayload, pin_required: Boolean(pin) }
        if (!UUID.test(String(action.operation_id || ''))) throw new Error('A stable operation ID could not be created. No staff update was sent.')
        await bridge.setControlRecovery({ key: action.key, record: {
          kind: 'operation', operation_id: action.operation_id, command: action.command,
          payload: action.payload, pin_required: action.pin_required
        } })
      }
      return dispatchUpdate(action, { pin, approverPin: input?.approverPin })
    },
    async retryUpdate(input) {
      const targetStaffId = String(input?.targetStaffId || '')
      if (!UUID.test(targetStaffId) || targetStaffId === staffId) throw new Error('The saved staff-update target could not be verified.')
      const saved = await readUpdateRecovery(targetStaffId)
      if (!saved) throw new Error('There is no saved local staff update for this identity. Refresh before continuing.')
      return dispatchUpdate(saved, input)
    }
  }
}
