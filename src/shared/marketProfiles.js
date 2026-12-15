// @ts-check
/**
 * Versioned market profiles (R20, bounded).
 *
 * One prepared, versioned profile per currently supported market
 * currency. A profile fixes the minor-unit scale, cash increment,
 * reviewed denomination set (integer minor units, aligned with
 * tenderMath DENOMINATION_PRESETS_CENTS), separators, time zone,
 * business-day cutoff and language so wizard, Main, service and import
 * boundaries enforce the same combination instead of re-deriving it.
 * Historical operations keep the currency/scale they were recorded
 * with; resolving a profile never reinterprets stored amounts.
 * Currency support here is NOT market approval: expanding beyond this
 * set requires explicit market approval per market.
 */

export const MARKET_PROFILE_VERSION = 1

/**
 * @typedef {Readonly<{
 *   id: string, version: number, market: string, currency: string,
 *   minorScale: number, cashIncrementCents: number,
 *   denominationsCents: readonly number[], timeZone: string,
 *   businessDayCutoff: string, language: string,
 *   decimalSeparator: string, groupSeparator: string
 * }>} MarketProfile
 */

/** @type {Readonly<Record<string, MarketProfile>>} */
export const MARKET_PROFILES = Object.freeze({
  bw: Object.freeze({
    id: 'bw', version: MARKET_PROFILE_VERSION, market: 'Botswana', currency: 'BWP',
    minorScale: 2, cashIncrementCents: 5,
    denominationsCents: Object.freeze([20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 25, 10, 5]),
    timeZone: 'Africa/Gaborone', businessDayCutoff: '00:00', language: 'en',
    decimalSeparator: '.', groupSeparator: ','
  }),
  za: Object.freeze({
    id: 'za', version: MARKET_PROFILE_VERSION, market: 'South Africa', currency: 'ZAR',
    minorScale: 2, cashIncrementCents: 10,
    denominationsCents: Object.freeze([20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10]),
    timeZone: 'Africa/Johannesburg', businessDayCutoff: '00:00', language: 'en',
    decimalSeparator: '.', groupSeparator: ','
  }),
  us: Object.freeze({
    id: 'us', version: MARKET_PROFILE_VERSION, market: 'United States', currency: 'USD',
    minorScale: 2, cashIncrementCents: 1,
    denominationsCents: Object.freeze([10000, 5000, 2000, 1000, 500, 100, 25, 10, 5, 1]),
    timeZone: 'America/New_York', businessDayCutoff: '00:00', language: 'en',
    decimalSeparator: '.', groupSeparator: ','
  })
})

/** Currencies with a prepared, supported market profile today. */
export const SUPPORTED_MARKET_CURRENCIES = Object.freeze(
  Object.values(MARKET_PROFILES).map((profile) => profile.currency)
)

/**
 * @param {unknown} currency
 * @returns {MarketProfile | null}
 */
export function resolveMarketProfile(currency) {
  const code = String(currency ?? '').trim().toUpperCase()
  if (!code) return null
  return Object.values(MARKET_PROFILES).find((profile) => profile.currency === code) || null
}

/**
 * @param {unknown} currency
 * @returns {MarketProfile}
 */
export function assertSupportedMarketCurrency(currency) {
  const profile = resolveMarketProfile(currency)
  if (!profile) {
    throw new Error(`Unsupported currency ${String(currency ?? '').trim().toUpperCase() || '(empty)'}. Supported market currencies: ${SUPPORTED_MARKET_CURRENCIES.join(', ')}.`)
  }
  return profile
}

/**
 * Validate a currency/scale/increment/denomination combination against
 * the prepared profile. Unsupported combinations are refused cleanly;
 * nothing is coerced or reinterpreted.
 * @param {{currency?: unknown, minorScale?: unknown, cashIncrementCents?: unknown, denominationsCents?: unknown}} input
 * @returns {{ok: boolean, errors: string[], profile: MarketProfile | null}}
 */
export function validateMarketCombination(input = {}) {
  /** @type {string[]} */
  const errors = []
  const profile = resolveMarketProfile(input.currency)
  if (!profile) {
    errors.push(`Unsupported currency ${String(input.currency ?? '').trim().toUpperCase() || '(empty)'}. Supported market currencies: ${SUPPORTED_MARKET_CURRENCIES.join(', ')}.`)
    return { ok: false, errors, profile: null }
  }
  if (input.minorScale !== undefined && input.minorScale !== null && Number(input.minorScale) !== profile.minorScale) {
    errors.push(`${profile.currency} uses minor scale ${profile.minorScale}; got ${String(input.minorScale)}.`)
  }
  const increment = Number(input.cashIncrementCents)
  if (input.cashIncrementCents !== undefined && input.cashIncrementCents !== null) {
    if (!Number.isSafeInteger(increment) || increment <= 0) {
      errors.push('Cash increment must be a positive whole number of minor units.')
    } else if (profile.denominationsCents.some((denomination) => denomination % increment !== 0)) {
      errors.push(`Cash increment ${increment} does not divide every ${profile.currency} denomination.`)
    }
  }
  if (Array.isArray(input.denominationsCents) && input.denominationsCents.length) {
    const seen = new Set()
    for (const denomination of input.denominationsCents) {
      if (!Number.isSafeInteger(denomination) || denomination <= 0) {
        errors.push('Denominations must be positive whole minor units.')
        break
      }
      if (seen.has(denomination)) {
        errors.push('Denominations must be unique.')
        break
      }
      seen.add(denomination)
      if (!profile.denominationsCents.includes(denomination)) {
        errors.push(`Denomination ${denomination} is not in the reviewed ${profile.currency} set.`)
        break
      }
    }
  }
  return { ok: errors.length === 0, errors, profile }
}
