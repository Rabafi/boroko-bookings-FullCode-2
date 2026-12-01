// @ts-check
// Local Bar tips adapter for the original Tips & Payouts page.
// Allocation, payout and reversal are one authoritative local operation each;
// payouts and reversals require a different approver and reuse the same
// operation ID when an outcome is uncertain.
import { createHposLocalOps } from '../hospitality-pos/bar-local/hposLocalOps.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const MONEY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/
const POINTS = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,4})?$/
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const positive = (value) => {
  const text = String(value ?? '').trim()
  return MONEY.test(text) && BigInt(text.replace('.', '')) > 0n
}

/** @param {any} bridge @param {{businessId:string, outletId:string, staffId:string}} scope */
export function createLocalTipsApi(bridge, scope) {
  const { businessId, outletId, staffId } = scope || {}
  if (!bridge || !UUID.test(String(businessId || '')) || !UUID.test(String(outletId || '')) || !UUID.test(String(staffId || ''))) {
    throw new Error('The signed-in local Bar, outlet, or operator scope is unavailable. Refresh and sign in again.')
  }
  const ops = createHposLocalOps(bridge, {
    scopeKey: `hpos:bar-local:tips:${businessId}:${outletId}:${staffId}`,
    outletId,
    storage: globalThis.localStorage
  })

  const pending = () => ({
    allocate: ops.readIntent('allocate'),
    payout: ops.readIntent('payout'),
    reverse: ops.readIntent('reverse')
  })

  const withApproval = async (key, command, payload, pin) => {
    if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('A different authorised approver must enter a valid 4–12 digit PIN.')
    const saved = ops.readIntent(key)
    if (saved) {
      const { approval_id: _approval, ...savedBase } = saved.payload
      if (saved.command !== command || JSON.stringify(savedBase) !== JSON.stringify(payload)) {
        throw new Error('A different saved tip operation is waiting. Retry that saved operation before starting another one.')
      }
      return ops.submit({ key, command, payload: saved.payload, operationId: saved.operation_id })
    }
    const operation_id = globalThis.crypto?.randomUUID?.()
    if (!UUID.test(String(operation_id || ''))) throw new Error('A stable operation ID could not be created. Nothing was submitted.')
    const approval = await bridge.requestApprovalForCommand({ command, operation_id, payload, pin: String(pin) })
    if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('Manager approval was not confirmed. No tip operation was submitted.')
    return ops.submit({ key, command, payload: { ...payload, approval_id: approval.approval_id }, operationId: operation_id })
  }

  return {
    pending,
    retry(key) {
      const saved = ops.readIntent(key)
      if (!saved) throw new Error('No saved tip operation is waiting.')
      return ops.submit({ key, command: saved.command, payload: saved.payload, operationId: saved.operation_id })
    },
    listPayouts: () => ops.list('workforce.tip_payouts', { limit: 200 }),
    listOpenShifts: () => ops.list('drawer.open_shifts', { limit: 200 }),
    listStaff: () => ops.list('staff.list', { include_suspended: true, limit: 200 }),
    async listSales() {
      const result = await bridge.query('sales.list', { limit: 50 })
      if (result?.complete !== true || !Array.isArray(result.data)) {
        throw new Error('Recent sales could not be verified. Allocation is paused; existing payouts can still be reviewed.')
      }
      return result.data
    },
    async currentShift() {
      const result = await bridge.query('shift.current', {})
      if (result?.complete !== true || !result.scope?.business_id || !Number.isSafeInteger(result.snapshot_watermark)) {
        throw new Error('The current shift could not be verified. Refresh before paying tips.')
      }
      return record(result.data) ? result.data : null
    },
    allocate(input) {
      const amount = String(input?.amount ?? '').trim()
      const points = String(input?.points ?? '').trim()
      if (!UUID.test(String(input?.staff_id || '')) || !UUID.test(String(input?.sale_id || ''))) {
        throw new Error('Select a staff member and a recent sale before allocating a tip.')
      }
      if (!positive(amount)) throw new Error('Enter a positive tip amount with at most two decimal places.')
      if (points && (!POINTS.test(points) || BigInt(points.replace('.', '')) <= 0n)) {
        throw new Error('Optional allocation points must be positive with at most four decimal places.')
      }
      return ops.submit({
        key: 'allocate',
        command: 'workforce.tip.allocate',
        payload: { staff_id: input.staff_id, sale_id: input.sale_id, amount, ...(points ? { points } : {}) }
      })
    },
    payout(input) {
      const amount = String(input?.amount ?? '').trim()
      const reason = String(input?.reason ?? '').trim()
      if (!UUID.test(String(input?.staff_id || '')) || !UUID.test(String(input?.shift_id || ''))) {
        throw new Error('The selected staff member has no verified open shift for this payout.')
      }
      if (!positive(amount)) throw new Error('Enter a positive tip payout with at most two decimal places.')
      if (!reason) throw new Error('Enter a reason for the tip payout.')
      return withApproval('payout', 'workforce.tip.payout', {
        staff_id: input.staff_id, shift_id: input.shift_id, amount, reason
      }, input?.pin)
    },
    reverse(input) {
      const reason = String(input?.reason ?? '').trim()
      if (!UUID.test(String(input?.payout_id || ''))) throw new Error('Select a paid tip payout to reverse.')
      if (!reason) throw new Error('Enter a reason for the tip payout reversal.')
      const recovery = input?.recovery_shift_id ? String(input.recovery_shift_id) : ''
      if (recovery && !UUID.test(recovery)) throw new Error('The selected recovery drawer is invalid. Refresh and choose an open drawer.')
      return withApproval('reverse', 'workforce.tip.payout.reverse', {
        payout_id: input.payout_id, reason, ...(recovery ? { recovery_shift_id: recovery } : {})
      }, input?.pin)
    }
  }
}
