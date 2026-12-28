// Redact and validate the Cloud Sync summary before an owner read returns it.
type Row = Record<string, unknown>
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
const id = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
// Match PostgreSQL numeric round(), including half values away from zero.
const roundRatio = (n: bigint, d: bigint) => n < 0n ? -((-n + d / 2n) / d) : (n + d / 2n) / d

// V2 accounting is released only when the source explicitly certifies each
// category. Copy the allowlisted fields after reconciliation, never the source
// objects (which may contain private journal, staff or supplier details).
function projectAccounting(value: Row, amounts: Row, coverage: Row) {
  if (typeof coverage.expense !== 'boolean' || typeof coverage.profit !== 'boolean'
    || typeof coverage.product_profit !== 'boolean' || (coverage.product_profit && !coverage.profit)
    || !row(value.expense) || !row(value.profit) || !Array.isArray(value.profit.products)
    || value.profit.products.length > 10000) return null
  const expense = value.expense, profit = value.profit, inputProducts = value.profit.products
  if (coverage.expense
    ? !integer(expense.expense_total_cents) || !integer(expense.posted_document_count) || expense.posted_document_count < 0
    : expense.expense_total_cents !== null || expense.posted_document_count !== null) return null
  if (coverage.profit) {
    if (!integer(profit.revenue_cents) || !integer(profit.cost_of_goods_sold_cents) || !integer(profit.gross_profit_cents)
      || BigInt(profit.revenue_cents) !== BigInt(Number(amounts.net_recorded_sales)) - BigInt(Number(amounts.tax)) - BigInt(Number(amounts.tips))
      || BigInt(profit.gross_profit_cents) !== BigInt(profit.revenue_cents) - BigInt(profit.cost_of_goods_sold_cents)) return null
  } else if (profit.revenue_cents !== null || profit.cost_of_goods_sold_cents !== null || profit.gross_profit_cents !== null) return null
  if (!coverage.product_profit && inputProducts.length) return null
  const products: Row[] = [], ids = new Set<string>()
  let revenue = 0n, cost = 0n, grossProfit = 0n
  for (const item of inputProducts) {
    if (!row(item) || !id(item.product_id) || ids.has(item.product_id.toLowerCase())
      || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 160
      || [...item.name].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
      || !integer(item.revenue_cents) || !integer(item.cost_of_goods_sold_cents) || !integer(item.gross_profit_cents)
      || BigInt(item.gross_profit_cents) !== BigInt(item.revenue_cents) - BigInt(item.cost_of_goods_sold_cents)) return null
    ids.add(item.product_id.toLowerCase())
    revenue += BigInt(item.revenue_cents); cost += BigInt(item.cost_of_goods_sold_cents); grossProfit += BigInt(item.gross_profit_cents)
    products.push({ product_id: item.product_id, name: item.name, revenue_cents: item.revenue_cents,
      cost_of_goods_sold_cents: item.cost_of_goods_sold_cents, gross_profit_cents: item.gross_profit_cents })
  }
  if (coverage.product_profit && (revenue !== BigInt(Number(profit.revenue_cents))
    || cost !== BigInt(Number(profit.cost_of_goods_sold_cents)) || grossProfit !== BigInt(Number(profit.gross_profit_cents)))) return null
  return { expense: { expense_total_cents: expense.expense_total_cents, posted_document_count: expense.posted_document_count },
    profit: { revenue_cents: profit.revenue_cents, cost_of_goods_sold_cents: profit.cost_of_goods_sold_cents,
      gross_profit_cents: profit.gross_profit_cents, products } }
}

export function projectPublishedBriefing(value: unknown, scope: { authorityId: string; businessId: string; outletId: string; epoch: number; date: string }) {
  if (!row(value) || (value.version !== 1 && value.version !== 2) || value.calculation_version !== value.version
    || !integer(value.revision) || value.revision < 1 || !integer(value.authority_epoch) || value.authority_epoch < 1
    || !id(value.authority_id) || value.authority_id !== scope.authorityId || value.authority_epoch !== scope.epoch
    || !id(value.business_id) || value.business_id !== scope.businessId || !id(value.outlet_id) || value.outlet_id !== scope.outletId
    || !date(value.business_date) || value.business_date !== scope.date || !integer(value.source_watermark) || value.source_watermark < 0
    || typeof value.currency !== 'string' || !['BWP','ZAR','USD'].includes(value.currency)
    || typeof value.timezone !== 'string' || value.timezone.length > 80
    || typeof value.published_at !== 'string' || !Number.isFinite(Date.parse(value.published_at))
    || (value.version === 2 && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value.published_at))
    || !integer(value.count) || value.count < 0 || !(value.average_cents === null || integer(value.average_cents))
    || !row(value.amounts) || !row(value.coverage)) return null
  try { new Intl.DateTimeFormat('en', { timeZone: value.timezone }).format() } catch { return null }
  const a = value.amounts, c = value.coverage
  if (!['gross_sales','returns','net_recorded_sales','tax','tips'].every(k => integer(a[k]))
    || Number(a.gross_sales) < 0 || Number(a.returns) < 0 || Number(a.net_recorded_sales) !== Number(a.gross_sales) - Number(a.returns)
    || (value.count === 0 ? value.average_cents !== null : !integer(value.average_cents)
      || BigInt(value.average_cents) !== roundRatio(BigInt(Number(a.gross_sales)), BigInt(value.count)))
    || typeof c.closed_shift_windows !== 'boolean' || (c.comparable_weekdays !== 0 && c.comparable_weekdays !== 4)
    || (value.version === 1 && (c.expense !== false || c.profit !== false))) return null
  const accounting = value.version === 2 ? projectAccounting(value, a, c) : null
  if (value.version === 2 && !accounting) return null
  let comparison: Row | null = null
  if (value.comparison !== null) {
    const p = value.comparison
    if (!row(p) || !c.closed_shift_windows || c.comparable_weekdays !== 4 || !Array.isArray(p.days) || p.days.length !== 4
      || !integer(p.medianCents) || p.medianCents <= 0 || !integer(p.deltaCents)
      || !(p.percentBps === null || integer(p.percentBps))) return null
    const days: { date: string; netCents: number }[] = []
    for (const d of p.days) {
      if (!row(d) || !date(d.date) || !integer(d.netCents)) return null
      const distance = (Date.parse(value.business_date + 'T00:00:00Z') - Date.parse(d.date + 'T00:00:00Z')) / 86400000
      if (distance < 7 || distance > 56 || distance % 7 !== 0) return null
      days.push({ date: d.date, netCents: d.netCents })
    }
    const sorted = days.map(d => d.netCents).sort((x,y) => x-y)
    const median = roundRatio(BigInt(sorted[1]) + BigInt(sorted[2]), 2n)
    const delta = BigInt(Number(a.net_recorded_sales)) - median
    const bps = median < 100n ? null : roundRatio(delta * 10000n, median)
    if (new Set(days.map(d => d.date)).size !== 4 || median !== BigInt(p.medianCents)
      || delta !== BigInt(p.deltaCents) || (bps === null ? p.percentBps !== null : !integer(p.percentBps) || bps !== BigInt(p.percentBps))) return null
    comparison = { days, medianCents: p.medianCents, deltaCents: p.deltaCents, percentBps: p.percentBps }
  } else if (c.comparable_weekdays !== 0) return null
  return { version: value.version, calculation_version: value.version, revision: value.revision, business_date: value.business_date,
    authority_id: value.authority_id, authority_epoch: value.authority_epoch, business_id: value.business_id, outlet_id: value.outlet_id,
    source_watermark: value.source_watermark, currency: value.currency, timezone: value.timezone, published_at: value.published_at,
    count: value.count, average_cents: value.average_cents,
    amounts: Object.fromEntries(['gross_sales','returns','net_recorded_sales','tax','tips'].map(k => [k, a[k]])),
    coverage: { closed_shift_windows: c.closed_shift_windows, comparable_weekdays: c.comparable_weekdays,
      expense: value.version === 2 ? c.expense : false, profit: value.version === 2 ? c.profit : false,
      ...(value.version === 2 ? { product_profit: c.product_profit } : {}) }, ...(accounting || {}), comparison }
}
