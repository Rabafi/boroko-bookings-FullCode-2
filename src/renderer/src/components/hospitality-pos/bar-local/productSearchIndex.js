// @ts-check
/**
 * Pure product search index for the Sell screen (W05/W03).
 *
 * Built once per immutable catalogue revision (the tillMenuItems array
 * identity supplied by the caller). Precomputes lowercase search fields
 * and a barcode -> items map (arrays preserve duplicate-barcode
 * collisions visibly). Matching semantics are identical to the previous
 * inline filter: literal substring over name/barcode/template_kind,
 * favourites/top-sellers special categories, popularity sort only for
 * top sellers with stable original order otherwise.
 */

/**
 * @param {Array<Record<string, unknown>>} items
 * @returns {{entries: Array<{item:Record<string,unknown>, order:number, nameLower:string, barcodeLower:string, kindLower:string}>, byBarcode: Map<string, Record<string, unknown>[]>}}
 */
export function buildProductSearchIndex(items) {
  const entries = []
  const byBarcode = new Map()
  const list = Array.isArray(items) ? items : []
  list.forEach((item, order) => {
    entries.push({
      item,
      order,
      nameLower: String(item?.name || '').toLowerCase(),
      barcodeLower: String(item?.barcode || '').toLowerCase(),
      kindLower: String(item?.template_kind || '').toLowerCase()
    })
    const barcode = String(item?.barcode || '').trim()
    if (barcode) {
      const existing = byBarcode.get(barcode)
      if (existing) existing.push(item)
      else byBarcode.set(barcode, [item])
    }
  })
  return { entries, byBarcode }
}

/**
 * @param {ReturnType<typeof buildProductSearchIndex>} index
 * @param {string} normalizedBarcode already normalized via normalizeBarcode
 * @returns {Record<string, unknown>[]} every item carrying that exact barcode
 */
export function lookupBarcode(index, normalizedBarcode) {
  if (!normalizedBarcode || !index?.byBarcode) return []
  return index.byBarcode.get(normalizedBarcode) || []
}

/**
 * Filter indexed entries with the same rules as the previous inline
 * Sell filter. `favouriteIdSet` membership and the top-sellers threshold
 * are supplied by the caller (their revisions are part of the memo key).
 * @param {ReturnType<typeof buildProductSearchIndex>} index
 * @param {{query:string, category:string, favouriteIdSet:ReadonlySet<string>, favouritesCategory:string, topSellersCategory:string, topSellerPopularity:number}} options
 * @returns {Record<string, unknown>[]}
 */
export function filterIndexedProducts(index, { query, category, favouriteIdSet, favouritesCategory, topSellersCategory, topSellerPopularity }) {
  const searchLower = String(query || '').trim().toLowerCase()
  const matched = []
  for (const entry of index.entries) {
    const item = entry.item
    if (category === favouritesCategory) {
      if (!favouriteIdSet.has(item.id)) continue
    } else if (category === topSellersCategory) {
      if (!(Number(item.popularity || 0) > topSellerPopularity)) continue
    } else if (category !== 'All' && item.category !== category) {
      continue
    }
    if (searchLower
      && !entry.nameLower.includes(searchLower)
      && !entry.barcodeLower.includes(searchLower)
      && !entry.kindLower.includes(searchLower)) {
      continue
    }
    matched.push(entry)
  }
  if (category === topSellersCategory) {
    matched.sort((a, b) => (Number(b.item.popularity || 0) - Number(a.item.popularity || 0)) || (a.order - b.order))
  }
  return matched.map((entry) => entry.item)
}

/**
 * Count same-index matches ignoring the active category (W03 recovery):
 * how many products the current query would show under "All".
 * @param {ReturnType<typeof buildProductSearchIndex>} index
 * @param {string} query raw search text
 * @returns {number}
 */
export function countUnfilteredMatches(index, query) {
  const searchLower = String(query || '').trim().toLowerCase()
  if (!searchLower) return 0
  let count = 0
  for (const entry of index.entries) {
    if (entry.nameLower.includes(searchLower) || entry.barcodeLower.includes(searchLower) || entry.kindLower.includes(searchLower)) {
      count += 1
    }
  }
  return count
}
