import test from 'node:test'
import assert from 'node:assert/strict'
import { suggestDrillTarget, validateDrillTarget } from '../../services/bar-local/src/operations/recoveryDrillTarget.ts'

const NOW = Date.parse('2026-12-13T12:00:00.000Z')

test('drill target must be one explicit past instant with an offset', () => {
  assert.equal(validateDrillTarget('2026-12-13T10:30:00+02:00', null, NOW).ok, true)
  assert.equal(validateDrillTarget('2026-12-13T08:30:00.123Z', null, NOW).ok, true)

  const future = validateDrillTarget('2026-12-13T13:00:00Z', null, NOW)
  assert.equal(future.ok, false)
  assert.match(future.reason, /future/)

  for (const bad of ['2026-12-13T10:30:00', '2026-12-13 10:30:00', 'not-a-time', '', 42, null, undefined]) {
    const result = validateDrillTarget(bad, null, NOW)
    assert.equal(result.ok, false, String(bad))
    assert.match(result.reason, /timezone offset|not a real/)
  }
})

test('drill target earlier than the base is refused; the base instant itself is allowed', () => {
  const base = '2026-12-13T06:00:00.000Z'
  const before = validateDrillTarget('2026-12-13T05:59:59.000Z', base, NOW)
  assert.equal(before.ok, false)
  assert.match(before.reason, /earlier than the chosen recovery base/)
  assert.equal(validateDrillTarget(base, base, NOW).ok, true, 'base instant needs no WAL replay')
  assert.equal(validateDrillTarget('2026-12-13T07:00:00.000Z', base, NOW).ok, true)
  // An unverified base instant cannot establish a safe lower boundary.
  assert.equal(validateDrillTarget('2026-12-13T07:00:00.000Z', 'not-a-date', NOW).ok, false)
})

test('drill boundaries preserve microseconds and reject invalid calendar dates', () => {
  const base = '2026-12-13T06:00:00.123456Z'
  assert.equal(validateDrillTarget('2026-12-13T08:00:00.123455+02:00', base, NOW).ok, false)
  assert.equal(validateDrillTarget('2026-12-13T08:00:00.123456+02:00', base, NOW).ok, true)
  assert.equal(validateDrillTarget('2026-12-13T06:00:00.123457Z', base, NOW).ok, true)
  assert.equal(validateDrillTarget('2026-12-13T12:00:00.000001Z', null, NOW).ok, false)
  for (const value of ['2026-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '2026-12-13T24:00:00Z', '2026-12-13T00:00:00+24:00']) {
    assert.equal(validateDrillTarget(value, null, NOW).ok, false, value)
  }
  assert.equal(validateDrillTarget('2024-02-29T00:00:00Z', null, NOW).ok, true)
})

const pkg = (id, created_at, overrides = {}) => ({
  id, created_at, authenticated: true, database_matches_current: true, ...overrides,
})

test('suggestion picks the newest eligible base inside healthy WAL coverage', () => {
  const packages = [
    pkg('base-old', '2026-12-12T06:00:00.000Z'),
    pkg('base-new', '2026-12-13T06:00:00.000Z'),
    pkg('base-unauth', '2026-12-13T09:00:00.000Z', { authenticated: false }),
    pkg('base-otherdb', '2026-12-13T10:00:00.000Z', { database_matches_current: false }),
  ]
  const suggestion = suggestDrillTarget({
    packages,
    archive: { enabled: true, available: true, last_archived_time: '2026-12-13T11:30:00.000Z', last_failed_time: null, failed_count: 0 },
  }, NOW)
  assert.equal(suggestion.base_id, 'base-new')
  assert.equal(suggestion.target_time, '2026-12-13T11:30:00.000Z')
  assert.match(suggestion.basis, /drill is the proof/)
})

test('suggestion falls back to the base instant without healthy WAL, and to null without an eligible base', () => {
  const packages = [pkg('base-1', '2026-12-13T06:00:00.000Z')]
  const noArchive = suggestDrillTarget({ packages, archive: null }, NOW)
  assert.equal(noArchive.target_time, '2026-12-13T06:00:00.000Z')
  const failedWal = suggestDrillTarget({
    packages,
    archive: { enabled: true, available: true, last_archived_time: '2026-12-13T11:30:00.000Z', last_failed_time: '2026-12-13T11:00:00.000Z', failed_count: 2 },
  }, NOW)
  assert.equal(failedWal.target_time, '2026-12-13T06:00:00.000Z', 'failed archiving never suggests a WAL target')
  assert.equal(suggestDrillTarget({ packages: [pkg('x', '2026-12-13T06:00:00.000Z', { authenticated: false })], archive: null }, NOW), null)
  assert.equal(suggestDrillTarget({ packages: [], archive: null }, NOW), null)
  // A base from the future is not eligible yet.
  assert.equal(suggestDrillTarget({ packages: [pkg('future', '2026-12-14T06:00:00.000Z')], archive: null }, NOW), null)
})

test('suggestions retain the exact authenticated base and archive instants', () => {
  const base = '2026-12-13T06:00:00.123456Z'
  const archived = '2026-12-13T07:00:00.987654Z'
  const packages = [pkg('older', '2026-12-13T06:00:00.123455Z'), pkg('newer', base)]
  const fallback = suggestDrillTarget({ packages, archive: null }, NOW)
  assert.equal(fallback.base_id, 'newer')
  assert.equal(fallback.target_time, base)
  assert.equal(validateDrillTarget(fallback.target_time, base, NOW).ok, true)
  const wal = suggestDrillTarget({ packages, archive: { enabled: true, last_archived_time: archived, failed_count: 0 } }, NOW)
  assert.equal(wal.target_time, archived)
})
