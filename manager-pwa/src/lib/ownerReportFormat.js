// @ts-check
// The current owner receiver does not supply a currency or business timezone.
// UTC is only a date-picker starting point. Received business dates stay unchanged.
/** @param {number} [offset] @param {number} [nowMs] */
export function initialOwnerDate(offset = 0, nowMs = Date.now()) {
  return new Date(nowMs + offset * 86_400_000).toISOString().slice(0, 10)
}

/** Preserve the exact decimal scale supplied by the receiver.
 * @param {unknown} value */
export function formatOwnerAmount(value) {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(value)) return 'Unavailable'
  const negative = value.startsWith('-')
  const [whole, decimals] = value.replace(/^-/, '').split('.')
  const grouped = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(BigInt(whole))
  return `${negative ? '-' : ''}${grouped}${decimals === undefined ? '' : `.${decimals}`} (currency unavailable)`
}
