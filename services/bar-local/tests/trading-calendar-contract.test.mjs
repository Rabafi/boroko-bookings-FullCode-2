import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { getCommand, getQuery } from '@tsa-bonno/bar-contracts'

const command = getCommand('settings.trading_calendar.set')
const spec = {
  expected_version: 0, effective_from: '2026-12-30', time_zone: 'Africa/Gaborone',
  boundary_minute: 240, weekly: Array.from({ length: 7 }, () => [{ start: 480, end: 900 }]),
  exceptions: [{ date: '2026-12-31', intervals: [] }], reason: 'Reviewed hours'
}

test('calendar contract preserves bounded ordered schedules and rejects malformed changes', () => {
  assert.equal(command.capability, 'settings.manage')
  assert.equal(command.approval, null)
  assert.deepEqual(command.validate(spec), spec)
  for (const bad of [
    { ...spec, outlet_id: randomUUID() }, { ...spec, effective_from: '2026-02-30' },
    { ...spec, time_zone: 'posix/UTC' }, { ...spec, boundary_minute: 1440 },
    { ...spec, weekly: spec.weekly.slice(1) },
    { ...spec, weekly: [[{ start: 20, end: 50 }, { start: 40, end: 70 }], ...spec.weekly.slice(1)] },
    { ...spec, exceptions: [spec.exceptions[0], spec.exceptions[0]] },
    { ...spec, exceptions: [{ date: '2026-12-29', intervals: [] }] }
  ]) assert.throws(() => command.validate(bad))
})

test('calendar queries accept only scoped outlet and real business dates', () => {
  const settings = getQuery('settings.trading_calendar')
  const day = getQuery('stock.trading_calendar_day')
  const outlet_id = randomUUID()
  assert.equal(settings.capability, 'settings.manage')
  assert.equal(day.capability, 'inventory.view')
  assert.deepEqual(settings.validate({ outlet_id }), { outlet_id })
  assert.deepEqual(day.validate({ outlet_id, business_date: '2026-12-30' }), { outlet_id, business_date: '2026-12-30' })
  assert.throws(() => settings.validate({ business_date: '2026-12-30' }))
  assert.throws(() => day.validate({ business_date: '2026-02-30' }))
  assert.throws(() => day.validate({ business_date: '2026-12-30', business_id: randomUUID() }))
})
