// @ts-check
import { loadCompleteBarList } from '../../../../shared/barLocalPagination.js'

/** The server computes signed totals; this client checks scope and safe numeric bounds.
 * @param {any} bridge
 * @param {{businessId?: string|null, outletId?: string|null, staffId?: string|null}} scope
 */
export function createLocalStaffPerformanceApi(bridge, scope) {
  if (!bridge || typeof bridge.query !== 'function' || !scope?.businessId || !scope?.outletId || !scope?.staffId) {
    throw new Error('Your local business, outlet or staff session is unavailable. Sign in again.')
  }
  return {
    async load(/** @type {string} */ from, /** @type {string} */ to) {
      const rows = await loadCompleteBarList(async (name, filters) => {
        const result = await bridge.query(name, filters)
        if (result?.scope?.business_id !== scope.businessId || result?.scope?.outlet_id !== scope.outletId || result?.scope?.actor_staff_id !== scope.staffId) {
          throw new Error('The staff report belongs to a different business, outlet or session. Sign in again.')
        }
        return result
      }, 'workforce.performance', { outlet_id: scope.outletId, from, to })
      const ids = new Set()
      let totalCents = 0
      return rows.map((row) => {
        if (typeof row.staff_id !== 'string' || !row.staff_id || ids.has(row.staff_id) || typeof row.display_name !== 'string' || !row.display_name.trim()) throw new Error('A staff report identity is missing or duplicated. Refresh the report.')
        ids.add(row.staff_id)
        const amount = String(row.net_processed)
        if (!/^-?\d{1,12}(?:\.\d{1,2})?$/.test(amount)) throw new Error('A staff total is invalid. Refresh the report.')
        const parts = amount.replace(/^-/, '').split('.')
        const cents = (Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0'))) * (amount.startsWith('-') ? -1 : 1)
        const fields = ['order_count', 'void_count', 'discount_count', 'shift_count', 'open_count']
        if (!Number.isSafeInteger(cents) || fields.some((key) => !Number.isSafeInteger(row[key]) || Number(row[key]) < 0)) throw new Error('A staff total or count is invalid. Refresh the report.')
        totalCents += cents
        if (!Number.isSafeInteger(totalCents)) throw new Error('The combined staff total exceeds the safe display limit. Narrow the report period.')
        const seconds = Number(row.closed_seconds)
        if (!Number.isFinite(seconds) || seconds < 0 || seconds > Number.MAX_SAFE_INTEGER) throw new Error('Attendance duration is invalid. Refresh the report.')
        return { id: row.staff_id, name: row.display_name, salesCents: cents, sales: cents / 100, orders: row.order_count,
          voids: row.void_count, discounts: row.discount_count, shifts: row.shift_count, hours: seconds / 3600,
          openCount: row.open_count, avgOrder: row.order_count ? cents / 100 / row.order_count : null }
      })
    }
  }
}
