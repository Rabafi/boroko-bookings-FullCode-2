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
function average(values) {
  const sum = values.reduce((n, v) => n + BigInt(v), 0n), count = BigInt(values.length)
  const magnitude = ((sum < 0n ? -sum : sum) + count / 2n) / count
  return safe(Number(sum < 0n ? -magnitude : magnitude))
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
    for (let i = 0; i < 3; i++) {
      const r = await read(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
      if (!Array.isArray(r.data) || typeof r.pagination?.has_more !== 'boolean') throw Error('Incomplete profit evidence.')
      rows.push(...r.data)
      if (!r.pagination.has_more) return rows
      cursor = r.pagination.next_cursor
      if (!cursor || cursors.has(cursor) || !r.data.length) break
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
  for (const date of dates) {
    const control = await read('reports.sales_controls', { from: date, to: date })
    const d = control.data
    if (control.pagination?.has_more !== false || d?.dataset_complete !== true || d.from !== date || d.to !== date
      || !['completed_sale_count','return_count','void_count'].every(k => /^\d+$/.test(String(d[k])) && Number.isSafeInteger(Number(d[k])))) throw Error('Invalid sales controls.')
    const signed = v => String(v).startsWith('-') ? (cents(String(v).slice(1)) === null ? null : -cents(String(v).slice(1))) : cents(v)
    const net = signed(d.net_recorded_sales), tax = signed(d.tax), tips = signed(d.tips)
    if ([net,tax,tips].some(v => v === null) || safe(net-tax-tips) === null) throw Error('Invalid sales amounts.')
    let revenue = 0, cost = 0, saleCount = 0, correctionCount = 0
    const journals = []
    for (const j of await pages('accounting.journal_entries', { from: date, to: date })) {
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
      if (sign === 1) saleCount++; else correctionCount++
      journals.push({ id: j.id, date, account: revenueAccount })
    }
    if (saleCount !== Number(d.completed_sale_count) + Number(d.void_count)
      || correctionCount !== Number(d.return_count) + Number(d.void_count) || revenue !== net-tax-tips) throw Error('Sales and journal coverage disagree.')
    result.push({ date, revenue, cost, journals })
  }
  const baselineRevenue = average(result.slice(1).map(d => d.revenue)), baselineCost = average(result.slice(1).map(d => d.cost))
  const current = result[0]
  if (baselineRevenue === null || baselineCost === null) return null
  const currentProfit = safe(current.revenue-current.cost), baselineProfit = safe(baselineRevenue-baselineCost)
  const revenueDelta = safe(current.revenue-baselineRevenue), costDelta = safe(current.cost-baselineCost)
  if ([currentProfit,baselineProfit,revenueDelta,costDelta].some(v => v === null)) return null
  const profitDelta = safe(currentProfit-baselineProfit)
  if (profitDelta === null || safe(revenueDelta-costDelta) !== profitDelta) return null
  return { currentRevenue: current.revenue, currentCost: current.cost, currentProfit, baselineRevenue, baselineCost,
    baselineProfit, revenueDelta, costDelta, profitDelta, days: result.map(({ date, journals }) => ({ date, journals })) }
}
