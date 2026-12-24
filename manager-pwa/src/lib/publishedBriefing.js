// The owner view accepts only the versioned, redacted summary contract.
const row = v => !!v && typeof v === 'object' && !Array.isArray(v)
const integer = Number.isSafeInteger
const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
/** PostgreSQL numeric round(), including half values away from zero. */
const roundRatio = (/** @type {bigint} */ n, /** @type {bigint} */ d) => n < 0n ? -((-n + d / 2n) / d) : (n + d / 2n) / d

// V2 adds independently covered accounting figures. The receiver must supply
// complete posted-journal evidence; absent coverage is always represented by
// null and an empty product list. Use integers throughout reconciliation.
function parseAccountingCoverage(s, amounts, coverage) {
  if (typeof coverage.expense !== 'boolean' || typeof coverage.profit !== 'boolean'
    || typeof coverage.product_profit !== 'boolean' || (coverage.product_profit && !coverage.profit)
    || !row(s.expense) || !row(s.profit) || !Array.isArray(s.profit.products)
    || s.profit.products.length > 10000) return null
  const e = s.expense, p = s.profit
  if (coverage.expense
    ? !integer(e.expense_total_cents) || !integer(e.posted_document_count) || e.posted_document_count < 0
    : e.expense_total_cents !== null || e.posted_document_count !== null) return null
  if (coverage.profit) {
    if (!integer(p.revenue_cents) || !integer(p.cost_of_goods_sold_cents) || !integer(p.gross_profit_cents)
      || BigInt(p.revenue_cents) !== BigInt(amounts.net_recorded_sales) - BigInt(amounts.tax) - BigInt(amounts.tips)
      || BigInt(p.gross_profit_cents) !== BigInt(p.revenue_cents) - BigInt(p.cost_of_goods_sold_cents)) return null
  } else if (p.revenue_cents !== null || p.cost_of_goods_sold_cents !== null || p.gross_profit_cents !== null) return null
  if (!coverage.product_profit && p.products.length) return null
  const products = [], ids = new Set()
  let revenue = 0n, cost = 0n, profit = 0n
  for (const item of p.products) {
    if (!row(item) || !uuid(item.product_id) || ids.has(item.product_id.toLowerCase())
      || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 160
      || [...item.name].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
      || !integer(item.revenue_cents) || !integer(item.cost_of_goods_sold_cents) || !integer(item.gross_profit_cents)
      || BigInt(item.gross_profit_cents) !== BigInt(item.revenue_cents) - BigInt(item.cost_of_goods_sold_cents)) return null
    ids.add(item.product_id.toLowerCase())
    revenue += BigInt(item.revenue_cents); cost += BigInt(item.cost_of_goods_sold_cents); profit += BigInt(item.gross_profit_cents)
    products.push({ product_id: item.product_id, name: item.name, revenue_cents: item.revenue_cents,
      cost_of_goods_sold_cents: item.cost_of_goods_sold_cents, gross_profit_cents: item.gross_profit_cents })
  }
  if (coverage.product_profit && (revenue !== BigInt(p.revenue_cents) || cost !== BigInt(p.cost_of_goods_sold_cents)
    || profit !== BigInt(p.gross_profit_cents))) return null
  return { expense: { expense_total_cents: e.expense_total_cents, posted_document_count: e.posted_document_count },
    profit: { revenue_cents: p.revenue_cents, cost_of_goods_sold_cents: p.cost_of_goods_sold_cents,
      gross_profit_cents: p.gross_profit_cents, products } }
}

/** Select between already parsed responses for the same owner and date.
 * Equal revisions must describe the same publication. Receipt time is separate
 * from the immutable source snapshot and may advance on a duplicate read.
 * @param {NonNullable<ReturnType<typeof parsePublishedBriefing>>|null} previous
 * @param {NonNullable<ReturnType<typeof parsePublishedBriefing>>} incoming
 */
export function selectPublishedBriefing(previous, incoming) {
  if (!previous) return incoming
  const a = previous.snapshot, b = incoming.snapshot
  if (previous.bar.key_id !== incoming.bar.key_id || a.business_id !== b.business_id
    || a.outlet_id !== b.outlet_id || a.business_date !== b.business_date || a.authority_id !== b.authority_id) return previous
  if (b.authority_epoch < a.authority_epoch) return previous
  if (b.authority_epoch > a.authority_epoch) return incoming
  if (b.revision < a.revision || b.source_watermark < a.source_watermark) return previous
  if (b.revision === a.revision) {
    if (JSON.stringify(a) !== JSON.stringify(b)) return previous
    return Date.parse(incoming.received_at) >= Date.parse(previous.received_at) ? incoming : previous
  }
  return incoming
}

/** @param {number} cents */
export function formatBriefingCents(cents) {
  if (!integer(cents)) return 'Unavailable'
  const n = BigInt(cents), magnitude = n < 0n ? -n : n
  return `${n < 0n ? '-' : ''}${(magnitude / 100n).toLocaleString('en-US')}.${String(magnitude % 100n).padStart(2, '0')}`
}

/** @param {any} value */
export function parsePublishedBriefing(value) {
  if (!row(value) || value.ok !== true || !row(value.bar) || !row(value.period)
    || typeof value.bar.key_id !== 'string' || !/^[A-Za-z0-9._:-]{1,120}$/.test(value.bar.key_id)
    || !uuid(value.bar.business_id) || !uuid(value.bar.outlet_id) || !date(value.period.from)
    || value.period.from !== value.period.to || !row(value.snapshot)) return null
  const s = value.snapshot, a = s.amounts, c = s.coverage
  if (!([1, 2].includes(s.version) && s.calculation_version === s.version) || !integer(s.revision) || s.revision < 1
    || !uuid(s.authority_id) || !integer(s.authority_epoch) || s.authority_epoch < 1
    || (value.bar.authority_id !== undefined && value.bar.authority_id !== s.authority_id)
    || s.business_id !== value.bar.business_id || s.outlet_id !== value.bar.outlet_id || s.business_date !== value.period.from
    || !integer(s.source_watermark) || s.source_watermark < 0 || !['BWP','ZAR','USD'].includes(s.currency)
    || typeof s.timezone !== 'string' || s.timezone.length > 80 || !Number.isFinite(Date.parse(s.published_at))
    || (s.version === 2 && (typeof s.published_at !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s.published_at)))
    || !Number.isFinite(Date.parse(value.received_at)) || !integer(s.count) || s.count < 0 || !row(a) || !row(c)) return null
  try { new Intl.DateTimeFormat('en', { timeZone: s.timezone }).format() } catch { return null }
  const fields = ['gross_sales','returns','net_recorded_sales','tax','tips']
  if (!fields.every(k => integer(a[k])) || a.gross_sales < 0 || a.returns < 0 || a.net_recorded_sales !== a.gross_sales - a.returns
    || (s.count ? !integer(s.average_cents) || BigInt(s.average_cents) !== roundRatio(BigInt(a.gross_sales), BigInt(s.count)) : s.average_cents !== null)
    || typeof c.closed_shift_windows !== 'boolean' || ![0,4].includes(c.comparable_weekdays)) return null
  const accounting = s.version === 2 ? parseAccountingCoverage(s, a, c) : null
  if (s.version === 1 ? c.expense !== false || c.profit !== false : !accounting) return null
  let comparison = null
  if (s.comparison !== null) {
    const p = s.comparison
    if (!row(p) || !c.closed_shift_windows || c.comparable_weekdays !== 4 || !Array.isArray(p.days) || p.days.length !== 4
      || !integer(p.medianCents) || p.medianCents <= 0 || !integer(p.deltaCents) || !(p.percentBps === null || integer(p.percentBps))) return null
    const days = []
    for (const d of p.days) {
      if (!row(d) || !date(d.date) || !integer(d.netCents)) return null
      const distance = (Date.parse(s.business_date + 'T00:00:00Z') - Date.parse(d.date + 'T00:00:00Z')) / 86400000
      if (distance < 7 || distance > 56 || distance % 7 !== 0) return null
      days.push({ date: d.date, netCents: d.netCents })
    }
    const sorted = days.map(d => d.netCents).sort((x,y) => x-y)
    const median = roundRatio(BigInt(sorted[1]) + BigInt(sorted[2]), 2n), delta = BigInt(a.net_recorded_sales) - median
    const bps = median < 100n ? null : roundRatio(delta * 10000n, median)
    if (new Set(days.map(d => d.date)).size !== 4 || median !== BigInt(p.medianCents)
      || delta !== BigInt(p.deltaCents) || (bps === null ? p.percentBps !== null : !integer(p.percentBps) || bps !== BigInt(p.percentBps))) return null
    comparison = { days, medianCents: p.medianCents, deltaCents: p.deltaCents, percentBps: p.percentBps }
  } else if (c.comparable_weekdays !== 0) return null
  return { ok: true, bar: { key_id: value.bar.key_id, business_id: s.business_id, outlet_id: s.outlet_id },
    period: { from: s.business_date, to: s.business_date }, received_at: value.received_at,
    snapshot: { version: s.version, calculation_version: s.version, revision: s.revision, business_date: s.business_date,
      authority_id: s.authority_id, authority_epoch: s.authority_epoch, business_id: s.business_id, outlet_id: s.outlet_id,
      source_watermark: s.source_watermark, currency: s.currency, timezone: s.timezone, published_at: s.published_at,
      count: s.count, average_cents: s.average_cents, amounts: Object.fromEntries(fields.map(k => [k, a[k]])),
      coverage: { closed_shift_windows: c.closed_shift_windows, comparable_weekdays: c.comparable_weekdays,
        expense: s.version === 2 ? c.expense : false, profit: s.version === 2 ? c.profit : false,
        ...(s.version === 2 ? { product_profit: c.product_profit } : {}) },
      ...(accounting || {}), comparison } }
}
