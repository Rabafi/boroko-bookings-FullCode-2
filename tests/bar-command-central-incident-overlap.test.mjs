import test from 'node:test'
import assert from 'node:assert/strict'
import { groupSupportIncidents, planSupportDiagnosticRequest, supportCaseReviewContext,
  supportDiagnosticInstructions, supportDiagnosticRequestState } from '../src/shared/commandCentralIncidents.js'

test('a verified resolution of an overlapping attempt allows later recurrence', () => {
  const now = Date.parse('2026-12-23T12:00:00Z')
  const signal = (attempt, hoursAgo, resolved = false) => ({
    authority_id: 'site-a', attempt_id: attempt,
    observed_at: new Date(now - hoursAgo * 3600000).toISOString(),
    verified: true, app_version: '1.5.8', component_version: '2.1.0',
    cause: 'local-outcome-unknown', workflow: 'sale', failure_class: 'timeout',
    resolved, resolution_verified: resolved
  })
  const signals = [signal('long', 10), signal('long', 1, true),
    signal('short', 8), signal('short', 6, true), signal('repeated', 4)]
  const input = { now, signals, authorizedAuthorities: ['site-a'], installations: [] }
  const groups = groupSupportIncidents(input)
  assert.deepEqual(groups, groupSupportIncidents({ ...input, signals: [...signals].reverse() }))
  assert.equal(groups.length, 1)
  assert.equal(groups[0].occurrences, 3)
  assert.equal(groups[0].verifiedResolutions, 2)
  assert.equal(groups[0].recurrence, 1)
})

test('local diagnostic review requires current scope and never claims dispatch without evidence', () => {
  const now = Date.parse('2026-12-23T12:00:00Z')
  const snapshot = { businessId: 'company-a', authorityId: 'site-a', serviceVersion: '1.5.8',
    observedAt: new Date(now - 1000).toISOString(), revision: 3, freshness: 'known' }
  const input = { snapshot, actorId: 'operator', permissions: ['command_central.support.manage'],
    requestId: 'request-1', reason: 'Review local health', expiresAt: new Date(now + 60000).toISOString(),
    confirmed: true, now }
  assert.equal(planSupportDiagnosticRequest({ ...input, confirmed: false }), null)
  assert.equal(planSupportDiagnosticRequest({ ...input, permissions: [] }), null)
  assert.equal(planSupportDiagnosticRequest({ ...input, expiresAt: new Date(now).toISOString() }), null)
  const plan = planSupportDiagnosticRequest(input)
  assert.equal(plan.status, 'local-only')
  assert.equal(supportDiagnosticInstructions('unreviewed'), null)
  assert.equal(supportDiagnosticRequestState(plan, null, now), 'local-only')
  const evidence = { verified: true, requestId: 'request-1', businessId: 'company-b', authorityId: 'site-a',
    observedAt: new Date(now).toISOString(), status: 'delivered' }
  assert.equal(supportDiagnosticRequestState(plan, evidence, now), 'local-only')
  assert.equal(supportDiagnosticRequestState(plan, { ...evidence, businessId: 'company-a' }, now), 'delivered')
  assert.equal(supportDiagnosticRequestState(plan, null, now + 60000), 'expired')
  const history = [{ verified: true, businessId: 'company-a', authorityId: 'site-a', serviceVersion: '1.5.8',
    caseId: 'case-1', resolution: 'Reviewed local status', resolvedAt: new Date(now - 1000).toISOString() }]
  assert.equal(supportCaseReviewContext(snapshot, [...history, { ...history[0], businessId: 'company-b' }], now).length, 1)
})
