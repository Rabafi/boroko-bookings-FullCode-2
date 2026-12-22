import { businessDateAt, configuredBusinessTimezone } from '../../../../../shared/businessDate.js'
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'
import { stockMicros } from '../../restaurant/purchaseSuggestionClassifier.js'
import { cycleCountShortlist } from './stockPlanning.js'

const scopeFields = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role']
const scopeKey = scope => JSON.stringify(scopeFields.map(key => scope?.[key]))
const reasons = new Set(['current-value', 'repeated-variance', 'frequent-usage', 'rotation'])
const DAY = 86400000

function validEnvelope(result) {
  return result?.complete === true && Array.isArray(result.unavailable) && result.unavailable.length === 0
    && Number.isSafeInteger(result.snapshot_watermark) && result.snapshot_watermark >= 0
    && scopeFields.every(key => typeof result.scope?.[key] === 'string' && result.scope[key])
}

// Only the daily selection is cached. Every opening rechecks authoritative
// scope, active items and open count evidence before showing any saved entry.
function dailySelection(storage, key, candidates, date, scope) {
  const eligible = new Map(candidates.filter(item => item.verified && !item.openJob).map(item => [item.id, item]))
  try {
    const raw = storage?.getItem(key)
    if (raw) {
      const saved = JSON.parse(raw)
      if (saved?.version !== 1 || !Array.isArray(saved.items) || saved.items.length > 10
        || saved.items.some(row => !row || typeof row.id !== 'string' || !reasons.has(row.reason))
        || new Set(saved.items.map(row => row.id)).size !== saved.items.length) {
        throw new Error('The saved daily shortlist could not be verified. Review local storage before refreshing.')
      }
      return { items: saved.items.filter(row => eligible.has(row.id)).map(row => ({ ...row, name: eligible.get(row.id).name,
        unit: eligible.get(row.id).unit })), stable: true }
    }
    const items = cycleCountShortlist({ items: candidates, businessDate: date, scope, limit: 10 })
    if (!storage) throw new Error('Storage unavailable')
    storage.setItem(key, JSON.stringify({ version: 1, items }))
    return { items: items.map(row => ({ ...row, name: eligible.get(row.id).name, unit: eligible.get(row.id).unit })), stable: true }
  } catch (error) {
    if (String(error?.message || '').includes('could not be verified')) throw error
    const items = cycleCountShortlist({ items: candidates, businessDate: date, scope, limit: 10 })
    return { items: items.map(row => ({ ...row, name: eligible.get(row.id).name, unit: eligible.get(row.id).unit })), stable: false }
  }
}

/** Read-only, manager-scoped guidance. No stock or count command is issued. */
export async function loadDailyCountShortlist(query, outletId, storage, actorStaffId) {
  const bootstrap = await query('bootstrap', {})
  const timeZone = configuredBusinessTimezone(bootstrap)
  const date = timeZone && businessDateAt(bootstrap?.as_of, { timeZone, cutoff: '00:00' })
  if (!validEnvelope(bootstrap) || bootstrap.scope.outlet_id !== outletId
    || !actorStaffId || bootstrap.scope.actor_staff_id !== actorStaffId || !date
    || bootstrap.data?.business?.id !== bootstrap.scope.business_id) {
    throw new Error('The local trading date or stock scope could not be verified.')
  }
  const scope = scopeKey(bootstrap.scope)
  const checkedQuery = async (name, filters) => {
    const result = await query(name, filters)
    if (!validEnvelope(result) || scopeKey(result.scope) !== scope
      || result.snapshot_watermark !== bootstrap.snapshot_watermark) {
      throw new Error('Stock evidence changed or is incomplete. Refresh the shortlist.')
    }
    return result
  }
  const [stock, counts] = await Promise.all([
    loadCompleteBarList(checkedQuery, 'stock.list', { outlet_id: outletId }),
    loadCompleteBarList(checkedQuery, 'stock.counts', { outlet_id: outletId })
  ])
  let history = null
  try {
    let pages = 0
    history = await loadCompleteBarList((name, filters) => {
      if (++pages > 150) throw new Error('Movement history exceeds the safe review limit.')
      return checkedQuery(name, filters)
    }, 'stock.history', { outlet_id: outletId })
  } catch { /* Usage is unknown if complete matching history is unavailable. */ }

  const asOf = Date.parse(bootstrap.as_of)
  const candidates = new Map()
  const values = []
  for (const row of stock) {
    if (typeof row.product_id !== 'string' || !row.product_id || candidates.has(row.product_id)) {
      throw new Error('Stock identities could not be verified.')
    }
    const quantity = stockMicros(row.quantity)
    const cost = stockMicros(row.unit_cost)
    const item = { id: row.product_id, name: row.name, unit: row.unit, verified: true,
      openJob: false, varianceCount: 0, usageCount: 0, lastCountDate: null, currentValue: null }
    candidates.set(item.id, item)
    if (row.active !== true || row.track_stock !== true || typeof row.name !== 'string' || !row.name
      || typeof row.unit !== 'string' || !row.unit || quantity === null || quantity < 0n
      || !Number.isSafeInteger(Number(row.version)) || Number(row.version) < 0) item.verified = false
    if (item.verified && cost !== null && cost >= 0n) values.push({ item, value: quantity * cost })
  }
  // Rank exact quantities × recorded unit costs without floating-point loss.
  values.sort((a, b) => a.value > b.value ? -1 : a.value < b.value ? 1 : a.item.id.localeCompare(b.item.id))
  values.forEach(({ item, value }, index) => { if (value > 0n) item.currentValue = values.length - index })

  const countIds = new Set()
  const firstApplied = new Map()
  for (const row of counts) {
    const at = Date.parse(row.created_at)
    if (row.status === 'applied' && Number.isFinite(at)) {
      firstApplied.set(row.product_id, Math.min(firstApplied.get(row.product_id) ?? Infinity, at))
    }
  }
  const varianceDates = new Map()
  for (const row of counts) {
    if (typeof row.id !== 'string' || !row.id || countIds.has(row.id) || typeof row.product_id !== 'string' || !row.product_id
      || !['pending', 'conflict', 'applied', 'no_variance'].includes(row.status)) {
      throw new Error('Count evidence could not be verified.')
    }
    countIds.add(row.id)
    const item = candidates.get(row.product_id)
    if (!item) continue
    if (row.status === 'pending' || row.status === 'conflict') { item.openJob = true; continue }
    const at = Date.parse(row.created_at)
    const baseline = stockMicros(row.baseline_quantity), counted = stockMicros(row.counted_quantity)
    if (row.unit !== item.unit || !Number.isFinite(at) || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(row.created_at)
      || at > asOf || at < (firstApplied.get(row.product_id) ?? Infinity) || baseline === null || counted === null
      || baseline < 0n || counted < 0n || (row.status === 'no_variance' && baseline !== counted)
      || (row.status === 'applied' && baseline === counted)) continue
    const countDate = businessDateAt(row.created_at, { timeZone, cutoff: '00:00' })
    if (!countDate) continue
    if (!item.lastCountDate || countDate > item.lastCountDate) item.lastCountDate = countDate
    if (row.status === 'applied' && asOf - at <= 45 * DAY) {
      if (!varianceDates.has(item.id)) varianceDates.set(item.id, new Set())
      varianceDates.get(item.id).add(countDate)
    }
  }
  for (const item of candidates.values()) {
    const count = varianceDates.get(item.id)?.size ?? 0
    item.varianceCount = count >= 2 ? count : 0
  }
  if (history) {
    const seen = new Set(), usage = new Map()
    for (const row of history) {
      const at = Date.parse(row.created_at), amount = stockMicros(row.quantity)
      if (typeof row.id !== 'string' || !row.id || seen.has(row.id) || !Number.isFinite(at) || at > asOf
        || amount === null) { history = null; break }
      seen.add(row.id)
      const item = candidates.get(row.item_id)
      if (!item || asOf - at > 45 * DAY || amount >= 0n
        || !['sale.depletion', 'sale.recipe.depletion'].includes(row.movement_type)) continue
      if (typeof row.operation_id !== 'string' || !row.operation_id) { history = null; break }
      if (!usage.has(item.id)) usage.set(item.id, new Set())
      usage.get(item.id).add(row.operation_id)
    }
    if (history) for (const item of candidates.values()) item.usageCount = usage.get(item.id)?.size ?? 0
  }
  const key = 'bar-local:daily-count-shortlist:v1:' + encodeURIComponent(scope) + ':' + date
  const selection = dailySelection(storage, key, [...candidates.values()], date, scope)
  return { ...selection, date, usageKnown: history !== null, valueKnown: values.length > 0 }
}
