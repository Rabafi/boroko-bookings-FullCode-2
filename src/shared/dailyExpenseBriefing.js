// Posted expense-document journals only. Other expense-account postings
// (payroll, COGS and manual journals) are outside this explanation.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CODE = /^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/
const scopeKey = scope => JSON.stringify(['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role'].map(k => scope?.[k]))
function cents(value) {
  const text = String(value ?? '')
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null
}
const safe = value => Number.isSafeInteger(value) ? value : null

// Read bounded complete ledger pages. Every page must belong to the same
// authorized scope and committed watermark as the sales briefing.
export async function loadBriefingExpenseComparison(query, briefing, isCurrent = () => true) {
  if (!isCurrent() || !briefing?.comparison?.days || briefing.comparison.days.length !== 4
    || !briefing.comparisonBasis || !briefing.closedCoverage) return null
  const dates = [briefing.businessDate, ...briefing.comparison.days.map(day => day.date)]
  if (new Set(dates).size !== 5 || dates.some(date => typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))) return null
  const verifiedPage = async (name, filters) => {
    const result = await query(name, filters)
    const age = Date.now() - Date.parse(result?.as_of)
    if (!isCurrent() || result?.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length
      || !Number.isFinite(age) || age < -30000 || age > 300000
      || scopeKey(result.scope) !== scopeKey(briefing.scope) || result.snapshot_watermark !== briefing.watermark) {
      throw new Error('The expense evidence is incomplete or changed.')
    }
    return result
  }
  const pages = async (name, filters) => {
    const rows = [], cursors = new Set()
    let cursor
    // Continue only while every page carries the same authorized scope and
    // committed watermark. The cursor and identity checks below fail closed
    // on a changing or incomplete result. Bound work away from trading.
    for (let page = 0; page < 32; page++) {
      if (!isCurrent()) throw new Error('Briefing session changed.')
      const result = await verifiedPage(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
      if (!Array.isArray(result.data) || typeof result.pagination?.has_more !== 'boolean') {
        throw new Error('The expense evidence is incomplete or changed.')
      }
      rows.push(...result.data)
      if (!result.pagination.has_more) return rows
      cursor = result.pagination.next_cursor
      if (!cursor || cursors.has(cursor) || !result.data.length) break
      cursors.add(cursor)
    }
    throw new Error('The expense evidence exceeds the safe page limit.')
  }
  const accounts = new Map()
  // Previously posted documents can refer to accounts that have since been
  // deactivated. Include those accounts so their history is not treated as zero.
  for (const row of await pages('accounting.accounts.list', { type: 'expense', include_inactive: true })) {
    if (!row || !CODE.test(String(row.account_code)) || typeof row.name !== 'string' || !row.name || row.name.length > 160
      || row.type !== 'expense' || typeof row.active !== 'boolean' || accounts.has(row.account_code)) throw new Error('Invalid expense account evidence.')
    accounts.set(row.account_code, { code: row.account_code, name: row.name, active: row.active, amounts: new Map(), sources: [] })
  }
  const journalIds = new Set(), sourceKeys = new Set()
  for (const date of dates) {
    for (const entry of await pages('accounting.journal_entries', { from: date, to: date })) {
      if (!entry || !UUID.test(String(entry.id)) || entry.entry_date !== date || journalIds.has(entry.id)
        || !Array.isArray(entry.lines) || entry.lines.length < 2) throw new Error('Invalid journal evidence.')
      journalIds.add(entry.id)
      let debit = 0, credit = 0
      const byAccount = new Map()
      for (const line of entry.lines) {
        const d = cents(line?.debit), c = cents(line?.credit)
        if (!line || !CODE.test(String(line.account_code)) || d === null || c === null
          || safe(debit += d) === null || safe(credit += c) === null) throw new Error('Invalid journal amounts.')
        if (accounts.has(line.account_code)) {
          const amount = safe((byAccount.get(line.account_code) || 0) + d - c)
          if (amount === null) throw new Error('Expense amount exceeds safe limits.')
          byAccount.set(line.account_code, amount)
        }
      }
      if (debit !== credit) throw new Error('An unbalanced journal prevents comparison.')
      if (!['expense', 'expense.void'].includes(entry.source_type)) continue
      const sourceKey = entry.source_type + ':' + entry.source_id
      if (!UUID.test(String(entry.source_id)) || sourceKeys.has(sourceKey)) throw new Error('Invalid expense source identity.')
      sourceKeys.add(sourceKey)
      if (byAccount.size !== 1) throw new Error('The expense posting must have one verified expense account.')
      for (const [code, amount] of byAccount) {
        if (safe(amount) === null || (entry.source_type === 'expense' ? amount <= 0 : amount >= 0)) throw new Error('Invalid expense posting.')
        const account = accounts.get(code)
        const next = safe((account.amounts.get(date) || 0) + amount)
        if (next === null) throw new Error('Expense amount exceeds safe limits.')
        account.amounts.set(date, next)
        account.sources.push({ date, journalId: entry.id, expenseId: entry.source_id, amountCents: amount })
      }
    }
  }
  const sources = [...accounts.values()].flatMap(account => account.sources.map(source => ({ ...source, code: account.code })))
  if (sources.length > 6400) throw new Error('Expense source verification exceeds the safe limit.')
  const documents = new Map()
  // Bound concurrent service reads and reuse the original document for a
  // posting and its reversal. Every response is still independently scoped.
  let nextSource = 0, verificationFailed = false
  async function verifySource(source) {
    if (!documents.has(source.expenseId)) {
      documents.set(source.expenseId, verifiedPage('expense.get', { expense_id: source.expenseId }).then(result => {
        if (result.pagination?.has_more !== false || !result.data || result.data.expense_id !== source.expenseId) {
          throw new Error('The expense document could not be verified.')
        }
        return result.data
      }))
    }
    const doc = await documents.get(source.expenseId)
    const amount = cents(doc.amount)
    if (doc.expense_account_code !== source.code || amount === null || amount !== Math.abs(source.amountCents)
      || (source.amountCents > 0 && doc.expense_date !== source.date)
      || (source.amountCents > 0 ? doc.journal_entry_id : doc.reversal_journal_entry_id) !== source.journalId
      || (source.amountCents < 0 && doc.status !== 'voided') || !['posted', 'voided'].includes(doc.status)) {
      throw new Error('The expense document does not reconcile to its posted journal.')
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, sources.length) }, async () => {
    while (!verificationFailed && nextSource < sources.length) {
      try {
        if (!isCurrent()) throw new Error('Briefing session changed.')
        const source = sources[nextSource++]
        await verifySource(source)
      } catch (error) {
        verificationFailed = true
        throw error
      }
    }
  }))
  const changes = []
  for (const account of accounts.values()) {
    // A deactivated account remains part of the historical ledger.
    const current = account.amounts.get(dates[0]) || 0
    const sum = dates.slice(1).reduce((total, date) => total + BigInt(account.amounts.get(date) || 0), 0n)
    // Round the mean of the four complete comparable totals half away from zero.
    const magnitude = sum < 0n ? -sum : sum
    const mean = safe(Number((sum < 0n ? -1n : 1n) * ((magnitude + 2n) / 4n)))
    const delta = mean === null ? null : safe(current - mean)
    if (mean === null || delta === null || delta === 0) continue
    let percentBps = null
    if (mean > 0) {
      const numerator = BigInt(delta) * 10000n, denominator = BigInt(mean)
      const magnitude = numerator < 0n ? -numerator : numerator
      const rounded = (magnitude + denominator / 2n) / denominator
      percentBps = safe(Number(numerator < 0n ? -rounded : rounded))
    }
    changes.push({ code: account.code, name: account.name, active: account.active, currentCents: current, meanCents: mean,
      deltaCents: delta, percentBps, dates, sources: account.sources })
  }
  return changes.sort((a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents) || a.code.localeCompare(b.code)).slice(0, 3)
}
