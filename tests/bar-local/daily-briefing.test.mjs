import test from 'node:test'
import assert from 'node:assert/strict'
import { briefingReportDate, loadDailySalesBriefing, loadBriefingWeekdayComparison, loadReviewedBriefingCashDifference } from '../../src/renderer/src/components/hospitality-pos/bar-local/dailyBriefing.js'

const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'device', role: 'manager' }
const expected = { businessId: 'business', outletId: 'outlet', actorStaffId: 'staff' }
const envelope = (data, extra = {}) => ({ complete: true, unavailable: [], pagination: { has_more: false },
  scope, snapshot_watermark: 12, as_of: '2026-01-01T12:00:00Z', data, ...extra })
const totals = { dataset_complete: true, from: '2025-12-31', to: '2025-12-31', gross_sales: '30.00',
  returns: '40.00', net_recorded_sales: '-10.00', tax: '-1.00', tips: '0.00', completed_sale_count: 2,
  comparison_coverage: { version: 1, closed: true, shift_count: 2, elapsed_microseconds: '28800000000',
    timezone: 'Africa/Gaborone', windows: [['28800000000', '57600000000']] } }
const query = async (name, filters) => {
  if (name === 'bootstrap') return envelope({ business: { id: 'business', currency: 'BWP', timezone: 'Africa/Gaborone' },
    settings: { timezone: { value: 'Africa/Gaborone', version: 2 }, currency: { value: 'BWP', version: 2 } } })
  assert.equal(name, 'reports.sales_controls')
  if (!filters || !Object.keys(filters).length) return envelope({ dataset_complete: true, to: '2026-01-01' })
  assert.deepEqual(filters, { from: '2025-12-31', to: '2025-12-31' })
  return envelope(totals)
}

test('reviewed cash differences require a complete, scoped and independently reviewed close', async () => {
  const briefing = { businessDate: '2025-12-31', scope, watermark: 12 }
  const close = { projection_complete: true, business_id: 'business', outlet_id: 'outlet',
    business_date: briefing.businessDate, snapshot_watermark: 12, report_state: 'manager_reviews_complete',
    cash_model: 'personal', counts: { pending_manager_reviews: 0, missing_personal_cashups: 0,
      open_shifts: 0, unattributed_shared_cash: 0, cashups: 1 },
    cashups: [{ cashup_id: 'count', status: 'approved', independent_review: true,
      counted_cash: '9.50', expected_cash: '10.00', variance: '-0.50' }] }
  const read = async (change = x => x) => loadReviewedBriefingCashDifference(async (name, filters) => {
    assert.equal(name, 'reports.cashup')
    assert.deepEqual(filters, { from: briefing.businessDate, to: briefing.businessDate })
    return change(envelope({ close_of_night: close }))
  }, briefing)
  assert.deepEqual(await read(), { differenceCents: -50, count: 1 })
  for (const change of [
    r => ({ ...r, snapshot_watermark: 13 }),
    r => ({ ...r, scope: { ...scope, actor_staff_id: 'other' } }),
    r => ({ ...r, complete: false }),
    r => ({ ...r, data: { close_of_night: { ...close, business_date: '2026-01-01' } } }),
    r => ({ ...r, data: { close_of_night: { ...close, counts: { ...close.counts, missing_personal_cashups: 1 } } } }),
    r => ({ ...r, data: { close_of_night: { ...close, cashups: [{ ...close.cashups[0], independent_review: false }] } } }),
    r => ({ ...r, data: { close_of_night: { ...close, cashups: [{ ...close.cashups[0], counted_cash: null }] } } }),
    r => ({ ...r, data: { close_of_night: { ...close, cashups: [{ ...close.cashups[0], variance: '0.00' }] } } })
  ]) assert.equal(await read(change), null)
  const shared = { ...close, cash_model: 'shared_drawer', counts: { ...close.counts,
    drawer_periods: 1, drawer_original_boundaries_unavailable: 0 },
    drawer_periods: [{ ...close.cashups[0], period_id: 'period' }] }
  assert.deepEqual(await loadReviewedBriefingCashDifference(async () => envelope({ close_of_night: shared }), briefing),
    { differenceCents: -50, count: 1 })
  assert.equal(await loadReviewedBriefingCashDifference(() => { throw Error('must not read') }, briefing, () => false), null)
})

test('briefing report links accept only an actual calendar date', () => {
  assert.equal(briefingReportDate('?briefingDate=2025-12-31'), '2025-12-31')
  for (const value of ['2025-02-30', 'invalid', '2025-12-31%27', '']) {
    assert.equal(briefingReportDate('?briefingDate=' + value), null)
  }
})

test('briefing uses the authority business date and retains negative net sales', async () => {
  const model = await loadDailySalesBriefing(query, expected)
  assert.equal(model.businessDate, '2025-12-31')
  assert.equal(model.amounts.net_recorded_sales, -1000)
  assert.equal(model.averageCents, 1500)
})

test('zero completed sales has no average', async () => {
  const model = await loadDailySalesBriefing(async (name, filters) => {
    if (filters?.from) return envelope({ ...totals, gross_sales: 0, returns: 0, net_recorded_sales: 0, completed_sale_count: 0 })
    return query(name, filters)
  }, expected)
  assert.equal(model.averageCents, null)
})

test('briefing uses supported currency profiles without changing recorded amounts', async () => {
  for (const [currency, timezone] of [['BWP', 'Africa/Gaborone'], ['ZAR', 'Africa/Johannesburg'], ['USD', 'America/New_York']]) {
    const model = await loadDailySalesBriefing(async (name, filters) => {
      const result = await query(name, filters)
      return name === 'bootstrap' ? { ...result, data: { business: { id: 'business', currency, timezone },
        settings: { timezone: { value: timezone, version: 2 }, currency: { value: currency, version: 2 } } } } : result
    }, expected)
    assert.equal(model.currency, currency)
    assert.equal(model.amounts.net_recorded_sales, -1000)
  }
  await assert.rejects(loadDailySalesBriefing(async () => envelope({
    business: { id: 'business', currency: 'EUR', timezone: 'Africa/Gaborone' }
  }), expected), /currency or timezone/)
})

test('briefing refuses changed scope, watermark, incomplete totals and superseded sessions', async () => {
  await assert.rejects(loadDailySalesBriefing(query, { ...expected, outletId: 'other' }), /scope changed/)
  await assert.rejects(loadDailySalesBriefing(async (name, filters) => {
    const result = await query(name, filters)
    return filters?.from ? { ...result, snapshot_watermark: 13 } : result
  }, expected), /Sales changed/)
  await assert.rejects(loadDailySalesBriefing(async (name, filters) => {
    const result = await query(name, filters)
    return filters?.from ? { ...result, data: { ...totals, net_recorded_sales: '99.00' } } : result
  }, expected), /invalid sales total/)
  await assert.rejects(loadDailySalesBriefing(query, expected, () => false), /session changed/)
  await assert.rejects(loadDailySalesBriefing(async (name, filters) => {
    const result = await query(name, filters)
    return name === 'bootstrap' ? { ...result, data: { ...result.data, settings: { timezone: { value: 'UTC' } } } } : result
  }, expected), /currency or timezone/)
})

test('four comparable weekdays require fresh identical scope, configuration and watermark', async () => {
  const briefing = await loadDailySalesBriefing(query, expected)
  const now = Date.parse('2026-01-01T12:00:00Z')
  const dates = ['2025-12-24', '2025-12-17', '2025-12-10', '2025-12-03']
  let reads = 0
  const compare = (change = result => result, values = ['300.00', '400.00', '400.00', '500.00']) =>
    loadBriefingWeekdayComparison(async (name, filters) => {
      if (name === 'bootstrap') return change(await query(name, filters), name)
      const date = filters.from, index = dates.indexOf(date); reads++
      assert.equal(filters.to, date)
      const amount = values[index] ?? '0'
      return change(envelope({ dataset_complete: true, from: date, to: date, gross_sales: amount,
        returns: '0', net_recorded_sales: amount, completed_sale_count: amount === '0' ? 0 : 1,
        comparison_coverage: totals.comparison_coverage }), name)
    }, briefing, () => true, now)
  const result = await compare()
  assert.deepEqual(result, { days: dates.map((date, i) => ({ date, netCents: [30000, 40000, 40000, 50000][i] })),
    medianCents: 40000, deltaCents: -41000, percentBps: -10250 })
  assert.equal(reads, 4)
  for (const change of [
    (r, n) => n === 'bootstrap' ? { ...r, data: { ...r.data, settings: { ...r.data.settings, timezone: { value: 'Africa/Gaborone', version: 3 } } } } : r,
    (r, n) => n !== 'bootstrap' ? { ...r, snapshot_watermark: 13 } : r,
    (r, n) => n !== 'bootstrap' ? { ...r, scope: { ...scope, device_id: 'other' } } : r,
    (r, n) => n !== 'bootstrap' ? { ...r, scope: { ...scope, role: 'owner' } } : r,
    (r, n) => n !== 'bootstrap' ? { ...r, as_of: '2025-12-31T12:00:00Z' } : r,
    (r, n) => n !== 'bootstrap' ? { ...r, data: { ...r.data, dataset_complete: false } } : r,
    (r, n) => n === 'bootstrap' ? { ...r, data: { ...r.data, settings: { ...r.data.settings, currency: { value: 'USD', version: 2 } } } } : r
  ]) assert.equal(await compare(change), null)
  assert.equal(await compare(undefined, ['0', '0', '0', '0']), null)
  assert.equal(await compare(undefined, ['0.20', '0.30', '0.40', '0.50']).then(r => r.percentBps), null)
  assert.equal(await compare((r, n) => n !== 'bootstrap' ? { ...r, data: { ...r.data,
    comparison_coverage: { ...totals.comparison_coverage, windows: [['32400000000', '61200000000']] } } } : r), null)
  assert.equal(await loadBriefingWeekdayComparison(() => { throw Error('unexpected') }, { ...briefing, closedCoverage: null }, () => true, now), null)
  assert.equal(await loadBriefingWeekdayComparison(() => { throw Error('unexpected') }, briefing, () => false, now), null)
  assert.equal(await loadBriefingWeekdayComparison(() => { throw Error('unexpected') }, briefing, () => true, now + 600000), null)
})
