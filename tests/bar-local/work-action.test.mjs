import test from 'node:test'
import assert from 'node:assert/strict'
import { deriveWorkAction, deriveSurfaceWorkAction, buildWorkSnapshot, attendanceStateFromOpenRows } from '../../src/renderer/src/components/hospitality-pos/bar-local/workAction.js'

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

test('buildWorkSnapshot returns a snapshot only from verified evidence', () => {
  const evidence = {
    authorityReachable: true, sessionVerified: true, unresolvedMine: false, canTrade: true,
    cashModel: 'personal_bank', attendanceRequired: true,
    attendanceState: 'verified-open', shiftState: 'verified-none', drawerState: 'verified-none',
    openTabCount: 0
  }
  const snapshot = buildWorkSnapshot(evidence, 'till')
  assert.deepEqual(snapshot, {
    authorityReachable: true, sessionVerified: true, unresolvedMine: false, canTrade: true,
    cashModel: 'personal_bank', attendanceRequired: true,
    attendanceState: 'verified-open', shiftState: 'verified-none', drawerState: 'verified-none',
    unresolvedPayment: false, basketUnsettled: false, openTabCount: 0, returnedPending: false
  })
  assert.equal(deriveWorkAction(snapshot).action, 'start-selling')
  // The builder never mutates or aliases the caller's evidence object.
  assert.notEqual(snapshot, evidence)
  assert.deepEqual(evidence.attendanceState, 'verified-open')
})

test('buildWorkSnapshot omits the mount (null) instead of guessing gating fields', () => {
  const good = {
    authorityReachable: true, sessionVerified: true, unresolvedMine: false, canTrade: true,
    attendanceState: 'verified-none', shiftState: 'verified-none'
  }
  for (const broken of [
    null, undefined, 'snapshot',
    { ...good, authorityReachable: undefined },
    { ...good, authorityReachable: 'true' },
    { ...good, sessionVerified: undefined },
    { ...good, sessionVerified: 1 },
    { ...good, canTrade: undefined },
    { ...good, canTrade: 'yes' },
    { ...good, attendanceState: undefined },
    { ...good, attendanceState: 'open' },
    { ...good, shiftState: undefined },
    { ...good, shiftState: 'closed' },
    { ...good, cashModel: 'drawer' },
    { ...good, drawerState: 'open' },
    { ...good, attendanceRequired: 'required' },
    { ...good, openTabCount: -1 }
  ]) {
    assert.equal(buildWorkSnapshot(broken, 'till'), null, JSON.stringify(broken))
  }
  // Explicit verified-false and explicit unknown/failed are honest evidence,
  // not guesses, and pass through untouched.
  const honest = buildWorkSnapshot({ ...good, canTrade: false, attendanceState: 'unknown', shiftState: 'failed' }, 'till')
  assert.equal(honest.canTrade, false)
  assert.equal(honest.attendanceState, 'unknown')
  assert.equal(honest.shiftState, 'failed')
  assert.equal(deriveWorkAction(honest).action, 'none')
})

test('buildWorkSnapshot defaults only honest unknowns, never verified values', () => {
  const snapshot = buildWorkSnapshot({
    authorityReachable: true, sessionVerified: true, unresolvedMine: false, canTrade: true,
    attendanceState: 'verified-none', shiftState: 'verified-none'
  }, 'my-shift')
  assert.equal(snapshot.cashModel, null)
  assert.equal(snapshot.drawerState, 'unknown')
  assert.equal(snapshot.attendanceRequired, false)
  assert.equal(snapshot.openTabCount, 0)
})

test('unresolvedMine is required except on Team, which never asserts it', () => {
  const good = {
    authorityReachable: true, sessionVerified: true, canTrade: true,
    attendanceState: 'verified-none', shiftState: 'unknown'
  }
  for (const surface of ['my-shift', 'till', 'sell']) {
    assert.equal(buildWorkSnapshot(good, surface), null, `${surface} requires unresolvedMine`)
    assert.equal(buildWorkSnapshot({ ...good, unresolvedMine: 'no' }, surface), null)
  }
  const team = buildWorkSnapshot(good, 'team')
  assert.notEqual(team, null)
  assert.equal('unresolvedMine' in team, false, 'Team omits the Till-unresolved field entirely')
  assert.equal(buildWorkSnapshot({ ...good, unresolvedMine: 'no' }, 'team'), null)
  const teamWithEvidence = buildWorkSnapshot({ ...good, unresolvedMine: true }, 'team')
  assert.equal(teamWithEvidence.unresolvedMine, true, 'a genuine verified boolean is preserved if a future read provides it')
})

test('attendanceStateFromOpenRows reads only an actor row from a verified load', () => {
  const rows = [{ staff_user_id: 'a' }, { staff_id: 'b' }]
  assert.equal(attendanceStateFromOpenRows(rows, 'a', true), 'verified-open')
  assert.equal(attendanceStateFromOpenRows(rows, 'b', true), 'verified-open')
  assert.equal(attendanceStateFromOpenRows(rows, 'c', true), 'verified-none')
  assert.equal(attendanceStateFromOpenRows([], 'a', true), 'verified-none')
  assert.equal(attendanceStateFromOpenRows(rows, 'a', false), 'unknown')
  assert.equal(attendanceStateFromOpenRows(rows, 'a', undefined), 'unknown')
  assert.equal(attendanceStateFromOpenRows(null, 'a', true), 'unknown')
  assert.equal(attendanceStateFromOpenRows(rows, '', true), 'unknown')
  assert.equal(attendanceStateFromOpenRows(rows, undefined, true), 'unknown')
})

test('builder-built Till/Sell snapshots route start-work to My Shift and never start-selling from check-status', () => {
  const startWork = buildWorkSnapshot({
    authorityReachable: true, sessionVerified: true, unresolvedMine: false, canTrade: true,
    cashModel: 'personal_bank', attendanceState: 'verified-none', shiftState: 'verified-none'
  }, 'till')
  for (const surface of ['till', 'sell']) {
    const view = deriveSurfaceWorkAction(startWork, surface)
    assert.equal(view.action, 'start-work')
    assert.equal(view.primaryAction, 'start-from-my-shift')
    assert.equal(view.blocked, true)
    assert.notEqual(view.primaryAction, 'sell')
  }
  // Shift not read (the not-yet-wired Till case): honest check-status, and
  // crucially no trading affordance is invented from it.
  const unchecked = buildWorkSnapshot({
    authorityReachable: true, sessionVerified: true, unresolvedMine: false, canTrade: true,
    cashModel: 'personal_bank', attendanceState: 'verified-open', shiftState: 'unknown'
  }, 'till')
  for (const surface of ['till', 'sell']) {
    const view = deriveSurfaceWorkAction(unchecked, surface)
    assert.equal(view.action, 'check-status')
    assert.equal(view.primaryAction, 'check-status')
    assert.equal(view.blocked, true)
  }
  // Verified open attendance with verified no shift is the one trading path.
  const ready = deriveSurfaceWorkAction(buildWorkSnapshot({
    authorityReachable: true, sessionVerified: true, unresolvedMine: false, canTrade: true,
    cashModel: 'personal_bank', attendanceState: 'verified-open', shiftState: 'verified-none'
  }, 'sell'), 'sell')
  assert.equal(ready.primaryAction, 'sell')
  assert.equal(ready.blocked, false)
})

test('Team-shaped builder snapshot surfaces only the permission blocker to the banner', () => {
  const teamEvidence = (/** @type {boolean} */ canTrade) => ({
    authorityReachable: true, sessionVerified: true, canTrade,
    cashModel: null, attendanceRequired: false,
    attendanceState: 'verified-open', shiftState: 'unknown', drawerState: 'unknown'
  })
  const allowed = deriveSurfaceWorkAction(buildWorkSnapshot(teamEvidence(true), 'team'), 'team')
  assert.equal(allowed.action, 'check-status', 'suppressed by the banner; Team reads no Till shift')
  const denied = deriveSurfaceWorkAction(buildWorkSnapshot(teamEvidence(false), 'team'), 'team')
  assert.equal(denied.action, 'none')
  assert.deepEqual(denied.blockers, ['no-trading-permission'])
  // Without a verified boolean capability the builder omits the mount.
  assert.equal(buildWorkSnapshot({ ...teamEvidence(true), canTrade: undefined }, 'team'), null)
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
