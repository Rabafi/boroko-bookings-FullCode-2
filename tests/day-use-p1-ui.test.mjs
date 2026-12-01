import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')

const dayUseSource = read('src/renderer/src/components/DayUse.jsx')
const reportsSource = read('src/main/domains/reports.js')
const poolSource = read('src/main/domains/pool.js')

test('Activity Setup exposes one session limit, minimum people and age', () => {
  assert.match(dayUseSource, /Maximum people per session/)
  assert.match(dayUseSource, /Minimum people for this activity to run/)
  assert.match(dayUseSource, /Minimum age \(advisory only\)/)
  assert.match(dayUseSource, /capacity_per_slot/)
  assert.match(dayUseSource, /min_participants/)
  assert.match(dayUseSource, /max_participants/)
  assert.match(dayUseSource, /min_age/)
})

test('Activity Setup exposes closed dates and resources needed editors', () => {
  assert.match(dayUseSource, /Closed dates/)
  assert.match(dayUseSource, /closed_dates/)
  assert.match(dayUseSource, /Resources needed/)
  assert.match(dayUseSource, /resource_needs/)
  assert.match(dayUseSource, /Add resource/)
})

test('the activity card summary shows session limit, minimum, age, closed dates and needs', () => {
  assert.match(dayUseSource, /No session limit/)
  assert.match(dayUseSource, /Maximum \$\{effectiveDayUseSessionLimit\(template\)\} people per session/)
  assert.match(dayUseSource, /closed \$\{\(template\.closed_dates/)
  assert.match(dayUseSource, /planning requirements: \$\{\(template\.resource_needs/)
})

test('a segmented control switches Desk, Daily Schedule and Guest List', () => {
  assert.match(dayUseSource, /'desk', 'schedule', 'guestlist'/)
  assert.match(dayUseSource, /'Desk' : v === 'schedule' \? 'Daily Schedule' : 'Guest List'/)
  assert.match(dayUseSource, /Daily Schedule/)
  assert.match(dayUseSource, /Guest List/)
})

test('the Daily Schedule groups by activity and time slot', () => {
  assert.match(dayUseSource, /scheduleActivities/)
  assert.match(dayUseSource, /Any time/)
  assert.match(dayUseSource, /remaining/)
  assert.match(dayUseSource, /Below the minimum of/)
  assert.match(dayUseSource, /Planning requirements only \(not reserved\):/)
  assert.match(dayUseSource, /No activities yet\. Open Activity Setup to create your first activity\./)
  // cancelled entries are excluded from the booked count
  assert.match(dayUseSource, /normalizeDayUseStatus\(entry\.status\) !== 'cancelled'/)
})

test('the Guest List has filters, party counts, totals and a print action', () => {
  assert.match(dayUseSource, /guestListActivity/)
  assert.match(dayUseSource, /guestListSlot/)
  assert.match(dayUseSource, /All activities/)
  assert.match(dayUseSource, /All time slots/)
  assert.match(dayUseSource, /total guests/)
  assert.match(dayUseSource, /No guests booked for this date\./)
  assert.match(dayUseSource, /window\.api\.receipts\.printCurrent/)
})

test('group fast entry is present and stores the group name in notes', () => {
  assert.match(dayUseSource, /Single or Group/)
  assert.match(dayUseSource, /Group name \(optional\)/)
  assert.match(dayUseSource, /Group: \$\{groupName\.trim\(\)\}/)
  // the stored Group: line is read back for display
  assert.match(dayUseSource, /groupNameFromNotes/)
})

test('there is no Edit control that could create a second row', () => {
  // Full entry edit is deferred: the existing update_pool_day_use RPC only
  // supports status, payment_method and settle_balance, so there is no edit
  // button that could call dayuse.add for an existing id.
  assert.doesNotMatch(dayUseSource, /openEdit/)
  assert.doesNotMatch(dayUseSource, /onClick=\{\(\) => openEdit/)
  // an add must never carry an old id
  assert.match(dayUseSource, /id: undefined,/)
})

test('charge to booking uses the real charges API with the required args', () => {
  const chargeSource = read('src/shared/dayUseCharge.js')
  assert.match(dayUseSource, /const CHARGE_TO_BOOKING_PAYMENT = DAY_USE_CHARGE_POSTED/)
  assert.match(dayUseSource, /window\.api\.charges\.add\(/)
  assert.match(chargeSource, /category: 'Activities'/)
  assert.match(chargeSource, /quantity: 1/)
  assert.match(chargeSource, /outlet_id: null/)
  assert.match(chargeSource, /idempotency_key: `dayuse-charge:\$\{entryId\}`/)
  assert.match(chargeSource, /depends_on: `dayuse-\$\{entryId\}`/)
  // the old folio-ledger API must not be used
  assert.doesNotMatch(dayUseSource, /window\.api\.bookings\.addCharge/)
})

test('the booking picker only offers confirmed or checked-in bookings', () => {
  assert.match(dayUseSource, /b\.status !== 'confirmed' && b\.status !== 'checked_in'/)
  assert.match(dayUseSource, /Select a booking to charge this to\./)
})

test('a failed charge keeps the entry and offers a retry with the same key', () => {
  const chargeSource = read('src/shared/dayUseCharge.js')
  assert.match(chargeSource, /Entry saved, but the booking charge did not post\. Check Bookings → Charges/)
  assert.match(dayUseSource, /retryUnresolvedCharge/)
  assert.match(dayUseSource, /markChargeOutcome/)
})

test('the capacityUnverified notice is visible to the operator', () => {
  assert.match(dayUseSource, /capacityUnverified/)
  assert.match(dayUseSource, /Capacity could not be checked offline\. This entry will sync when the connection returns\./)
  // the notice must be rendered at page level, not only inside the form
  const bannerIndex = dayUseSource.indexOf('Capacity could not be checked offline.')
  const formIndex = dayUseSource.indexOf('{showForm && (')
  assert.ok(bannerIndex >= 0 && formIndex >= 0)
  assert.ok(bannerIndex < formIndex, 'the capacity notice must be rendered before the entry form')
})

test('the charge failure banner and Retry are rendered at page level', () => {
  const chargeSource = read('src/shared/dayUseCharge.js')
  assert.match(chargeSource, /Entry saved, but the booking charge did not post\. Check Bookings → Charges/)
  assert.match(dayUseSource, /retryUnresolvedCharge/)
  assert.match(dayUseSource, /markChargeOutcome/)
  const bannerIndex = dayUseSource.indexOf('{unresolvedCharges.length > 0 && (')
  const formIndex = dayUseSource.indexOf('{showForm && (')
  assert.ok(bannerIndex >= 0 && formIndex >= 0)
  assert.ok(bannerIndex < formIndex, 'the charge failure banner must be rendered before the entry form')
})

test('a pending charge is counted once: the entry stays on the pending marker until the charge posts', () => {
  assert.match(dayUseSource, /const CHARGE_TO_BOOKING_PENDING_PAYMENT = DAY_USE_CHARGE_PENDING/)
  assert.match(dayUseSource, /payment_method: chargeToBooking \? CHARGE_TO_BOOKING_PENDING_PAYMENT/)
  // after the charge posts, the entry is switched to the posted marker
  assert.match(dayUseSource, /updatePaymentMethod: \(entryId, method\) => window\.api\.dayuse\.updatePaymentMethod\(entryId, method\)/)
  // the unresolved list is rebuilt from the durable markers after every attempt
  assert.match(dayUseSource, /await refreshUnresolvedCharges\(\)/)
})

test('retry reuses the same idempotency key and records the booking number', () => {
  const chargeSource = read('src/shared/dayUseCharge.js')
  assert.match(chargeSource, /idempotency_key: `dayuse-charge:\$\{entryId\}`/)
  assert.match(dayUseSource, /markOutcome: \(entryId, options\) => window\.api\.dayuse\.markChargeOutcome\(entryId, options\)/)
  assert.match(dayUseSource, /bookingNumber: charge\.bookingNumber/)
  assert.match(dayUseSource, /markOutcome: \(entryId, options\) => window\.api\.dayuse\.markChargeOutcome\(entryId, options\)/)
  assert.match(dayUseSource, /bookingNumber: charge\.bookingNumber/)
})

test('the Guest List prints through the printable-report target and hides the app chrome', () => {
  assert.match(dayUseSource, /id="printable-report"/)
  // chrome is excluded from print
  assert.match(dayUseSource, /no-print">\s*<label htmlFor="dayuse-view-date"/)
  assert.match(dayUseSource, /grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 mb-6 no-print/)
  // the money cards are outside the printable target
  const printableIndex = dayUseSource.indexOf('id="printable-report"')
  const moneyIndex = dayUseSource.indexOf('grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 mb-6 no-print')
  assert.ok(printableIndex > 0 && moneyIndex > 0)
  assert.ok(moneyIndex < printableIndex, 'the money cards must be outside the printable target')
})

test('the Daily Schedule shows configured closed activities and the right empty states', () => {
  assert.match(dayUseSource, /activeTemplates\.map\(\(t\) => t\.name\)/)
  assert.match(dayUseSource, /Closed — \{activity\.closedReason\}/)
  assert.match(dayUseSource, /No bookings for this date\./)
  assert.match(dayUseSource, /No activities yet\. Open Activity Setup to create your first activity\./)
})

test('remaining places are shown for the selected activity and slot', () => {
  assert.match(dayUseSource, /places remain for this time slot/)
})

test('the entry form no longer renders a legacy Activity Type select', () => {
  assert.doesNotMatch(dayUseSource, /Activity Type/)
  assert.doesNotMatch(dayUseSource, /ACTIVITY_OPTIONS/)
  assert.doesNotMatch(dayUseSource, /handleActivityChange/)
  assert.doesNotMatch(dayUseSource, /Facility chill/)
})

test('the dashboard poolRevenue excludes charge-to-booking entries', () => {
  const dashboardLine = reportsSource.split(/\r?\n/).find((line) => line.includes('poolRevenue: poolDayUse.filter('));
  assert.ok(dashboardLine, 'dashboard poolRevenue must exist')
  assert.match(dashboardLine, /isDayUseChargedToBooking/)
})

test('the main process sends the rule snapshot and rejects archived activities', () => {
  assert.match(poolSource, /activity_rules/)
  assert.match(poolSource, /archived/)
})
