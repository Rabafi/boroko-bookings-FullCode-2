import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateDayUseSlotRules, evaluateDayUseRules } from '../src/shared/dayUseConfig.js'

test('capacity reached exactly -> allowed', () => {
  const t = { name: 'A', capacity_per_slot: 4 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 2, children: 0 }, { bookedGuests: 2 })
  assert.equal(r.errors.length, 0)
})

test('capacity exceeded -> blocked', () => {
  const t = { name: 'A', capacity_per_slot: 4 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 3, children: 0 }, { bookedGuests: 2 })
  assert.ok(r.errors.length > 0)
})

test('empty slot can be filled exactly to capacity', () => {
  const t = { name: 'A', capacity_per_slot: 4 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 4, children: 0 }, { bookedGuests: 0 })
  assert.equal(r.errors.length, 0)
})

test('capacity 0 -> unlimited', () => {
  const t = { name: 'A', capacity_per_slot: 0 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 100, children: 0 }, { bookedGuests: 0 })
  assert.equal(r.errors.length, 0)
})

test('minimum not reached -> clear activity run warning', () => {
  const t = { name: 'A', min_participants: 4 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 2, children: 0 }, { bookedGuests: 0 })
  assert.ok(r.warnings.some((w) => /people are needed for this activity session to run/i.test(w)))
})

test('max and capacity both set -> lower wins', () => {
  const t = { name: 'A', capacity_per_slot: 10, max_participants: 4 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 3, children: 0 }, { bookedGuests: 2 })
  assert.ok(r.errors.length > 0)
  assert.ok(r.errors.some((e) => /allows up to 4 people/.test(e)))
})

test('max only -> slot limit, exact fill allowed', () => {
  const t = { name: 'A', max_participants: 4 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 4, children: 0 }, { bookedGuests: 0 })
  assert.equal(r.errors.length, 0)
})

test('error states requested guests, remaining places and slot', () => {
  const t = { name: 'A', capacity_per_slot: 4 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 3, children: 0, start_time: '09:00' }, { bookedGuests: 2 })
  assert.ok(r.errors.some((e) => /Requested 3 people/.test(e)))
  assert.ok(r.errors.some((e) => /only 2 place/.test(e)))
  assert.ok(r.errors.some((e) => /09:00/.test(e)))
})

test('closed date blocks', () => {
  const t = { name: 'A', closed_dates: ['2026-11-10'] }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 1, children: 0 }, { bookedGuests: 0 })
  assert.ok(r.errors.some((e) => /closed/i.test(e)))
})

test('season blocks', () => {
  const t = { name: 'A', season_start: '2026-12-01', season_end: '2026-12-31' }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 1, children: 0 }, { bookedGuests: 0 })
  assert.ok(r.errors.some((e) => /only available/i.test(e)))
})

test('open day allowed', () => {
  const t = { name: 'A', operating_days: [0,1,2,3,4,5,6] }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 1, children: 0 }, { bookedGuests: 0 })
  assert.equal(r.errors.length, 0)
})

test('missing start time groups as one slot and exact fill is allowed', () => {
  const t = { name: 'A', capacity_per_slot: 4 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 2, children: 0, start_time: '' }, { bookedGuests: 2 })
  assert.equal(r.errors.length, 0)
})

test('minimum age stays a warning', () => {
  const t = { name: 'A', min_age: 12 }
  const r = evaluateDayUseSlotRules(t, { date: '2026-11-10', adults: 1, children: 1 }, { bookedGuests: 0 })
  assert.ok(r.warnings.some((w) => /12\+/i.test(w)))
  assert.equal(r.errors.length, 0)
})
