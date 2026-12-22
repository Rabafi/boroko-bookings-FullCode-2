// Redact and validate the Cloud Sync summary before an owner read returns it.
type Row = Record<string, unknown>
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
const id = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)

export function projectPublishedBriefing(value: unknown, scope: { authorityId: string; businessId: string; outletId: string; epoch: number; date: string }) {
  if (!row(value) || value.version !== 1 || value.calculation_version !== 1 || !integer(value.revision) || value.revision < 1
    || !id(value.authority_id) || value.authority_id !== scope.authorityId || value.authority_epoch !== scope.epoch
    || !id(value.business_id) || value.business_id !== scope.businessId || !id(value.outlet_id) || value.outlet_id !== scope.outletId
    || !date(value.business_date) || value.business_date !== scope.date || !integer(value.source_watermark) || value.source_watermark < 0
    || typeof value.currency !== 'string' || !['BWP','ZAR','USD'].includes(value.currency)
    || typeof value.timezone !== 'string' || value.timezone.length > 80
    || typeof value.published_at !== 'string' || !Number.isFinite(Date.parse(value.published_at))
    || !integer(value.count) || value.count < 0 || !(value.average_cents === null || integer(value.average_cents))
    || !row(value.amounts) || !row(value.coverage)) return null
  try { new Intl.DateTimeFormat('en', { timeZone: value.timezone }).format() } catch { return null }
  const a = value.amounts, c = value.coverage
  if (!['gross_sales','returns','net_recorded_sales','tax','tips'].every(k => integer(a[k]))
    || Number(a.gross_sales) < 0 || Number(a.returns) < 0 || Number(a.net_recorded_sales) !== Number(a.gross_sales) - Number(a.returns)
    || (value.count === 0 ? value.average_cents !== null : value.average_cents !== Math.round(Number(a.gross_sales) / value.count))
    || typeof c.closed_shift_windows !== 'boolean' || ![0,4].includes(Number(c.comparable_weekdays))
    || c.expense !== false || c.profit !== false) return null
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
    const median = Math.round((sorted[1] + sorted[2]) / 2)
    const delta = Number(a.net_recorded_sales) - median
    const bps = median < 100 ? null : Math.sign(delta) * Math.round(Math.abs(delta) * 10000 / median)
    if (new Set(days.map(d => d.date)).size !== 4 || median !== p.medianCents || delta !== p.deltaCents || bps !== p.percentBps) return null
    comparison = { days, medianCents: median, deltaCents: delta, percentBps: bps }
  } else if (c.comparable_weekdays !== 0) return null
  return { version: 1, calculation_version: 1, revision: value.revision, business_date: value.business_date,
    authority_id: value.authority_id, authority_epoch: value.authority_epoch, business_id: value.business_id, outlet_id: value.outlet_id,
    source_watermark: value.source_watermark, currency: value.currency, timezone: value.timezone, published_at: value.published_at,
    count: value.count, average_cents: value.average_cents,
    amounts: Object.fromEntries(['gross_sales','returns','net_recorded_sales','tax','tips'].map(k => [k, a[k]])),
    coverage: { closed_shift_windows: c.closed_shift_windows, comparable_weekdays: c.comparable_weekdays, expense: false, profit: false }, comparison }
}
