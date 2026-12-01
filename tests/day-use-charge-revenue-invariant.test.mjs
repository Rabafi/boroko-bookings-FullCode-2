import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDayUseReportInsights, isDayUseChargedToBooking, isDayUseRevenueProjectionEligible } from '../src/shared/dayUseReporting.js'
import {
  DAY_USE_CHARGE_PENDING,
  DAY_USE_CHARGE_POSTED,
  describeDayUseChargeMarker,
  postDayUseCharge
} from '../src/shared/dayUseCharge.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')

const dayUseSource = read('src/renderer/src/components/DayUse.jsx')
const reportsSource = read('src/main/domains/reports.js')
const pwaApiSource = read('manager-pwa/src/lib/api.js')
const reportsJsxSource = read('src/renderer/src/components/Reports.jsx')
const poolSource = read('src/main/domains/pool.js')

test('the production predicate separates the pending marker from the posted marker', () => {
  // Behavioural, using the same predicate the reporting sites use.
  assert.equal(isDayUseChargedToBooking({ payment_method: DAY_USE_CHARGE_PENDING }), false)
  assert.equal(isDayUseChargedToBooking({ payment_method: DAY_USE_CHARGE_POSTED }), true)
  assert.equal(isDayUseChargedToBooking({ payment_method: 'Cash' }), false)
  assert.equal(isDayUseChargedToBooking({}), false)
})

test('the main process uses the shared predicate in both Day Use aggregation sites', () => {
  const dashboardLine = reportsSource.split(/\r?\n/).find((line) => line.includes('poolRevenue: poolDayUse.filter('))
  assert.ok(dashboardLine, 'dashboard poolRevenue must exist')
  assert.match(dashboardLine, /isDayUseRevenueProjectionEligible\(entry\)/)
  const summaryBody = reportsSource.slice(reportsSource.indexOf('async function getPoolRevenueSummary'))
  assert.match(summaryBody, /isDayUseRevenueProjectionEligible\(row\)/)
  assert.match(summaryBody, /select\('total, payment_method, status'\)/)
  assert.match(reportsSource, /import \{ isDayUseChargedToBooking, isDayUseRevenueProjectionEligible \}/)
})

test('local Day Use revenue projection excludes cancellation and booking-charge lifecycle states', () => {
  assert.equal(isDayUseRevenueProjectionEligible({ status: 'cancelled', payment_method: 'Cash' }), false)
  assert.equal(isDayUseRevenueProjectionEligible({ status: 'reserved', payment_method: 'Charge to booking (queued)' }), false)
  assert.equal(isDayUseRevenueProjectionEligible({ status: 'checked_in', payment_method: 'Charge to booking (pending)' }), false)
  assert.equal(isDayUseRevenueProjectionEligible({ status: 'checked_in', payment_method: 'Cash', _booking_charge_state: 'voided' }), false)
  for (const state of ['pending', 'queued', 'unknown', 'uncertain', 'failed', 'voided']) {
    assert.equal(isDayUseRevenueProjectionEligible({ status: 'checked_in', payment_method: 'Cash', _booking_charge_state: state }), false, state)
  }
  assert.equal(isDayUseRevenueProjectionEligible({ status: 'completed', payment_method: 'Cash' }), true)
})

test('the PWA shares the conservative desktop Day Use projection policy', () => {
  assert.match(pwaApiSource, /import \{ isDayUseRevenueProjectionEligible \} from '@shared\/dayUseReporting'/)
  assert.match(pwaApiSource, /dayUseRevenue: dayUse\s*\.filter\(isDayUseRevenueProjectionEligible\)/)
  assert.match(pwaApiSource, /poolRevenue: poolDayUse\s*\.filter\(isDayUseRevenueProjectionEligible\)/)
})

test('the renderer uses the shared predicate', () => {
  assert.match(reportsJsxSource, /buildDayUseReportInsights\(dayUseEntries\)/)
})

test('report details use the same ownership policy for activity, resource, extras and balances', () => {
  const base = { template_name: 'Activity', resource_name: 'Asset', status: 'completed', total: 100, balance_due: 60, deposit_amount: 40, payment_method: 'Cash', extras: [{ name: 'Extra', quantity: 2, unit_price: 5 }] }
  const rows = [
    { ...base, id: 'cash' }, { ...base, id: 'cancelled', status: 'cancelled' },
    { ...base, id: 'booking', payment_method: 'Charge to booking' },
    ...['pending', 'queued', 'unknown', 'failed', 'voided'].map(state => ({ ...base, id: state, _booking_charge_state: state }))
  ]
  const result = buildDayUseReportInsights(rows)
  assert.equal(result.templates[0].revenue, 100)
  assert.equal(result.resources[0].revenue, 100)
  assert.equal(result.extras[0].revenue, 10)
  assert.equal(result.templates[0].count, 7, 'cancelled visit is absent from operational counts')
  assert.deepEqual(result.balances.map(row => row.id), ['cash'])
  assert.equal(result.balances[0].balance, 60)
  assert.equal(result.templates[0].revenue, base.total, 'value projection must not relabel the deposit as cash revenue')
})

test('the internal pending marker is displayed as a human label', () => {
  assert.equal(describeDayUseChargeMarker(DAY_USE_CHARGE_PENDING), 'Charge to booking — pending')
  assert.equal(describeDayUseChargeMarker(DAY_USE_CHARGE_POSTED), 'Charge to booking')
  assert.equal(describeDayUseChargeMarker('Cash'), 'Cash')
  assert.match(dayUseSource, /describeDayUseChargeMarker\(entry\.payment_method\)/)
  assert.match(dayUseSource, /describeDayUseChargeMarker\(slipEntry\.payment_method\)/)
})

// ------------------------------------------------------------------ charge flow

function makeDeps(overrides = {}) {
  const calls = { addCharge: [], updatePaymentMethod: [], markOutcome: [] }
  return {
    calls,
    deps: {
      addCharge: async (bookingId, data) => { calls.addCharge.push([bookingId, data]); return { success: true } },
      updatePaymentMethod: async (entryId, method) => { calls.updatePaymentMethod.push([entryId, method]); return { success: true } },
      markOutcome: async (entryId, options) => { calls.markOutcome.push([entryId, options]); return { success: true } },
      ...overrides
    }
  }
}

const request = {
  entryId: 'entry-1',
  bookingId: 'booking-1',
  bookingNumber: 'INV-0001',
  total: 450,
  activityName: 'Kayaking',
  date: '2026-11-10',
  guestName: 'Kagiso',
  chargePosted: false
}

test('charge posts, then the entry marker flips', async () => {
  const { calls, deps } = makeDeps()
  const outcome = await postDayUseCharge(request, deps)
  assert.equal(outcome.status, 'posted')
  assert.equal(outcome.chargePosted, true)
  assert.equal(calls.addCharge.length, 1)
  assert.equal(calls.addCharge[0][1].idempotency_key, 'dayuse-charge:entry-1')
  assert.equal(calls.addCharge[0][1].depends_on, 'dayuse-entry-1')
  assert.equal(calls.addCharge[0][1].category, 'Activities')
  assert.equal(calls.addCharge[0][1].quantity, 1)
  assert.equal(calls.addCharge[0][1].unit_price, 450)
  assert.equal(calls.addCharge[0][1].outlet_id, null)
  assert.equal(calls.updatePaymentMethod.length, 1)
  assert.equal(calls.updatePaymentMethod[0][1], DAY_USE_CHARGE_POSTED)
})

test('charge resolves but the entry marker update fails -> entry-update-failed, retry skips charges.add', async () => {
  const { calls, deps } = makeDeps({
    updatePaymentMethod: async (entryId, method) => { calls.updatePaymentMethod.push([entryId, method]); throw new Error('network down') }
  })
  const outcome = await postDayUseCharge(request, deps)
  assert.equal(outcome.status, 'entry-update-failed')
  assert.equal(outcome.chargePosted, true)
  assert.match(outcome.message, /Charge posted to booking INV-0001/)
  assert.match(outcome.message, /will not post the charge again/)

  const retry = await postDayUseCharge({ ...request, chargePosted: true }, deps)
  assert.equal(retry.status, 'entry-update-failed')
  assert.equal(calls.addCharge.length, 1, 'the charge must not be posted twice')
})

test('a thrown charge request is uncertain and retry reuses the same key', async () => {
  const { calls, deps } = makeDeps({
    addCharge: async (bookingId, data) => { calls.addCharge.push([bookingId, data]); throw new Error('booking ledger refused') }
  })
  const outcome = await postDayUseCharge(request, deps)
  assert.equal(outcome.status, 'charge-unknown')
  assert.equal(outcome.chargePosted, false)
  assert.match(outcome.message, /may have posted/)
  assert.match(outcome.message, /keep this entry pending/)

  await postDayUseCharge(request, deps)
  assert.equal(calls.addCharge.length, 2)
  assert.equal(calls.addCharge[0][1].idempotency_key, calls.addCharge[1][1].idempotency_key)
  assert.equal(calls.addCharge[1][1].idempotency_key, 'dayuse-charge:entry-1')
  assert.equal(calls.updatePaymentMethod.length, 0, 'a failed charge must not flip the entry marker')
})

test('the intent marker failing before dispatch stops the charge from being sent', async () => {
  const { calls, deps } = makeDeps({
    markOutcome: async () => { throw new Error('local cache write failed') }
  })
  const outcome = await postDayUseCharge(request, deps)
  assert.equal(outcome.status, 'intent-not-recorded')
  assert.equal(outcome.chargePosted, false)
  assert.equal(calls.addCharge.length, 0, 'an unrecorded intent must never reach the ledger')
  assert.equal(calls.updatePaymentMethod.length, 0, 'a failed intent must not flip the entry marker')
})

test('the success marker failing after the charge posted is still treated as posted', async () => {
  let calls = 0
  const { calls: recorded, deps } = makeDeps({
    markOutcome: async () => {
      calls += 1
      // The intent checkpoint (first) succeeds; the post-charge checkpoint
      // (second and third) fails.
      if (calls > 1) throw new Error('local cache write failed')
    }
  })
  const outcome = await postDayUseCharge(request, deps)
  assert.equal(outcome.status, 'posted')
  assert.equal(outcome.chargePosted, true)
  assert.equal(recorded.addCharge.length, 1)
  assert.equal(recorded.updatePaymentMethod.length, 1)
})

test('no amount_paid or payment_status is written anywhere in Day Use', () => {
  assert.doesNotMatch(dayUseSource, /amount_paid\s*[:=]/)
  assert.doesNotMatch(dayUseSource, /payment_status\s*[:=]/)
  assert.doesNotMatch(poolSource, /amount_paid\s*[:=]/)
  assert.doesNotMatch(poolSource, /payment_status\s*[:=]/)
})

test('the settle modal never starts on the internal pending marker', () => {
  assert.match(dayUseSource, /stored\.toLowerCase\(\) !== CHARGE_TO_BOOKING_PENDING_PAYMENT\.toLowerCase\(\) \? stored : 'Cash'/)
})
