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
