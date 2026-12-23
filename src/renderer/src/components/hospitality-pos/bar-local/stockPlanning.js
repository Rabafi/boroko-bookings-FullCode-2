// Read-only planning. Callers must supply verified, scoped, unit-normalized
// facts. Quantities use integer millionths of the confirmed base unit.
const quantity = (value) => Number.isSafeInteger(value) && value >= 0
const dateKey = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
  && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
const weekday = (value) => new Date(value + 'T00:00:00Z').getUTCDay()
const safeSum = (values) => values.reduce((sum, n) => Number.isSafeInteger(sum + n) ? sum + n : NaN, 0)
const addDays = (value, count) => {
  const date = new Date(value + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + count)
  return date.toISOString().slice(0, 10)
}
const comparisonKey = (value) => typeof value === 'string' && value.length > 0 && value.length <= 200

/**
 * Estimate demand from comparable complete service days. Business dates
 * are assigned by the trading calendar before this function is called.
 * futureDays covers every service date starting at needDate for leadDays
 * calendar days. Its comparison key identifies the verified schedule shape.
 */
export function planStock({ needDate, balance, days, futureDays, inbound, pack, safety, leadDays, minSamples = 3 }) {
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
    || leadDays < 1 || leadDays > 365 || !Number.isSafeInteger(minSamples) || minSamples < 1 || minSamples > 8
    || !Array.isArray(days) || days.length > 366 || !Array.isArray(inbound) || inbound.length > 10000) return unavailable('Incomplete planning settings')
  if (!Array.isArray(futureDays) || futureDays.length !== leadDays) return unavailable('Unverified future trading schedule')
  const schedule = new Map()
  for (const day of futureDays) {
    if (!dateKey(day?.businessDate) || schedule.has(day.businessDate) || day.verified !== true
      || typeof day.open !== 'boolean' || (day.open && !comparisonKey(day.comparisonKey))) return unavailable('Unverified future trading schedule')
    schedule.set(day.businessDate, day)
  }
  const horizon = []
  for (let i = 0; i < leadDays; i++) {
    const date = addDays(needDate, i), day = schedule.get(date)
    if (!day) return unavailable('Unverified future trading schedule')
    if (day.open) horizon.push(day)
  }
  if (!horizon.length) return unavailable('No scheduled open trading days')
  const seen = new Set()
  const comparable = []
  for (const day of days) {
    if (!dateKey(day?.businessDate) || seen.has(day.businessDate)) return unavailable('Conflicting trading days')
    seen.add(day.businessDate)
    if (day.businessDate >= needDate || day.complete !== true || day.open !== true || day.stockout !== false) continue
    if (day.verified !== true || !quantity(day.depletion) || !comparisonKey(day.comparisonKey)) return unavailable('Unverified usage')
    comparable.push(day)
  }
  comparable.sort((a, b) => b.businessDate.localeCompare(a.businessDate))
  // 840 is divisible by each possible sample count from one through eight.
  // Keep the sum of daily means exact and round only once at the final target.
  const scale = 840n, forecasts = [], sampleDates = new Set()
  let demandScaled = 0n
  for (const day of horizon) {
    const sample = comparable.filter(row => weekday(row.businessDate) === weekday(day.businessDate)
      && row.comparisonKey === day.comparisonKey).slice(0, 8)
    if (sample.length < minSamples) return unavailable('Insufficient history')
    const total = sample.reduce((sum, row) => sum + BigInt(row.depletion), 0n)
    const scaled = total * (scale / BigInt(sample.length))
    demandScaled += scaled
    sample.forEach(row => sampleDates.add(row.businessDate))
    forecasts.push({ businessDate: day.businessDate, sampleDates: sample.map(row => row.businessDate),
      demandNumerator: total.toString(), demandDenominator: sample.length })
  }
  if (!demandScaled) return unavailable('No recent sales')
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
  const targetExact = (demandScaled + scale - 1n) / scale + BigInt(safety)
  const gapExact = targetExact > BigInt(usable) + BigInt(eligible) ? targetExact - BigInt(usable) - BigInt(eligible) : 0n
  const orderExact = ((gapExact + BigInt(pack) - 1n) / BigInt(pack)) * BigInt(pack)
  if ([targetExact, gapExact, orderExact].some(n => n > BigInt(Number.MAX_SAFE_INTEGER))) return unavailable('Recommendation exceeds supported range')
  const target = Number(targetExact), gap = Number(gapExact), orderQuantity = Number(orderExact)
  // This display rate is the mean per scheduled open day over the horizon.
  const rate = Number(demandScaled) / Number(scale) / horizon.length
  return { available: true, usable, eligibleInbound: eligible, dailyRate: rate, daysOfCover: usable / rate,
    target, gap, orderQuantity, sampleDates: [...sampleDates].sort().reverse(), forecasts,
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
