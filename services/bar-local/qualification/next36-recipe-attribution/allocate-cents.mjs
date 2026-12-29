// Candidate only. Input must come from the scoped, verified SQL reader and
// independently validated posted journal. All monetary arithmetic is exact.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const scopeFields = ['business_id','outlet_id','journal_id','sale_id','operation_id']
const SCALE = 1000000000000n // 12 decimal places, exceeding the SQL cost product's 10.
const CENT = SCALE / 100n
const MAX_CENTS = BigInt(Number.MAX_SAFE_INTEGER)
const id = v => typeof v === 'string' && UUID.test(v)
const check = (condition, code) => { if (!condition) throw new Error(code) }
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)

function decimal(value) {
  check(typeof value === 'string', 'invalid-decimal')
  const match = /^(0|[1-9][0-9]{0,13})(?:\.([0-9]{1,12}))?$/.exec(value)
  check(match, 'invalid-decimal')
  return BigInt(match[1]) * SCALE + BigInt((match[2] || '').padEnd(12, '0'))
}
function cents(value) {
  const n = decimal(value)
  check(n % CENT === 0n && n / CENT <= MAX_CENTS, 'invalid-posted-cents')
  return n / CENT
}
const money = n => `${n / 100n}.${String(n % 100n).padStart(2, '0')}`

export function allocateRecipeSaleCents(evidence, posted) {
  check(record(evidence) && record(posted) && evidence.basis === 'verified_recipe_sale_raw_v1' &&
    scopeFields.every(k => id(posted[k]) && evidence[k] === posted[k]), 'scope-mismatch')
  const postedCost = cents(posted.posted_cost), postedRevenue = cents(posted.posted_revenue)
  check(postedCost > 0n && Array.isArray(evidence.rows) && evidence.rows.length > 0 && evidence.rows.length <= 10000,
    'invalid-recipe-evidence')
  const seen = new Set()
  let rawTotal = 0n, revenueTotal = 0n, baseTotal = 0n
  const rows = evidence.rows.map(row => {
    check(record(row) && id(row.product_id) && !seen.has(row.product_id) && typeof row.name === 'string' &&
      row.name.trim().length > 0 && Buffer.byteLength(row.name, 'utf8') <= 160 && !/[\u0000-\u001f\u007f-\u009f]/u.test(row.name),
    'invalid-product')
    seen.add(row.product_id)
    const raw = decimal(row.raw_cost), revenue = cents(row.revenue), base = raw / CENT, remainder = raw % CENT
    rawTotal += raw; revenueTotal += revenue; baseTotal += base
    return { product_id: row.product_id, name: row.name, revenue, base, remainder }
  })
  // PostgreSQL round(numeric,2) rounds positive ties away from zero.
  check((rawTotal + CENT / 2n) / CENT === postedCost && revenueTotal === postedRevenue, 'journal-mismatch')
  const remaining = postedCost - baseTotal
  const fractional = rows.filter(row => row.remainder > 0n).length
  check(remaining >= 0n && remaining <= BigInt(fractional), 'allocation-mismatch')
  const ranked = [...rows].sort((a, b) => a.remainder !== b.remainder ? (a.remainder > b.remainder ? -1 : 1)
    : a.product_id < b.product_id ? -1 : a.product_id > b.product_id ? 1 : 0)
  const extra = new Set(ranked.slice(0, Number(remaining)).map(row => row.product_id))
  const result = rows.sort((a, b) => a.product_id < b.product_id ? -1 : a.product_id > b.product_id ? 1 : 0)
    .map(row => ({ product_id: row.product_id, name: row.name, revenue: money(row.revenue),
      cost: money(row.base + (extra.has(row.product_id) ? 1n : 0n)) }))
  check(result.reduce((n, row) => n + cents(row.cost), 0n) === postedCost, 'allocation-mismatch')
  return { basis: 'verified_recipe_sale_cents_v1', ...Object.fromEntries(scopeFields.map(k => [k, posted[k]])), rows: result }
}
