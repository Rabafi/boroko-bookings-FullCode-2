const normalizedName = (value) => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const tokens = (value) => new Set(normalizedName(value).split(/\s+/).filter(Boolean))
const barcode = (value) => String(value || '').trim().toLowerCase()

// The database remains authoritative for uniqueness at commit. This
// projection helps the operator review the current catalogue before saving.
export function catalogueAssistance({ items, name, code, editingId, category, packSize }) {
  const rows = (Array.isArray(items) ? items : []).filter((row) => row?.id && String(row.id) !== String(editingId || ''))
  const exact = barcode(code)
  const matches = exact ? rows.filter((row) => barcode(row.barcode) === exact) : []
  const wanted = tokens(name)
  const similar = wanted.size ? rows.filter((row) => !row.archived_at && row.product_active !== false && row.template_kind !== 'bar_pack')
    .map((row) => {
      const overlap = [...tokens(row.name)].filter((token) => wanted.has(token)).length
      return { row, score: overlap ? overlap * 4 + (normalizedName(row.name) === normalizedName(name) ? 3 : 0)
        + (category && normalizedName(row.category) === normalizedName(category) ? 1 : 0)
        + (packSize && Number(row.template_pack_size) === Number(packSize) ? 1 : 0) : 0 }
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || String(a.row.id).localeCompare(String(b.row.id)))
    .slice(0, 3).map(({ row }) => row) : []
  return { barcodeMatches: matches, similar }
}

// Read-only review. Callers must supply a complete, matching local snapshot.
// A missing source is never interpreted as an empty history or a zero count.
export function catalogueCleanup({ items, stock, products, verified }) {
  if (!verified || !Array.isArray(items) || !Array.isArray(stock) || !Array.isArray(products)) return null
  const issues = []
  const names = new Map()
  for (const item of items) {
    if (!item?.id) continue
    const key = normalizedName(item.name)
    if (key && !item.archived_at) names.set(key, [...(names.get(key) || []), item])
    const linked = stock.find((row) => row.id === item.inventory_item_id)
    if (linked && item.unit && linked.unit && normalizedName(item.unit) !== normalizedName(linked.unit)) {
      issues.push({ kind: 'unit', id: item.id, name: item.name, detail: `${item.unit} / ${linked.unit}` })
    }
    if (!item.archived_at && (item.stock_method === 'missing' || (item.is_available === true && item.stock_method === 'direct' && !item.inventory_item_id))) {
      issues.push({ kind: 'setup', id: item.id, name: item.name, detail: 'Stock setup needs review' })
    }
    if (!item.archived_at && (item.is_available === false || (linked && Number.isFinite(Number(linked.current_stock))
      && Number(linked.current_stock) < Number(item.depletion_qty || 1)))) {
      issues.push({ kind: 'unsellable', id: item.id, name: item.name, detail: 'Unavailable or insufficient linked stock' })
    }
  }
  for (const group of names.values()) if (group.length > 1) {
    for (const item of group) issues.push({ kind: 'name', id: item.id, name: item.name, detail: 'Similar name; packaging may differ' })
  }
  for (const row of stock) {
    if (row.is_active === false && row.current_stock != null && Number.isFinite(Number(row.current_stock)) && Number(row.current_stock) !== 0) {
      issues.push({ kind: 'archived_stock', id: row.id, name: row.name, detail: `${row.current_stock} ${row.unit || ''} on hand` })
    }
  }
  for (const product of products) {
    if (Number(product.recipe_version) > 0 && Array.isArray(product.recipe_lines) && product.recipe_lines.length) {
      issues.push({ kind: 'recipe', id: product.product_id, name: product.name, detail: `Recipe version ${product.recipe_version}` })
    }
  }
  return issues
}

export function recipeConsumption(product, stock) {
  if (!product || !Number.isSafeInteger(Number(product.recipe_version)) || Number(product.recipe_version) < 1 || !Array.isArray(product.recipe_lines) || !product.recipe_lines.length) return null
  const lines = []
  for (const line of product.recipe_lines) {
    const quantity = Number(line?.quantity)
    const ingredient = (Array.isArray(stock) ? stock : []).find((row) => row.id === line?.ingredient_product_id)
    if (!line?.ingredient_product_id || !Number.isFinite(quantity) || quantity <= 0 || !ingredient?.unit || ingredient.is_active === false) return null
    lines.push({ id: line.ingredient_product_id, name: ingredient.name || line.name, quantity, unit: ingredient.unit })
  }
  return { version: Number(product.recipe_version), lines }
}
