// Read-only planning. Callers must supply verified, scoped, unit-normalized
// facts. Quantities use integer millionths of the confirmed base unit.
const quantity = (value) => Number.isSafeInteger(value) && value >= 0
const dateKey = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
  && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
const weekday = (value) => new Date(value + 'T00:00:00Z').getUTCDay()
const safeSum = (values) => values.reduce((sum, n) => Number.isSafeInteger(sum + n) ? sum + n : NaN, 0)

/**
 * Estimate demand from comparable complete service days. Business dates
 * are assigned by the trading calendar before this function is called.
 */
export function planStock({ needDate, balance, days, inbound, pack, safety, leadDays, minSamples = 3 }) {
  const unavailable = (reason) => ({ available: false, reason })
  if (!dateKey(needDate) || !balance?.verified || !balance?.conversionVerified
    || !quantity(balance.onHand) || !Array.isArray(balance.unusable)
    || balance.unusable.some((row) => !row?.id || !quantity(row.quantity))
    || new Set(balance.unusable.map((row) => row.id)).size !== balance.unusable.length) {
    return unavailable('Unverified balance or conversion')
  }
  const unusable = safeSum(balance.unusable.map((row) => row.quantity))
  if (!quantity(unusable) || unusable > balance.onHand) return unavailable('Conflicting stock holds')
  const usable = balance.onHand - unusable
  if (!quantity(pack) || !pack || !quantity(safety) || !Number.isSafeInteger(leadDays)
    || leadDays < 0 || leadDays > 365 || !Number.isSafeInteger(minSamples) || minSamples < 1
    || !Array.isArray(days) || !Array.isArray(inbound)) return unavailable('Incomplete planning settings')
  const seen = new Set()
  const comparable = []
  for (const day of days) {
    if (!dateKey(day?.businessDate) || seen.has(day.businessDate)) return unavailable('Conflicting trading days')
    seen.add(day.businessDate)
    if (day.businessDate >= needDate || weekday(day.businessDate) !== weekday(needDate)
      || day.complete !== true || day.open !== true || day.stockout !== false) continue
    if (day.verified !== true || !quantity(day.depletion)) return unavailable('Unverified usage')
    comparable.push(day)
  }
  comparable.sort((a, b) => b.businessDate.localeCompare(a.businessDate))
  const sample = comparable.slice(0, 8)
  if (sample.length < minSamples) return unavailable('Insufficient history')
  const total = safeSum(sample.map((day) => day.depletion))
  if (!quantity(total)) return unavailable('Usage exceeds supported range')
  if (!total) return unavailable('No recent sales')
  const inboundIds = new Set()
  let eligible = 0
  for (const order of inbound) {
    if (!order?.id || inboundIds.has(order.id) || !quantity(order.remaining)
      || !dateKey(order.expectedDate) || order.conversionVerified !== true) return unavailable('Unverified inbound')
    inboundIds.add(order.id)
    if (order.status === 'confirmed' && order.expectedDate <= needDate) {
      eligible = safeSum([eligible, order.remaining])
      if (!quantity(eligible)) return unavailable('Inbound exceeds supported range')
    }
  }
  // Round demand upward in integer arithmetic before rounding to order packs.
  const rate = total / sample.length
  const target = Number((BigInt(total) * BigInt(leadDays) + BigInt(sample.length - 1)) / BigInt(sample.length)) + safety
  if (!quantity(target)) return unavailable('Recommendation exceeds supported range')
  const gap = Math.max(0, target - usable - eligible)
  const orderQuantity = Number(((BigInt(gap) + BigInt(pack) - 1n) / BigInt(pack)) * BigInt(pack))
  if (!quantity(target) || !quantity(gap) || !quantity(orderQuantity)) return unavailable('Recommendation exceeds supported range')
  return { available: true, usable, eligibleInbound: eligible, dailyRate: rate, daysOfCover: usable / rate,
    target, gap, orderQuantity, sampleDates: sample.map((day) => day.businessDate),
    coverage: 'Matching complete open service days without stockouts' }
}

// A stable hash gives the same rotation for a business day after restart.
function hash(value) {
  let result = 2166136261
  for (const char of value) result = Math.imul(result ^ char.charCodeAt(0), 16777619) >>> 0
  return result
}

/** Review reasons stay separate from the blind counter's item identity. */
export function cycleCountShortlist({ items, businessDate, scope, limit = 10 }) {
  if (!dateKey(businessDate) || typeof scope !== 'string' || !scope
    || !Array.isArray(items) || !Number.isSafeInteger(limit) || limit < 0 || limit > 100) return []
  const ids = new Set()
  const eligible = []
  for (const item of items) {
    if (!item?.id || ids.has(item.id) || item.openJob || item.verified !== true) continue
    ids.add(item.id)
    eligible.push(item)
  }
  const chosen = []
  const add = (reason, list, count) => {
    for (const item of list) {
      if (!count || chosen.length >= limit) break
      if (chosen.some((row) => row.id === item.id)) continue
      chosen.push({ id: item.id, reason })
      count--
    }
  }
  const ageOrder = (a, b) => {
    const x = dateKey(a.lastCountDate) ? a.lastCountDate : null
    const y = dateKey(b.lastCountDate) ? b.lastCountDate : null
    return x && y ? x.localeCompare(y) : x ? -1 : y ? 1 : 0
  }
  const rank = (key) => [...eligible].filter((item) => quantity(item[key]))
    .sort((a, b) => b[key] - a[key] || ageOrder(a, b) || String(a.id).localeCompare(String(b.id)))
  add('current-value', rank('currentValue'), 4)
  add('repeated-variance', rank('varianceCount').filter((item) => item.varianceCount > 0), 3)
  add('frequent-usage', rank('usageCount').filter((item) => item.usageCount > 0), 2)
  add('rotation', [...eligible].sort((a, b) => hash(scope + businessDate + a.id) - hash(scope + businessDate + b.id)
    || String(a.id).localeCompare(String(b.id))), 1)
  return chosen
}
