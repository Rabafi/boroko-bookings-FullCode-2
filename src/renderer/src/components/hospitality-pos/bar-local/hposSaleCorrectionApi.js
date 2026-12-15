// @ts-check

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const quantityMicros = (value) => {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0') || '0')
}
const normalizedQuantity = (value) => {
  const micros = quantityMicros(value)
  if (micros === null || micros <= 0n) return null
  const whole = (micros / 1000000n).toString()
  const fraction = (micros % 1000000n).toString().padStart(6, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole
}
const isLineSelectionList = (lines) => Array.isArray(lines) && lines.length > 0 && lines.length <= 500
  && lines.every((line) => isRecord(line) && Object.keys(line).length === 2
    && UUID.test(String(line.sale_line_id || '')) && normalizedQuantity(line.quantity) !== null)
  && new Set(lines.map((line) => String(line.sale_line_id).toLowerCase())).size === lines.length

/**
 * Approved local sale returns and voids use the service's immutable operation journal.
 * The encrypted Control marker bridges the narrow gap before a command is
 * journaled; it contains no PIN or approval token.
 * @param {any} bridge
 * @param {{businessId: string, outletId: string, actorStaffId: string, deviceId: string}} scope
 */
export function createHposSaleCorrectionApi(bridge, scope) {
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function'
    || typeof bridge.requestApprovalForCommand !== 'function' || typeof bridge.getControlRecovery !== 'function'
    || typeof bridge.setControlRecovery !== 'function' || typeof bridge.clearControlRecovery !== 'function'
    || typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function'
    || typeof bridge.getOperation !== 'function') {
    throw new TypeError('The local sale-correction and recovery service is incomplete.')
  }
  const businessId = String(scope?.businessId || '')
  const outletId = String(scope?.outletId || '')
  const actorStaffId = String(scope?.actorStaffId || '')
  const deviceId = String(scope?.deviceId || '')
  if (![businessId, outletId, actorStaffId, deviceId].every((id) => UUID.test(id))) {
    throw new TypeError('The signed-in Bar business, outlet, operator and device could not be verified.')
  }

  const keyFor = (saleId) => `sale:correction:${businessId}:${outletId}:${actorStaffId}:${saleId}`
  const readPending = async (saleId) => {
    if (!UUID.test(String(saleId || ''))) throw new Error('The saved sale identity is invalid.')
    const key = keyFor(saleId)
    const value = await bridge.getControlRecovery(key)
    if (value == null) return null
    if (!isRecord(value) || value.kind !== 'operation' || !UUID.test(String(value.operation_id || ''))
      || !['sale.return', 'sale.void', 'sale.correct_after_close'].includes(String(value.command))
      || !isRecord(value.payload) || value.payload.sale_id !== saleId || typeof value.payload.reason !== 'string'
      || !value.payload.reason.trim() || value.payload.reason.length > 500
      || (value.command === 'sale.void' && (Object.keys(value.payload).length !== 2
        || Object.keys(value.payload).some((field) => !['sale_id', 'reason'].includes(field))))
      || (value.command === 'sale.return' && (Object.keys(value.payload).length !== 4
        || Object.keys(value.payload).some((field) => !['sale_id', 'reason', 'lines', 'disposition'].includes(field))
        || !isLineSelectionList(value.payload.lines)
        || !['restock', 'waste'].includes(String(value.payload.disposition))))
      || (value.command === 'sale.correct_after_close' && (
        Object.keys(value.payload).length !== 5
        || Object.keys(value.payload).some((field) => !['sale_id', 'kind', 'reason', 'lines', 'disposition'].includes(field))
        || !['void', 'return'].includes(String(value.payload.kind))
        || !['restock', 'waste'].includes(String(value.payload.disposition))
        || (value.payload.kind === 'void' && (!Array.isArray(value.payload.lines) || value.payload.lines.length !== 0))
        || (value.payload.kind === 'return' && !isLineSelectionList(value.payload.lines))))) {
      throw new Error('A saved sale-correction record is incomplete or belongs to another workflow. Preserve it and ask the local administrator to reconcile it.')
    }
    return { key, kind: 'operation', operation_id: String(value.operation_id), command: String(value.command), payload: value.payload }
  }

  const savePending = async (record) => {
    await bridge.setControlRecovery({ key: record.key, record: {
      kind: 'operation', operation_id: record.operation_id, command: record.command, payload: record.payload
    } })
    const saved = await readPending(record.payload.sale_id)
    if (!saved || saved.operation_id !== record.operation_id || saved.command !== record.command
      || JSON.stringify(saved.payload) !== JSON.stringify(record.payload)) {
      throw new Error('The exact sale correction was not saved to encrypted recovery. No financial command was sent.')
    }
  }

  const clearPending = async (record, outcome) => {
    await bridge.clearControlRecovery({ key: record.key, operation_id: record.operation_id,
      expected_state: outcome === 'committed_local' ? 'committed_local' : 'terminal_refusal' })
  }

  const assertSale = async (saleId, expectedActorId) => {
    const response = await bridge.query('sale.get', { sale_id: saleId })
    const sale = response?.data
    if (response?.complete !== true || response?.pagination?.has_more !== false
      || !Number.isSafeInteger(response?.snapshot_watermark) || response.snapshot_watermark < 0
      || !Array.isArray(response?.unavailable) || response.unavailable.length !== 0
      || response?.scope?.business_id !== businessId || response?.scope?.outlet_id !== outletId
      || response?.scope?.actor_staff_id !== actorStaffId || response?.scope?.device_id !== deviceId
      || typeof response?.scope?.role !== 'string'
      || !isRecord(sale) || sale.sale_id !== saleId || sale.original_sale_id != null
      || !['completed', 'returned'].includes(String(sale.status)) || !Array.isArray(sale.lines) || sale.lines.length === 0
      || sale.lines.some((line) => {
        if (!isRecord(line) || !UUID.test(String(line.sale_line_id || ''))) return true
        const quantity = quantityMicros(line.quantity)
        const returned = quantityMicros(line.returned_quantity)
        const postClose = quantityMicros(line.post_close_corrected_quantity)
        const remaining = quantityMicros(line.remaining_quantity)
        return quantity === null || returned === null || postClose === null || remaining === null
          || quantity <= 0n || returned < 0n || postClose < 0n || remaining < 0n
          || quantity !== returned + postClose + remaining
      })
      || new Set((Array.isArray(sale?.lines) ? sale.lines : []).map((line) => String(line?.sale_line_id || '').toLowerCase())).size !== sale?.lines?.length) {
      throw new Error('This receipt is not a complete, current local sale in your signed-in outlet. Refresh My Sales before correcting it.')
    }
    if (expectedActorId && expectedActorId !== actorStaffId) throw new Error('Only the operator assigned to this local receipt can start its correction.')
    return sale
  }

  const validateSelectedLines = (selections, verifiedLines) => {
    if (!isLineSelectionList(selections)) throw new Error('Select at least one positive quantity to return. No correction was sent.')
    const currentById = new Map(verifiedLines.map((line) => [String(line.sale_line_id).toLowerCase(), line]))
    return selections.map((selection) => {
      const line = currentById.get(String(selection.sale_line_id).toLowerCase())
      const quantity = normalizedQuantity(selection.quantity)
      const requestedMicros = quantityMicros(quantity)
      const remainingMicros = quantityMicros(line?.remaining_quantity)
      if (!line || !quantity || requestedMicros === null || remainingMicros === null || requestedMicros > remainingMicros) {
        throw new Error('A selected sale line is no longer available in the verified remaining quantity. Refresh this receipt and review the available quantities again. No return was sent.')
      }
      return { sale_line_id: String(line.sale_line_id), quantity }
    })
  }

  const openIntent = async (operationId) => {
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('Saved local operations could not be checked. Resolve the operation journal before correcting a sale.')
    const own = open.find((item) => item?.operation_id === operationId)
    const other = open.find((item) => item?.operation_id !== operationId)
    if (other) throw new Error(`Resolve the saved ${other.command || 'local'} operation in System Health before starting or recovering a sale correction.`)
    if (own && !['sale.return', 'sale.void', 'sale.correct_after_close'].includes(String(own.command || ''))) {
      throw new Error('The saved operation ID belongs to a different command. Preserve it and ask the local administrator to reconcile the journal.')
    }
    return own || null
  }

  const finish = async (record, result) => {
    if (result?.outcome === 'committed_local') {
      await clearPending(record, 'committed_local')
      return { success: true, outcome: 'committed_local', receipt: result.receipt || result.result }
    }
    if (result?.outcome === 'refused') {
      await clearPending(record, 'terminal_refusal')
      throw new Error(result?.error?.message || 'The local authority refused this correction. The original sale was not changed.')
    }
    if (result?.outcome === 'unknown') {
      throw new Error(`${result?.error?.message || 'The outcome is not confirmed.'} Keep this receipt selected and retry the saved correction; do not start another correction.`)
    }
    throw new Error('The local service returned no authoritative correction outcome. Keep the saved operation and retry it before starting another correction.')
  }

  const retrySaved = async (record) => {
    await openIntent(record.operation_id)
    try {
      return await finish(record, await bridge.retryOperation(record.operation_id))
    } catch (error) {
      if (error?.code !== 'OPERATION_NOT_FOUND') throw error
    }
    let operation
    try { operation = await bridge.getOperation(record.operation_id) }
    catch (error) {
      if (error?.code !== 'OPERATION_NOT_FOUND') {
        throw new Error('The saved correction has no local journal entry and its service outcome could not be verified. Preserve it and ask the local administrator to reconcile it.')
      }
      operation = null
    }
    if (operation) {
      if (operation.operation_id !== record.operation_id || operation.command !== record.command
        || !['executing', 'committed', 'refused'].includes(operation.status)) {
        throw new Error('The service returned an incomplete status for this saved correction. Preserve it and ask the local administrator to reconcile it.')
      }
      throw new Error(`The service records this correction as ${operation.status}, but the local operation journal cannot resolve it. Preserve the recovery record and ask the local administrator to reconcile it before another financial action.`)
    }
    return null
  }

  return {
    pending: readPending,
    /** Retry the same saved operation. If it was never journaled, a fresh manager approval is required. */
    async recover({ saleId, pin }) {
      const record = await readPending(saleId)
      if (!record) throw new Error('There is no saved correction for this receipt.')
      const recovered = await retrySaved(record)
      if (recovered) return recovered
      if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('The saved correction has not reached the command journal. Enter an independent manager PIN to approve the same saved operation.')
      const current = await assertSale(saleId, actorStaffId)
      if ((record.command === 'sale.return' || (record.command === 'sale.correct_after_close' && record.payload.kind === 'return'))
        && record.payload.lines) validateSelectedLines(record.payload.lines, current.lines)
      return submitRecord(record, String(pin))
    },
    inspect: (saleId) => assertSale(String(saleId || ''), actorStaffId),
    /** Start a full remaining-sale cancellation using an exact encrypted marker. */
    async cancel({ sale, reason, disposition, afterClose, pin }) {
      return startCorrection({ sale, kind: 'void', lines: [], reason, disposition, afterClose, pin })
    },
    /** Start a selected-quantity return; monetary values are computed only by the service. */
    async returnItems({ sale, lines, reason, disposition, afterClose, pin }) {
      return startCorrection({ sale, kind: 'return', lines, reason, disposition, afterClose, pin })
    }
  }

  async function startCorrection({ sale, kind, lines, reason, disposition, afterClose, pin }) {
      const saleId = String(sale?.id || sale?.sale_id || '')
      if (!UUID.test(saleId) || sale?.actor_staff_id !== actorStaffId || !['completed', 'returned'].includes(String(sale?.status))
        || sale?.original_sale_id != null) {
        throw new Error('Refresh this original local sale in My Sales before requesting a correction.')
      }
      const pending = await readPending(saleId)
      if (pending) throw new Error('A correction is already saved for this receipt. Recover the exact saved correction before editing or starting another one.')
      if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('Enter the independent manager PIN.')
      const cleanReason = String(reason || '').trim()
      if (cleanReason.length < 1 || cleanReason.length > 500) throw new Error('Enter a correction reason of 1 to 500 characters.')
      if (!['restock', 'waste'].includes(disposition)) throw new Error('Choose whether the items return to stock or remain written off.')
      if (typeof afterClose !== 'boolean') throw new Error('Choose whether the original till shift is still open or has closed.')
      const current = await assertSale(saleId, actorStaffId)
      let command
      let payload
      if (kind === 'return') {
        const selectedLines = validateSelectedLines(lines, current.lines)
        command = afterClose ? 'sale.correct_after_close' : 'sale.return'
        payload = afterClose
          ? { sale_id: saleId, kind: 'return', reason: cleanReason, lines: selectedLines, disposition }
          : { sale_id: saleId, reason: cleanReason, lines: selectedLines, disposition }
      } else if (kind === 'void') {
        if (afterClose) {
          command = 'sale.correct_after_close'
          payload = { sale_id: saleId, kind: 'void', reason: cleanReason, lines: [], disposition }
        } else {
          if (disposition !== 'restock') {
            throw new Error('This same-shift void command only restores stock. For prepared, consumed or damaged items, select a return with the exact quantity and write-off outcome, or use a closed-shift correction.')
          }
          command = 'sale.void'
          payload = { sale_id: saleId, reason: cleanReason }
        }
      } else {
        throw new Error('Choose a supported sale cancellation or selected-quantity return.')
      }
      if (!Array.isArray(current.lines) || !current.lines.length) throw new Error('The current receipt has no verified lines to correct.')
      const key = keyFor(saleId)
      const record = { key, kind: 'operation', operation_id: globalThis.crypto?.randomUUID?.(), command, payload }
      if (!UUID.test(String(record.operation_id || ''))) throw new Error('A stable local operation ID could not be created. No correction was sent.')
      await savePending(record)
      return submitRecord(record, String(pin))
  }

  async function submitRecord(record, pin) {
    const own = await openIntent(record.operation_id)
    if (own) return finish(record, await bridge.retryOperation(record.operation_id))
    const approval = await bridge.requestApprovalForCommand({ command: record.command, payload: record.payload,
      operation_id: record.operation_id, pin })
    if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('Independent manager approval was not confirmed. No correction command was sent; retry the same saved request.')
    const commandResult = await bridge.command({ command: record.command, operation_id: record.operation_id,
      payload: { ...record.payload, approval_id: approval.approval_id } })
    return finish(record, commandResult)
  }
}
