import { stockMicros } from '../../restaurant/purchaseSuggestionClassifier.js'
import { configuredBusinessTimezone } from '../../../../../shared/businessDate.js'
import { resolveMarketProfile } from '../../../../../shared/marketProfiles.js'

const DAY = 86400000

// Preserve the recorded instant. The display zone is used only when a fresh
// bootstrap agrees with the report's authenticated scope and revision.
export function formatSlowMoverRecordedDate(value, timeZone = 'UTC', language = 'en') {
  const instant = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(instant)) return 'Date unavailable'
  try { return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone }).format(instant) }
  catch { return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(instant) }
}

// The report includes products with no recorded sale. Those cannot establish
// historical inactivity and are kept out of this review.
export async function loadCatalogueSlowMovers(query, expected) {
  if (!expected?.businessId || !expected?.outletId || !expected?.actorStaffId) throw new Error('A verified local Bar session is required.')
  const result = await query('reports.slow_movers', { outlet_id: expected.outletId, days: 30 })
  const scope = result?.scope, asOf = Date.parse(result?.as_of), age = Date.now() - asOf
  if (result?.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length
    || result.pagination?.has_more !== false || result.days !== 30 || !Number.isSafeInteger(result.snapshot_watermark)
    || result.snapshot_watermark < 0 || !Number.isFinite(age) || age < -30000 || age > 300000
    || scope?.business_id !== expected.businessId || scope?.outlet_id !== expected.outletId
    || scope?.actor_staff_id !== expected.actorStaffId || typeof scope?.device_id !== 'string' || !scope.device_id
    || !Array.isArray(result.data)) throw new Error('Local sales history could not be verified. Refresh before reviewing it.')
  const ids = new Set(), rows = []
  for (const row of result.data) {
    const quantity = stockMicros(row?.on_hand)
    if (!row?.product_id || ids.has(row.product_id) || quantity === null || quantity <= 0n) throw new Error('Invalid slow-mover evidence.')
    ids.add(row.product_id)
    if (row.last_sold_at == null) continue
    const sold = Date.parse(row.last_sold_at)
    if (!Number.isFinite(sold) || sold > asOf - 30 * DAY) throw new Error('Invalid last recorded sale date.')
    rows.push({ productId: row.product_id, name: row.name || row.sku || 'Stock item', lastSoldAt: row.last_sold_at })
  }
  let displayTimeZone = 'UTC', displayLanguage = 'en'
  try {
    const bootstrap = await query('bootstrap', {})
    const keys = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role']
    const zone = configuredBusinessTimezone(bootstrap)
    const profile = resolveMarketProfile(bootstrap?.data?.business?.currency)
    const bootstrapAge = Date.now() - Date.parse(bootstrap?.as_of)
    if (bootstrap?.complete === true && bootstrap.pagination?.has_more === false
      && Array.isArray(bootstrap.unavailable) && !bootstrap.unavailable.length
      && bootstrap.snapshot_watermark === result.snapshot_watermark
      && Number.isFinite(bootstrapAge) && bootstrapAge >= -30000 && bootstrapAge <= 300000
      && keys.every(key => typeof scope[key] === 'string' && scope[key] && bootstrap.scope?.[key] === scope[key])
      && bootstrap.data?.business?.id === expected.businessId && zone && profile) {
      displayTimeZone = zone
      displayLanguage = profile.language
    }
  } catch { /* The report remains usable with explicitly labelled UTC dates. */ }
  return { rows, omittedUnknown: result.data.length - rows.length, displayTimeZone, displayLanguage }
}
