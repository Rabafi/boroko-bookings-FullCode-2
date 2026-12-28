import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'
import { isPriceBatchId } from './cataloguePriceReversal.js'

const DATE = /^\d{4}-\d{2}-\d{2}$/
const PRICE = /^\d+(?:\.\d{1,2})?$/

/** Read committed price-batch audit records for this outlet. The reversal
 * preview still independently verifies whether a batch can be reversed.
 * @param {any} bridge @param {{businessId:string,outletId:string,staffId:string}} scope */
export async function loadVerifiedPriceHistory(bridge, scope) {
  const query = async (name, filters) => {
    const result = await bridge.query(name, filters)
    if (result?.scope?.business_id !== scope.businessId || result?.scope?.outlet_id !== scope.outletId
      || result?.scope?.actor_staff_id !== scope.staffId || !Array.isArray(result?.unavailable) || result.unavailable.length) {
      throw new Error('Price history could not be verified for this outlet and operator.')
    }
    return result
  }
  const rows = await loadCompleteBarList(query, 'audit.search', { action: 'catalogue.price.batch' })
  const ids = new Set()
  return rows.map(row => {
    const after = row.after
    if (row.action !== 'catalogue.price.batch' || !isPriceBatchId(row.operation_id) || ids.has(row.operation_id)
      || typeof row.created_at !== 'string' || !Number.isFinite(Date.parse(row.created_at))
      || !after || typeof after !== 'object' || Array.isArray(after) || !DATE.test(String(after.effective_date))
      || !Array.isArray(after.rows) || !after.rows.length || after.rows.length > 500
      || after.rows.some(item => !isPriceBatchId(item?.product_id) || !PRICE.test(String(item?.price))
        || !Number.isSafeInteger(item?.version) || item.version < 1)
      || new Set(after.rows.map(item => item.product_id)).size !== after.rows.length) {
      throw new Error('Price history contains an invalid or duplicate audit record. Refresh before reversing a batch.')
    }
    ids.add(row.operation_id)
    return { operationId: String(row.operation_id), createdAt: row.created_at, effectiveDate: String(after.effective_date),
      reason: typeof after.reason === 'string' ? after.reason : '', productCount: after.rows.length }
  })
}
