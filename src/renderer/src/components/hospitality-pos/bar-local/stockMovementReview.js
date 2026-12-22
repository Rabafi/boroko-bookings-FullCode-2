import { businessDateAt, configuredBusinessTimezone } from '../../../../../shared/businessDate.js'
import { stockMicros, stockQuantityFromMicros } from '../../restaurant/purchaseSuggestionClassifier.js'

const DAY = 86400000
const scopeKeys = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id']
const reasons = new Set(['sale.depletion', 'sale.recipe.depletion'])
function halfMicros(value) {
  if (value % 2n === 0n) return stockQuantityFromMicros(value / 2n)
  const scaled = value * 5n
  const fraction = (scaled % 10000000n).toString().padStart(7, '0').replace(/0+$/, '')
  return `${scaled / 10000000n}${fraction ? `.${fraction}` : ''}`
}

// Review signals only. Each baseline uses earlier, distinct operations for the
// same product, movement reason and locked base unit. Deliveries and corrections
// never enter the baseline. No cause or adjustment is inferred.
export function projectLargeStockMovements(rows, productId, unit, timeZone, asOf) {
  const end = Date.parse(asOf)
  const profile = { timeZone, cutoff: '00:00' }
  if (!Array.isArray(rows) || !productId || typeof unit !== 'string' || !unit.trim()
    || !Number.isFinite(end) || !businessDateAt(asOf, profile)) return null
  const ids = new Set(), groups = new Map()
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id) || row.item_id !== productId) return null
    ids.add(row.id)
    if (!reasons.has(row.movement_type)) continue
    const quantity = stockMicros(row.quantity)
    const at = typeof row.created_at === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(row.created_at) ? Date.parse(row.created_at) : NaN
    const date = businessDateAt(row.created_at, profile)
    if (quantity === null || quantity >= 0n || !Number.isFinite(at) || at > end || !date
      || typeof row.operation_id !== 'string' || !row.operation_id) return null
    if (at < end - 52 * DAY) continue
    const key = JSON.stringify([row.operation_id, row.movement_type])
    const existing = groups.get(key)
    if (existing && existing.date !== date) return null
    if (existing) { existing.quantity -= quantity; existing.ids.push(row.id); existing.at = Math.max(existing.at, at) }
    else groups.set(key, { operationId: row.operation_id, reason: row.movement_type, quantity: -quantity, ids: [row.id], at, date })
  }
  const entries = [...groups.values()].sort((a, b) => a.at - b.at || a.operationId.localeCompare(b.operationId))
  const signals = []
  for (const candidate of entries) {
    if (candidate.at < end - 7 * DAY) continue
    const baseline = entries.filter(entry => entry.reason === candidate.reason && entry.at < candidate.at && entry.at >= candidate.at - 45 * DAY)
    const days = new Set(baseline.map(entry => entry.date)).size
    if (baseline.length < 20 || days < 5) continue
    const quantities = baseline.map(entry => entry.quantity).sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
    const mid = Math.floor(quantities.length / 2)
    const medianTwice = quantities.length % 2 ? quantities[mid] * 2n : quantities[mid - 1] + quantities[mid]
    if (candidate.quantity * 2n < medianTwice * 3n || candidate.quantity * 2n - medianTwice < 2000000n) continue
    signals.push({ operationId: candidate.operationId, reason: candidate.reason, date: candidate.date,
      quantity: stockQuantityFromMicros(candidate.quantity), median: halfMicros(medianTwice),
      sample: baseline.length, days, movementIds: candidate.ids.sort(), unit })
  }
  return signals.sort((a, b) => b.date.localeCompare(a.date) || a.operationId.localeCompare(b.operationId)).slice(0, 10)
}

export async function loadLargeStockMovements(query, expected) {
  const bootstrap = await query('bootstrap', {})
  const timeZone = configuredBusinessTimezone(bootstrap)
  const validScope = result => result?.complete === true && Array.isArray(result.unavailable) && !result.unavailable.length
    && Number.isSafeInteger(result.snapshot_watermark) && scopeKeys.every(key => typeof result.scope?.[key] === 'string' && result.scope[key])
    && result.scope.business_id === expected.businessId && result.scope.outlet_id === expected.outletId
    && result.scope.actor_staff_id === expected.actorStaffId
  if (!timeZone || !validScope(bootstrap) || bootstrap.pagination?.has_more !== false
    || bootstrap.data?.business?.id !== expected.businessId) throw new Error('The local stock review scope is unavailable.')
  const scopeFingerprint = value => JSON.stringify([...scopeKeys.map(key => value?.[key]), value?.role ?? null])
  const scope = scopeFingerprint(bootstrap.scope)
  const verify = result => {
    if (!validScope(result) || scopeFingerprint(result.scope) !== scope
      || result.snapshot_watermark !== bootstrap.snapshot_watermark || typeof result.pagination?.has_more !== 'boolean') {
      throw new Error('Stock changed or the local review is incomplete. Refresh before reviewing it.')
    }
  }
  let product = null, cursor = null
  const cursors = new Set()
  for (let page = 0; page < 100; page++) {
    const result = await query('stock.list', { outlet_id: expected.outletId, limit: 200, ...(cursor ? { cursor } : {}) })
    verify(result)
    if (!Array.isArray(result.data)) throw new Error('The stock item could not be verified.')
    product = result.data.find(row => row?.product_id === expected.productId) || null
    if (product || !result.pagination.has_more) break
    cursor = result.pagination.next_cursor
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) throw new Error('The stock item list is incomplete.')
    cursors.add(cursor)
  }
  if (!product || typeof product.unit !== 'string' || !product.unit.trim()) throw new Error('The stock item or its base unit could not be verified.')
  const rows = []; cursor = null; cursors.clear()
  for (let page = 0; page < 5; page++) {
    const result = await query('stock.history', { outlet_id: expected.outletId, product_id: expected.productId, limit: 200, ...(cursor ? { cursor } : {}) })
    verify(result)
    if (!Array.isArray(result.data)) throw new Error('The movement history is incomplete.')
    rows.push(...result.data)
    if (!result.pagination.has_more) {
      const signals = projectLargeStockMovements(rows, expected.productId, product.unit, timeZone, bootstrap.as_of)
      if (!signals) throw new Error('The movement evidence could not be verified.')
      return signals
    }
    cursor = result.pagination.next_cursor
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) break
    cursors.add(cursor)
  }
  throw new Error('This item exceeds the bounded review history. A dated ledger review is required.')
}
