import test from 'node:test'
import assert from 'node:assert/strict'
import { deriveDrawerCloseBlockers } from '../../src/renderer/src/components/hospitality-pos/bar-local/drawerCloseBlockers.js'

test('verified clear reads produce no blockers and no unverified sections', () => {
  const decision = deriveDrawerCloseBlockers({
    savedActionPending: false,
    openTabState: 'verified', openTabCount: 0,
    openShiftState: 'verified', openShiftCount: 0,
  })
  assert.deepEqual(decision.blockers, [])
  assert.equal(decision.first, null)
  assert.deepEqual(decision.unverifiedSections, [])
})

test('blockers keep the finish order: saved action, then tabs, then shifts', () => {
  const decision = deriveDrawerCloseBlockers({
    savedActionPending: true,
    openTabState: 'verified', openTabCount: 2,
    openShiftState: 'verified', openShiftCount: 3,
  })
  assert.deepEqual(decision.blockers.map((blocker) => blocker.kind), [
    'unresolved-saved-action', 'open-tabs', 'open-shifts',
  ])
  assert.equal(decision.first.kind, 'unresolved-saved-action')
  assert.equal(decision.blockers[1].count, 2)
  assert.equal(decision.blockers[1].repairHash, '/hpos/checks')
  assert.equal(decision.blockers[2].count, 3)
  assert.equal(decision.blockers[2].repairHash, '/hpos/shift-close')
})

test('failed or unknown reads are unverified sections, never a verified zero', () => {
  const failed = deriveDrawerCloseBlockers({
    openTabState: 'failed', openShiftState: 'unknown',
  })
  assert.deepEqual(failed.blockers, [])
  assert.deepEqual(failed.unverifiedSections, ['open-tabs', 'open-shifts'])

  const empty = deriveDrawerCloseBlockers({})
  assert.deepEqual(empty.blockers, [])
  assert.deepEqual(empty.unverifiedSections, ['open-tabs', 'open-shifts'])

  const partial = deriveDrawerCloseBlockers({
    openTabState: 'verified', openTabCount: 1, openShiftState: 'failed',
  })
  assert.equal(partial.first.kind, 'open-tabs')
  assert.deepEqual(partial.unverifiedSections, ['open-shifts'])
})
