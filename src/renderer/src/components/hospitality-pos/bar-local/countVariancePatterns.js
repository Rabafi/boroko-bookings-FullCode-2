// Read-only review signals from complete, scoped count evidence. These are
// differences between recorded and physical counts, not findings of cause.
import { businessDateAt, configuredBusinessTimezone } from '../../../../../shared/businessDate.js'
import { stockMicros, stockQuantityFromMicros } from '../../restaurant/purchaseSuggestionClassifier.js'
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

const DAY = 86400000
const scopeKey = (scope) => JSON.stringify(['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role'].map((key) => scope?.[key]))

/** @param {Record<string, any>[]} rows @param {string} timeZone @param {string} asOf */
export function countVariancePatterns(rows, timeZone, asOf) {
  const end = Date.parse(asOf)
  const profile = { timeZone, cutoff: '00:00' }
  if (!Number.isFinite(end) || !businessDateAt(asOf, profile)) return null
  // PostgreSQL current_business_date uses the configured zone's calendar date.
  const dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const ids = new Set()
  const firstApplied = new Map()
  const entries = []
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id)) return null
    ids.add(row.id)
    if (!['applied', 'no_variance', 'pending', 'conflict'].includes(row.status)) return null
    if (row.status === 'pending' || row.status === 'conflict') continue
    const at = typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN
    const baseline = stockMicros(row.baseline_quantity)
    const counted = stockMicros(row.counted_quantity)
    if (typeof row.product_id !== 'string' || !row.product_id || typeof row.unit !== 'string' || !row.unit
      || (row.lot_id != null && (typeof row.lot_id !== 'string' || !row.lot_id))
      || !Number.isFinite(at) || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(row.created_at) || at > end || baseline === null || counted === null
      || baseline < 0n || counted < 0n || (row.status === 'no_variance' && counted !== baseline)
      || (row.status === 'applied' && counted === baseline)) return null
    // Once an adjustment creates stock movement history, the base unit is
    // locked by the stock-item contract. Earlier observations lack a unit
    // snapshot and cannot safely be compared with today's unit.
    if (row.status === 'applied') firstApplied.set(row.product_id, Math.min(firstApplied.get(row.product_id) ?? Infinity, at))
    if (at < end - 45 * DAY) continue
    const parts = Object.fromEntries(dateFormatter.formatToParts(new Date(at)).map(({ type, value }) => [type, value]))
    const date = `${parts.year}-${parts.month}-${parts.day}`
    entries.push({ row, at, date, baseline, delta: counted - baseline })
  }
  const groups = new Map()
  for (const entry of entries) {
    const { row, at } = entry
    if (at < (firstApplied.get(row.product_id) ?? Infinity) || at < end - 45 * DAY) continue
    const key = JSON.stringify([row.product_id, row.lot_id ?? null, row.unit])
    if (!groups.has(key)) groups.set(key, new Map())
    const days = groups.get(key)
    const previous = days.get(entry.date)
    // Retakes on one trading date count only once.
    if (!previous || at > previous.at || (at === previous.at && row.id > previous.row.id)) days.set(entry.date, entry)
  }
  const patterns = []
  for (const days of groups.values()) {
    const recent = [...days.values()].sort((a, b) => b.at - a.at).slice(0, 5)
    if (recent.length < 5) continue
    const material = recent.filter(({ baseline, delta }) => {
      const magnitude = delta < 0n ? -delta : delta
      return baseline > 0n && magnitude >= 1000000n && magnitude * 20n >= baseline
    })
    if (material.length < 3) continue
    const row = recent[0].row
    patterns.push({ productId: row.product_id, productName: row.product_name, lotId: row.lot_id ?? null, unit: row.unit,
      materialCount: material.length, sources: recent.map(({ row: source, date, delta }) => ({
        id: source.id, date, difference: stockQuantityFromMicros(delta)
      })) })
  }
  return patterns.sort((a, b) => b.materialCount - a.materialCount || String(a.productId).localeCompare(String(b.productId))
    || String(a.lotId).localeCompare(String(b.lotId))).slice(0, 10)
}

/** Load the normal review list even when a verified trading date is unavailable. */
export async function loadCountReviewSnapshot(query, outletId) {
  let bootstrap = null
  try { bootstrap = await query('bootstrap', {}) } catch { /* Count review remains available without pattern guidance. */ }
  const timeZone = configuredBusinessTimezone(bootstrap)
  let verified = Boolean(timeZone && bootstrap?.complete === true && Array.isArray(bootstrap.unavailable)
    && bootstrap.unavailable.length === 0 && bootstrap.pagination?.has_more === false
    && Number.isSafeInteger(bootstrap.snapshot_watermark) && bootstrap.scope?.outlet_id === outletId
    && bootstrap.scope?.business_id && bootstrap.scope?.actor_staff_id && bootstrap.scope?.device_id
    && bootstrap.data?.business?.id === bootstrap.scope.business_id)
  const rows = await loadCompleteBarList(async (name, filters) => {
    const result = await query(name, filters)
    if (scopeKey(result?.scope) !== scopeKey(bootstrap?.scope) || result?.snapshot_watermark !== bootstrap?.snapshot_watermark) verified = false
    return result
  }, 'stock.counts', outletId ? { outlet_id: outletId } : {})
  return { rows, patterns: verified ? countVariancePatterns(rows, timeZone, bootstrap.as_of) : null }
}
