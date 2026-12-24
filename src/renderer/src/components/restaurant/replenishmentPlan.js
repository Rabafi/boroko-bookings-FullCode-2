// @ts-check
import { stockMicros, stockQuantityFromMicros } from './purchaseSuggestionClassifier.js'

/**
 * Pure replenishment planning math (W11). All quantities are exact decimal
 * micros (1e-6) as BigInt. A forecast is shown only with enough verified
 * history (see batch tuning defaults: >= 14 comparable trading days and
 * >= 3 positive-demand days over the previous 28 complete days); otherwise
 * the caller displays 'Insufficient history' and keeps the basic
 * low-stock path. Net need uses the explicit formula
 * gap = max(0, target - usableNow - confirmedInbound) with exact ceiling
 * pack division; inbound unknown (no PO history) suppresses the numeric
 * recommendation rather than assuming zero.
 */

export { stockMicros, stockQuantityFromMicros }

/** Round-half-up division for non-negative BigInts. */
/** @param {bigint} numerator @param {bigint} denominator @returns {bigint} */
function divRoundHalfUp(numerator, denominator) {
  return (numerator * 2n + denominator) / (denominator * 2n)
}

/**
 * @param {{onHandMicros: bigint, targetMicros: bigint|null, inboundConfirmedMicros: bigint|null,
 *   netDemandMicros: bigint, tradingDays: number, positiveDemandDays: number, packMicros: bigint|null}} input
 * @returns {{reliable: boolean, noRecordedSales: boolean, insufficientHistory: boolean,
 *   daysCoverTenths: number|null, meanDailyText: string|null, gapMicros: bigint|null,
 *   packs: bigint|null, orderedMicros: bigint|null, surplusMicros: bigint|null}}
 */
export function computeReplenishmentPlan(input) {
  const { onHandMicros, targetMicros, inboundConfirmedMicros, netDemandMicros, tradingDays, positiveDemandDays, packMicros } = input
  const reliable = tradingDays >= 14 && positiveDemandDays >= 3 && netDemandMicros > 0n
  const noRecordedSales = tradingDays >= 14 && netDemandMicros === 0n

  let daysCoverTenths = null
  let meanDailyText = null
  if (reliable) {
    const td = BigInt(tradingDays)
    daysCoverTenths = Number(divRoundHalfUp(onHandMicros * td * 10n, netDemandMicros))
    // Mean daily demand to 2dp (hundredths of a unit), half-up.
    const hundredths = divRoundHalfUp(netDemandMicros, td * 10000n)
    meanDailyText = `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')}`
  }

  let gapMicros = null
  let packs = null
  let orderedMicros = null
  let surplusMicros = null
  if (targetMicros !== null && inboundConfirmedMicros !== null) {
    const rawGap = targetMicros - onHandMicros - inboundConfirmedMicros
    gapMicros = rawGap > 0n ? rawGap : 0n
    if (packMicros !== null && packMicros > 0n) {
      packs = (gapMicros + packMicros - 1n) / packMicros
      orderedMicros = packs * packMicros
      surplusMicros = orderedMicros - gapMicros
    } else {
      orderedMicros = gapMicros
      surplusMicros = 0n
    }
  }

  return {
    reliable,
    noRecordedSales,
    insufficientHistory: !reliable && !noRecordedSales,
    daysCoverTenths,
    meanDailyText,
    gapMicros,
    packs,
    orderedMicros,
    surplusMicros
  }
}

/**
 * @typedef {{authorityId:string, authorityEpoch:number, businessId:string, outletId:string,
 * productId:string, unitId:string, unitRevision:number}} ForecastScope
 * @typedef {ForecastScope & {businessDate:string, calendarRevision:number}} ForecastDayScope
 * @typedef {{status:'unknown', reason:string} | {status:'closed'|'stocked-zero'|'stocked'|'stockout',
 * scope:ForecastDayScope, watermark:number, depletionMicros:bigint,
 * stockoutIntervals:Array<{start:number,end:number}>, openMilliseconds:number}} CertifiedObservation
 * @typedef {{id:string, status:'ordered'|'partially_received'|'received'|'cancelled'|'draft'|'unconfirmed',
 * confirmed:boolean, expectedDate:string|null, orderedMicros:bigint, receivedMicros:bigint}} InboundLine
 * @typedef {{scope:ForecastScope, watermark:number, windowStart:string,
 * policy:{lookbackDays:number,minSamplesPerWeekday:number,minPositiveDays:number,reviewDays:number,safetyStockMicros:bigint},
 * supplier:{id:string,verified:boolean,leadTimeDays:number,packMicros:bigint,minimumOrderMicros:bigint},
 * observations:Array<{date:string,result:CertifiedObservation}>,
 * calendar:Array<{scope:ForecastDayScope,watermark:number,verified:boolean,isOpen:boolean}>,
 * stock:{scope:ForecastScope,watermark:number,verified:boolean,usableMicros:bigint},
 * inbound:{scope:ForecastScope,watermark:number,verified:boolean,lines:InboundLine[]}}} CertifiedForecastInput
 */

const forecastScopeKeys = /** @type {const} */ ([
  'authorityId', 'authorityEpoch', 'businessId', 'outletId', 'productId', 'unitId', 'unitRevision'
])
/** @param {unknown} n @param {number} min @param {number} max */
function boundedInteger(n, min, max) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max
}
/** @param {unknown} value */
function forecastId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value)
}
/** @param {ForecastScope | null | undefined} scope */
function validForecastScope(scope) {
  return !!scope && [scope.authorityId, scope.businessId, scope.outletId, scope.productId, scope.unitId].every(forecastId) &&
    [scope.authorityEpoch, scope.unitRevision].every(n => boundedInteger(n, 1, Number.MAX_SAFE_INTEGER))
}
/** @param {ForecastScope} a @param {ForecastScope} b */
function sameForecastScope(a, b) {
  return validForecastScope(a) && validForecastScope(b) && forecastScopeKeys.every(key => a[key] === b[key])
}
/** UTC day number represents a business-date label, independently of local DST. @param {unknown} date */
function forecastDay(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const ms = Date.parse(date)
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return null
  return ms / 86400000
}
/** @param {number} day */
function forecastDate(day) {
  return new Date(day * 86400000).toISOString().slice(0, 10)
}
/** @param {number} day */
function forecastWeekday(day) {
  return ((day + 4) % 7 + 7) % 7
}
/** @param {bigint} a @param {bigint} b */
function forecastGcd(a, b) {
  while (b !== 0n) [a, b] = [b, a % b]
  return a < 0n ? -a : a
}
/** @param {bigint} n @param {bigint} d */
function forecastCeil(n, d) {
  return (n + d - 1n) / d
}

/**
 * Calculate only from complete, authority-scoped observations and explicit policy.
 * Calendar coverage describes the actual future cover window [start, start + lead + review).
 * Confirmed outstanding inbound is eligible through the delivery date, inclusively.
 * Source certification and snapshot acquisition remain the caller's responsibility.
 * @param {CertifiedForecastInput} input
 */
export function computeCertifiedReplenishmentForecast(input) {
  /** @type {Array<{date:string,depletionMicros:bigint}>} */
  const samples = []
  /** @type {Array<{date:string,reason:string}>} */
  const excluded = []
  /** @type {Array<{date:string,numeratorMicros:bigint,denominator:bigint}>} */
  const projection = []
  const unavailable = (/** @type {string} */ reason) => ({
    status: /** @type {const} */ ('unavailable'), reason, samples, excluded, projection
  })
  const insufficient = (/** @type {string} */ reason) => ({
    status: /** @type {const} */ ('insufficient-history'), reason, samples, excluded, projection
  })
  if (!input || !validForecastScope(input.scope) || !boundedInteger(input.watermark, 0, Number.MAX_SAFE_INTEGER)) return unavailable('invalid-scope')
  const { scope, watermark, policy, supplier } = input
  const start = forecastDay(input.windowStart)
  if (start === null || !policy || !boundedInteger(policy.lookbackDays, 1, 366) ||
      !boundedInteger(policy.minSamplesPerWeekday, 1, 53) || !boundedInteger(policy.minPositiveDays, 0, 366) ||
      !boundedInteger(policy.reviewDays, 1, 60) || typeof policy.safetyStockMicros !== 'bigint' ||
      policy.safetyStockMicros < 0n) return unavailable('invalid-policy')
  if (!supplier || supplier.verified !== true || !forecastId(supplier.id) ||
      !boundedInteger(supplier.leadTimeDays, 0, 60) || typeof supplier.packMicros !== 'bigint' ||
      supplier.packMicros <= 0n || typeof supplier.minimumOrderMicros !== 'bigint' ||
      supplier.minimumOrderMicros < 0n) return unavailable('supplier-unverified')
  const delivery = start + supplier.leadTimeDays
  const end = delivery + policy.reviewDays
  if (end >= /** @type {number} */ (forecastDay('9999-12-31')) || start - policy.lookbackDays < /** @type {number} */ (forecastDay('0001-01-01'))) return unavailable('invalid-window')
  if (!Array.isArray(input.calendar) || input.calendar.length !== end - start) return unavailable('calendar-incomplete')
  /** @type {Map<number,boolean>} */
  const calendar = new Map()
  for (const entry of input.calendar) {
    const day = forecastDay(entry?.scope?.businessDate)
    if (day === null || day < start || day >= end || calendar.has(day) || entry.verified !== true ||
        entry.watermark !== watermark || !sameForecastScope(scope, entry.scope) ||
        !boundedInteger(entry.scope.calendarRevision, 1, Number.MAX_SAFE_INTEGER) ||
        typeof entry.isOpen !== 'boolean') return unavailable('calendar-incompatible')
    calendar.set(day, entry.isOpen)
  }
  if (!Array.isArray(input.observations) || input.observations.length > policy.lookbackDays) return unavailable('invalid-observations')
  /** @type {Map<number,CertifiedObservation>} */
  const observations = new Map()
  for (const item of input.observations) {
    const day = forecastDay(item?.date)
    if (day === null || day < start - policy.lookbackDays || day >= start || observations.has(day) || !item.result) return unavailable('invalid-observations')
    const result = item.result
    if (result.status !== 'unknown') {
      if (!['closed', 'stocked-zero', 'stocked', 'stockout'].includes(result.status) ||
          !sameForecastScope(scope, result.scope) || result.scope.businessDate !== item.date ||
          !boundedInteger(result.scope.calendarRevision, 1, Number.MAX_SAFE_INTEGER) ||
          result.watermark !== watermark || typeof result.depletionMicros !== 'bigint' ||
          !boundedInteger(result.openMilliseconds, 0, 27 * 3600000) || !Array.isArray(result.stockoutIntervals)) return unavailable('observation-incompatible')
      if ((result.status === 'closed' && (result.openMilliseconds !== 0 || result.depletionMicros !== 0n || result.stockoutIntervals.length !== 0)) ||
          (result.status !== 'closed' && result.openMilliseconds === 0) ||
          (result.status === 'stocked-zero' && result.depletionMicros !== 0n) ||
          (result.status === 'stocked' && result.depletionMicros === 0n) ||
          (result.status === 'stockout' ? result.stockoutIntervals.length === 0 : result.stockoutIntervals.length !== 0)) return unavailable('observation-incompatible')
    }
    observations.set(day, result)
  }
  const neededWeekdays = new Set()
  for (let day = start; day < end; day++) if (calendar.get(day)) neededWeekdays.add(forecastWeekday(day))
  if (neededWeekdays.size === 0) return unavailable('no-open-days')
  /** @type {Map<number,{sum:bigint,count:number,positive:number}>} */
  const rates = new Map()
  for (let day = start - policy.lookbackDays; day < start; day++) {
    const weekday = forecastWeekday(day)
    if (!neededWeekdays.has(weekday)) continue
    const date = forecastDate(day), result = observations.get(day)
    if (!result || result.status === 'unknown' || result.status === 'closed' || result.status === 'stockout' ||
        result.depletionMicros < 0n) {
      excluded.push({ date, reason: !result ? 'missing' : result.status === 'unknown' ? 'unknown' :
        result.status === 'closed' ? 'closed' : result.status === 'stockout' ? 'stockout' : 'net-return' })
      continue
    }
    samples.push({ date, depletionMicros: result.depletionMicros })
    const rate = rates.get(weekday) || { sum: 0n, count: 0, positive: 0 }
    rate.sum += result.depletionMicros
    rate.count++
    if (result.depletionMicros > 0n) rate.positive++
    rates.set(weekday, rate)
  }
  for (const weekday of neededWeekdays) {
    const rate = rates.get(weekday)
    if (!rate || rate.count < policy.minSamplesPerWeekday ||
        (rate.sum > 0n && rate.positive < policy.minPositiveDays)) return insufficient('weekday-sample-floor')
  }
  let numerator = 0n, denominator = 1n, openDays = 0
  for (let day = start; day < end; day++) {
    if (!calendar.get(day)) continue
    const rate = rates.get(forecastWeekday(day))
    if (!rate) return insufficient('weekday-sample-floor')
    const d = BigInt(rate.count)
    projection.push({ date: forecastDate(day), numeratorMicros: rate.sum, denominator: d })
    numerator = numerator * d + rate.sum * denominator
    denominator *= d
    const gcd = forecastGcd(numerator, denominator)
    numerator /= gcd
    denominator /= gcd
    openDays++
  }
  const stock = input.stock, inbound = input.inbound
  if (!stock || stock.verified !== true || stock.watermark !== watermark || !sameForecastScope(scope, stock.scope) ||
      typeof stock.usableMicros !== 'bigint' || stock.usableMicros < 0n) return unavailable('stock-unverified')
  if (!inbound || inbound.verified !== true || inbound.watermark !== watermark ||
      !sameForecastScope(scope, inbound.scope) || !Array.isArray(inbound.lines)) return unavailable('inbound-unverified')
  const seen = new Set()
  let eligibleInboundMicros = 0n
  for (const line of inbound.lines) {
    if (!line || !forecastId(line.id) || seen.has(line.id) || typeof line.confirmed !== 'boolean' ||
        !['ordered','partially_received','received','cancelled','draft','unconfirmed'].includes(line.status) ||
        typeof line.orderedMicros !== 'bigint' || typeof line.receivedMicros !== 'bigint' ||
        line.orderedMicros < 0n || line.receivedMicros < 0n || line.receivedMicros > line.orderedMicros) return unavailable('inbound-incompatible')
    seen.add(line.id)
    if (!line.confirmed || !['ordered','partially_received'].includes(line.status) || line.receivedMicros === line.orderedMicros) continue
    const due = forecastDay(line.expectedDate)
    if (due === null) return unavailable('inbound-date-unknown')
    if (due >= start && due <= delivery) eligibleInboundMicros += line.orderedMicros - line.receivedMicros
  }
  const projectedDemandMicros = forecastCeil(numerator, denominator)
  const targetMicros = projectedDemandMicros + policy.safetyStockMicros
  const rawGap = targetMicros - stock.usableMicros - eligibleInboundMicros
  const gapMicros = rawGap > 0n ? rawGap : 0n
  const minimum = gapMicros > supplier.minimumOrderMicros ? gapMicros : supplier.minimumOrderMicros
  const packs = gapMicros === 0n ? 0n : forecastCeil(minimum, supplier.packMicros)
  const orderedMicros = packs * supplier.packMicros
  // Cover is expressed in open days. Suppress values too large for safe display.
  const cover = numerator > 0n ? divRoundHalfUp(stock.usableMicros * BigInt(openDays) * denominator * 10n, numerator) : null
  const daysCoverTenths = cover !== null && cover <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cover) : null
  return {
    status: /** @type {const} */ ('ready'), reason: null, samples, excluded, projection,
    windowEndExclusive: forecastDate(end), deliveryDate: forecastDate(delivery), openDays,
    projectedDemandMicros, targetMicros, eligibleInboundMicros, gapMicros, packs, orderedMicros,
    surplusMicros: orderedMicros - gapMicros, daysCoverTenths
  }
}
