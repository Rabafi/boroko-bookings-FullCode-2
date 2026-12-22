// The owner view accepts only the versioned, redacted summary contract.
const row = v => !!v && typeof v === 'object' && !Array.isArray(v)
const integer = Number.isSafeInteger
const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
/** PostgreSQL numeric round(), including half values away from zero. */
const roundRatio = (/** @type {bigint} */ n, /** @type {bigint} */ d) => n < 0n ? -((-n + d / 2n) / d) : (n + d / 2n) / d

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
  if (s.version !== 1 || s.calculation_version !== 1 || !integer(s.revision) || s.revision < 1
    || !uuid(s.authority_id) || !integer(s.authority_epoch) || s.authority_epoch < 1
    || s.business_id !== value.bar.business_id || s.outlet_id !== value.bar.outlet_id || s.business_date !== value.period.from
    || !integer(s.source_watermark) || s.source_watermark < 0 || !['BWP','ZAR','USD'].includes(s.currency)
    || typeof s.timezone !== 'string' || s.timezone.length > 80 || !Number.isFinite(Date.parse(s.published_at))
    || !Number.isFinite(Date.parse(value.received_at)) || !integer(s.count) || s.count < 0 || !row(a) || !row(c)) return null
  try { new Intl.DateTimeFormat('en', { timeZone: s.timezone }).format() } catch { return null }
  const fields = ['gross_sales','returns','net_recorded_sales','tax','tips']
  if (!fields.every(k => integer(a[k])) || a.gross_sales < 0 || a.returns < 0 || a.net_recorded_sales !== a.gross_sales - a.returns
    || (s.count ? !integer(s.average_cents) || BigInt(s.average_cents) !== roundRatio(BigInt(a.gross_sales), BigInt(s.count)) : s.average_cents !== null)
    || typeof c.closed_shift_windows !== 'boolean' || ![0,4].includes(c.comparable_weekdays) || c.expense !== false || c.profit !== false) return null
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
    snapshot: { version: 1, calculation_version: 1, revision: s.revision, business_date: s.business_date,
      authority_id: s.authority_id, authority_epoch: s.authority_epoch, business_id: s.business_id, outlet_id: s.outlet_id,
      source_watermark: s.source_watermark, currency: s.currency, timezone: s.timezone, published_at: s.published_at,
      count: s.count, average_cents: s.average_cents, amounts: Object.fromEntries(fields.map(k => [k, a[k]])),
      coverage: { closed_shift_windows: c.closed_shift_windows, comparable_weekdays: c.comparable_weekdays, expense: false, profit: false }, comparison } }
}
