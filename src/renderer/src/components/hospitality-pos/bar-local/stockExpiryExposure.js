import { stockMicros, stockQuantityFromMicros } from '../../restaurant/purchaseSuggestionClassifier.js'

const DAY = 86400000
const scopeKeys = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id']
function dateMs(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : null
}

// A lot is shown only when every remaining lot reconciles to the product's
// scoped balance. Missing expiry dates remain unknown, including on old lots.
export function projectStockExpiryExposure(stockRows, lotRows, businessDate, horizonDays = 30) {
  const today = dateMs(businessDate)
  if (today === null || !Number.isSafeInteger(horizonDays) || horizonDays < 1 || horizonDays > 90
    || !Array.isArray(stockRows) || !Array.isArray(lotRows)) throw new Error('Expiry evidence is incomplete.')
  const products = new Map(), lotIds = new Set(), lotsByProduct = new Map()
  for (const row of stockRows) {
    if (!row?.product_id || products.has(row.product_id) || typeof row.track_stock !== 'boolean') throw new Error('Stock identities could not be verified.')
    products.set(row.product_id, row)
  }
  for (const lot of lotRows) {
    if (!lot?.lot_id || !lot.product_id || lotIds.has(lot.lot_id)) throw new Error('Lot identities could not be verified.')
    lotIds.add(lot.lot_id)
    if (!lotsByProduct.has(lot.product_id)) lotsByProduct.set(lot.product_id, [])
    lotsByProduct.get(lot.product_id).push(lot)
  }
  const exposures = [], unverified = [], undated = []
  for (const [id, product] of products) {
    const balance = stockMicros(product.quantity), lots = lotsByProduct.get(id) || []
    // Older stock.list projections include untracked products and omit unit.
    // Never infer a base unit from a lot label or silently certify those rows.
    if (!product.track_stock && !lots.length) continue
    let verified = balance !== null && balance >= 0n && Number.isSafeInteger(product.version) && product.version > 0
      && product.track_stock && typeof product.unit === 'string' && Boolean(product.unit.trim())
    let total = 0n
    const candidates = [], unknown = []
    for (const lot of lots) {
      const amount = stockMicros(lot.remaining_quantity), expiry = lot.expires_on == null ? null : dateMs(lot.expires_on)
      if (amount === null || amount < 0n || typeof lot.sale_eligible !== 'boolean' || !Number.isSafeInteger(lot.version)
        || lot.version < 1 || (lot.expires_on != null && expiry === null)) { verified = false; continue }
      total += amount
      if (amount === 0n) continue
      const item = { productId: id, name: product.name || 'Stock item', unit: product.unit,
        lotId: lot.lot_id, lotCode: lot.lot_code || null, expiresOn: lot.expires_on || null,
        quantity: stockQuantityFromMicros(amount), quarantined: !lot.sale_eligible }
      if (expiry === null) unknown.push(item)
      else if (expiry <= today + horizonDays * DAY) candidates.push({ ...item, expired: expiry < today })
    }
    if (!verified || total !== balance) { unverified.push({ productId: id, name: product.name || 'Stock item' }); continue }
    exposures.push(...candidates); undated.push(...unknown)
  }
  // A lot without a tracked product cannot be certified against the stock list.
  for (const id of lotsByProduct.keys()) if (!products.has(id)) throw new Error('A stock lot has no matching tracked product. Refresh before reviewing expiry.')
  exposures.sort((a, b) => a.expiresOn.localeCompare(b.expiresOn) || a.name.localeCompare(b.name) || a.lotId.localeCompare(b.lotId))
  return { businessDate, horizonDays, exposures, unverified, undated }
}

export async function loadStockExpiryExposure(query, expected) {
  let scope = null, role = null, watermark = null, businessDate = null
  const read = async name => {
    const rows = [], cursors = new Set()
    let cursor = null
    for (let page = 0; page < 100; page++) {
      const result = await query(name, { outlet_id: expected.outletId, limit: 200, ...(cursor ? { cursor } : {}) })
      if (result?.complete !== true || !Array.isArray(result.data) || !Array.isArray(result.unavailable) || result.unavailable.length
        || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
        || !scopeKeys.every(key => typeof result.scope?.[key] === 'string' && result.scope[key])
        || result.scope.business_id !== expected.businessId || result.scope.outlet_id !== expected.outletId
        || result.scope.actor_staff_id !== expected.actorStaffId || typeof result.pagination?.has_more !== 'boolean') {
        throw new Error('The local expiry evidence is incomplete or has the wrong scope. Refresh before reviewing it.')
      }
      const currentScope = JSON.stringify(scopeKeys.map(key => result.scope[key]))
      const currentRole = result.scope.role ?? null
      if ((currentRole !== null && (typeof currentRole !== 'string' || !currentRole || (role !== null && role !== currentRole)))
        || (scope !== null && scope !== currentScope) || (watermark !== null && watermark !== result.snapshot_watermark)) {
        throw new Error('Stock changed while loading expiry evidence. Refresh before reviewing it.')
      }
      if (currentRole !== null) role = currentRole
      scope = currentScope; watermark = result.snapshot_watermark
      if (name === 'stock.lot_balances') {
        if (dateMs(result.business_date) === null || (businessDate !== null && businessDate !== result.business_date)) {
          throw new Error('The local business date could not be verified. Refresh before reviewing expiry.')
        }
        businessDate = result.business_date
      }
      if (result.data.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('Invalid stock evidence.')
      rows.push(...result.data)
      if (!result.pagination.has_more) return rows
      cursor = result.pagination.next_cursor
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || !result.data.length) throw new Error('The local expiry list could not be completed.')
      cursors.add(cursor)
    }
    throw new Error('The local expiry list exceeds the safe review limit.')
  }
  if (!expected?.businessId || !expected?.outletId || !expected?.actorStaffId) throw new Error('A verified local stock session is required.')
  const stock = await read('stock.list'), lots = await read('stock.lot_balances')
  return projectStockExpiryExposure(stock, lots, businessDate)
}
