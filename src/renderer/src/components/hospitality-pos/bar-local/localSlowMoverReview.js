import { stockMicros, stockQuantityFromMicros } from '../../restaurant/purchaseSuggestionClassifier.js'

export const SLOW_REVIEW_DAYS = Object.freeze([14, 30, 45, 90])
const scopeKeys = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id']
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/** Join the scoped direct-sale report to stock quantities at the same watermark.
 * A missing sale date never establishes the age of a product or its stock.
 * Recipe consumption and stockout coverage are outside this report's basis. */
export function projectLocalSlowMoverReview(reportRows, stockRows, asOf, days) {
  const at = instant(asOf)
  if (at === null || !SLOW_REVIEW_DAYS.includes(days) || !Array.isArray(reportRows) || !Array.isArray(stockRows)
    || reportRows.length > 20000 || stockRows.length > 20000) throw Error('Slow-mover evidence is incomplete.')
  const stock = new Map(), seen = new Set(), rows = []
  for (const item of stockRows) {
    if (!uuid(item?.product_id) || stock.has(item.product_id)) throw Error('Stock identities could not be verified.')
    stock.set(item.product_id, item)
  }
  let unverified = 0
  for (const item of reportRows) {
    if (!uuid(item?.product_id) || seen.has(item.product_id)) throw Error('Slow-mover identities could not be verified.')
    seen.add(item.product_id)
    const balance = stock.get(item.product_id), quantity = stockMicros(item.on_hand), current = stockMicros(balance?.quantity)
    const sold = item.last_sold_at == null ? null : instant(item.last_sold_at)
    if (!balance || balance.active !== true || balance.track_stock !== true || !Number.isSafeInteger(balance.version) || balance.version < 1
      || typeof balance.unit !== 'string' || !balance.unit.trim() || quantity === null || quantity <= 0n || current !== quantity
      || (item.last_sold_at != null && (sold === null || sold > at || at - sold < days * 86400000))) { unverified++; continue }
    rows.push({ productId: item.product_id, name: balance.name || item.name || 'Stock item', unit: balance.unit,
      quantity: stockQuantityFromMicros(quantity), lastDirectRecordAt: item.last_sold_at ?? null })
  }
  rows.sort((a, b) => (a.lastDirectRecordAt ? Date.parse(a.lastDirectRecordAt) : -Infinity) - (b.lastDirectRecordAt ? Date.parse(b.lastDirectRecordAt) : -Infinity)
    || a.name.localeCompare(b.name) || a.productId.localeCompare(b.productId))
  return { rows, unverified, asOf, days }
}

export async function loadLocalSlowMoverReview(query, expected, days = 45) {
  if (typeof query !== 'function' || !expected?.businessId || !expected.outletId || !expected.actorStaffId || !SLOW_REVIEW_DAYS.includes(days)) {
    throw Error('A verified local stock session and review window are required.')
  }
  let scope = null, watermark = null
  function check(result) {
    if (result?.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length
      || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
      || typeof result.pagination?.has_more !== 'boolean' || !scopeKeys.every(k => typeof result.scope?.[k] === 'string' && result.scope[k])
      || result.scope.business_id !== expected.businessId || result.scope.outlet_id !== expected.outletId
      || result.scope.actor_staff_id !== expected.actorStaffId) throw Error('The local slow-mover evidence is incomplete or outside this session.')
    const signature = JSON.stringify(scopeKeys.map(k => result.scope[k]))
    if ((scope !== null && scope !== signature) || (watermark !== null && watermark !== result.snapshot_watermark)) {
      throw Error('Stock changed during the review. Refresh the evidence.')
    }
    scope = signature; watermark = result.snapshot_watermark
  }
  const report = await query('reports.slow_movers', { outlet_id: expected.outletId, days })
  check(report)
  if (!Array.isArray(report.data) || report.data.length > 20000 || report.pagination.has_more || report.days !== days || instant(report.as_of) === null) {
    throw Error('The local slow-mover report could not be completed.')
  }
  const stock = [], cursors = new Set()
  let cursor = null
  for (let page = 0; page < 100; page++) {
    const result = await query('stock.list', { outlet_id: expected.outletId, limit: 200, ...(cursor ? { cursor } : {}) })
    check(result)
    if (!Array.isArray(result.data) || stock.length + result.data.length > 20000) throw Error('The local stock list could not be completed.')
    stock.push(...result.data)
    if (!result.pagination.has_more) return projectLocalSlowMoverReview(report.data, stock, report.as_of, days)
    const next = result.pagination.next_cursor
    if (!uuid(next) || cursors.has(next) || !result.data.length || result.data.at(-1)?.product_id !== next) throw Error('The local stock list could not be completed.')
    cursors.add(next); cursor = next
  }
  throw Error('The local stock list exceeds the safe review limit.')
}
