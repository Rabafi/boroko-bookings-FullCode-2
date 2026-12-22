// Match PostgreSQL numeric rounding for nonnegative supplier invoice lines.
// Quantities have six decimal places, prices two, and tax rates four.
const MAX_MONEY_CENTS = 99999999999999n

/** @param {unknown} value @param {number} scale @param {string} field */
function scaled(value, scale, field) {
  const text = String(value ?? '').trim()
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match || match[1].replace(/^0+(?=\d)/, '').length > 12 || (match[2] || '').length > scale) {
    throw new Error(`${field} must be a non-negative decimal with at most ${scale} decimal places.`)
  }
  return BigInt(match[1]) * 10n ** BigInt(scale) + BigInt((match[2] || '').padEnd(scale, '0') || '0')
}

/** @param {bigint} value @param {number} scale */
function decimal(value, scale) {
  const base = 10n ** BigInt(scale)
  return `${value / base}.${String(value % base).padStart(scale, '0')}`
}

/** @param {bigint} numerator @param {bigint} denominator */
const round = (numerator, denominator) => (numerator + denominator / 2n) / denominator

/** @param {Record<string, any>} line */
export function calculateApLine(line) {
  const quantity = scaled(line.quantity, 6, 'Quantity')
  const price = scaled(line.unit_cost, 2, 'Unit cost')
  // The form supplies a percentage. API callers may supply a fractional rate.
  const rate = line.tax_rate != null ? scaled(line.tax_rate, 4, 'Tax rate')
    : scaled(String(line.tax_amount ?? '').trim() || '0', 2, 'Tax percentage')
  if (quantity === 0n || rate > 10000n) throw new Error('Enter a positive quantity and a tax rate from 0% to 100%.')
  const subtotal = round(quantity * price, 1000000n)
  const tax = round(subtotal * rate, 10000n)
  if (subtotal + tax > MAX_MONEY_CENTS) throw new Error('The invoice line exceeds the supported amount.')
  return { quantity: decimal(quantity, 6), unit_price: decimal(price, 2), tax_rate: decimal(rate, 4), subtotal, tax }
}

/** @param {bigint} cents */
export function formatApMoney(cents) {
  if (cents < 0n || cents > MAX_MONEY_CENTS) throw new Error('The invoice total exceeds the supported amount.')
  return decimal(cents, 2)
}
