import test from 'node:test'
import assert from 'node:assert/strict'
import { appendSupportReviewNote, groupSupportIncidents, planSupportDiagnosticRequest, projectSupportSnapshot,
  refreshSupportSnapshotFreshness, supportCaseReviewContext, supportDiagnosticInstructions,
  supportDiagnosticRequestState, supportDraftForSnapshot, supportReviewGuidance } from '../src/shared/commandCentralIncidents.js'
import { buildWorkList } from '../src/renderer/src/components/command-central/workList.js'

const now = Date.parse('2026-12-22T10:00:00Z')
const at = (hours) => new Date(now - hours * 3600000).toISOString()
const signal = (authority, attempt, hours, extra = {}) => ({ authority_id: authority, attempt_id: attempt,
  observed_at: at(hours), verified: true, app_version: '1.5.8', component_version: '2.1.0',
  cause: 'local-outcome-unknown', workflow: 'sale', failure_class: 'timeout', ...extra })
const installation = (authority, extra = {}) => ({ authority_id: authority, observed_at: at(1), verified: true,
  eligible: true, app_version: '1.5.8', component_version: '2.1.0', ...extra })

test('groups verified structured signals without names, text or duplicate retries', () => {
  const input = { now, minSample: 3, authorizedAuthorities: ['a', 'b', 'c'],
    installations: [installation('a'), installation('b'), installation('c', { verified: false }), installation('other')],
    signals: [signal('a', 'one', 8, { customer_name: 'Namesake', stack: 'secret' }),
      signal('a', 'one', 7, { resolved: true, resolution_verified: true }), signal('a', 'two', 3),
      signal('b', 'three', 2, { app_version: '1.5.9' }), signal('other', 'x', 1),
      signal('b', 'bad', 1, { cause: 'customer text' })] }
  const groups = groupSupportIncidents(input)
  assert.deepEqual(groups, groupSupportIncidents({ ...input, signals: [...input.signals].reverse() }))
  const original = groups.find((group) => group.appVersion === '1.5.8')
  assert.equal(original.occurrences, 2)
  assert.equal(original.installations, 1)
  assert.equal(original.verifiedResolutions, 1)
  assert.equal(original.recurrence, 1)
  assert.equal(original.firstSeen, at(8))
  assert.equal(original.eligible, 2)
  assert.equal(original.association, null)
  assert.equal(JSON.stringify(groups).includes('Namesake'), false)
  assert.equal(JSON.stringify(groups).includes('secret'), false)
  assert.equal(groups.find((group) => group.appVersion === '1.5.9').eligible, 0)
  assert.equal(groupSupportIncidents({ ...input, minSample: 2 }).find((group) => group.appVersion === '1.5.8').association, 0.5)
})

test('conflicting attempt classifications and unverified latest resolutions cannot inflate incidents', () => {
  const input = { now, minSample: 1, authorizedAuthorities: ['a', 'b'],
    installations: [installation('a'), installation('b')], signals: [
      signal('a', 'ambiguous', 9), signal('a', 'ambiguous', 8, { cause: 'stock-unavailable' }),
      signal('a', 'first', 7, { resolved: true, resolution_verified: true }),
      signal('a', 'first', 6), signal('a', 'second', 4),
      signal('b', 'first', 5, { resolved: true, resolution_verified: true }), signal('b', 'first', 5)
    ] }
  const groups = groupSupportIncidents(input)
  assert.deepEqual(groups, groupSupportIncidents({ ...input, signals: [...input.signals].reverse() }))
  assert.equal(groups.length, 1)
  assert.equal(groups[0].occurrences, 3)
  assert.equal(groups[0].verifiedResolutions, 0)
  assert.equal(groups[0].recurrence, 0)
  assert.equal(groups[0].installations, 2)
})

test('snapshot projection is scoped and missing evidence remains unknown', () => {
  const snapshot = { kind: 'bar-support-snapshot', version: 1, complete: true, business_id: 'business', authority_id: 'a', product_id: 'hospitality-pos',
    revision: 4, generation: 2, observed_at: at(1), product_version: '1.5.8', licence: { assignment_state: 'assigned', installation_ack: false },
    local_state: { pending_operations: 2 }, categories: { reporting: { last_verified_at: at(2) } } }
  const wrapper = { revision: 4, snapshot }
  const projection = projectSupportSnapshot(wrapper, 'business', now)
  assert.equal(projection.licenceAcknowledged, false)
  assert.equal(projection.lastSyncAttempt, null)
  assert.equal(projection.incidentCoverage, 'unknown')
  assert.equal(projection.serviceVersion, '1.5.8')
  assert.equal(projection.versionReview.status, 'unknown')
  assert.match(projection.versionReview.nextAction, /approved support guidance/)
  assert.equal(projectSupportSnapshot({ ...wrapper, snapshot: { ...snapshot, product_id: 'other' } }, 'business', now).serviceVersion, null)
  assert.equal(projectSupportSnapshot({ ...wrapper, snapshot: { ...snapshot, product_version: 'customer text' } }, 'business', now).serviceVersion, null)
  assert.match(projectSupportSnapshot(wrapper, 'business', now + 8 * 86400000).versionReview.nextAction, /fresh authorized/)
  assert.equal(projectSupportSnapshot(wrapper, 'other', now), null)
  assert.equal(projectSupportSnapshot({ ...wrapper, revision: 5 }, 'business', now), null)
  assert.equal(projectSupportSnapshot(wrapper, 'business', now + 8 * 86400000).freshness, 'stale')
  assert.match(supportDraftForSnapshot(projection, null), /Recommended next action: Review licence installation acknowledgement/)
  assert.match(supportDraftForSnapshot(projection, null), /open cases: Unknown/)
})

test('local work follows verified revision and never infers failure from silence', () => {
  const evidence = { businessId: 'company-a', generation: 2, revision: 4, freshness: 'known', observedAt: at(2),
    licenceAssignment: 'assigned', licenceAcknowledged: false, pendingOperations: null }
  const work = (local) => buildWorkList({ data: { local_support_evidence: local }, now }).items
  assert.equal(work(evidence)[0].id, 'local-support:company-a:licence:2:4')
  assert.equal(work({ ...evidence, revision: 5 })[0].id, 'local-support:company-a:licence:2:5')
  assert.equal(work({ ...evidence, licenceAcknowledged: null }).length, 0)
  assert.match(work({ ...evidence, freshness: 'stale' })[0].reason, /current state is unknown/)
})

test('Today keeps independent verified follow-ups and ages them without inventing incidents', () => {
  const evidence = { businessId: 'company-a', generation: 2, revision: 4, freshness: 'known', observedAt: at(2),
    licenceAssignment: 'assigned', licenceAcknowledged: false, pendingOperations: 3 }
  const work = (local, clock = now) => buildWorkList({ data: { local_support_evidence: local }, now: clock }).items
  const current = work(evidence)
  assert.deepEqual(current.map(item => item.id), ['local-support:company-a:pending:2:4', 'local-support:company-a:licence:2:4'])
  assert.ok(current.every(item => item.companyId === 'company-a' && item.localOnly))
  const stale = work(evidence, now + 24 * 3600000)
  assert.equal(stale.length, 1)
  assert.match(stale[0].reason, /current state is unknown/)
  assert.match(stale[0].id, /:refresh:/)
  assert.deepEqual(work({ ...evidence, observedAt: 'invalid' }), [])
  assert.deepEqual(work({ ...evidence, observedAt: new Date(now + 1).toISOString() }), [])
  assert.deepEqual(work({ ...evidence, businessId: 'other:scope' }), [])
  assert.deepEqual(work({ ...evidence, licenceAcknowledged: null, pendingOperations: null }), [])
  assert.notEqual(work({ ...evidence, revision: 5 })[0].id, current[0].id)
})

test('local review guidance expires and operator notes remain explicit and scoped', () => {
  const snapshot = {
    businessId: 'company-a', revision: 4, observedAt: at(1), freshness: 'known', serviceVersion: '1.5.8',
    versionReview: { status: 'unknown', nextAction: '' }, licenceAssignment: 'assigned',
    licenceAcknowledged: false, pendingOperations: 2, lastReportingReceipt: null, lastRecoveryEvidence: null
  }
  const fresh = refreshSupportSnapshotFreshness(snapshot, now)
  assert.deepEqual(supportReviewGuidance(fresh).checks.map(c => c.id), ['licence', 'operations', 'cases'])
  const note = appendSupportReviewNote('Existing draft', 'operations', fresh, now)
  assert.match(note, /Operator-reported review \(snapshot 4, operations\)/)
  assert.equal(appendSupportReviewNote(note, 'operations', fresh, now), note)
  const stale = refreshSupportSnapshotFreshness(snapshot, now + 86400000)
  assert.equal(stale.freshness, 'stale')
  assert.deepEqual(supportReviewGuidance(stale).checks.map(c => c.id), ['freshness'])
  assert.match(supportDraftForSnapshot(stale, null), /Request a fresh authorized/)
  assert.throws(() => appendSupportReviewNote(note, 'operations', stale, now + 86400000), /no longer available/)
  assert.throws(() => appendSupportReviewNote(note, 'arbitrary', fresh, now), /no longer available/)
  assert.equal(refreshSupportSnapshotFreshness(snapshot, Date.parse(at(2))), null)
  assert.throws(() => appendSupportReviewNote('x'.repeat(12000), 'licence', fresh, now), /too long/)
})
