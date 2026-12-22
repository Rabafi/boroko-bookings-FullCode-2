const COST = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/

// Bind the reviewed cost to the current scoped stock and supplier revisions.
export function preferredSupplierReviewPayload({ draft, row, supplier, scopeKey, watermark, cost, canManage }) {
  if (!canManage || !draft || draft.scopeKey !== scopeKey || !Number.isSafeInteger(watermark)
    || draft.watermark !== watermark || !row || String(row.inventory_item_id) !== draft.productId
    || row.product_version !== draft.productVersion || (row.supplier_item_version ?? null) !== draft.preferenceVersion
    || !supplier || supplier.id !== draft.supplierId || supplier.is_active !== true || supplier.version !== draft.supplierVersion
    || !Number.isSafeInteger(row.product_version) || row.product_version < 1
    || !Number.isSafeInteger(supplier.version) || supplier.version < 1
    || (draft.preferenceVersion !== null && (!Number.isSafeInteger(draft.preferenceVersion) || draft.preferenceVersion < 1))) {
    throw new Error('The stock or supplier changed, or access is unavailable. Refresh and review again.')
  }
  const unitCost = String(cost ?? '').trim()
  if (!COST.test(unitCost)) throw new Error('Enter the confirmed supplier unit cost using up to four decimal places.')
  return { product_id: draft.productId, supplier_id: draft.supplierId,
    expected_product_version: draft.productVersion, expected_supplier_version: draft.supplierVersion,
    expected_version: draft.preferenceVersion, unit_cost: unitCost }
}
