// @ts-check
/**
 * Pure purchase-suggestion classifier (W04). One active tracked stock row
 * becomes exactly one of:
 *  - 'orderable': quantity below the reorder threshold; gap = threshold -
 *    quantity (the current simple reorder policy). Selectable only when no
 *    supplier/cost/version problems attach.
 *  - 'watch': quantity exactly at the threshold. No order line, no
 *    selection — a zero-quantity line must never enter an order.
 *  - 'above-threshold' / 'threshold-disabled' / 'not-tracked' / 'inactive':
 *    excluded from the actionable list. A disabled threshold (<= 0) is a
 *    configuration state, distinct from malformed data.
 * Supplier/cost/version defects classify as row problems with an inline
 * remedy instead of failing the whole snapshot. Quantities are exact
 * decimal micros (1e-6) via BigInt; money estimates are integer cents with
 * per-line round-half-up to cents, mirroring the server's
 * round(quantity * unit_cost, 2) per line.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DECIMAL_STOCK = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/
const DECIMAL_UNIT_COST = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/

/** @param {unknown} value @returns {bigint|null} micro-units (1e-6) or null when malformed */
export function stockMicros(value) {
  if (typeof value === 'number' && (!Number.isFinite(value) || !Number.isSafeInteger(Math.round(value * 1000000)))) return null
  const source = String(value ?? '')
  if (!DECIMAL_STOCK.test(source)) return null
  const negative = source.startsWith('-')
  const unsigned = negative ? source.slice(1) : source
  const [whole, fraction = ''] = unsigned.split('.')
  const amount = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
  return negative ? -amount : amount
}

/** @param {bigint} value @returns {string} exact decimal without trailing zeros */
export function stockQuantityFromMicros(value) {
  const negative = value < 0n
  const amount = negative ? -value : value
  const whole = (amount / 1000000n).toString()
  const fraction = (amount % 1000000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

/** @param {unknown} value @returns {bigint|null} unit cost scaled by 1e6, or null when unknown/malformed */
export function unitCostMicros(value) {
  if (value == null) return null
  const source = String(value)
  if (!DECIMAL_UNIT_COST.test(source)) return null
  const [whole, fraction = ''] = source.split('.')
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
}

/**
 * Exact line estimate in integer cents: round-half-up(quantity * unit_cost
 * to cents) per line, matching the server. Null when the cost is unknown.
 * @param {bigint} quantityMicros
 * @param {string|null} unitCost decimal string or null
 * @returns {number|null}
 */
export function lineEstimateCents(quantityMicros, unitCost) {
  const costMicros = unitCostMicros(unitCost)
  if (costMicros === null) return null
  // quantity(1e-6) * cost(1e-6) = 1e-12 major units; cents = 1e-10 scale.
  const product = quantityMicros * costMicros
  const cents = (product + 5000000000n) / 10000000000n
  const asNumber = Number(cents)
  return Number.isSafeInteger(asNumber) ? asNumber : null
}

/** @param {number} cents @param {string} [currency] */
export function formatCents(cents, currency = '') {
  const sign = cents < 0 ? '-' : ''
  const absolute = Math.abs(cents)
  return `${sign}${currency}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`
}

/**
 * @param {Record<string, unknown>} row verified stock.list row projection
 * @param {Record<string, unknown>|null} preference supplier preference projection or null
 * @returns {{kind:string, problems:string[], selectable:boolean, suggestion:Record<string, unknown>|null, malformed:boolean}}
 */
export function classifySuggestionRow(row, preference) {
  const excluded = (/** @type {string} */ kind, /** @type {boolean} */ malformed = false) =>
    ({ kind, problems: [], selectable: false, suggestion: null, malformed })
  if (!row || row.track_stock !== true) return excluded('not-tracked')
  if (row.active !== true) return excluded('inactive')
  const quantity = stockMicros(row.quantity)
  const reorder = stockMicros(row.reorder_level)
  if (!UUID.test(String(row.product_id || '')) || !Number.isSafeInteger(row.product_version) || Number(row.product_version) < 1
    || quantity === null || reorder === null) {
    return excluded('malformed', true)
  }
  if (reorder <= 0n) return excluded('threshold-disabled')
  if (quantity > reorder) return excluded('above-threshold')

  /** @type {string[]} */ const problems = []
  const pref = preference && typeof preference === 'object' ? preference : null
  if (pref && pref.product_version !== row.product_version) problems.push('version-conflict')
  if (!pref) problems.push('missing-supplier')
  else if (!pref.supplier_active) problems.push('inactive-supplier')
  if (!String(row.unit || '').trim()) problems.push('missing-unit')
  const rawCost = pref ? pref.last_unit_cost : (row.unit_cost ?? null)
  const costKnown = rawCost != null && unitCostMicros(rawCost) !== null
  if (!costKnown) problems.push('missing-cost')

  const kind = quantity === reorder ? 'watch' : 'orderable'
  const gapMicros = reorder - quantity
  const suggestion = {
    inventory_item_id: String(row.product_id),
    inventory_item_name: String(row.name || 'Inventory item'),
    product_version: row.product_version,
    current_stock: row.quantity,
    reorder_level: row.reorder_level,
    unit: row.unit || null,
    suggested_quantity: stockQuantityFromMicros(gapMicros),
    last_unit_cost: costKnown ? String(rawCost) : null,
    cost_known: costKnown,
    supplier_id: pref?.supplier_active ? pref.supplier_id : null,
    supplier_name: pref?.supplier_active ? pref.supplier_name : null,
    supplier_item_version: pref?.supplier_item_version ?? null,
    supplier_version: pref?.supplier_active ? pref.supplier_version : null,
    supplier_active: pref?.supplier_active ?? null,
    kind,
    problems
  }
  return {
    kind,
    problems,
    selectable: kind === 'orderable' && problems.length === 0,
    suggestion,
    malformed: false
  }
}

/**
 * Classify a full verified snapshot. Malformed identity/quantity rows are
 * reported (not silently dropped) so the caller can fail closed.
 * @param {Array<Record<string, unknown>>} rows
 * @param {(productId: string) => Record<string, unknown>|null} preferenceFor
 * @returns {{suggestions: Record<string, unknown>[], malformedCount: number}}
 */
export function classifySuggestions(rows, preferenceFor) {
  /** @type {Record<string, unknown>[]} */ const suggestions = []
  let malformedCount = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    const productId = String(row?.product_id || '')
    const result = classifySuggestionRow(row, preferenceFor(productId))
    if (result.malformed) { malformedCount += 1; continue }
    if (result.suggestion) suggestions.push(result.suggestion)
  }
  return { suggestions, malformedCount }
}
