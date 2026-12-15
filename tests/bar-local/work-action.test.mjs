import test from 'node:test'
import assert from 'node:assert/strict'
import { deriveWorkAction, deriveSurfaceWorkAction } from '../../src/renderer/src/components/hospitality-pos/bar-local/workAction.js'

const base = {
  authorityReachable: true, sessionVerified: true, unresolvedMine: false, canTrade: true,
  cashModel: 'personal_bank', attendanceRequired: false,
  attendanceState: 'verified-none', shiftState: 'verified-none', drawerState: 'verified-none',
  openTabCount: 0
}

test('lock and reconnect precede everything else', () => {
  assert.equal(deriveWorkAction({ ...base, authorityReachable: false }).action, 'reconnect')
  assert.equal(deriveWorkAction({ ...base, sessionVerified: false }).action, 'lock')
  assert.equal(deriveWorkAction({}).action, 'lock')
})

test('unresolved previous work beats entry actions', () => {
  assert.equal(deriveWorkAction({ ...base, unresolvedMine: true, attendanceState: 'verified-open' }).action, 'check-previous')
})

test('no trading permission is an explicit none with blocker', () => {
  const decision = deriveWorkAction({ ...base, canTrade: false })
  assert.equal(decision.action, 'none')
  assert.deepEqual(decision.blockers, ['no-trading-permission'])
})

test('attendance open without shift offers start-selling (the stranded form case)', () => {
  const decision = deriveWorkAction({ ...base, attendanceState: 'verified-open' })
  assert.equal(decision.action, 'start-selling')
})

test('neither open: start-work, with staged clock-in only when required', () => {
  assert.equal(deriveWorkAction(base).action, 'start-work')
  assert.equal(deriveWorkAction(base).attendanceAction, null)
  const required = deriveWorkAction({ ...base, attendanceRequired: true })
  assert.equal(required.action, 'start-work')
  assert.equal(required.attendanceAction, 'clock-in-then-start')
})

test('open shift resumes selling; missing attendance is offered separately', () => {
  const decision = deriveWorkAction({ ...base, shiftState: 'verified-open', attendanceRequired: true })
  assert.equal(decision.action, 'resume-selling')
  assert.equal(decision.attendanceAction, 'clock-in-offered')
})

test('failed reads are check-status, never conflated with verified-none', () => {
  assert.equal(deriveWorkAction({ ...base, shiftState: 'failed' }).action, 'check-status')
  assert.deepEqual(deriveWorkAction({ ...base, shiftState: 'failed' }).failedSections, ['shift'])
  const attFailed = deriveWorkAction({ ...base, attendanceState: 'failed' })
  assert.equal(attFailed.action, 'check-status')
  assert.deepEqual(attFailed.failedSections, ['attendance'])
  assert.equal(deriveWorkAction({ ...base, attendanceState: 'unknown' }).action, 'check-status')
})

test('failed attendance read does not block resuming a verified open shift', () => {
  const decision = deriveWorkAction({ ...base, shiftState: 'verified-open', attendanceState: 'failed' })
  assert.equal(decision.action, 'resume-selling')
  assert.deepEqual(decision.failedSections, ['attendance'])
})

test('rejected shared drawer period routes to recount resolution', () => {
  const decision = deriveWorkAction({ ...base, cashModel: 'shared_drawer', drawerState: 'verified-rejected' })
  assert.equal(decision.action, 'resolve-recount')
})

test('unknown cash model blocks entry but not resume', () => {
  assert.equal(deriveWorkAction({ ...base, cashModel: null }).action, 'check-status')
  assert.equal(deriveWorkAction({ ...base, cashModel: null, shiftState: 'verified-open' }).action, 'resume-selling')
})

test('R05 surfaces agree on one decision; trading surfaces route start-work to My Shift', () => {
  const scenarios = [
    { ...base },
    { ...base, attendanceState: 'verified-open' },
    { ...base, shiftState: 'verified-open', attendanceRequired: true },
    { ...base, shiftState: 'failed' },
    { ...base, unresolvedMine: true },
    { ...base, authorityReachable: false }
  ]
  for (const snapshot of scenarios) {
    const expected = deriveWorkAction(snapshot)
    for (const surface of ['my-shift', 'team', 'till', 'sell']) {
      const view = deriveSurfaceWorkAction(snapshot, surface)
      assert.equal(view.action, expected.action, `${surface} shares the decision`)
      assert.deepEqual(view.finishBlockers, expected.finishBlockers)
      if (surface === 'till' || surface === 'sell') {
        if (expected.action === 'start-work') {
          assert.equal(view.primaryAction, 'start-from-my-shift')
          assert.equal(view.blocked, true)
        } else if (expected.action === 'resume-selling' || expected.action === 'start-selling') {
          assert.equal(view.primaryAction, 'sell')
          assert.equal(view.blocked, false)
        }
      } else {
        assert.equal(view.primaryAction, expected.action)
        assert.equal(view.blocked, false)
      }
    }
  }
  // Unknown surfaces fall back to my-shift rather than inventing a decision.
  assert.equal(deriveSurfaceWorkAction(base, 'bogus').surface, 'my-shift')
  // Attendance-only (no drawer action needed): one action, no float prompt.
  const attendanceOnly = deriveSurfaceWorkAction({ ...base, attendanceState: 'verified-open' }, 'sell')
  assert.equal(attendanceOnly.primaryAction, 'sell')
})

test('finish blockers keep their fixed order', () => {
  const decision = deriveWorkAction({
    ...base, shiftState: 'verified-open', attendanceState: 'verified-open',
    unresolvedPayment: true, basketUnsettled: true, openTabCount: 2, returnedPending: true
  })
  assert.deepEqual(decision.finishBlockers, [
    'unresolved-payment', 'unsettled-basket', 'open-tabs', 'returned-count', 'handover-with-attendance'
  ])
})
