// @ts-check
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const amount = /^[0-9]{1,12}(\.[0-9]{1,2})?$/

/** @param {any} bridge @param {{businessId:string,outletId:string,actorId:string}} scope */
export function createDelegatedCashupApi(bridge, scope) {
  if (!bridge || !uuid.test(scope.businessId) || !uuid.test(scope.outletId) || !uuid.test(scope.actorId)) throw new Error('The local manager session and outlet must be available before a staff handover.')
  const key = `cashup:delegated:${scope.actorId}`
  const read = async () => {
    const value = await bridge.getControlRecovery(key)
    if (value == null) return null
    const payload = value.payload
    if (value.kind !== 'operation' || value.command !== 'cashup.delegated_handover' || !uuid.test(value.operation_id || '') || !uuid.test(value.target_staff_id || '')
      || !payload || !uuid.test(payload.shift_id || '') || !Number.isSafeInteger(payload.expected_shift_version) || payload.expected_shift_version < 1
      || (payload.attendance_id != null && !uuid.test(payload.attendance_id))
      || !amount.test(String(payload.counted_cash || '')) || (payload.approval_id != null && !uuid.test(payload.approval_id))) throw new Error('The saved staff handover is invalid. Keep the saved records and contact the owner.')
    return value
  }
  const save = (record) => bridge.setControlRecovery({ key, record })
  const clear = (id, expectedState) => bridge.clearControlRecovery({ key, operation_id: id, expected_state: expectedState })
  const candidates = async () => {
    const rows = await loadCompleteBarList(async (name, filters) => {
        const result = await bridge.query(name, filters)
        if (String(result?.scope?.business_id || '').toLowerCase() !== scope.businessId.toLowerCase() || String(result?.scope?.outlet_id || '').toLowerCase() !== scope.outletId.toLowerCase() || String(result?.scope?.actor_staff_id || '').toLowerCase() !== scope.actorId.toLowerCase()) throw new Error('The staff handover list belongs to another session or outlet. Sign in again.')
        return result
      }, 'cashup.delegated_candidates', { outlet_id: scope.outletId })
    const ids = new Set()
    return rows.map((row) => {
        if (!uuid.test(String(row.shift_id || '')) || !uuid.test(String(row.staff_id || '')) || String(row.staff_id).toLowerCase() === scope.actorId.toLowerCase() || (row.attendance_id != null && !uuid.test(String(row.attendance_id))) || ids.has(String(row.shift_id).toLowerCase()) || !Number.isSafeInteger(row.shift_version) || Number(row.shift_version) < 1 || typeof row.display_name !== 'string' || !row.display_name.trim()) throw new Error('The local staff handover list is incomplete or duplicated. Refresh before counting.')
        ids.add(String(row.shift_id).toLowerCase())
        return row
      })
  }
  return {
    read,
    candidates,
    async prepare(candidate, countedCash, { clockOut = false } = {}) {
      const saved = await read()
      if (saved) throw new Error('A staff handover is already saved. Recover it before starting another count.')
      const cash = String(countedCash).trim()
      if (!candidate || !uuid.test(String(candidate.staff_id || '')) || String(candidate.staff_id).toLowerCase() === scope.actorId.toLowerCase() || !uuid.test(String(candidate.shift_id || '')) || !Number.isSafeInteger(candidate.shift_version) || candidate.shift_version < 1 || !amount.test(cash)) throw new Error('Select another staff member’s open Till shift and enter a valid physical cash count.')
      const current = (await candidates()).find((row) => String(row.shift_id).toLowerCase() === String(candidate.shift_id).toLowerCase()
        && String(row.staff_id).toLowerCase() === String(candidate.staff_id).toLowerCase() && row.shift_version === candidate.shift_version)
      if (!current) throw new Error('The selected Till shift changed or is no longer open. Refresh the list before counting.')
      if (clockOut && !uuid.test(String(current.attendance_id || ''))) throw new Error('This staff member has no matching open attendance period. Refresh or use Team to check attendance.')
      const record = { kind: 'operation', operation_id: crypto.randomUUID(), command: 'cashup.delegated_handover', target_staff_id: current.staff_id,
        payload: { shift_id: current.shift_id, expected_shift_version: current.shift_version, counted_cash: cash, notes: null, ...(clockOut ? { attendance_id: current.attendance_id } : {}) } }
      await save(record)
      return record
    },
    async submit(pin, onApprovalSaved = () => {}) {
      let record = await read()
      if (!record) throw new Error('No saved staff handover was found. Refresh and start again.')
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal cannot be checked. Keep the saved handover and contact the owner.')
      const own = open.find((entry) => entry.operation_id === record.operation_id)
      if (own && own.command !== record.command) throw new Error('The saved handover does not match its journal. Contact the owner.')
      if (own && !record.payload.approval_id) throw new Error('The saved handover journal has no matching staff approval. Keep the saved records and contact the owner.')
      if (!own && open.length) throw new Error('Resolve the earlier saved local operation before continuing this handover.')
      let result
      if (own) result = await bridge.retryOperation(record.operation_id)
      else {
        if (!record.payload.approval_id) {
          if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('The selected staff member must enter their private PIN.')
          const approval = await bridge.requestApprovalForCommand({ command: record.command, operation_id: record.operation_id, payload: record.payload, approver_staff_id: record.target_staff_id, pin: String(pin) })
          if (!uuid.test(approval?.approval_id || '')) throw new Error('The staff PIN approval was not confirmed. The saved count is unchanged.')
          record = { ...record, payload: { ...record.payload, approval_id: approval.approval_id } }
          await save(record)
          onApprovalSaved()
        }
        result = await bridge.command({ command: record.command, operation_id: record.operation_id, payload: record.payload })
      }
      if (result?.ok === true && result.outcome === 'committed_local') {
        if (record.payload.attendance_id && (result.result?.attendance_id !== record.payload.attendance_id || result.result?.attendance_status !== 'closed')) throw new Error('The service did not confirm this attendance clock-out. Keep the saved handover and recover its original result; do not create another count.')
        await clear(record.operation_id, 'committed_local')
        return result
      }
      if (result?.outcome === 'refused') {
        await clear(record.operation_id, 'terminal_refusal')
        throw new Error(result.error?.message || 'The local service refused this handover. Refresh before trying again.')
      }
      throw new Error(result?.error?.message || 'The result is not confirmed. Retry this saved handover with its original details.')
    }
  }
}
