// @ts-check
const codes = ['unbalanced_journals', 'duplicate_postings', 'missing_postings', 'orphan_entries', 'stock_balance_drift', 'sale_tender_mismatch']

/** Reject incomplete or differently scoped evidence before showing a clean result.
 * @param {any} result
 * @param {{business:string, outlet:string, device:string, actor:string}} scope
 */
export function verifiedLedgerReconciliation(result, scope) {
  if (!scope.business || !scope.outlet || !scope.device || !scope.actor || result?.complete !== true
    || result.pagination?.has_more !== false || !Array.isArray(result.unavailable) || result.unavailable.length
    || result.scope?.business_id !== scope.business || result.scope?.outlet_id !== scope.outlet
    || result.scope?.device_id !== scope.device || result.scope?.actor_staff_id !== scope.actor
    || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0) return null
  const data = result.data
  if (!data || data.business_id !== scope.business || data.outlet_id !== scope.outlet
    || data.through_sequence !== result.snapshot_watermark || data.current_sequence !== data.through_sequence
    || typeof data.complete !== 'boolean' || !Array.isArray(data.checks) || data.checks.length !== codes.length) return null
  const checks = codes.map((code) => data.checks.find((item) => item?.code === code))
  if (checks.some((item) => !item || !Number.isSafeInteger(item.count) || item.count < 0
    || !Array.isArray(item.rows) || item.detail_truncated !== false || item.rows.length !== item.count)) return null
  if (data.complete !== checks.every((item) => item.count === 0)) return null
  return { balanced: data.complete, checks, checkedAt: result.as_of }
}
