import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')

const dayUseSource = read('src/renderer/src/components/DayUse.jsx')
const chargeSource = read('src/shared/dayUseCharge.js')
const preloadSource = read('src/preload/index.js')
const reportsSource = read('src/main/domains/reports.js')
const pwaApiSource = read('manager-pwa/src/lib/api.js')
const reportsJsxSource = read('src/renderer/src/components/Reports.jsx')

test('charge to booking is a real Day Use payment option', () => {
  assert.match(dayUseSource, /const CHARGE_TO_BOOKING_PAYMENT = DAY_USE_CHARGE_POSTED/)
  assert.match(dayUseSource, /<option value=\{CHARGE_TO_BOOKING_PAYMENT\}>/)
  // the shared payment constants are untouched
  const paymentConstants = read('src/renderer/src/constants/paymentMethods.js')
  assert.doesNotMatch(paymentConstants, /Charge to booking/)
})

test('the booking picker exists and only offers confirmed or checked-in bookings', () => {
  assert.match(dayUseSource, /bookingSearch/)
  assert.match(dayUseSource, /b\.status !== 'confirmed' && b\.status !== 'checked_in'/)
  assert.match(dayUseSource, /Select a booking to charge this to\./)
})

test('the charge posts through the charges API with the required arguments', () => {
  assert.match(chargeSource, /await deps\.addCharge\(bookingId, intent\)/)
  // The envelope is built once and reused verbatim on every retry.
  assert.match(chargeSource, /category: 'Activities'/)
  assert.match(chargeSource, /quantity: 1/)
  assert.match(chargeSource, /unit_price: total/)
  assert.match(chargeSource, /outlet_id: null/)
  assert.match(dayUseSource, /addCharge: \(bookingId, data\) => window\.api\.charges\.add\(bookingId, data\)/)
})

test('idempotency_key uses dayuse-charge: and the entry id', () => {
  assert.match(chargeSource, /idempotency_key: `dayuse-charge:\$\{entryId\}`/)
})

test('depends_on is dayuse-<entryId>', () => {
  assert.match(chargeSource, /depends_on: `dayuse-\$\{entryId\}`/)
})

test('the folio-ledger bookings API is not used for day-use charges', () => {
  assert.doesNotMatch(dayUseSource, /window\.api\.bookings\.addCharge/)
})

test('the charge runs after the day-use entry is created', () => {
  const saveStart = dayUseSource.indexOf('const handleSave = async (event) => {')
  assert.ok(saveStart >= 0, 'handleSave must exist')
  const saveEnd = dayUseSource.indexOf('const handleDelete', saveStart)
  const saveBody = dayUseSource.slice(saveStart, saveEnd > 0 ? saveEnd : undefined)
  const addIndex = saveBody.indexOf('await window.api.dayuse.add(')
  const chargeIndex = saveBody.indexOf('await runDayUseCharge(')
  assert.ok(addIndex >= 0, 'entry creation must exist')
  assert.ok(chargeIndex >= 0, 'charge call must exist')
  assert.ok(addIndex < chargeIndex, 'the entry must be created before the charge is posted')
})

test('a failed charge keeps the entry and offers a retry', () => {
  assert.match(chargeSource, /Entry saved, but the booking charge did not post\. Check Bookings → Charges/)
  assert.match(dayUseSource, /retryUnresolvedCharge/)
  assert.match(dayUseSource, /markOutcome: \(entryId, options\) => window\.api\.dayuse\.markChargeOutcome\(entryId, options\)/)
  // the failure state is recorded on the local marker, never as an RPC column
  assert.match(chargeSource, /state: 'failed'/)
})

test('the booking reference is recorded once on the entry', () => {
  assert.match(dayUseSource, /bookingNumber/)
  assert.match(dayUseSource, /markChargeOutcome/)
})

test('Day Use code contains no amount_paid or payment_status writes', () => {
  assert.doesNotMatch(dayUseSource, /amount_paid\s*[:=]/)
  assert.doesNotMatch(dayUseSource, /payment_status\s*[:=]/)
})

test('every reporting site excludes charge-to-booking entries from money totals', () => {
  assert.match(reportsSource, /isDayUseChargedToBooking/)
  assert.match(pwaApiSource, /isDayUseRevenueProjectionEligible/)
  assert.match(reportsJsxSource, /buildDayUseReportInsights/)
  // the dashboard sum must be filtered too
  const dashboardLine = reportsSource.split(/\r?\n/).find((line) => line.includes('poolRevenue: poolDayUse.filter('))
  assert.ok(dashboardLine, 'dashboard poolRevenue must exist')
  assert.match(dashboardLine, /isDayUseChargedToBooking/)
})

test('the preload exposes the charges API and the day-use charge marker', () => {
  assert.match(preloadSource, /charges: \{/)
  assert.match(preloadSource, /add: \(bookingId, data\) => invoke\('charges:add'/)
  assert.match(preloadSource, /markChargeOutcome:/)
  assert.match(preloadSource, /updatePaymentMethod:/)
  assert.match(preloadSource, /getPendingCharges:/)
})

test('the PWA Day Use page still has no create/check-in call', () => {
  const src = read('manager-pwa/src/pages/DayUse.jsx')
  assert.doesNotMatch(src, /addPoolDayUse|createDayUse|checkIn/i)
})
