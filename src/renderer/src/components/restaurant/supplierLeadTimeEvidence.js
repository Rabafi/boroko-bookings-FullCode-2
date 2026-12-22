import { configuredBusinessTimezone, businessDateAt } from '../../../../shared/businessDate.js'
import { loadCompleteBarList } from '../../../../shared/barLocalPagination.js'
import { stockMicros } from './purchaseSuggestionClassifier.js'

const DAY = 86400000
const scopeFields = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role']
const scopeKey = scope => JSON.stringify(scopeFields.map(key => scope?.[key]))
function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : null
}
function validEnvelope(result) {
  return result?.complete === true && Array.isArray(result.unavailable) && result.unavailable.length === 0
    && Number.isSafeInteger(result.snapshot_watermark) && result.snapshot_watermark >= 0
    && scopeFields.every(key => typeof result.scope?.[key] === 'string' && result.scope[key])
}

// A completed order's last recorded receipt is the observed lead time.
// Partial, cancelled, duplicate and unbalanced receipts cannot establish it.
export function observedOrderLeadTime(order, today) {
  const ordered = dateValue(order?.ordered_on), now = dateValue(today)
  if (order?.status !== 'received' || !order.purchase_order_id || !order.supplier?.supplier_id
    || ordered === null || now === null || ordered > now || !Array.isArray(order.lines) || !order.lines.length
    || !Array.isArray(order.receipts) || !order.receipts.length) return null
  const lines = new Map()
  for (const line of order.lines) {
    const quantity = stockMicros(line.quantity_ordered), received = stockMicros(line.quantity_received)
    if (!line.purchase_order_line_id || lines.has(line.purchase_order_line_id) || !line.product_id
      || quantity === null || quantity <= 0n || received !== quantity) return null
    lines.set(line.purchase_order_line_id, { product: line.product_id, quantity, received: 0n })
  }
  const receipts = new Set(), receiptLines = new Set()
  let finalDate = null, finalDay = null
  for (const receipt of order.receipts) {
    const day = dateValue(receipt.received_on)
    if (!receipt.receipt_id || receipts.has(receipt.receipt_id) || day === null || day < ordered || day > now
      || !Array.isArray(receipt.lines) || !receipt.lines.length) return null
    receipts.add(receipt.receipt_id)
    if (finalDay === null || day > finalDay) { finalDay = day; finalDate = receipt.received_on }
    for (const received of receipt.lines) {
      const line = lines.get(received.purchase_order_line_id), quantity = stockMicros(received.quantity)
      if (!received.receipt_line_id || receiptLines.has(received.receipt_line_id) || !line
        || line.product !== received.product_id || quantity === null || quantity <= 0n) return null
      receiptLines.add(received.receipt_line_id)
      line.received += quantity
      if (line.received > line.quantity) return null
    }
  }
  if ([...lines.values()].some(line => line.received !== line.quantity)) return null
  return { orderId: order.purchase_order_id, poNumber: order.po_number || order.purchase_order_id,
    supplierId: order.supplier.supplier_id, supplierName: order.supplier.name || 'Supplier',
    orderedOn: order.ordered_on, receivedOn: finalDate, days: (finalDay - ordered) / DAY }
}

export function summarizeSupplierLeadTimes(observations) {
  const groups = new Map()
  for (const observation of observations) {
    if (!groups.has(observation.supplierId)) groups.set(observation.supplierId, [])
    groups.get(observation.supplierId).push(observation)
  }
  return [...groups.entries()].map(([supplierId, samples]) => {
    samples.sort((a, b) => b.orderedOn.localeCompare(a.orderedOn) || a.orderId.localeCompare(b.orderId))
    const days = samples.map(row => row.days).sort((a, b) => a - b), mid = Math.floor(days.length / 2)
    const medianDays = days.length < 3 ? null : days.length % 2 ? days[mid] : (days[mid - 1] + days[mid]) / 2
    return { supplierId, supplierName: samples[0].supplierName, samples, medianDays }
  }).sort((a, b) => a.supplierName.localeCompare(b.supplierName) || a.supplierId.localeCompare(b.supplierId))
}

// Load at most 30 details, four at a time. Every result must retain the same
// authorized scope and watermark. This is descriptive evidence only.
export async function loadSupplierLeadTimes(query, expected) {
  const bootstrap = await query('bootstrap', {})
  const zone = configuredBusinessTimezone(bootstrap)
  const today = zone && businessDateAt(bootstrap?.as_of, { timeZone: zone, cutoff: '00:00' })
  if (!validEnvelope(bootstrap) || !today || bootstrap.scope.business_id !== expected?.businessId
    || bootstrap.scope.outlet_id !== expected?.outletId || bootstrap.scope.actor_staff_id !== expected?.actorStaffId
    || bootstrap.data?.business?.id !== expected.businessId) throw new Error('The local purchasing scope could not be verified.')
  const scope = scopeKey(bootstrap.scope)
  const checked = async (name, filters) => {
    const result = await query(name, filters)
    if (!validEnvelope(result) || scopeKey(result.scope) !== scope || result.snapshot_watermark !== bootstrap.snapshot_watermark) {
      throw new Error('Purchasing evidence changed or is incomplete. Refresh before reviewing lead times.')
    }
    return result
  }
  let pages = 0
  const from = new Date(dateValue(today) - 90 * DAY).toISOString().slice(0, 10)
  const orders = await loadCompleteBarList((name, filters) => {
    if (++pages > 5) throw new Error('Too many orders to verify this review window.')
    return checked(name, filters)
  }, 'purchase_orders.list', { outlet_id: expected.outletId, status: 'received', from, to: today })
  const ids = new Set()
  for (const order of orders) {
    if (typeof order.purchase_order_id !== 'string' || !order.purchase_order_id || ids.has(order.purchase_order_id)
      || order.outlet_id !== expected.outletId || order.status !== 'received' || dateValue(order.ordered_on) === null
      || order.ordered_on < from || order.ordered_on > today) throw new Error('The purchase order list could not be verified.')
    ids.add(order.purchase_order_id)
  }
  const selected = orders.sort((a, b) => b.ordered_on.localeCompare(a.ordered_on)
    || a.purchase_order_id.localeCompare(b.purchase_order_id)).slice(0, 30)
  const observations = []
  let excluded = 0
  for (let i = 0; i < selected.length; i += 4) {
    const details = await Promise.all(selected.slice(i, i + 4).map(async row => {
      const result = await checked('purchase_order.get', { purchase_order_id: row.purchase_order_id })
      const order = result.data
      if (!order || order.purchase_order_id !== row.purchase_order_id || order.outlet_id !== expected.outletId
        || order.supplier?.supplier_id !== row.supplier_id || order.version !== row.version
        || order.ordered_on !== row.ordered_on || order.status !== row.status) {
        throw new Error('A purchase order changed. Refresh before reviewing lead times.')
      }
      return observedOrderLeadTime(order, today)
    }))
    for (const item of details) { if (item) observations.push(item); else excluded++ }
  }
  return { today, from, examined: selected.length, availableOrders: orders.length, excluded,
    suppliers: summarizeSupplierLeadTimes(observations) }
}
