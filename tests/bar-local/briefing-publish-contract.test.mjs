import test from 'node:test'
import assert from 'node:assert/strict'
import { COMMANDS } from '@tsa-bonno/bar-contracts'

test('briefing publication binds separate accounting consent to version 2', () => {
  const validate = COMMANDS['briefing.publish'].validate
  const base = { business_date: '2026-12-21', comparison_dates: [], consent: true, calculation_version: 1 }
  assert.deepEqual(validate(base), base)
  const accounting = { ...base, calculation_version: 2, accounting_consent: true }
  assert.deepEqual(validate(accounting), accounting)
  for (const invalid of [
    { ...base, accounting_consent: true },
    { ...base, calculation_version: 2 },
    { ...accounting, accounting_consent: false },
    { ...accounting, consent: false },
    { ...accounting, calculation_version: 3 },
    { ...accounting, comparison_dates: ['2026-12-14'] },
    { ...accounting, extra: true }
  ]) assert.throws(() => validate(invalid))
})
