import test from 'node:test'
import assert from 'node:assert/strict'
import { loadBriefingExpenseComparison } from '../../src/shared/dailyExpenseBriefing.js'

const id = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const scope = { business_id: id(1), outlet_id: id(2), actor_staff_id: id(3), device_id: id(4), role: 'manager' }
const dates = ['2026-12-21', '2026-12-14', '2026-12-07', '2026-11-30', '2026-11-23']
const briefing = { scope, watermark: 10, businessDate: dates[0], comparisonBasis: {}, closedCoverage: 'verified',
  comparison: { days: dates.slice(1).map(date => ({ date })) } }
const envelope = data => ({ data, complete: true, unavailable: [], pagination: { has_more: false },
  scope, snapshot_watermark: 10, as_of: new Date().toISOString() })
const query = async (name, filters) => {
  if (name === 'accounting.accounts.list') return envelope([{ account_code: '6100', name: 'Utilities', type: 'expense', active: true }])
  if (name === 'expense.get') {
    const index = dates.findIndex((_, i) => filters.expense_id === id(20 + i))
    return envelope({ expense_id: filters.expense_id, expense_date: dates[index], expense_account_code: '6100', amount: index === 0 ? '280.00' : '400.00',
      journal_entry_id: id(10 + index), reversal_journal_entry_id: index === 0 ? id(50) : null,
      status: index === 0 ? 'voided' : 'posted' })
  }
  assert.equal(name, 'accounting.journal_entries')
  assert.equal(filters.from, filters.to)
  const index = dates.indexOf(filters.from), amount = index === 0 ? '280.00' : '400.00'
  return envelope([{ id: id(10 + index), entry_date: dates[index], source_type: 'expense', source_id: id(20 + index),
    lines: [{ account_code: '6100', debit: amount, credit: '0.00' }, { account_code: '1000', debit: '0.00', credit: amount }] }])
}

test('posted expense source journals reconcile to accounts and comparable weekday means', async () => {
  const changes = await loadBriefingExpenseComparison(query, briefing)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].currentCents, 28000)
  assert.equal(changes[0].meanCents, 40000)
  assert.equal(changes[0].deltaCents, -12000)
  assert.equal(changes[0].percentBps, -3000)
  assert.equal(changes[0].sources.length, 5)
})

test('expense evidence refuses changed scope, stale pages, incomplete pagination and unbalanced journals', async () => {
  for (const mutate of [
    r => ({ ...r, scope: { ...scope, role: 'other' } }),
    r => ({ ...r, snapshot_watermark: 11 }),
    r => ({ ...r, as_of: '2000-01-01T00:00:00Z' }),
    r => ({ ...r, pagination: { has_more: true, next_cursor: 'repeated' } }),
    r => ({ ...r, data: [{ ...r.data[0], lines: [{ account_code: '6100', debit: '3', credit: '0' }, { account_code: '1000', debit: '0', credit: '2' }] }] })
  ]) {
    await assert.rejects(loadBriefingExpenseComparison(async (name, filters) => {
      const result = await query(name, filters)
      return name === 'accounting.journal_entries' ? mutate(result) : result
    }, briefing))
  }
  assert.equal(await loadBriefingExpenseComparison(() => { throw Error('unexpected') }, { ...briefing, comparison: null }), null)
})

test('voids reduce posted expense activity and non-expense journals are excluded', async () => {
  const changes = await loadBriefingExpenseComparison(async (name, filters) => {
    const result = await query(name, filters)
    if (name !== 'accounting.journal_entries' || filters.from !== dates[0]) return result
    result.data.push({ id: id(50), entry_date: dates[0], source_type: 'expense.void', source_id: id(20),
      lines: [{ account_code: '6100', debit: '0', credit: '280' }, { account_code: '1000', debit: '280', credit: '0' }] })
    result.data.push({ id: id(51), entry_date: dates[0], source_type: 'manual.approved', source_id: id(52),
      lines: [{ account_code: '6100', debit: '100', credit: '0' }, { account_code: '1000', debit: '0', credit: '100' }] })
    return result
  }, briefing)
  assert.equal(changes[0].currentCents, 0)
  assert.equal(changes[0].deltaCents, -40000)
  assert.equal(changes[0].sources.length, 6)
})

test('inactive accounts retain historical explanations, and missing accounts fail closed', async () => {
  const changes = await loadBriefingExpenseComparison(async (name, filters) => {
    const result = await query(name, filters)
    if (name === 'accounting.accounts.list') {
      assert.equal(filters.include_inactive, true)
      result.data[0].active = false
    }
    return result
  }, briefing)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].active, false)
  assert.equal(changes[0].meanCents, 40000)
  await assert.rejects(loadBriefingExpenseComparison(async (name, filters) => {
    const result = await query(name, filters)
    if (name === 'accounting.accounts.list') result.data = []
    return result
  }, briefing))
})

test('zero or negative comparable baselines retain amounts without a percentage', async () => {
  for (const negative of [false, true]) {
    const changes = await loadBriefingExpenseComparison(async (name, filters) => {
      const result = await query(name, filters)
      if (name === 'accounting.journal_entries' && filters.from !== dates[0]) {
        if (!negative) result.data = []
        else {
          result.data[0].source_type = 'expense.void'
          for (const line of result.data[0].lines) [line.debit, line.credit] = [line.credit, line.debit]
        }
      }
      if (negative && name === 'expense.get' && result.data.expense_date !== dates[0]) {
        result.data.status = 'voided'; result.data.reversal_journal_entry_id = result.data.journal_entry_id
      }
      return result
    }, briefing)
    assert.equal(changes.length, 1)
    assert.equal(changes[0].meanCents, negative ? -40000 : 0)
    assert.equal(changes[0].deltaCents, negative ? 68000 : 28000)
    assert.equal(changes[0].percentBps, null)
  }
})

test('uses the mean of all four complete days and rounds half cents away from zero', async () => {
  const amounts = ['300.00', '100.00', '100.00', '100.00', '500.02']
  const changes = await loadBriefingExpenseComparison(async (name, filters) => {
    const result = await query(name, filters)
    if (name === 'expense.get') {
      const index = dates.findIndex((_, i) => filters.expense_id === id(20 + i))
      result.data.amount = amounts[index]
    } else if (name === 'accounting.journal_entries') {
      const index = dates.indexOf(filters.from)
      result.data[0].lines[0].debit = amounts[index]
      result.data[0].lines[1].credit = amounts[index]
    }
    return result
  }, briefing)
  assert.equal(changes[0].meanCents, 20001)
  assert.equal(changes[0].deltaCents, 9999)
  assert.equal(changes[0].percentBps, 4999)
})

test('continues past 600 scoped journals and bounds concurrent document reads', async () => {
  let inFlight = 0, maxInFlight = 0, documents = 0
  const count = 601
  const changes = await loadBriefingExpenseComparison(async (name, filters) => {
    if (name === 'accounting.accounts.list') return query(name, filters)
    if (name === 'expense.get') {
      const n = Number(filters.expense_id.slice(-12)) - 2000
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); documents++
      await new Promise(resolve => setImmediate(resolve))
      inFlight--
      return envelope({ expense_id: filters.expense_id, expense_date: dates[0], expense_account_code: '6100',
        amount: '1.00', journal_entry_id: id(1000 + n), reversal_journal_entry_id: null, status: 'posted' })
    }
    assert.equal(name, 'accounting.journal_entries')
    if (filters.from !== dates[0]) return envelope([])
    const start = Number(filters.cursor || 0), end = Math.min(start + 200, count)
    const result = envelope(Array.from({ length: end - start }, (_, i) => ({
      id: id(1000 + start + i), entry_date: dates[0], source_type: 'expense', source_id: id(2000 + start + i),
      lines: [{ account_code: '6100', debit: '1.00', credit: '0' }, { account_code: '1000', debit: '0', credit: '1.00' }]
    })))
    result.pagination = { has_more: end < count, next_cursor: String(end) }
    return result
  }, briefing)
  assert.equal(changes[0].currentCents, 60100)
  assert.equal(changes[0].meanCents, 0)
  assert.equal(changes[0].percentBps, null)
  assert.equal(documents, count)
  assert.ok(maxInFlight <= 4 && maxInFlight > 1)
})

test('expense source identity, amount and journal link must reconcile', async () => {
  for (const field of ['expense_id', 'expense_account_code', 'amount', 'journal_entry_id']) {
    await assert.rejects(loadBriefingExpenseComparison(async (name, filters) => {
      const result = await query(name, filters)
      if (name === 'expense.get') result.data[field] = field === 'amount' ? '1.00' : 'wrong'
      return result
    }, briefing))
  }
})
