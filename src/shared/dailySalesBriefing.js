import { resolveMarketProfile } from './marketProfiles.js'
import { businessDateAt, businessDayBoundary, configuredBusinessTimezone } from './businessDate.js'

const moneyToCents = (value) => {
  const text = String(value ?? '').trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const cents = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2))
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/
const validDate = (value) => typeof value === 'string' && datePattern.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
  && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value

// Only the date is passed in the route. Authorization and outlet scope remain
// the report service's responsibility.
export function briefingReportDate(search) {
  const value = new URLSearchParams(search || '').get('briefingDate')
  return validDate(value) ? value : null
}

const scopeKey = (scope) => JSON.stringify(['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role'].map((key) => scope?.[key]))
const validEnvelope = (result) => result?.complete === true && result.pagination?.has_more === false
  && Array.isArray(result.unavailable) && result.unavailable.length === 0
  && ['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role'].every((key) => typeof result.scope?.[key] === 'string' && result.scope[key])
  && Number.isSafeInteger(result.snapshot_watermark) && result.snapshot_watermark >= 0
const signedCents = (value) => {
  const text = String(value ?? '').trim()
  if (text.startsWith('-')) { const cents = moneyToCents(text.slice(1)); return cents === null ? null : -cents }
  return moneyToCents(text)
}

// The commissioned settings start at version two. A later version means the
// calendar or currency was edited, even if it now has the original value.
// Historical reports do not carry a per-sale configuration revision.
function comparisonBasis(bootstrap) {
  const business = bootstrap?.data?.business
  const settings = bootstrap?.data?.settings
  const timezone = configuredBusinessTimezone(bootstrap)
  const currency = resolveMarketProfile(business?.currency)?.currency
  if (!timezone || !currency || settings?.timezone?.version !== 2 || settings?.currency?.version !== 2
    || settings.currency.value !== currency) return null
  return { currency, timezone, timezoneVersion: 2, currencyVersion: 2 }
}

function closedCoverage(data, timezone, date) {
  const value = data?.comparison_coverage
  if (value?.version !== 1 || value.closed !== true || !Number.isSafeInteger(value.shift_count)
    || value.shift_count <= 0 || value.timezone !== timezone || !Array.isArray(value.windows)
    || !validDate(date) || !value.windows.length || value.windows.length > 100
    || typeof value.elapsed_microseconds !== 'string' || !/^\d{1,18}$/.test(value.elapsed_microseconds)) return null
  let total = 0n, previous = -1n
  for (const window of value.windows) {
    if (!Array.isArray(window) || window.length !== 2 || window.some(n => typeof n !== 'string' || !/^\d{1,18}$/.test(n))) return null
    const start = BigInt(window[0]), end = BigInt(window[1])
    if (start < previous || end <= start || end > 172800000000n) return null
    total += end - start; previous = end
  }
  if (total <= 0n || total !== BigInt(value.elapsed_microseconds)) return null
  // Offset windows are measured from local midnight. A clock change can make
  // identical elapsed offsets refer to different local service times. Withhold
  // dates near such a transition, including overnight shift windows.
  const epoch = Date.parse(date + 'T00:00:00Z')
  const boundaries = [-1, 0, 1, 2].map(offset => {
    const day = new Date(epoch + offset * 86400000).toISOString().slice(0, 10)
    return businessDayBoundary(day, { timeZone: timezone, cutoff: '00:00' })
  })
  if (boundaries.some((boundary, index) => boundary === null || (index > 0 && boundary - boundaries[index - 1] !== 86400000))) return null
  return JSON.stringify(value.windows)
}

// The authority supplies the current business date and the same certified
// definitions used by Sales. No transaction rows are retained by this view.
export async function loadCurrentDaySalesBriefing(query, expectedScope, isCurrent = () => true) {
  const read = async (name, filters = {}) => {
    if (!isCurrent()) throw new Error('The briefing session changed.')
    const result = await query(name, filters)
    if (!isCurrent() || !validEnvelope(result) || result.scope.business_id !== expectedScope?.businessId
      || result.scope.outlet_id !== expectedScope?.outletId || result.scope.actor_staff_id !== expectedScope?.actorStaffId) {
      throw new Error('The current business-day evidence is incomplete or belongs to another session.')
    }
    return result
  }
  const bootstrap = await read('bootstrap')
  const business = bootstrap.data?.business
  const profile = resolveMarketProfile(business?.currency)
  const timezone = configuredBusinessTimezone(bootstrap)
  if (business?.id !== expectedScope.businessId || !profile || profile.minorScale !== 2 || !timezone) {
    throw new Error('The current business-day currency or timezone is unavailable.')
  }
  const current = await read('reports.sales_controls')
  if (current.data?.dataset_complete !== true || !validDate(current.data?.to)) throw new Error('The current business date is unavailable.')
  const result = await read('reports.sales_controls', { from: current.data.to, to: current.data.to })
  const data = result.data
  if (scopeKey(result.scope) !== scopeKey(bootstrap.scope) || scopeKey(result.scope) !== scopeKey(current.scope)
    || result.snapshot_watermark !== bootstrap.snapshot_watermark || result.snapshot_watermark !== current.snapshot_watermark
    || data?.dataset_complete !== true || data.to !== current.data.to || data.from !== data.to) {
    throw new Error('The current business-day sales changed or are incomplete. Refresh to retry.')
  }
  const amounts = Object.fromEntries(['net_recorded_sales', 'returns', 'tax', 'tips', 'gross_sales'].map(key => [key, signedCents(data[key])]))
  if (Object.values(amounts).some(value => value === null) || !/^\d+$/.test(String(data.completed_sale_count ?? ''))
    || !Number.isSafeInteger(Number(data.completed_sale_count)) || amounts.gross_sales < 0 || amounts.returns < 0
    || amounts.net_recorded_sales !== amounts.gross_sales - amounts.returns) throw new Error('The current sales totals are invalid.')
  return { businessDate: data.to, currency: profile.currency, timezone, scope: result.scope,
    watermark: result.snapshot_watermark, asOf: result.as_of, count: Number(data.completed_sale_count), amounts }
}

export async function loadDailySalesBriefing(query, expectedScope, isCurrent = () => true) {
  const check = () => { if (!isCurrent()) throw new Error('The briefing session changed. Refresh before continuing.') }
  const read = async (name, filters = {}) => { check(); const result = await query(name, filters); check();
    if (!validEnvelope(result)) throw new Error('The local briefing evidence is incomplete.')
    if (result.scope.business_id !== expectedScope?.businessId || result.scope.outlet_id !== expectedScope?.outletId
      || result.scope.actor_staff_id !== expectedScope?.actorStaffId) throw new Error('The local briefing scope changed.')
    return result
  }
  const bootstrap = await read('bootstrap')
  const business = bootstrap.data?.business
  const tradingTimezone = configuredBusinessTimezone(bootstrap)
  const profile = resolveMarketProfile(business?.currency)
  if (business?.id !== expectedScope.businessId || !profile || profile.minorScale !== 2
    || !tradingTimezone) throw new Error('The briefing currency or timezone is unavailable.')
  const current = await read('reports.sales_controls')
  const today = current.data?.to
  if (current.data?.dataset_complete !== true || !validDate(today)) throw new Error('The current business date is unavailable.')
  const prior = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10)
  const result = await read('reports.sales_controls', { from: prior, to: prior })
  if (scopeKey(result.scope) !== scopeKey(current.scope) || scopeKey(result.scope) !== scopeKey(bootstrap.scope)
    || result.snapshot_watermark !== current.snapshot_watermark || result.snapshot_watermark !== bootstrap.snapshot_watermark
    || result.data?.dataset_complete !== true || result.data.from !== prior || result.data.to !== prior) {
    throw new Error('Sales changed while the briefing was loading. Refresh to review the completed day.')
  }
  const data = result.data
  const fields = ['net_recorded_sales', 'returns', 'tax', 'tips', 'gross_sales']
  const amounts = Object.fromEntries(fields.map((key) => [key, signedCents(data[key])]))
  if (Object.values(amounts).some((value) => value === null) || !/^\d+$/.test(String(data.completed_sale_count ?? ''))
    || !Number.isSafeInteger(Number(data.completed_sale_count)) || amounts.gross_sales < 0 || amounts.returns < 0
    || amounts.net_recorded_sales !== amounts.gross_sales - amounts.returns) throw new Error('The briefing contains an invalid sales total.')
  const count = Number(data.completed_sale_count)
  return { businessDate: prior, currency: profile.currency, timezone: business.timezone, scope: result.scope,
    watermark: result.snapshot_watermark, asOf: result.as_of, count, amounts, comparisonBasis: comparisonBasis(bootstrap),
    closedCoverage: closedCoverage(data, tradingTimezone, prior),
    averageCents: count ? Number((BigInt(amounts.gross_sales) * 2n + BigInt(count)) / (BigInt(count) * 2n)) : null }
}

// Only independently reviewed cash counts can be shown as a difference. A
// missing count, incomplete close or changed snapshot remains unavailable.
export async function loadReviewedBriefingCashDifference(query, briefing, isCurrent = () => true) {
  if (!isCurrent() || !validDate(briefing?.businessDate) || !briefing.scope
    || !Number.isSafeInteger(briefing.watermark)) return null
  const result = await query('reports.cashup', { from: briefing.businessDate, to: briefing.businessDate })
  if (!isCurrent() || !validEnvelope(result) || scopeKey(result.scope) !== scopeKey(briefing.scope)
    || result.snapshot_watermark !== briefing.watermark) return null
  const close = result.data?.close_of_night
  if (close?.projection_complete !== true || close.business_id !== briefing.scope.business_id
    || close.outlet_id !== briefing.scope.outlet_id || close.business_date !== briefing.businessDate
    || close.snapshot_watermark !== briefing.watermark || close.report_state !== 'manager_reviews_complete') return null
  const counts = close.counts
  if (!counts || ['pending_manager_reviews', 'missing_personal_cashups', 'open_shifts',
    'unattributed_shared_cash'].some(key => counts[key] !== 0)) return null
  const shared = close.cash_model === 'shared_drawer'
  if (!shared && !['personal', 'personal_bank'].includes(close.cash_model)) return null
  const rows = shared ? close.drawer_periods : close.cashups
  const expected = shared ? counts.drawer_periods : counts.cashups
  if (!Array.isArray(rows) || !Number.isSafeInteger(expected) || expected < 1 || rows.length !== expected
    || (shared && counts.drawer_original_boundaries_unavailable !== 0)) return null
  const ids = new Set()
  let total = 0
  for (const row of rows) {
    const id = shared ? row?.period_id : row?.cashup_id
    const counted = moneyToCents(row?.counted_cash), expectedCash = moneyToCents(row?.expected_cash)
    const difference = signedCents(row?.variance)
    if (typeof id !== 'string' || !id || ids.has(id) || row.status !== 'approved' || row.independent_review !== true
      || counted === null || expectedCash === null || difference === null || counted - expectedCash !== difference) return null
    ids.add(id)
    total += difference
    if (!Number.isSafeInteger(total)) return null
  }
  return { differenceCents: total, count: rows.length }
}

// At most eight prior weeks are inspected. A day without completed sales
// cannot establish a comparable trading day, so it is skipped. All accepted
// days must use the same authorized scope, configuration and watermark.
export async function loadBriefingWeekdayComparison(query, briefing, isCurrent = () => true, nowMs = Date.now()) {
  const basis = briefing?.comparisonBasis
  const fresh = (value) => {
    const time = typeof value === 'string' ? Date.parse(value) : NaN
    return Number.isFinite(time) && time <= nowMs + 30000 && nowMs - time <= 5 * 60000
  }
  if (!isCurrent() || !validDate(briefing?.businessDate) || !basis || !briefing.closedCoverage || !fresh(briefing.asOf)
    || !Number.isSafeInteger(briefing.count) || briefing.count <= 0
    || !Number.isSafeInteger(briefing.amounts?.net_recorded_sales)
    || businessDateAt(briefing.asOf, { timeZone: briefing.timezone, cutoff: '00:00' }) !==
      new Date(Date.parse(briefing.businessDate + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)) return null
  const matches = (result) => isCurrent() && validEnvelope(result) && fresh(result.as_of)
    && scopeKey(result.scope) === scopeKey(briefing.scope) && result.snapshot_watermark === briefing.watermark
  const bootstrap = await query('bootstrap', {})
  if (!matches(bootstrap) || JSON.stringify(comparisonBasis(bootstrap)) !== JSON.stringify(basis)
    || bootstrap.data?.business?.id !== briefing.scope.business_id
    || basis.currency !== briefing.currency || basis.timezone !== briefing.timezone) return null
  const days = []
  for (let week = 1; week <= 8 && days.length < 4; week++) {
    if (!isCurrent()) return null
    const date = new Date(Date.parse(briefing.businessDate + 'T00:00:00Z') - week * 7 * 86400000).toISOString().slice(0, 10)
    const result = await query('reports.sales_controls', { from: date, to: date })
    if (!matches(result) || result.data?.dataset_complete !== true || result.data.from !== date || result.data.to !== date
      || !/^\d+$/.test(String(result.data.completed_sale_count ?? ''))) return null
    const count = Number(result.data.completed_sale_count)
    const net = signedCents(result.data.net_recorded_sales)
    const gross = signedCents(result.data.gross_sales)
    const returns = signedCents(result.data.returns)
    if (!Number.isSafeInteger(count) || net === null || gross === null || returns === null
      || gross < 0 || returns < 0 || net !== gross - returns) return null
    const coverage = closedCoverage(result.data, briefing.timezone, date)
    if (count > 0 && coverage && coverage === briefing.closedCoverage) days.push({ date, netCents: net })
  }
  if (days.length !== 4 || !isCurrent()) return null
  return summarizeBriefingWeekdays(days, briefing.amounts.net_recorded_sales)
}

// Recalculate derived values when reading the protected cache as well.
export function summarizeBriefingWeekdays(days, currentCents) {
  if (!Array.isArray(days) || days.length !== 4 || !Number.isSafeInteger(currentCents)
    || days.some(day => !validDate(day?.date) || !Number.isSafeInteger(day?.netCents))
    || new Set(days.map(day => day.date)).size !== 4) return null
  const sorted = days.map(day => day.netCents).sort((a, b) => a - b)
  const middle = BigInt(sorted[1]) + BigInt(sorted[2])
  if (middle <= 0n) return null
  // Round a half-cent median upward to the nearest minor unit.
  const median = Number((middle + 1n) / 2n)
  const delta = currentCents - median
  if (!Number.isSafeInteger(median) || !Number.isSafeInteger(delta)) return null
  // Avoid percentages for a denominator below one currency unit. This is a
  // display safeguard, and does not classify the change as unusual.
  const magnitude = BigInt(Math.abs(delta))
  const percentBps = median < 100 ? null : Number((magnitude * 10000n + BigInt(median) / 2n) / BigInt(median)) * Math.sign(delta)
  if (percentBps !== null && !Number.isSafeInteger(percentBps)) return null
  return { days, medianCents: median, deltaCents: delta, percentBps }
}
