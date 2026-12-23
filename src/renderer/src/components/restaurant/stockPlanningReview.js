import { stockMicros } from './purchaseSuggestionClassifier.js'

/** Read the recorded depletion aggregate without treating observed sale days
 * as a complete trading calendar. The local contract includes restocked
 * returns in net demand and does not certify stockout or opening coverage.
 * @param {any} row @param {any} snapshot
 */
export function recordedDemandEvidence(row, snapshot) {
  const date = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
    const ms = Date.parse(value + 'T00:00:00Z')
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : null
  }
  const start = date(snapshot?.windowStart), end = date(snapshot?.windowEnd), today = date(snapshot?.businessDate)
  const net = stockMicros(row?.net_demand_units)
  const days = row?.positive_demand_days
  if (start === null || end === null || today === null || start > end || end >= today
    || end - start > 89 * 86400000 || net === null || !Number.isSafeInteger(days)
    || days < 0 || days > (end - start) / 86400000 + 1
    || typeof row?.unit !== 'string' || !row.unit.trim()) return null
  return { netMicros: net, saleDays: days, unit: row.unit, windowStart: snapshot.windowStart,
    windowEnd: snapshot.windowEnd, forecastAvailable: false,
    reason: 'Open-day and stockout coverage is unverified.' }
}

// Lot balances are already expressed in the product's base stock unit. Require
// a real balance and complete lot reconciliation before using them in a draft.
export function buildPlanningBalances({ stockRows, lotRows, orderRows, replenishmentRows, businessDate, horizonDays, inboundState }) {
  const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
  if (!validDate(businessDate) || !Number.isSafeInteger(horizonDays) || horizonDays < 1 || horizonDays > 90
    || !Array.isArray(stockRows) || !Array.isArray(lotRows) || !Array.isArray(orderRows)
    || !Array.isArray(replenishmentRows)) throw new Error('Incomplete stock planning evidence.')
  const horizon = new Date(businessDate + 'T00:00:00Z')
  horizon.setUTCDate(horizon.getUTCDate() + horizonDays)
  const lastDate = horizon.toISOString().slice(0, 10)
  const inbound = new Map()
  const orderIds = new Set()
  const lineIds = new Set()
  for (const order of orderRows) {
    if (!order?.purchase_order_id || orderIds.has(order.purchase_order_id)
      || !['ordered', 'partially_received', 'received', 'cancelled', 'draft'].includes(order.status)) {
      throw new Error('Conflicting purchase order evidence.')
    }
    orderIds.add(order.purchase_order_id)
    if (!['ordered', 'partially_received'].includes(order.status)) continue
    if (!Array.isArray(order.lines) || (order.expected_on != null && !validDate(order.expected_on))) {
      throw new Error('Incomplete purchase order evidence.')
    }
    for (const line of order.lines) {
      const ordered = stockMicros(line.quantity_ordered)
      const received = stockMicros(line.quantity_received)
      const remaining = stockMicros(line.quantity_remaining)
      if (!line?.purchase_order_line_id || lineIds.has(line.purchase_order_line_id) || !line.product_id
        || ordered === null || received === null || remaining === null || ordered <= 0n || received < 0n
        || remaining < 0n || ordered - received !== remaining) throw new Error('Conflicting purchase order quantities.')
      lineIds.add(line.purchase_order_line_id)
      const entry = inbound.get(line.product_id) || { due: 0n, uncertain: false, units: new Set() }
      if (remaining > 0n) {
        entry.units.add(typeof line.base_unit === 'string' ? line.base_unit : '')
        if (!order.expected_on || order.expected_on < businessDate) entry.uncertain = true
        else if (order.expected_on <= lastDate) entry.due += remaining
      }
      inbound.set(line.product_id, entry)
    }
  }
  const stocks = new Map()
  for (const row of stockRows) {
    if (!row?.product_id || stocks.has(row.product_id)) throw new Error('Conflicting stock identities.')
    stocks.set(row.product_id, row)
  }
  const lots = new Map()
  const lotIds = new Set()
  for (const lot of lotRows) {
    if (!lot?.lot_id || !lot.product_id || lotIds.has(lot.lot_id)) throw new Error('Conflicting stock lot identities.')
    lotIds.add(lot.lot_id)
    if (!lots.has(lot.product_id)) lots.set(lot.product_id, [])
    lots.get(lot.product_id).push(lot)
  }
  const result = new Map()
  for (const row of replenishmentRows) {
    if (!row?.product_id || result.has(row.product_id)) throw new Error('Conflicting planning identities.')
    const stock = stocks.get(row.product_id)
    const onHand = stockMicros(stock?.quantity)
    const aggregate = stockMicros(row.on_hand)
    let valid = Boolean(stock && stock.active === true && stock.track_stock === true
      && Number.isSafeInteger(stock.version) && stock.version > 0
      && typeof stock.unit === 'string' && stock.unit.trim() && stock.unit === row.unit
      && onHand !== null && onHand >= 0n && onHand === aggregate)
    let total = 0n
    let unusable = 0n
    const expiring = []
    for (const lot of lots.get(row.product_id) || []) {
      const amount = stockMicros(lot.remaining_quantity)
      if (amount === null || amount < 0n || typeof lot.sale_eligible !== 'boolean'
        || (lot.expires_on != null && !validDate(lot.expires_on))) { valid = false; continue }
      total += amount
      // An expired quarantined lot is subtracted once.
      if (!lot.sale_eligible || (lot.expires_on && lot.expires_on < businessDate)) unusable += amount
      else if (lot.expires_on && amount > 0n) expiring.push({ ...lot, amount })
    }
    if (total !== onHand || unusable > total) valid = false
    const incoming = inbound.get(row.product_id)
    result.set(row.product_id, valid ? {
      usable: total - unusable,
      unusable,
      // An empty order list cannot establish historical inbound coverage when
      // the authority explicitly reports it as unknown.
      inbound: inboundState !== 'known' || incoming?.uncertain || (incoming && [...incoming.units].some(unit => unit !== stock.unit)) ? null : (incoming?.due ?? 0n),
      expiring: expiring.sort((a, b) => a.expires_on.localeCompare(b.expires_on) || a.lot_id.localeCompare(b.lot_id))
    } : null)
  }
  return result
}
