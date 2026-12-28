import { stockMicros, stockQuantityFromMicros, computeReplenishmentPlan } from './replenishmentPlan.js'

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

// A local review projection only. It never creates a purchase order or changes
// stock. The source snapshots must be complete and share the same watermark.
export function buildReviewedReplenishmentDraft({ scopeKey, authorityId, authorityEpoch, snapshot, suggestionWatermark, supplier, entries }) {
  if (!scopeKey || typeof authorityId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(authorityId)
    || !Number.isSafeInteger(authorityEpoch) || authorityEpoch < 1 || !snapshot || !Number.isSafeInteger(snapshot.snapshot_watermark)
    || snapshot.snapshot_watermark < 0 || snapshot.snapshot_watermark !== suggestionWatermark
    || !validDate(snapshot.businessDate) || !Number.isSafeInteger(snapshot.horizonDays)
    || snapshot.horizonDays < 1 || snapshot.horizonDays > 90
    || !supplier?.id || supplier.is_active !== true || !Number.isSafeInteger(supplier.version)
    || supplier.version < 1 || !Array.isArray(entries) || !entries.length || entries.length > 200) {
    throw new Error('Refresh the complete stock and supplier evidence before reviewing a draft.')
  }
  const date = new Date(snapshot.businessDate + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + snapshot.horizonDays)
  const needDate = date.toISOString().slice(0, 10)
  const seen = new Set()
  const lines = entries.map(({ planRow, suggestionRow, balance, targetText, packText, selectedQuantity }) => {
    const productId = String(planRow?.product_id || '')
    const target = stockMicros(String(targetText || ''))
    const pack = stockMicros(String(packText || ''))
    const selected = stockMicros(String(selectedQuantity || ''))
    if (!productId || seen.has(productId) || String(suggestionRow?.inventory_item_id || '') !== productId
      || suggestionRow?.kind !== 'orderable' || !Array.isArray(suggestionRow.problems) || suggestionRow.problems.length !== 0
      || suggestionRow.supplier_id !== supplier.id || suggestionRow.supplier_active !== true
      || suggestionRow.supplier_version !== supplier.version
      || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(String(suggestionRow.last_unit_cost ?? ''))
      || !Number.isSafeInteger(suggestionRow.product_version) || suggestionRow.product_version < 1
      || !Number.isSafeInteger(suggestionRow.supplier_item_version) || suggestionRow.supplier_item_version < 1
      || !planRow.unit || planRow.unit !== suggestionRow.unit || !balance
      || typeof balance.usable !== 'bigint' || balance.usable < 0n
      || typeof balance.inbound !== 'bigint' || balance.inbound < 0n
      || target === null || target < 0n || pack === null || pack <= 0n || selected === null || selected <= 0n) {
      throw new Error('A selected line has changed or lacks verified stock, inbound, supplier or pack information.')
    }
    seen.add(productId)
    const plan = computeReplenishmentPlan({ onHandMicros: balance.usable, targetMicros: target,
      inboundConfirmedMicros: balance.inbound, packMicros: pack, netDemandMicros: 0n,
      tradingDays: 0, positiveDemandDays: 0 })
    if (plan.orderedMicros !== selected || plan.gapMicros === null || plan.packs === null || plan.surplusMicros === null) {
      throw new Error('A planned quantity changed. Refresh and review the line again.')
    }
    const expiry = (Array.isArray(balance.expiring) ? balance.expiring : [])
      .filter(lot => validDate(lot.expires_on) && lot.expires_on <= needDate)
      .map(lot => ({ lotId: String(lot.lot_id), expiresOn: lot.expires_on,
        quantity: typeof lot.amount === 'bigint' ? stockQuantityFromMicros(lot.amount) : null }))
    return { productId, name: String(planRow.name || productId), unit: planRow.unit,
      productVersion: suggestionRow.product_version, supplierItemVersion: suggestionRow.supplier_item_version,
      unitCost: String(suggestionRow.last_unit_cost),
      target: stockQuantityFromMicros(target), pack: stockQuantityFromMicros(pack),
      usable: stockQuantityFromMicros(balance.usable), inbound: stockQuantityFromMicros(balance.inbound),
      gap: stockQuantityFromMicros(plan.gapMicros), packs: String(plan.packs),
      quantity: stockQuantityFromMicros(selected), surplus: stockQuantityFromMicros(plan.surplusMicros),
      expiry, reason: 'Manual target and confirmed pack size' }
  }).sort((a, b) => a.productId.localeCompare(b.productId))
  return { scopeKey, authorityId, authorityEpoch, watermark: snapshot.snapshot_watermark, businessDate: snapshot.businessDate,
    needDate, horizonDays: snapshot.horizonDays, supplierId: supplier.id, supplierVersion: supplier.version,
    supplierName: String(supplier.name || supplier.id), lines }
}
