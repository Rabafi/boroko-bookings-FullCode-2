import test from 'node:test'
import assert from 'node:assert/strict'
import { MARKET_PROFILES, resolveMarketProfile, validateMarketCombination } from '../../src/shared/marketProfiles.js'

test('market profiles reject coerced and unreviewed monetary configuration', () => {
  for (const currency of [['BWP'], { toString: () => 'BWP' }, 123, null]) {
    assert.equal(resolveMarketProfile(currency), null)
    assert.equal(validateMarketCombination({ currency }).ok, false)
  }
  for (const profile of Object.values(MARKET_PROFILES)) {
    const currency = profile.currency
    assert.equal(validateMarketCombination({ currency }).ok, true)
    assert.equal(validateMarketCombination({ currency, minorScale: profile.minorScale,
      cashIncrementCents: profile.cashIncrementCents, denominationsCents: [...profile.denominationsCents] }).ok, true)
    for (const minorScale of [String(profile.minorScale), null, false, 1, 3]) {
      assert.equal(validateMarketCombination({ currency, minorScale }).ok, false)
    }
    for (const cashIncrementCents of [String(profile.cashIncrementCents), null, false, 0, 1.5]) {
      assert.equal(validateMarketCombination({ currency, cashIncrementCents }).ok, false)
    }
    for (const denominationsCents of [null, '100', {}, [100, 100], [0], ['100'], [3]]) {
      assert.equal(validateMarketCombination({ currency, denominationsCents }).ok, false)
    }
    assert.equal(validateMarketCombination({ currency, denominationsCents: [] }).ok, true,
      'no presets permits manual count entry')
  }
  assert.equal(validateMarketCombination({ currency: 'BWP', cashIncrementCents: 1 }).ok, false,
    'a divisor of all denominations is still an unreviewed increment')
  assert.equal(validateMarketCombination({ currency: 'ZAR', cashIncrementCents: 5 }).ok, false)
})
