// @ts-check
// CC14 — metric dictionary + validated presenter for Command Central money
// surfaces (Dashboard, AdminToday, ExecutiveCockpit, Client360,
// AccountingDashboard, Bookkeeping reports).
//
// Rules enforced here (pure logic, unit-tested):
// - Every measure declares source, population, currency handling, business
//   zone, cutoff, basis, exclusions and completeness in METRIC_DICTIONARY.
//   A present call missing required metadata returns unavailable; amounts are
//   never fabricated and unknown money is never defaulted to BWP (or $).
// - Money is grouped per currency. There is no cross-currency aggregate:
//   mixed input yields separate lines and `mixed: true`, never a summed total.
// - MRR is the authoritative monthly recurring subscription amount per
//   currency line. ARR is exactly 12 x that same-definition MRR. Paid
//   receipts / paid invoices are a separate dated flow and never feed MRR.
// - Decimal arithmetic is exact integer minor-unit arithmetic (BigInt) at the
//   currency scale. Floats are never summed.

// ── Currency scale (validated contract) ─────────────────────────────────────
// The platform Intl currency data is the authority for minor-unit exponents
// (JPY 0, BWP/USD 2, KWD 3, ...). Structurally invalid codes and absurd
// exponents are unsupported -> null (unavailable), never a guessed default.

/** @param {unknown} currency @returns {string|null} normalized code or null */
export function normalizeCurrencyCode(currency) {
  const code = String(currency ?? '').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(code) ? code : null
}

/** @param {unknown} currency @returns {number|null} minor-unit digits, or null when unsupported */
export function currencyMinorScale(currency) {
  const code = normalizeCurrencyCode(currency)
  if (!code) return null
  try {
    const digits = new Intl.NumberFormat('en-GB', { style: 'currency', currency: code })
      .resolvedOptions().minimumFractionDigits
    return Number.isInteger(digits) && digits >= 0 && digits <= 3 ? digits : null
  } catch {
    return null
  }
}

// ── Exact money parsing ─────────────────────────────────────────────────────
// Generalises the renderer tender parser (moneyToCents: digits only, no
// commas/exponents/signs, excess precision rejected) to the currency scale.
// Input is text; the result is integer minor units (BigInt) — no rounding,
// no float ever participates.

/**
 * @param {unknown} text
 * @param {unknown} currency
 * @returns {{ok:true, currency:string, scale:number, minor:bigint, canonical:string}|{ok:false, error:string}}
 */
export function parseMoneyAmount(text, currency) {
  const code = normalizeCurrencyCode(currency)
  if (!code) return { ok: false, error: 'Money needs a declared currency from the source record.' }
  const scale = currencyMinorScale(code)
  if (scale === null) return { ok: false, error: `Currency ${code} is not supported for money entry.` }
  const raw = String(text ?? '').trim()
  if (!raw) return { ok: false, error: 'Enter an amount.' }
  if (raw.startsWith('-')) return { ok: false, error: 'Amounts cannot be negative.' }
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return { ok: false, error: 'Enter digits with an optional decimal point — no commas, symbols or exponents.' }
  const [whole, fraction = ''] = raw.split('.')
  if (fraction.length > scale) {
    return { ok: false, error: scale === 0
      ? `${code} has no minor decimal places.`
      : `Too many decimal places for ${code} (maximum ${scale}).` }
  }
  const minor = BigInt(whole) * (10n ** BigInt(scale)) + BigInt((fraction + '0'.repeat(scale)).slice(0, scale) || '0')
  if (minor <= 0n) return { ok: false, error: 'Enter an amount greater than zero.' }
  return { ok: true, currency: code, scale, minor, canonical: formatMinorUnits(minor, code, scale) }
}

/**
 * Exact decimal string for integer minor units (no grouping, no symbol).
 * @param {bigint} minor @param {number} scale
 */
export function minorToDecimalString(minor, scale) {
  const negative = minor < 0n
  const abs = negative ? -minor : minor
  const digits = abs.toString()
  if (scale === 0) return `${negative ? '-' : ''}${digits}`
  const padded = digits.padStart(scale + 1, '0')
  return `${negative ? '-' : ''}${padded.slice(0, -scale)}.${padded.slice(-scale)}`
}

/** @param {bigint} minor @param {string} currency @param {number} scale */
export function formatMinorUnits(minor, currency, scale) {
  const decimal = minorToDecimalString(minor, scale)
  const [wholeRaw, fractionRaw] = decimal.split('.')
  const negative = wholeRaw.startsWith('-')
  const whole = (negative ? wholeRaw.slice(1) : wholeRaw).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const grouped = fractionRaw !== undefined ? `${whole}.${fractionRaw}` : whole
  return `${currency} ${negative ? '-' : ''}${grouped}`
}

/**
 * Format a validated amount for display. Returns null when the currency is
 * missing/unsupported — callers must show an unavailable note, not a default.
 * @param {{amount:unknown, currency:unknown}} input
 */
export function presentMoneyAmount({ amount, currency } = {}) {
  const code = normalizeCurrencyCode(currency)
  if (!code) return null
  const scale = currencyMinorScale(code)
  if (scale === null) return null
  // Amounts arrive as decimal strings or finite numbers from RPCs. Numbers
  // are rendered through their shortest decimal string and parsed exactly;
  // anything that does not parse at the currency scale is unavailable.
  const parsed = parseExactDecimal(amount, code, scale)
  if (!parsed) return null
  return formatMinorUnits(parsed, code, scale)
}

/**
 * Parse a source decimal (string|number) into minor units without the
 * >0/payment-entry restrictions of parseMoneyAmount (zero and negatives are
 * legitimate in ledgers/refunds). Returns null on any inexact input.
 * @param {unknown} amount @param {string} code @param {number} scale @returns {bigint|null}
 */
function parseExactDecimal(amount, code, scale) {
  const raw = typeof amount === 'number'
    ? (Number.isFinite(amount) ? String(amount) : '')
    : String(amount ?? '').trim()
  if (!raw) return null
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw)
  if (!match) return null
  const [, sign, whole, fraction = ''] = match
  if (fraction.length > scale) return null
  const minor = BigInt(whole) * (10n ** BigInt(scale)) + BigInt((fraction + '0'.repeat(scale)).slice(0, scale) || '0')
  return sign === '-' ? -minor : minor
}

// ── Metric dictionary ───────────────────────────────────────────────────────
// One owner per measure. `currency: 'per-currency'` means lines are always
// separate by currency; a single combined total across currencies is not a
// registered measure and the presenter refuses to invent one.

/** @typedef {{id:string,label:string,source:string,population:string,currency:string,businessZone:string,cutoff:string,basis:string,exclusions:string,route:string}} MetricDefinition */

export const METRIC_DICTIONARY = Object.freeze({
  commercial_mrr: Object.freeze({
    id: 'commercial_mrr',
    label: 'Monthly recurring subscriptions (MRR)',
    source: 'licenses.monthly_fee (authoritative subscription records)',
    population: 'Active paid subscriptions: is_active, payment_status not free, not expired',
    currency: 'per-currency lines; never combined',
    businessZone: 'Command Central hosted authority',
    cutoff: 'As of the read; subscriptions only, no date window',
    basis: 'Monthly recurring amount. Explicit annual-basis rows contribute amount/12; monthly rows contribute as-is.',
    exclusions: 'Trials/free plans, expired licences, paid invoice receipts, booking revenue',
    route: 'Accounting overview / Dashboard financial health'
  }),
  commercial_arr: Object.freeze({
    id: 'commercial_arr',
    label: 'Annual recurring subscriptions (ARR)',
    source: 'Derived only from commercial_mrr',
    population: 'Same population as commercial_mrr',
    currency: 'per-currency lines; never combined',
    businessZone: 'Command Central hosted authority',
    cutoff: 'Same as commercial_mrr',
    basis: 'Exactly 12 x the same-definition MRR line for the same currency.',
    exclusions: 'Anything not in MRR; paid receipts are never annualised',
    route: 'Accounting overview / Dashboard financial health'
  }),
  paid_receipts_flow: Object.freeze({
    id: 'paid_receipts_flow',
    label: 'Paid receipts (dated flow)',
    source: 'Payment ledger rows with paid dates (payments / commercial allocations)',
    population: 'Payments in the selected dated window only',
    currency: 'per-currency lines; never combined',
    businessZone: 'Command Central hosted authority',
    cutoff: 'Inclusive start / exclusive end of the selected window',
    basis: 'Sum of settled payment amounts in the window. A flow, not a recurring run-rate.',
    exclusions: 'Unpaid invoices, receivables, subscription run-rate (MRR/ARR)',
    route: 'Accounting revenue tab / Executive cockpit receipts (labelled, not MRR)'
  }),
  booking_collections: Object.freeze({
    id: 'booking_collections',
    label: 'Booking collections and outstanding balances',
    source: 'app_get_lodge_financial_summary / app_get_collections_queue (bookings.amount_paid based)',
    population: 'Non-cancelled bookings per lodge',
    currency: 'Per-lodge source currency required; combined totals only within one declared currency',
    businessZone: 'Command Central hosted authority',
    cutoff: 'As of the read; lodges with undeclared currency are excluded and counted',
    basis: 'Authoritative booking totals. Renderer sums only rows sharing one declared currency.',
    exclusions: 'Commercial subscription invoices/payments (separate book)',
    route: 'Accounting lodges/collections tabs, Client360 financial summary'
  })
})

// ── Presenter ───────────────────────────────────────────────────────────────
// A present call is validated against the dictionary: the measure must exist
// and the caller must declare completeness + cutoff. Missing metadata ->
// unavailable with a precise reason. Partial completeness is disclosed, and
// rows that cannot be parsed exactly are excluded and counted, never guessed.

/**
 * @param {string} metricId
 * @param {{cutoff?:unknown, completeness?:unknown}|undefined} meta
 * @returns {{available:true, metric:MetricDefinition, cutoff:string, completeness:string}|{available:false, reason:string}}
 */
export function validateMetricPresentation(metricId, meta = {}) {
  const metric = METRIC_DICTIONARY[metricId]
  if (!metric) return { available: false, reason: `Unknown measure "${String(metricId)}" — no dictionary entry.` }
  const cutoff = String(meta?.cutoff ?? '').trim()
  if (!cutoff) return { available: false, reason: `${metric.label} is unavailable: the source did not declare a cutoff.` }
  const completeness = String(meta?.completeness ?? '').trim().toLowerCase()
  if (!['complete', 'partial'].includes(completeness)) {
    return { available: false, reason: `${metric.label} is unavailable: completeness was not declared by the source.` }
  }
  return { available: true, metric, cutoff, completeness }
}

/**
 * Group source rows into exact per-currency lines. Rows without a declared,
 * supported currency or with an inexact amount are excluded and counted —
 * never defaulted. `mixed` is true when more than one currency line exists;
 * callers must render the lines and no combined total.
 *
 * @param {Array<Record<string, unknown>>} rows
 * @param {{amountOf:(row:Record<string,unknown>)=>unknown, currencyOf:(row:Record<string,unknown>)=>unknown}} fields
 * @returns {{lines:{currency:string, scale:number, minor:bigint, count:number, text:string}[], mixed:boolean, excludedCount:number, totalCount:number}}
 */
export function groupAmountsByCurrency(rows, { amountOf, currencyOf } = {}) {
  const byCurrency = new Map()
  let excludedCount = 0
  const list = Array.isArray(rows) ? rows : []
  for (const row of list) {
    const code = normalizeCurrencyCode(currencyOf?.(row))
    const scale = code ? currencyMinorScale(code) : null
    const minor = code && scale !== null ? parseExactDecimal(amountOf?.(row), code, scale) : null
    if (!code || scale === null || minor === null) { excludedCount += 1; continue }
    const line = byCurrency.get(code) || { currency: code, scale, minor: 0n, count: 0 }
    line.minor += minor
    line.count += 1
    byCurrency.set(code, line)
  }
  const lines = [...byCurrency.values()]
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((line) => ({ ...line, text: formatMinorUnits(line.minor, line.currency, line.scale) }))
  return { lines, mixed: lines.length > 1, excludedCount, totalCount: list.length }
}

// ── Recurring subscriptions (MRR/ARR) ───────────────────────────────────────
// Input rows are subscription records only: { amount, currency, basis? }.
// basis 'annual' means the amount is the annual recurring amount (contributes
// amount/12 to MRR); anything else is treated as the monthly recurring amount
// (licenses.monthly_fee semantics). Arithmetic is exact: per-currency sums
// are accumulated in annualised minor units (monthly x12 + annual), so ARR is
// exact and MRR = ARR/12 with any sub-minor remainder disclosed, never hidden
// by float rounding. Paid invoices/receipts are not subscriptions and have no
// effect here by construction.

/**
 * @param {Array<{amount?:unknown, currency?:unknown, basis?:unknown}>} subscriptions
 * @returns {{lines:{currency:string, scale:number, count:number, mrrText:string, arrText:string, mrrRemainderDisclosed:boolean}[], mixed:boolean, excludedCount:number, totalCount:number}}
 */
export function computeRecurringLines(subscriptions) {
  const byCurrency = new Map()
  let excludedCount = 0
  const list = Array.isArray(subscriptions) ? subscriptions : []
  for (const row of list) {
    const code = normalizeCurrencyCode(row?.currency)
    const scale = code ? currencyMinorScale(code) : null
    const minor = code && scale !== null ? parseExactDecimal(row?.amount, code, scale) : null
    if (!code || scale === null || minor === null) { excludedCount += 1; continue }
    const annualised = String(row?.basis ?? '').trim().toLowerCase() === 'annual' ? minor : minor * 12n
    const line = byCurrency.get(code) || { currency: code, scale, annualisedMinor: 0n, count: 0 }
    line.annualisedMinor += annualised
    line.count += 1
    byCurrency.set(code, line)
  }
  const lines = [...byCurrency.values()]
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((line) => {
      // MRR = ARR / 12 exactly. Quotient at currency scale; remainder (in
      // twelfths of a minor unit) is disclosed rather than rounded away.
      const quotient = line.annualisedMinor / 12n
      const remainder = line.annualisedMinor % 12n
      return {
        currency: line.currency,
        scale: line.scale,
        count: line.count,
        mrrText: formatMinorUnits(quotient, line.currency, line.scale),
        arrText: formatMinorUnits(line.annualisedMinor, line.currency, line.scale),
        mrrRemainderDisclosed: remainder !== 0n
      }
    })
  return { lines, mixed: lines.length > 1, excludedCount, totalCount: list.length }
}

/**
 * Dashboard/Client360 subscription population (dictionary commercial_mrr):
 * active licences that are not free. Rows are license-shaped IPC views;
 * values stay unvalidated beyond exact money parsing.
 * @param {Array<Record<string, unknown>>} licenses
 */
export function summarizeLicenseRecurring(licenses) {
  const eligible = (Array.isArray(licenses) ? licenses : []).filter((license) => {
    if (!license || license.is_active === false) return false
    if (String(license.payment_status ?? '').trim().toLowerCase() === 'free') return false
    if (license.expires_at && new Date(license.expires_at).getTime() <= Date.now()) return false
    return true
  })
  return computeRecurringLines(eligible.map((license) => ({
    amount: license.monthly_fee,
    currency: license.currency,
    basis: license.billing_cycle
  })))
}

/**
 * W14c scoped owner comparison: compare one current value with the
 * median of at least four complete, comparable prior values in the SAME
 * currency/scope. Insufficient coverage, a nonpositive baseline, or a
 * currency mismatch suppresses the comparison entirely (never a
 * fabricated delta). `thresholdPct` (default 15) decides significance;
 * the delta itself is always reported when comparable.
 * @param {{current?: unknown, baselineValues?: unknown, currency?: unknown, baselineCurrencies?: unknown, thresholdPct?: unknown}} input
 * @returns {{status: 'compared'|'insufficient'|'nonpositive_baseline'|'incompatible_currency', currency: string|null, median: string|null, delta: string|null, deltaPct: number|null, direction: 'increase'|'decrease'|'flat'|null, significant: boolean, comparableCount: number, requiredCount: number}}
 */
export function buildScopedComparison(input = {}) {
  const requiredCount = 4
  const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : ''
  const suppressed = (/** @type {'insufficient'|'nonpositive_baseline'|'incompatible_currency'} */ status, /** @type {number} */ comparableCount = 0) => ({
    status,
    currency: currency || null,
    median: null,
    delta: null,
    deltaPct: null,
    direction: null,
    significant: false,
    comparableCount,
    requiredCount
  })
  if (!currency || currencyMinorScale(currency) === null) return suppressed('incompatible_currency')
  const baselineCurrencies = Array.isArray(input.baselineCurrencies) ? input.baselineCurrencies : []
  if (baselineCurrencies.some((value) => typeof value === 'string' && value.trim().toUpperCase() !== currency)) {
    return suppressed('incompatible_currency')
  }
  const scale = currencyMinorScale(currency) || 0
  const currentMinor = parseExactDecimal(input.current, currency, scale)
  if (currentMinor === null) return suppressed('insufficient')
  /** @type {bigint[]} */
  const complete = []
  for (const value of Array.isArray(input.baselineValues) ? input.baselineValues : []) {
    const parsed = parseExactDecimal(value, currency, scale)
    if (parsed !== null) complete.push(parsed)
  }
  if (complete.length < requiredCount) return suppressed('insufficient', complete.length)
  const sortedMinor = [...complete].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const mid = Math.floor(sortedMinor.length / 2)
  const medianMinor = sortedMinor.length % 2 === 1
    ? sortedMinor[mid]
    : (sortedMinor[mid - 1] + sortedMinor[mid]) / 2n
  if (medianMinor <= 0n) return suppressed('nonpositive_baseline', complete.length)
  const deltaMinor = currentMinor - medianMinor
  const deltaPct = Number(deltaMinor) * 100 / Number(medianMinor)
  const threshold = Number(input.thresholdPct)
  const significanceThreshold = Number.isFinite(threshold) && threshold >= 0 ? threshold : 15
  const formatMinor = (/** @type {bigint} */ minor) => formatMinorUnits(minor, currency, scale)
  return {
    status: 'compared',
    currency,
    median: formatMinor(medianMinor),
    delta: formatMinor(deltaMinor),
    deltaPct: Math.round(deltaPct * 10) / 10,
    direction: deltaMinor > 0n ? 'increase' : deltaMinor < 0n ? 'decrease' : 'flat',
    significant: Math.abs(deltaPct) >= significanceThreshold,
    comparableCount: complete.length,
    requiredCount
  }
}

/** One-line rendering helper shared by surfaces: lines joined, or a precise unavailable note. */
export function recurringLinesText(recurring) {
  if (!recurring || recurring.lines.length === 0) return null
  return recurring.lines.map((line) => `${line.mrrText}/mo`).join(' · ')
}
