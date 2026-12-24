// Derived, disposable statistics only. Supply complete, authorized source
// rows outside the Sell input/checkout path. No source rows are retained.
const validId = (id) => typeof id === 'string' && id.length > 0
const validQuantity = (n) => Number.isSafeInteger(n) && n >= 0
const sameScope = (a, b) => a && b && ['business', 'outlet', 'catalogueVersion', 'bucket'].every(
  (key) => validId(a[key]) && a[key] === b[key])

export function isEligibleSalesSuggestion(item) {
  return Boolean(item && item.available === true && item.stockVerified === true && item.restricted === false
    && !item.archived && Number.isSafeInteger(item.priceCents) && item.priceCents > 0)
}

export function buildSalesSuggestions({ scope, coverage, sales, minAnchor = 20, minTogether = 5 }) {
  if (!sameScope(scope, coverage?.scope) || coverage.complete !== true
    || !validId(coverage.revision) || !validId(coverage.finalBusinessDate)
    || !/^\d{4}-\d{2}-\d{2}$/.test(coverage.finalBusinessDate)
    || !Array.isArray(sales) || sales.length > 2000
    || !Number.isSafeInteger(minAnchor) || minAnchor < 1
    || !Number.isSafeInteger(minTogether) || minTogether < 1) return null
  const seen = new Set()
  const counts = new Map()
  const pairs = new Map()
  let baskets = 0
  for (const sale of sales) {
    if (!sameScope(scope, sale?.scope) || !validId(sale.id) || seen.has(sale.id)) return null
    seen.add(sale.id)
    if (sale.status !== 'completed' || sale.isTest !== false || sale.valid !== true) continue
    if (!Array.isArray(sale.lines) || sale.lines.length > 20) return null
    const ids = new Set()
    let valid = true
    for (const line of sale.lines) {
      if (!validId(line?.id) || !validQuantity(line.quantity) || !line.quantity
        || !validQuantity(line.returnedQuantity) || line.returnedQuantity > line.quantity) { valid = false; break }
      if (line.returnedQuantity < line.quantity) ids.add(line.id)
    }
    if (!valid || !ids.size) continue
    baskets++
    for (const id of ids) {
      counts.set(id, (counts.get(id) || 0) + 1)
      if (!pairs.has(id)) pairs.set(id, new Map())
      const neighbors = pairs.get(id)
      for (const other of ids) if (other !== id) neighbors.set(other, (neighbors.get(other) || 0) + 1)
    }
  }
  const candidates = new Map()
  for (const [id, neighbors] of pairs) {
    const anchor = counts.get(id)
    if (anchor < minAnchor) continue
    const ranked = [...neighbors].filter(([, together]) => together >= minTogether)
      // Lift for a fixed anchor is proportional to together / baseline.
      .sort(([a, x], [b, y]) => y * counts.get(a) - x * counts.get(b) || a.localeCompare(b))
      .slice(0, 3).map(([productId]) => productId)
    if (ranked.length) candidates.set(id, ranked)
  }
  return { scope: { business: scope.business, outlet: scope.outlet, catalogueVersion: scope.catalogueVersion, bucket: scope.bucket },
    revision: coverage.revision, finalBusinessDate: coverage.finalBusinessDate, baskets, candidates }
}

export function visibleSalesSuggestions({ aggregate, scope, revision, anchor, selected, catalogue }) {
  if (!aggregate || !sameScope(aggregate.scope, scope) || aggregate.revision !== revision
    || !Array.isArray(catalogue)) return []
  return eligibleSuggestionRows(aggregate.candidates.get(anchor) || [], selected, catalogue)
}

function eligibleSuggestionRows(ids, selected, catalogue) {
  if (!Array.isArray(ids) || !Array.isArray(catalogue)) return []
  const excluded = new Set(Array.isArray(selected) ? selected : [])
  const byId = new Map(catalogue.map((item) => [item.id, item]))
  return ids.map((id) => byId.get(id))
    .filter((item) => isEligibleSalesSuggestion(item) && !excluded.has(item.id))
    .map((item) => ({ id: item.id, priceCents: item.priceCents, reason: 'Often sold together' }))
}

// Freeze identities at the start of a basket. The current catalogue remains
// authoritative for eligibility, and a changed or expired source hides the list.
export function freezeBasketSuggestions(aggregate, anchor, scopeKey) {
  if (!aggregate || !scopeKey || !anchor || !Number.isFinite(aggregate.validUntil)
    || !(aggregate.candidates instanceof Map)) return null
  return { scopeKey, scope: { ...aggregate.scope }, revision: aggregate.revision,
    validUntil: aggregate.validUntil, ids: [...(aggregate.candidates.get(anchor) || [])].slice(0, 3) }
}

export function visibleFrozenBasketSuggestions({ frozen, scopeKey, aggregate, selected, catalogue, now = Date.now() }) {
  if (!frozen || !aggregate || frozen.scopeKey !== scopeKey || !sameScope(frozen.scope, aggregate.scope)
    || frozen.revision !== aggregate.revision || !Number.isFinite(frozen.validUntil)
    || !Number.isFinite(aggregate.validUntil) || frozen.validUntil <= now || aggregate.validUntil <= now) return []
  return eligibleSuggestionRows(frozen.ids, selected, catalogue)
}

// Accept only the scoped, bounded projection from the local authority. The
// snapshot and query must describe the same committed catalogue and operator.
export function decodeSalesSuggestions(result, snapshot, expected, now = Date.now()) {
  const keys = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id']
  const data = result?.data
  const until = Date.parse(String(data?.valid_until || ''))
  if (result?.complete !== true || result.pagination?.has_more !== false
    || !Array.isArray(result.unavailable) || result.unavailable.length
    || snapshot?.complete !== true || !Number.isSafeInteger(result.snapshot_watermark)
    || result.snapshot_watermark !== snapshot.snapshot_watermark
    || !keys.every((key) => typeof result.scope?.[key] === 'string' && result.scope[key]
      && result.scope[key] === snapshot.scope?.[key])
    || result.scope.business_id !== expected?.businessId || result.scope.outlet_id !== expected?.outletId
    || result.scope.actor_staff_id !== expected?.staffId || result.scope.device_id !== expected?.deviceId
    || data?.available !== true
    || typeof data.catalogue_version !== 'string' || !/^\d+$/.test(data.catalogue_version)
    || !/^[0-3]$/.test(String(data.bucket)) || !Number.isFinite(until) || until <= now
    || !data.candidates || typeof data.candidates !== 'object' || Array.isArray(data.candidates)
    || !Array.isArray(data.period_favourites)) return null
  const validProduct = (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
  const candidates = new Map()
  for (const [id, rows] of Object.entries(data.candidates)) {
    if (!validProduct(id) || !Array.isArray(rows) || rows.length > 3 || !rows.every(validProduct)) return null
    candidates.set(id, rows)
  }
  if (data.period_favourites.length > 3 || !data.period_favourites.every(validProduct)) return null
  return { candidates, favourites: data.period_favourites, validUntil: until,
    scope: { business: expected.businessId, outlet: expected.outletId, catalogueVersion: data.catalogue_version, bucket: String(data.bucket) },
    revision: String(result.snapshot_watermark), finalBusinessDate: data.through_date }
}

// Require an explicit type and unit before comparing prices. A category alone
// cannot establish that two products can be substituted.
export function compatibleSalesAlternatives(item, catalogue) {
  const normalize = (value) => typeof value === 'string' ? value.trim().toLowerCase() : ''
  const type = normalize(item?.product_type || item?.template_kind)
  const unit = normalize(item?.unit)
  const category = normalize(item?.category)
  const price = item?.priceCents
  if (!type || !unit || !category || !Number.isSafeInteger(price) || price <= 0 || !Array.isArray(catalogue)) return []
  return catalogue.filter((row) => row && row.id !== item.id
    && normalize(row.product_type || row.template_kind) === type && normalize(row.unit) === unit
    && normalize(row.category) === category && (row.template_pack_size ?? null) === (item.template_pack_size ?? null)
    && row.available === true && row.stockVerified === true && row.restricted === false && !row.archived
    && Number.isSafeInteger(row.priceCents) && row.priceCents > 0 && Math.abs(row.priceCents - price) <= price * 0.2)
    .sort((a, b) => Math.abs(a.priceCents - price) - Math.abs(b.priceCents - price) || String(a.id).localeCompare(String(b.id)))
    .slice(0, 3).map((row) => ({ id: row.id, priceCents: row.priceCents, reason: 'Similar type, unit and price' }))
}
