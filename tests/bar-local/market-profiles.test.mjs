import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  MARKET_PROFILE_VERSION,
  MARKET_PROFILES,
  SUPPORTED_MARKET_CURRENCIES,
  assertSupportedMarketCurrency,
  resolveMarketProfile,
  validateMarketCombination
} from '../../src/shared/marketProfiles.js'
import { DENOMINATION_PRESETS_CENTS, moneyToCents, centsToMoney, cashOptions } from '../../src/renderer/src/components/hospitality-pos/bar-local/tenderMath.js'
import * as legacyTender from '../../legacy-pos/src/renderer/src/components/bar-local/tenderMath.js'

const read = (relative) => readFileSync(new URL(`../../${relative}`, import.meta.url), 'utf8')

test('R20 profiles are versioned and match the reviewed denomination presets', () => {
  assert.equal(MARKET_PROFILE_VERSION, 1)
  assert.deepEqual([...SUPPORTED_MARKET_CURRENCIES], ['BWP', 'ZAR', 'USD'])
  for (const profile of Object.values(MARKET_PROFILES)) {
    assert.equal(profile.version, MARKET_PROFILE_VERSION, `${profile.id} carries the profile version`)
    assert.equal(profile.minorScale, 2)
    assert.deepEqual(
      [...profile.denominationsCents],
      [...DENOMINATION_PRESETS_CENTS[profile.currency]],
      `${profile.currency} denominations stay aligned with tenderMath presets`
    )
    assert.ok(profile.timeZone.includes('/'), `${profile.currency} has an IANA time zone`)
    assert.ok(profile.businessDayCutoff, `${profile.currency} has a business-day cutoff`)
  }
  assert.equal(resolveMarketProfile('bwp').id, 'bw')
  assert.equal(resolveMarketProfile(' XXX '), null)
  assert.equal(resolveMarketProfile(''), null)
})

test('R20 unsupported combinations are refused cleanly, never reinterpreted', () => {
  assert.equal(validateMarketCombination({ currency: 'BWP', minorScale: 2, cashIncrementCents: 5 }).ok, true)
  assert.equal(validateMarketCombination({ currency: 'EUR' }).ok, false)
  assert.match(validateMarketCombination({ currency: 'EUR' }).errors[0], /Unsupported currency EUR/)
  assert.equal(validateMarketCombination({ currency: 'JPY', minorScale: 0 }).ok, false, 'scale-0 currencies are not silently enabled')
  assert.equal(validateMarketCombination({ currency: 'BWP', minorScale: 3 }).ok, false)
  assert.equal(validateMarketCombination({ currency: 'BWP', cashIncrementCents: 7 }).ok, false, 'increment must divide every denomination')
  assert.equal(validateMarketCombination({ currency: 'ZAR', cashIncrementCents: 3 }).ok, false, 'increment must divide every denomination (10c piece)')
  assert.equal(validateMarketCombination({ currency: 'USD', denominationsCents: [100, 25] }).ok, true)
  assert.equal(validateMarketCombination({ currency: 'USD', denominationsCents: [3] }).ok, false, 'unreviewed denominations are refused')
  assert.equal(assertSupportedMarketCurrency('zar').currency, 'ZAR')
  assert.throws(() => assertSupportedMarketCurrency('EUR'), /Unsupported currency EUR/)
})

test('historical minor units and tender values round-trip across clients without locale reinterpretation', () => {
  for (const cents of [0, 1, 5, 99, 100, 1234567]) {
    const recorded = centsToMoney(cents)
    assert.equal(moneyToCents(recorded), cents)
    assert.equal(legacyTender.centsToMoney(cents), recorded)
    assert.equal(legacyTender.moneyToCents(recorded), cents)
  }
  for (const text of ['12,50', '1.005', '-1', '1e3', '١٢٫٥٠']) {
    assert.equal(moneyToCents(text), null)
    assert.equal(legacyTender.moneyToCents(text), null)
  }
  for (const profile of Object.values(MARKET_PROFILES)) {
    assert.equal(validateMarketCombination({ currency: profile.currency, minorScale: 0 }).ok, false)
    assert.equal(validateMarketCombination({ currency: profile.currency, minorScale: 3 }).ok, false)
    assert.equal(validateMarketCombination({ currency: profile.currency, cashIncrementCents: profile.cashIncrementCents }).ok, true)
    const options = cashOptions(1005, profile.denominationsCents)
    assert.equal(options[0].received, 1005)
  }
})

test('R20 commissioning enforces the supported set at wizard and service boundaries', () => {
  const wizard = read('src/renderer/src/components/hospitality-pos/BarMainServerSetupWizard.jsx')
  assert.match(wizard, /assertSupportedMarketCurrency\(form\.currency\)/)
  assert.match(wizard, /SUPPORTED_MARKET_CURRENCIES\.join/)
  assert.doesNotMatch(wizard, /\['BWP', 'ZAR', 'USD'\]/, 'the hardcoded list is replaced by the shared profile set')
  const service = read('services/bar-local/src/app.ts')
  assert.match(service, /SUPPORTED_COMMISSIONING_CURRENCIES.*new Set\(\['BWP', 'ZAR', 'USD'\]\)/)
  assert.match(service, /Unsupported currency \$\{currency\}\. Supported market currencies: BWP, ZAR, USD\./)
})
