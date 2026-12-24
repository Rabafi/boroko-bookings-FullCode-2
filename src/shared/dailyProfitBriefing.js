// A bridge for posted POS revenue and COGS only. Missing postings are never zero cost.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const code = /^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/
const scopeKey = s => JSON.stringify(['business_id','outlet_id','actor_staff_id','device_id','role'].map(k => s?.[k]))
const safe = n => Number.isSafeInteger(n) ? n : null
function cents(value) {
  const text = String(value ?? '')
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const n = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null
}
function signedCents(value) {
  const text = String(value ?? '')
  if (text.startsWith('-')) {
    const magnitude = cents(text.slice(1))
    return magnitude === null ? null : -magnitude
  }
  return cents(text)
}
function average(values) {
  const sum = values.reduce((n, v) => n + BigInt(v), 0n), count = BigInt(values.length)
  const magnitude = ((sum < 0n ? -sum : sum) + count / 2n) / count
  return safe(Number(sum < 0n ? -magnitude : magnitude))
}

// A journal may have complete total COGS while lacking product attribution.
// Accept product rows only when they reconcile to that same posted journal.
function addProductEvidence(target, evidence, revenue, cost) {
  const basis = revenue < 0 ? 'posted_direct_return_lot_cost_v1' : 'posted_direct_sale_lot_cost_v1'
  if (evidence?.basis !== basis || !Array.isArray(evidence.rows) || !evidence.rows.length) return false
  const seen = new Set(), pending = []
  let totalRevenue = 0, totalCost = 0
  for (const row of evidence.rows) {
    const r = signedCents(row?.revenue), c = signedCents(row?.cost)
    if (!uuid.test(String(row?.product_id)) || seen.has(row.product_id) || typeof row.name !== 'string'
      || !row.name.length || row.name.length > 300 || r === null || c === null
      || (revenue < 0 ? r > 0 || c > 0 : r < 0 || c < 0)
      || safe(totalRevenue += r) === null || safe(totalCost += c) === null) return false
    seen.add(row.product_id)
    pending.push({ id: row.product_id, name: row.name, revenue: r, cost: c })
  }
  if (totalRevenue !== revenue || totalCost !== cost) return false
  for (const row of pending) {
    const prior = target.get(row.id) || { ...row, revenue: 0, cost: 0 }
    if (safe(prior.revenue += row.revenue) === null || safe(prior.cost += row.cost) === null) return false
    target.set(row.id, prior)
  }
  return true
}

// Allocate the rounded aggregate average in cents. Floor each product's exact
// average, then give remaining cents to the largest fractional remainders.
// Stable product IDs break ties, so page or insertion order cannot change it.
function allocateProductAverage(identities, days, field, target) {
  const divisor = BigInt(days.length - 1), allocations = new Map(), remainders = []
  let rawTotal = 0n, floors = 0n
  for (const id of identities.keys()) {
    let sum = 0n
    for (const day of days.slice(1)) {
      const value = day.products.get(id)?.[field] ?? 0
      if (!Number.isSafeInteger(value)) return null
      sum += BigInt(value)
    }
    const remainder = ((sum % divisor) + divisor) % divisor, floor = (sum - remainder) / divisor
    if (floor > BigInt(Number.MAX_SAFE_INTEGER) || floor < BigInt(Number.MIN_SAFE_INTEGER)) return null
    allocations.set(id, Number(floor)); remainders.push({ id, remainder })
    rawTotal += sum; floors += floor
  }
  const expectedRaw = days.slice(1).reduce((sum, day) => sum + BigInt(day[field]), 0n)
  if (rawTotal !== expectedRaw || average(days.slice(1).map(day => day[field])) !== target) return null
  const extra = BigInt(target) - floors
  if (extra < 0n || extra > BigInt(remainders.filter(row => row.remainder > 0n).length)) return null
  remainders.sort((a, b) => a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1)
  for (let i = 0; i < Number(extra); i++) {
    const id = remainders[i].id, next = safe(allocations.get(id) + 1)
    if (next === null) return null
    allocations.set(id, next)
  }
  return allocations
}

function compareProducts(days, total) {
  const identities = new Map()
  for (const day of days) for (const [id, row] of day.products) if (!identities.has(id)) identities.set(id, row.name)
  const revenues = allocateProductAverage(identities, days, 'revenue', total.baselineRevenue)
  const costs = allocateProductAverage(identities, days, 'cost', total.baselineCost)
  if (!revenues || !costs) return null
  const rows = []
  let currentRevenue = 0, currentCost = 0, changeTotal = 0
  for (const [id, name] of identities) {
    const current = days[0].products.get(id) || { revenue: 0, cost: 0 }
    const baselineRevenue = revenues.get(id), baselineCost = costs.get(id)
    const profit = safe(current.revenue-current.cost), baselineProfit = safe(baselineRevenue-baselineCost)
    const change = profit === null || baselineProfit === null ? null : safe(profit-baselineProfit)
    const revenueChange = safe(current.revenue-baselineRevenue), costChange = safe(current.cost-baselineCost)
    if ([profit, baselineProfit, change, revenueChange, costChange].some(v => v === null)
      || safe(currentRevenue += current.revenue) === null || safe(currentCost += current.cost) === null
      || safe(changeTotal += change) === null) return null
    rows.push({ id, name, revenue: current.revenue, cost: current.cost, profit, baselineRevenue, baselineCost,
      baselineProfit, revenueChange, costChange, change })
  }
  if (currentRevenue !== total.currentRevenue || currentCost !== total.currentCost || changeTotal !== total.profitDelta) return null
  return rows.sort((a,b) => a.change-b.change || a.id.localeCompare(b.id))
}

// Only compare complete journals against the certified sales controls for the
// same scope, dates and committed revision. This does not attribute price or mix.
export async function loadBriefingGrossProfit(query, briefing, isCurrent = () => true) {
  const dates = [briefing?.businessDate, ...(briefing?.comparison?.days || []).map(d => d.date)]
  if (!isCurrent() || dates.length !== 5 || new Set(dates).size !== 5 || !briefing?.closedCoverage
    || !briefing.comparisonBasis || dates.some(d => !/^\d{4}-\d{2}-\d{2}$/.test(d))) return null
  const read = async (name, filters) => {
    const r = await query(name, filters)
    const age = Date.now() - Date.parse(r?.as_of)
    if (!isCurrent() || r?.complete !== true || !Array.isArray(r.unavailable) || r.unavailable.length
      || !Number.isFinite(age) || age < -30000 || age > 300000 || scopeKey(r.scope) !== scopeKey(briefing.scope)
      || r.snapshot_watermark !== briefing.watermark) throw Error('Incomplete or changed profit evidence.')
    return r
  }
  const pages = async (name, filters) => {
    const rows = [], cursors = new Set()
    let cursor
    // Each page is independently checked against the same scope and committed
    // watermark. Account and journal identities are also checked by the
    // consumers below, including across page boundaries.
    for (let i = 0; i < 32; i++) {
      const r = await read(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
      if (!Array.isArray(r.data) || r.data.length > 200 || typeof r.pagination?.has_more !== 'boolean') throw Error('Incomplete profit evidence.')
      rows.push(...r.data)
      if (!r.pagination.has_more) return rows
      cursor = r.pagination.next_cursor
      if (typeof cursor !== 'string' || !cursor.length || cursor.length > 256 || cursors.has(cursor) || !r.data.length) break
      cursors.add(cursor)
    }
    throw Error('Profit evidence exceeds the safe page limit.')
  }
  const accounts = new Map()
  for (const a of await pages('accounting.accounts.list', { include_inactive: true })) {
    if (!code.test(String(a?.account_code)) || typeof a.type !== 'string' || accounts.has(a.account_code)) throw Error('Invalid account evidence.')
    accounts.set(a.account_code, a.type)
  }
  const result = [], ids = new Set(), sources = new Set()
  let productCoverage = true
  for (const date of dates) {
    const control = await read('reports.sales_controls', { from: date, to: date })
    const d = control.data
    if (control.pagination?.has_more !== false || d?.dataset_complete !== true || d.from !== date || d.to !== date
      || !['completed_sale_count','return_count','void_count'].every(k => /^\d+$/.test(String(d[k])) && Number.isSafeInteger(Number(d[k])))) throw Error('Invalid sales controls.')
    const net = signedCents(d.net_recorded_sales), tax = signedCents(d.tax), tips = signedCents(d.tips)
    if ([net,tax,tips].some(v => v === null) || safe(net-tax-tips) === null) throw Error('Invalid sales amounts.')
    let revenue = 0, cost = 0, saleCount = 0, correctionCount = 0
    const journals = [], products = new Map()
    for (const j of await pages('accounting.journal_entries', { from: date, to: date, product_profit_evidence: true })) {
      if (!uuid.test(String(j?.id)) || j.entry_date !== date || ids.has(j.id) || !Array.isArray(j.lines)) throw Error('Invalid journal identity.')
      ids.add(j.id)
      // The explicit POS writer (0113/0228) posts revenue, tax and tips but
      // has no movement-backed COGS pair. 0225 can adopt that journal without
      // adding cost. Do not treat it as a cost-covered automatic sale.
      if (j.source_type === 'pos.sale') throw Error('Explicit POS posting has no verified cost coverage.')
      if (!['sale','sale.return','sale.void'].includes(j.source_type)) continue
      const key = `${j.source_type}:${j.source_id}`
      if (!uuid.test(String(j.source_id)) || sources.has(key)) throw Error('Invalid sale source.')
      sources.add(key)
      let balance = 0, rev = 0, cogs = 0, inventory = 0, costLines = 0, inventoryLines = 0, revenueLines = 0, revenueAccount
      for (const line of j.lines) {
        const debit = cents(line?.debit), credit = cents(line?.credit), type = accounts.get(line?.account_code)
        if (debit === null || credit === null || !type || safe(balance += debit-credit) === null) throw Error('Invalid journal amounts.')
        const description = line.description
        if (description === 'Sales revenue' || (typeof description === 'string' && description.startsWith('Sales revenue: '))) {
          if (type !== 'revenue' || safe(rev += credit-debit) === null) throw Error('Invalid revenue posting.')
          revenueAccount ||= line.account_code
          revenueLines++
        } else if (description === 'Cost of goods sold') {
          if (type !== 'expense' || safe(cogs += debit-credit) === null) throw Error('Invalid cost posting.')
          costLines++
        } else if (description === 'Inventory relieved') {
          if (type !== 'asset' || safe(inventory += credit-debit) === null) throw Error('Invalid inventory posting.')
          inventoryLines++
        }
      }
      const sign = j.source_type === 'sale' ? 1 : -1
      if (balance || !revenueLines || costLines !== 1 || inventoryLines !== 1 || cogs !== inventory
        || rev * sign <= 0 || cogs * sign <= 0 || safe(revenue += rev) === null || safe(cost += cogs) === null) throw Error('Missing or unreconciled cost coverage.')
      if (!addProductEvidence(products, j.product_profit_evidence, rev, cogs)) productCoverage = false
      if (sign === 1) saleCount++; else correctionCount++
      journals.push({ id: j.id, date, account: revenueAccount })
    }
    if (saleCount !== Number(d.completed_sale_count) + Number(d.void_count)
      || correctionCount !== Number(d.return_count) + Number(d.void_count) || revenue !== net-tax-tips) throw Error('Sales and journal coverage disagree.')
    result.push({ date, revenue, cost, journals, products })
  }
  const baselineRevenue = average(result.slice(1).map(d => d.revenue)), baselineCost = average(result.slice(1).map(d => d.cost))
  const current = result[0]
  if (baselineRevenue === null || baselineCost === null) return null
  const currentProfit = safe(current.revenue-current.cost), baselineProfit = safe(baselineRevenue-baselineCost)
  const revenueDelta = safe(current.revenue-baselineRevenue), costDelta = safe(current.cost-baselineCost)
  if ([currentProfit,baselineProfit,revenueDelta,costDelta].some(v => v === null)) return null
  const profitDelta = safe(currentProfit-baselineProfit)
  if (profitDelta === null || safe(revenueDelta-costDelta) !== profitDelta) return null
  const total = { currentRevenue: current.revenue, currentCost: current.cost, currentProfit, baselineRevenue, baselineCost,
    baselineProfit, revenueDelta, costDelta, profitDelta }
  const productBreakdown = productCoverage ? compareProducts(result, total) : null
  return { ...total, productBreakdown, productRounding: productBreakdown ? 'largest_remainder_cents' : null,
    days: result.map(({ date, journals }) => ({ date, journals })) }
}
