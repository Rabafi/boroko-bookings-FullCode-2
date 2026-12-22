const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const HASH = /^[0-9a-f]{64}$/
const PRICE = /^\d+(?:\.\d{1,2})?$/
/** @param {unknown} id */
export function isPriceBatchId(id) { return typeof id === 'string' && UUID.test(id) }

/** Accept only the selected source and the current verified operator scope.
 * @param {any} response @param {{businessId:string,outletId:string,staffId:string,sourceId:string}} scope */
export function verifiedPriceReversalPreview(response, scope) {
  const data = response?.data, authority = response?.scope
  if (!isPriceBatchId(scope.sourceId) || !scope.businessId || !scope.outletId || !scope.staffId
    || response?.complete !== true || authority?.business_id !== scope.businessId
    || authority?.outlet_id !== scope.outletId || authority?.actor_staff_id !== scope.staffId
    || data?.source_operation_id !== scope.sourceId || data?.scope !== 'business_wide'
    || typeof data?.effective_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.effective_date)
    || typeof data?.preview_hash !== 'string' || !HASH.test(data.preview_hash)
    || !Array.isArray(data?.rows) || !data.rows.length || data.rows.length > 500
    || new Set(data.rows.map(row => row?.product_id)).size !== data.rows.length
    || data.rows.some(row => !isPriceBatchId(row?.product_id) || !Number.isSafeInteger(row.expected_version)
      || row.expected_version < 1 || row.excluded || !PRICE.test(String(row.old_price)) || !PRICE.test(String(row.new_price)))) {
    throw new Error('The reversal preview could not be verified for this business, outlet and operator.')
  }
  return data
}

/** @param {any} result @param {string} operationId @param {string} sourceId */
export function isPriceReversalConfirmed(result, operationId, sourceId) {
  return result?.outcome === 'committed_local' && result?.receipt?.operation_id === operationId
    && result?.result?.source_operation_id === sourceId && Array.isArray(result?.result?.rows) && result.result.rows.length > 0
}
