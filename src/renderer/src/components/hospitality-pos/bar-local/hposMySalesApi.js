// @ts-check
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0

/** @param {any} bridge @param {{businessId?: string|null, outletId?: string|null, staffId?: string|null, deviceId?: string|null}} scope */
export function createLocalHposMySalesApi(bridge, scope = {}) {
  const businessId = typeof scope.businessId === 'string' ? scope.businessId : ''
  const outletId = typeof scope.outletId === 'string' ? scope.outletId : ''
  const staffId = typeof scope.staffId === 'string' ? scope.staffId : ''
  const deviceId = typeof scope.deviceId === 'string' ? scope.deviceId : ''
  if (!bridge || typeof bridge.query !== 'function' || !businessId || !outletId || !staffId) {
    throw new Error('Your local business, staff and outlet scope is unavailable. Sign in again before viewing My Sales.')
  }
  return {
    async list({ from, to }) {
      const rows = await loadCompleteBarList(async (name, filters) => {
        const result = await bridge.query(name, filters)
        if (!isRecord(result?.scope) || result.scope.business_id !== businessId || result.scope.outlet_id !== outletId
          || result.scope.actor_staff_id !== staffId || (deviceId && result.scope.device_id !== deviceId)) {
          throw new Error('The local receipt query belongs to a different business, outlet, operator or device. Sign in again before viewing history.')
        }
        return result
      }, 'sales.mine', { from, to, limit: 200 })
      return rows.map((row) => {
        if (!isRecord(row) || row.actor_staff_id !== staffId || !nonEmpty(row.id)
          || typeof row.receipt_number !== 'string' || !/^[1-9]\d{0,18}$/.test(row.receipt_number)
          || (row.receipt_series !== undefined && (typeof row.receipt_series !== 'string' || !/^[A-Za-z0-9_-]{1,8}$/.test(row.receipt_series)))
          || !nonEmpty(row.business_date)
          || !['completed', 'voided', 'returned'].includes(row.status)
          || !Array.isArray(row.payment_breakdown) || !Array.isArray(row.pos_order_items)) {
          throw new Error('The local service returned an invalid or foreign receipt. Refresh before relying on this history.')
        }
        return { ...row, outlet_id: outletId, transaction_type: row.transaction_type || (row.status === 'returned' ? 'return' : null) }
      })
    }
  }
}
