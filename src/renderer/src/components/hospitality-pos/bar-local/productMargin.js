// @ts-check
import { centsToMoney, moneyToCents } from './tenderMath.js'

/** @param {bigint} n @param {bigint} d */
const roundHalfUp = (n, d) => (n * 2n + d) / (2n * d)

/** Parse a positive saleable quantity to millionths without floating point.
 * @param {unknown} raw @returns {bigint|null} */
function quantityMicros(raw) {
  const text = String(raw ?? '').trim()
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const value = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
  return value > 0n ? value : null
}

/**
 * Local guidance using comparable landed cost and a declared selling tax basis.
 * The cost ratio remains exact until display and suggested-price rounding.
 * @param {{landedCost:unknown, saleableUnits:unknown, price:unknown, targetPercent:unknown,
 *   taxBasis:'exclusive'|'inclusive'|'', taxPercent?:unknown}} input
 */
export function productMarginPreview(input) {
  const cost = moneyToCents(input.landedCost)
  const units = quantityMicros(input.saleableUnits)
  const price = moneyToCents(input.price)
  const target = moneyToCents(input.targetPercent)
  const tax = input.taxBasis === 'inclusive' ? moneyToCents(input.taxPercent) : 0
  if (cost === null || units === null || price === null || price <= 0 || target === null
    || target >= 10000 || tax === null || tax > 10000 || !['exclusive', 'inclusive'].includes(input.taxBasis)) return null
  const costNumerator = BigInt(cost) * 1000000n
  const netPrice = roundHalfUp(BigInt(price) * 10000n, 10000n + BigInt(tax))
  if (netPrice <= 0n) return null
  const profitNumerator = netPrice * units - costNumerator
  const marginNumerator = profitNumerator * 10000n
  const marginDenominator = netPrice * units
  const signedRound = (/** @type {bigint} */ n, /** @type {bigint} */ d) =>
    n < 0n ? -roundHalfUp(-n, d) : roundHalfUp(n, d)
  const suggestedNet = roundHalfUp(costNumerator * 10000n, units * (10000n - BigInt(target)))
  const suggestedGross = roundHalfUp(suggestedNet * (10000n + BigInt(tax)), 10000n)
  const roundedNet = roundHalfUp(suggestedGross * 10000n, 10000n + BigInt(tax))
  const effectiveMargin = roundedNet > 0n
    ? signedRound((roundedNet * units - costNumerator) * 10000n, roundedNet * units) : null
  const values = [roundHalfUp(costNumerator, units), signedRound(profitNumerator, units),
    signedRound(marginNumerator, marginDenominator), suggestedNet, suggestedGross, ...(effectiveMargin === null ? [] : [effectiveMargin])]
  if (values.some((value) => value > BigInt(Number.MAX_SAFE_INTEGER) || value < -BigInt(Number.MAX_SAFE_INTEGER))) return null
  const [unitCost, profit, margin, netSuggestion, grossSuggestion] = values.map(Number)
  return {
    unitCost: centsToMoney(unitCost), grossProfit: centsToMoney(profit),
    marginPercent: centsToMoney(margin), suggestedNet: centsToMoney(netSuggestion),
    suggestedPrice: centsToMoney(grossSuggestion),
    effectiveMargin: effectiveMargin === null ? null : centsToMoney(Number(effectiveMargin))
  }
}
