import { stockMicros } from '../../restaurant/purchaseSuggestionClassifier.js'

const scopeKeys = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id']
const openStatuses = ['ordered', 'partially_received']

// Review only outstanding order lines. A partial or mixed snapshot cannot
// establish that a catalogue item has no open purchasing commitments.
export async function loadCatalogueOpenPurchases(query, expected) {
  if (!expected?.businessId || !expected?.outletId || !expected?.actorStaffId) {
    throw new Error('A verified local Bar session is required.')
  }
  let scope = null, watermark = null, pages = 0
  const checked = async (name, filters) => {
    const result = await query(name, filters)
    const current = result?.scope
    if (result?.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length
      || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
      || !scopeKeys.every(key => typeof current?.[key] === 'string' && current[key])
      || current.business_id !== expected.businessId || current.outlet_id !== expected.outletId
      || current.actor_staff_id !== expected.actorStaffId) throw new Error('Local purchasing evidence could not be verified.')
    const key = JSON.stringify(scopeKeys.map(field => current[field]))
    if ((scope !== null && key !== scope) || (watermark !== null && result.snapshot_watermark !== watermark)) {
      throw new Error('Purchasing changed during review. Refresh before continuing.')
    }
    scope = key; watermark = result.snapshot_watermark
    return result
  }
  const orders = [], ids = new Set()
  for (const status of openStatuses) {
    let cursor = null
    const cursors = new Set()
    while (true) {
      if (++pages > 10) throw new Error('The open purchasing list exceeds the safe review limit.')
      const result = await checked('purchase_orders.list', { outlet_id: expected.outletId, status, limit: 200, ...(cursor ? { cursor } : {}) })
      if (!Array.isArray(result.data) || typeof result.pagination?.has_more !== 'boolean') throw new Error('The open purchasing list is incomplete.')
      for (const order of result.data) {
        if (!order?.purchase_order_id || ids.has(order.purchase_order_id) || order.outlet_id !== expected.outletId
          || order.status !== status || !Number.isSafeInteger(order.version) || order.version < 1
          || !Number.isSafeInteger(order.line_count) || order.line_count < 1 || !order.supplier_id) {
          throw new Error('An open purchase order could not be verified.')
        }
        ids.add(order.purchase_order_id); orders.push(order)
      }
      if (orders.length > 60) throw new Error('More than 60 open orders require a purchasing review.')
      if (!result.pagination.has_more) break
      cursor = result.pagination.next_cursor
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || !result.data.length) throw new Error('The open purchasing list could not be completed.')
      cursors.add(cursor)
    }
  }
  const commitments = []
  for (let i = 0; i < orders.length; i += 4) {
    const details = await Promise.all(orders.slice(i, i + 4).map(async row => {
      const result = await checked('purchase_order.get', { purchase_order_id: row.purchase_order_id })
      const order = result.data
      if (!order || order.purchase_order_id !== row.purchase_order_id || order.outlet_id !== expected.outletId
        || order.status !== row.status || order.version !== row.version || order.supplier?.supplier_id !== row.supplier_id
        || !Array.isArray(order.lines) || order.lines.length !== row.line_count) throw new Error('A purchase order changed. Refresh before reviewing it.')
      const lineIds = new Set(), lines = []
      for (const line of order.lines) {
        const ordered = stockMicros(line.quantity_ordered), received = stockMicros(line.quantity_received)
        if (!line.purchase_order_line_id || lineIds.has(line.purchase_order_line_id) || !line.product_id
          || ordered === null || received === null || ordered <= 0n || received < 0n || received > ordered) {
          throw new Error('A purchase order quantity could not be verified.')
        }
        lineIds.add(line.purchase_order_line_id)
        if (ordered > received) lines.push({ productId: line.product_id, name: line.name_snapshot || 'Stock item',
          orderId: row.purchase_order_id, orderNumber: row.po_number || row.purchase_order_id,
          status: row.status, ordered: line.quantity_ordered, received: line.quantity_received })
      }
      return lines
    }))
    commitments.push(...details.flat())
  }
  return commitments
}
