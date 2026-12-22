import test from 'node:test'
import assert from 'node:assert/strict'
import { recoveryDeviceTimezone, resolveRecoveryLocalTime } from '../src/renderer/src/components/hospitality-pos/bar-local/recoveryLocalTime.js'

test('recovery converts the explicit device wall time to the correct instant', () => {
  assert.equal(typeof recoveryDeviceTimezone(), 'string')
  assert.deepEqual(resolveRecoveryLocalTime('2026-12-22T14:30', 'Africa/Gaborone'),
    { ok: true, iso: '2026-12-22T12:30:00.000Z' })
  assert.deepEqual(resolveRecoveryLocalTime('2026-12-22T14:30', 'America/New_York'),
    { ok: true, iso: '2026-12-22T19:30:00.000Z' })
  assert.deepEqual(resolveRecoveryLocalTime('2024-02-29T00:00', 'UTC'),
    { ok: true, iso: '2024-02-29T00:00:00.000Z' })
})

test('recovery refuses missing, invalid and timezone-free input', () => {
  for (const value of ['', '2026-02-30T12:00', '2026-12-22T24:00', '2026-12-22T12:00Z', '2026-12-22']) {
    assert.equal(resolveRecoveryLocalTime(value, 'UTC').ok, false, value)
  }
  for (const zone of [null, '', 'Invalid/Zone']) {
    assert.equal(resolveRecoveryLocalTime('2026-12-22T12:00', zone).ok, false)
  }
})

test('recovery rejects nonexistent and repeated wall times without silently choosing an instant', () => {
  const gap = resolveRecoveryLocalTime('2026-03-08T02:30', 'America/New_York')
  const fold = resolveRecoveryLocalTime('2026-11-01T01:30', 'America/New_York')
  assert.equal(gap.ok, false)
  assert.match(gap.error, /does not exist/)
  assert.equal(fold.ok, false)
  assert.match(fold.error, /occurs twice/)
  assert.equal(resolveRecoveryLocalTime('2026-11-01T02:30', 'America/New_York').iso, '2026-11-01T07:30:00.000Z')
  assert.equal(resolveRecoveryLocalTime('2026-10-04T02:15', 'Australia/Lord_Howe').ok, false, 'half-hour DST gap')
  assert.equal(resolveRecoveryLocalTime('2026-04-05T01:45', 'Australia/Lord_Howe').ok, false, 'half-hour DST fold')
})
