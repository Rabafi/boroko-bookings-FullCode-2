import test from 'node:test'
import assert from 'node:assert/strict'
import { businessDateAt, businessDayBoundary, configuredBusinessTimezone } from '../../src/shared/businessDate.js'
import { MARKET_PROFILES, resolveMarketProfile } from '../../src/shared/marketProfiles.js'

test('night trading uses the configured cutoff across midnight and year end', () => {
  assert.equal(businessDateAt('2026-12-19T00:30:00Z', resolveMarketProfile('BWP')), '2026-12-19')
  const profile = { ...resolveMarketProfile('BWP'), cutoff: '04:00' }
  assert.equal(businessDateAt('2026-12-19T00:30:00Z', profile), '2026-12-18')
  assert.equal(businessDateAt('2026-12-19T02:00:00Z', profile), '2026-12-19')
  assert.equal(businessDateAt('2027-01-01T00:00:00Z', profile), '2026-12-31')
  assert.equal(new Date(businessDayBoundary('2026-12-19', profile)).toISOString(), '2026-12-19T02:00:00.000Z')
})

test('DST repeated cutoff uses the first occurrence and a missing cutoff is unavailable', () => {
  const profile = { timeZone: 'America/New_York', cutoff: '01:30' }
  assert.equal(new Date(businessDayBoundary('2026-11-01', profile)).toISOString(), '2026-11-01T05:30:00.000Z')
  assert.equal(businessDateAt('2026-11-01T05:15:00Z', profile), '2026-10-31')
  assert.equal(businessDateAt('2026-11-01T06:15:00Z', profile), '2026-11-01')
  assert.equal(businessDayBoundary('2026-03-08', { ...profile, cutoff: '02:30' }), null)
  assert.equal(businessDateAt('2026-03-08T12:00:00Z', { ...profile, cutoff: '02:30' }), null)
})

test('invalid dates, zones, cutoffs and offset-free timestamps fail closed', () => {
  const profile = { timeZone: 'Africa/Gaborone', cutoff: '00:00' }
  assert.equal(businessDayBoundary('2026-02-30', profile), null)
  assert.equal(businessDayBoundary('2026-12-01', { ...profile, timeZone: 'invalid' }), null)
  assert.equal(businessDayBoundary('2026-12-01', { ...profile, cutoff: '24:00' }), null)
  assert.equal(businessDateAt('2026-12-01T12:00:00', profile), null)
})

test('leap-day and previous trading dates follow the configured local cutoff', () => {
  const profile = { timeZone: 'Africa/Gaborone', cutoff: '04:00' }
  assert.equal(businessDateAt('2024-03-01T01:59:59Z', profile), '2024-02-29')
  assert.equal(businessDateAt('2024-03-01T02:00:00Z', profile), '2024-03-01')
  assert.equal(businessDayBoundary('2025-02-29', profile), null)
  assert.equal(businessDateAt('2025-03-01T01:00:00Z', profile), '2025-02-28')
})

test('each supported market uses its configured timezone and never infers a missing setting', () => {
  for (const profile of Object.values(MARKET_PROFILES)) {
    const bootstrap = { data: { business: { timezone: profile.timeZone }, settings: { timezone: { value: profile.timeZone } } } }
    assert.equal(configuredBusinessTimezone(bootstrap), profile.timeZone)
    assert.equal(businessDateAt(businessDayBoundary('2026-12-22', profile), profile), '2026-12-22')
    assert.equal(businessDateAt(businessDayBoundary('2026-12-22', profile) - 1, profile), '2026-12-21')
    assert.equal(configuredBusinessTimezone({ data: { business: bootstrap.data.business } }), null)
  }
  assert.equal(configuredBusinessTimezone({ data: { business: { timezone: 'invalid' }, settings: { timezone: { value: 'invalid' } } } }), null)
})
