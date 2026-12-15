// @ts-check
// Durable local adapter for the shared physical drawer. Every money movement,
// handover count, closing count and review is one server-authoritative
// operation; an ambiguous timeout is retried with its original operation id
// and never with a fresh one. Operator PINs prove identity for drawer moves and
// handover counts; a manager PIN approves the closing review.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const amount = /^[0-9]{1,12}(\.[0-9]{1,2})?$/
const MOVEMENT_TYPES = ['drop_to_safe', 'paid_out', 'float_topup', 'pouch_to_drawer', 'drawer_to_pouch']
const PERIOD_STATUS = ['open', 'submitted', 'approved', 'rejected']
const DRAWER_COMMANDS = Object.freeze({
  open: 'drawer.period.open', movement: 'drawer.period.movement', count: 'drawer.period.count',
  submit: 'drawer.period.submit', review: 'drawer.period.review', handover: 'drawer.period.handover'
})

/** @param {any} value */
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0

/**
 * @param {any} bridge
 * @param {{businessId?: string|null, outletId?: string|null, actorId?: string|null, deviceId?: string|null}} scope
 */
export function createLocalHposDrawerApi(bridge, scope = {}) {
  for (const name of ['query', 'command', 'requestApprovalForCommand', 'getOpenIntents', 'retryOperation', 'getControlRecovery', 'listDrawerRecovery', 'setControlRecovery', 'clearControlRecovery', 'getStatus', 'getCatalogueSnapshot']) {
    if (!bridge || typeof bridge[name] !== 'function') throw new TypeError('The local Bar drawer bridge is incomplete. Restore the local service before counting cash.')
  }
  const outletId = String(scope.outletId || '')
  const actorId = String(scope.actorId || '')
  const businessId = String(scope.businessId || '')
  const deviceId = String(scope.deviceId || '')
  if (!uuid.test(businessId) || !uuid.test(outletId) || !uuid.test(actorId) || !uuid.test(deviceId)) {
    throw new Error('The local Bar, outlet, staff member and till are required before opening the shared drawer.')
  }

  const keyFor = (/** @type {string} */ action, /** @type {string} */ reference) => `drawer:${action}:${outletId}:${reference}`

  const withoutApproval = (/** @type {Record<string, any>} */ payload) => JSON.stringify(
    Object.fromEntries(Object.entries(payload).filter(([field]) => field !== 'approval_id').sort(([a], [b]) => a.localeCompare(b)))
  )

  /** Ask the bridge to clear only the exact operation and matching terminal state. */
  const finish = async (/** @type {any} */ result, /** @type {string} */ key, /** @type {string} */ operationId,
    /** @type {((result: any) => void)|null} */ verify = null) => {
    if (result?.ok === true && result.outcome === 'committed_local') {
      // A promised atomic side effect must be confirmed by the service result
      // before the durable recovery marker is cleared. Otherwise a committed
      // Till close with an unclosed attendance period could not be recovered.
      if (verify) verify(result)
      await bridge.clearControlRecovery({ key, operation_id: operationId, expected_state: 'committed_local' })
      return result
    }
    if (result?.ok === false && result.outcome === 'refused') {
      await bridge.clearControlRecovery({ key, operation_id: operationId, expected_state: 'terminal_refusal' })
      const message = result?.error?.message || result?.error?.safe_message
        || 'The local Bar service refused this drawer action. Refresh before trying again.'
      throw Object.assign(new Error(message), { outcome: 'refused', operationId })
    }
    const message = result?.error?.message || result?.error?.safe_message
      || 'The local Bar service did not confirm this drawer action. Recover its saved operation before starting another.'
    throw Object.assign(new Error(message), { outcome: result?.outcome || 'unknown', operationId })
  }

  const validatePeriod = (/** @type {any} */ period) => {
    if (period == null) return null
    if (!uuid.test(String(period.id || '')) || !PERIOD_STATUS.includes(period.status)
      || !amount.test(String(period.opening_float || '')) || !Number.isSafeInteger(period.version) || period.version < 1) {
      throw new Error('The local drawer period is incomplete. Refresh before counting or moving cash.')
    }
    return period
  }

  const readPendingActions = async () => {
    const rows = await bridge.listDrawerRecovery()
    if (!Array.isArray(rows)) throw new Error('The saved drawer actions could not be listed safely. Keep the local Bar profile and contact the owner.')
    const keys = new Set()
    const operationIds = new Set()
    return rows.map((item) => {
      const key = String(item?.key || '')
      const match = /^drawer:(open|movement|count|submit|review|handover):([0-9a-f-]{36}):(period|[0-9a-f-]{36})$/i.exec(key)
      const record = item?.record
      if (!match || match[2].toLowerCase() !== outletId.toLowerCase()
        || record?.kind !== 'operation' || record.command !== DRAWER_COMMANDS[match[1].toLowerCase()]
        || !uuid.test(String(record.operation_id || '')) || !record.payload || typeof record.payload !== 'object') {
        throw new Error('A saved shared-drawer action belongs to another outlet or could not be verified. Keep it and contact the owner.')
      }
      const action = match[1].toLowerCase()
      const reference = match[3]
      const payloadReference = action === 'open' ? 'period'
        : action === 'handover' ? String(record.payload.shift_id || '')
          : String(record.payload.period_id || '')
      if (reference.toLowerCase() !== payloadReference.toLowerCase()) {
        throw new Error('A saved shared-drawer key does not match its original action. Keep it and contact the owner.')
      }
      if (keys.has(key) || operationIds.has(record.operation_id)) {
        throw new Error('Duplicate shared-drawer recovery records were found. Keep all records and contact the owner.')
      }
      keys.add(key)
      operationIds.add(record.operation_id)
      const targetStaffId = String(item?.target_staff_id || record.target_staff_id || '')
      if (action === 'handover' && targetStaffId && !uuid.test(targetStaffId)) {
        throw new Error('The saved staff handover operator could not be verified. Keep it and contact the owner.')
      }
      return {
        key, command: record.command, operation_id: record.operation_id, payload: record.payload,
        ...(action === 'handover' && uuid.test(targetStaffId) ? { target_staff_id: targetStaffId } : {})
      }
    }).sort((a, b) => a.key.localeCompare(b.key))
  }

  const read = async () => {
    const [status, snapshot] = await Promise.all([bridge.getStatus(), bridge.getCatalogueSnapshot()])
    const authority = status?.adapter?.authority
    const authenticatedScope = snapshot?.scope
    if (status?.authority_mode !== 'bar_local' || !authority || authority.authority_mode !== 'bar_local'
      || authority.business_id !== businessId || authority.active_outlet_id !== outletId
      || !uuid.test(String(authority.authority_id || ''))
      || !Number.isSafeInteger(authority.authority_epoch) || authority.authority_epoch < 1
      || snapshot?.complete !== true || !authenticatedScope || typeof authenticatedScope !== 'object'
      || authenticatedScope.business_id !== businessId || authenticatedScope.outlet_id !== outletId
      || authenticatedScope.actor_staff_id !== actorId || authenticatedScope.device_id !== deviceId
      || typeof authenticatedScope.role !== 'string') {
      throw new Error('The authenticated Bar business, outlet, till or authority could not be verified. Refresh before counting cash.')
    }
    const result = await bridge.query('drawer.period', { outlet_id: outletId })
    const scope = result?.scope
    if (result?.complete !== true || !result.data || typeof result.data !== 'object'
      || result.pagination?.has_more !== false || !Array.isArray(result.unavailable) || result.unavailable.length !== 0
      || !scope || typeof scope !== 'object' || Array.isArray(scope)
      || typeof scope.business_id !== 'string' || !uuid.test(scope.business_id)
      || scope.business_id !== businessId
      || typeof scope.authority_id !== 'string' || !uuid.test(scope.authority_id)
      || scope.authority_id !== authority.authority_id
      || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch !== authority.authority_epoch
      || scope.outlet_id !== outletId || scope.actor_staff_id !== actorId
      || typeof scope.device_id !== 'string' || scope.device_id !== deviceId
      || typeof scope.role !== 'string' || scope.role !== authenticatedScope.role
      || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0) {
      throw new Error('The local drawer state is incomplete or belongs to another session. Refresh before counting cash.')
    }
    const data = result.data
    const period = validatePeriod(data.period)
    const expected = data.expected
    const expectedIsVerified = expected === undefined || expected === null
      || (expected && typeof expected === 'object' && !Array.isArray(expected)
        && (expected.success === false
          || (expected.success === true && amount.test(String(expected.expected_cash_drawer ?? '')))))
    if (!Array.isArray(data.movements) || !Array.isArray(data.counts)
      || !expectedIsVerified
      || (period?.status === 'submitted'
        && (!expected || expected.success !== true))) {
      throw new Error('The local drawer period, movement history or count history is incomplete. Refresh before reviewing or counting cash.')
    }
    const pendingActions = await readPendingActions()
    return {
      success: true, scope, snapshot_watermark: result.snapshot_watermark,
      period, pendingActions, pendingAction: pendingActions[0] || null,
      expected: expected || null,
      movements: data.movements,
      counts: data.counts
    }
  }

  /**
   * One durable action: save the exact intent, prove the operator PIN or accept
   * the manager PIN, then dispatch the stable operation. A retry replays the
   * same operation id; a refusal clears the saved record only because the
   * server explicitly rejected it.
   * @param {{key: string, command: string, payload: Record<string, any>, approval?: {pin: string, approverStaffId?: string|null}|null, verify?: ((result: any) => void)|null}} request
   */
  const run = async ({ key, command, payload, approval = null, verify = null }) => {
    let record = await bridge.getControlRecovery(key)
    if (record != null) {
      if (record.command !== command || !uuid.test(String(record.operation_id || '')) || !record.payload || typeof record.payload !== 'object') {
        throw new Error('The saved drawer action on this till does not match this workflow. Contact the owner before moving cash.')
      }
      if (command === DRAWER_COMMANDS.handover && record.target_staff_id && approval?.approverStaffId
        && String(record.target_staff_id).toLowerCase() !== String(approval.approverStaffId).toLowerCase()) {
        throw new Error('The saved handover belongs to a different staff member. Refresh the original staff selection before retrying.')
      }
      if (withoutApproval(record.payload) !== withoutApproval(payload)) {
        throw new Error('A different shared-drawer action is still saved. Recover it with its original details before entering a new count or movement.')
      }
      if (command === DRAWER_COMMANDS.handover && !record.target_staff_id && approval?.approverStaffId) {
        record = { ...record, target_staff_id: approval.approverStaffId }
        await bridge.setControlRecovery({ key, record })
      }
    } else {
      record = {
        kind: 'operation', operation_id: crypto.randomUUID(), command, payload,
        ...(command === DRAWER_COMMANDS.handover && approval?.approverStaffId
          ? { target_staff_id: approval.approverStaffId } : {})
      }
      await bridge.setControlRecovery({ key, record })
    }

    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal cannot be checked. Keep the saved drawer action and contact the owner.')
    const own = open.find((entry) => entry.operation_id === record.operation_id)
    if (own && own.command !== command) throw new Error('The saved drawer action does not match its journal. Contact the owner.')

    if (own) {
      if (approval && !record.payload.approval_id) {
        throw new Error('The saved drawer action is journaled without its operator approval. Keep the saved records and contact the owner.')
      }
      return finish(await bridge.retryOperation(record.operation_id), key, record.operation_id, verify)
    }
    if (open.length) throw new Error('Resolve the earlier saved local operation before starting another drawer action.')

    if (approval) {
      if (!record.payload.approval_id) {
        if (!/^\d{4,12}$/.test(String(approval.pin || ''))) throw new Error('Enter the operator Staff PIN to prove this drawer action.')
        const saved = await bridge.requestApprovalForCommand({
          command,
          operation_id: record.operation_id,
          payload: record.payload,
          pin: String(approval.pin),
          ...(approval.approverStaffId ? { approver_staff_id: approval.approverStaffId } : {})
        })
        if (!uuid.test(String(saved?.approval_id || ''))) throw new Error('The operator PIN approval was not confirmed. Nothing was recorded.')
        record = { ...record, payload: { ...record.payload, approval_id: saved.approval_id } }
        await bridge.setControlRecovery({ key, record })
      }
    }

    return finish(await bridge.command({ command, operation_id: record.operation_id, payload: record.payload }), key, record.operation_id, verify)
  }

  return {
    read,

    async readHandoverRecovery(shiftId) {
      if (!uuid.test(String(shiftId || ''))) throw new Error('The Till shift is unavailable. Refresh before recovering its drawer handover.')
      const key = keyFor('handover', String(shiftId))
      const record = await bridge.getControlRecovery(key)
      if (record == null) return null
      if (record.kind !== 'operation' || record.command !== DRAWER_COMMANDS.handover
        || !uuid.test(String(record.operation_id || '')) || !record.payload || record.payload.shift_id !== shiftId) {
        throw new Error('The saved Till handover could not be verified. Keep it and contact the owner.')
      }
      return { key, command: record.command, operation_id: record.operation_id, payload: record.payload,
        target_staff_id: uuid.test(String(record.target_staff_id || '')) ? record.target_staff_id : null }
    },

    async listHandoverRecoveries() {
      return (await readPendingActions()).filter((record) => record.command === DRAWER_COMMANDS.handover)
    },

    async recoverSavedAction(/** @type {{key: string, pin?: string|null, approverStaffId?: string|null}} */ request) {
      const match = /^drawer:(open|movement|count|submit|review|handover):([0-9a-f-]{36}):((?:period)|(?:[0-9a-f-]{36}))$/i.exec(String(request.key || ''))
      if (!match || match[2].toLowerCase() !== outletId.toLowerCase()) throw new Error('The saved drawer action belongs to another outlet or screen.')
      const action = match[1].toLowerCase()
      const record = await bridge.getControlRecovery(request.key)
      if (record == null) throw new Error('The saved drawer action is already cleared. Refresh the drawer before doing anything else.')
      if (record.kind !== 'operation' || record.command !== DRAWER_COMMANDS[action]
        || !uuid.test(String(record.operation_id || '')) || !record.payload || typeof record.payload !== 'object') {
        throw new Error('The saved drawer action could not be verified. Keep it and contact the owner.')
      }
      const payload = record.payload
      const approvalRequired = ['movement', 'count', 'review', 'handover'].includes(action)
      const alreadyApproved = uuid.test(String(payload.approval_id || ''))
      let approval = null
      if (approvalRequired && !alreadyApproved) {
        if (!/^\d{4,12}$/.test(String(request.pin || ''))) throw new Error('Re-enter the required Staff PIN to approve this saved operation. The PIN is never saved.')
        const approverStaffId = action === 'movement' || action === 'count'
          ? String(payload.operator_staff_id || '')
          : action === 'handover' ? String(record.target_staff_id || request.approverStaffId || '')
            : String(request.approverStaffId || '')
        if (action === 'handover' && record.target_staff_id && request.approverStaffId
          && String(record.target_staff_id).toLowerCase() !== String(request.approverStaffId).toLowerCase()) {
          throw new Error('This saved handover belongs to another staff member. Return to that staff member’s original shift before approving it.')
        }
        if (approverStaffId && !uuid.test(approverStaffId)) throw new Error('The original drawer operator could not be verified. Keep the operation and refresh.')
        if ((action === 'movement' || action === 'count' || action === 'handover') && !approverStaffId) {
          throw new Error('Select the original staff member to reapprove this saved drawer operation.')
        }
        approval = { pin: String(request.pin), ...(approverStaffId ? { approverStaffId } : {}) }
      }
      const basePayload = Object.fromEntries(Object.entries(payload).filter(([field]) => field !== 'approval_id'))
      const verify = action === 'handover' && payload.attendance_id
        ? (confirmed) => {
            if (confirmed?.result?.attendance_id !== payload.attendance_id || confirmed?.result?.attendance_status !== 'closed') {
              throw new Error('The service did not confirm the exact attendance clock-out. Keep the handover and recover its original result.')
            }
          }
        : null
      const result = await run({ key: request.key, command: record.command, payload: basePayload, approval, verify })
      return { success: true, result: result.result }
    },

    async openDrawer(/** @type {{openingFloat: string|number, notes?: string|null}} */ request) {
      const openingFloat = String(request.openingFloat ?? '').trim()
      if (!amount.test(openingFloat)) throw new Error('Count the starting change and enter a non-negative amount with up to two decimal places.')
      const result = await run({
        key: keyFor('open', 'period'),
        command: 'drawer.period.open',
        payload: { opening_float: openingFloat, notes: nonEmpty(request.notes || '') ? String(request.notes).trim() : null }
      })
      return { success: true, result: result.result }
    },

    async recordMovement(/** @type {{periodId: string, movementType: string, amountValue: string|number, notes?: string|null, operatorStaffId: string, pin: string}} */ request) {
      if (!uuid.test(String(request.periodId || '')) || !MOVEMENT_TYPES.includes(request.movementType)) throw new Error('Choose a drawer movement and try again.')
      const amountValue = String(request.amountValue ?? '').trim()
      if (!amount.test(amountValue) || Number(amountValue) <= 0) throw new Error('Enter the amount of cash moved with up to two decimal places.')
      if (request.movementType === 'paid_out' && !nonEmpty(request.notes || '')) throw new Error('Say what the paid-out cash was for.')
      if (!uuid.test(String(request.operatorStaffId || ''))) throw new Error('The operator Staff PIN must belong to a selected staff member.')
      const result = await run({
        key: keyFor('movement', String(request.periodId)),
        command: 'drawer.period.movement',
        payload: {
          period_id: request.periodId,
          movement_type: request.movementType,
          amount: amountValue,
          operator_staff_id: request.operatorStaffId,
          notes: nonEmpty(request.notes || '') ? String(request.notes).trim() : null
        },
        approval: { pin: request.pin, approverStaffId: request.operatorStaffId }
      })
      return { success: true, result: result.result }
    },

    async recordHandoverCount(/** @type {{periodId: string, countedCash: string|number, notes?: string|null, operatorStaffId: string, pin: string}} */ request) {
      if (!uuid.test(String(request.periodId || ''))) throw new Error('The drawer period is unavailable. Refresh before counting.')
      const countedCash = String(request.countedCash ?? '').trim()
      if (!amount.test(countedCash)) throw new Error('Count the drawer and enter a non-negative amount with up to two decimal places.')
      if (!uuid.test(String(request.operatorStaffId || ''))) throw new Error('The operator Staff PIN must belong to a selected staff member.')
      const result = await run({
        key: keyFor('count', String(request.periodId)),
        command: 'drawer.period.count',
        payload: {
          period_id: request.periodId,
          count_type: 'handover',
          counted_cash: countedCash,
          operator_staff_id: request.operatorStaffId,
          notes: nonEmpty(request.notes || '') ? String(request.notes).trim() : null
        },
        approval: { pin: request.pin, approverStaffId: request.operatorStaffId }
      })
      return { success: true, result: result.result }
    },

    async submitCount(/** @type {{periodId: string, countedCash: string|number, notes?: string|null}} */ request) {
      if (!uuid.test(String(request.periodId || ''))) throw new Error('The drawer period is unavailable. Refresh before submitting a count.')
      const countedCash = String(request.countedCash ?? '').trim()
      if (!amount.test(countedCash)) throw new Error('Count the drawer and enter a non-negative amount with up to two decimal places.')
      const result = await run({
        key: keyFor('submit', String(request.periodId)),
        command: 'drawer.period.submit',
        payload: {
          period_id: request.periodId,
          counted_cash: countedCash,
          notes: nonEmpty(request.notes || '') ? String(request.notes).trim() : null
        }
      })
      return { success: true, result: result.result }
    },

    async reviewCount(/** @type {{periodId: string, decision: 'approve'|'reject', notes?: string|null, pin: string}} */ request) {
      if (!uuid.test(String(request.periodId || '')) || !['approve', 'reject'].includes(request.decision)) throw new Error('The drawer decision is incomplete. Refresh and try again.')
      if (request.decision === 'reject' && !nonEmpty(request.notes || '')) throw new Error('Enter a correction note before returning this drawer count.')
      const result = await run({
        key: keyFor('review', String(request.periodId)),
        command: 'drawer.period.review',
        payload: {
          period_id: request.periodId,
          decision: request.decision,
          notes: nonEmpty(request.notes || '') ? String(request.notes).trim() : null
        },
        approval: { pin: request.pin }
      })
      return { success: true, result: result.result }
    },

    async handoverShift(/** @type {{shiftId: string, shiftVersion: number, countedCash: string|number, notes?: string|null, operatorStaffId: string, attendanceId?: string|null, pin: string}} */ request) {
      if (!uuid.test(String(request.shiftId || '')) || !Number.isSafeInteger(request.shiftVersion) || request.shiftVersion < 1) {
        throw new Error('The Till shift changed. Refresh the handover list before counting.')
      }
      const countedCash = String(request.countedCash ?? '').trim()
      if (!amount.test(countedCash)) throw new Error('Count the drawer and enter a non-negative amount with up to two decimal places.')
      if (!uuid.test(String(request.operatorStaffId || ''))) throw new Error('The operator Staff PIN must belong to the selected staff member.')
      if (request.attendanceId != null && !uuid.test(String(request.attendanceId))) throw new Error('The selected attendance period is invalid. Refresh before handing over.')
      const result = await run({
        key: keyFor('handover', String(request.shiftId)),
        command: 'drawer.period.handover',
        payload: {
          shift_id: request.shiftId,
          expected_shift_version: request.shiftVersion,
          counted_cash: countedCash,
          notes: nonEmpty(request.notes || '') ? String(request.notes).trim() : null,
          ...(request.attendanceId != null ? { attendance_id: request.attendanceId } : {})
        },
        approval: { pin: request.pin, approverStaffId: request.operatorStaffId },
        verify: (confirmed) => {
          if (request.attendanceId != null && (confirmed?.result?.attendance_id !== request.attendanceId
            || confirmed?.result?.attendance_status !== 'closed')) {
            throw new Error('The service did not confirm this attendance clock-out. Keep the saved handover and recover its original result; do not create another count.')
          }
        }
      })
      return { success: true, result: result.result }
    }
  }
}
