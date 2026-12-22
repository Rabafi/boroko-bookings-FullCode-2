import test from 'node:test'
import assert from 'node:assert/strict'
import { groupSupportIncidents, projectSupportSnapshot, supportDraftForSnapshot } from '../src/shared/commandCentralIncidents.js'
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
