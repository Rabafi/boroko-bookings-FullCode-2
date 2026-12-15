import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNoticeState, listNotices, noticeKey, resolveNotice, upsertNotice } from '../../src/shared/noticeCenter.js'
import {
  collapsedIssueToNoticeInput,
  healthIssueToNoticeInput,
  noticeInputSignature,
  noticeInputsFromSignals,
  pendingOperationToNoticeInput,
  reconcileNotices,
} from '../../src/shared/noticeCenterAdapter.js'
import { collapseHealthIssues } from '../../src/shared/systemHealthIssues.js'

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const readRepo = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')

const scope = { businessId: 'biz-1', outletId: 'outlet-1' }

test('five failed polls collapse to one incident with count five (W06)', () => {
  let state = createNoticeState()
  let announced = false
  for (let i = 0; i < 5; i += 1) {
    const result = upsertNotice(state, {
      scope, subsystem: 'menu', reason: 'read-failed', severity: 'degraded',
      message: 'Menu could not be refreshed.'
    }, 1000 + i)
    state = result.state
    announced = result.announced
  }
  const notices = listNotices(state)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].count, 5)
  assert.equal(notices[0].firstSeen, 1000)
  assert.equal(notices[0].lastSeen, 1004)
  assert.equal(announced, false, 'only the first display announces')
})

test('two unresolved payments stay two incidents and ignore generic success', () => {
  let state = createNoticeState()
  for (const requestId of ['req-1', 'req-2']) {
    state = upsertNotice(state, {
      scope, subsystem: 'card-terminal', entityId: requestId, requestId,
      reason: 'outcome-unknown', severity: 'unresolved-money',
      message: 'Card outcome unknown. Do not charge again.'
    }, 2000).state
  }
  assert.equal(listNotices(state).length, 2)
  const key1 = noticeKey({ scope, subsystem: 'card-terminal', entityId: 'req-1', requestId: 'req-1', reason: 'outcome-unknown', severity: 'unresolved-money' })
  // A generic verified read must never clear a payment incident.
  const afterRead = resolveNotice(state, key1, { source: 'verified-read' })
  assert.equal(listNotices(afterRead).length, 2)
  const afterPing = resolveNotice(state, key1, { source: 'ping' })
  assert.equal(listNotices(afterPing).length, 2)
  // Authoritative receipt evidence resolves only that payment.
  const afterReceipt = resolveNotice(state, key1, { source: 'receipt' })
  const remaining = listNotices(afterReceipt)
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].requestId, 'req-2')
})

test('verified read resolves only its own read incident; severity escalation re-announces', () => {
  let state = createNoticeState()
  state = upsertNotice(state, { scope, subsystem: 'customers', reason: 'read-failed', severity: 'degraded', message: 'Customers unavailable.' }, 3000).state
  const escalated = upsertNotice(state, { scope, subsystem: 'customers', reason: 'read-failed', severity: 'blocked-action', message: 'Customers unavailable — credit sales blocked.' }, 3100)
  assert.equal(escalated.announced, true)
  assert.equal(escalated.notice.severity, 'blocked-action')
  assert.equal(escalated.notice.count, 2)
  const key = escalated.notice.key
  const other = upsertNotice(escalated.state, { scope, subsystem: 'menu', reason: 'read-failed', severity: 'degraded', message: 'Menu unavailable.' }, 3200).state
  assert.equal(listNotices(other).length, 2)
  const resolved = resolveNotice(other, key, { source: 'verified-read' })
  const remaining = listNotices(resolved)
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].subsystem, 'menu')
})

test('scope separation: same reason in another outlet is a distinct incident', () => {
  let state = createNoticeState()
  state = upsertNotice(state, { scope, subsystem: 'stock', reason: 'read-failed', severity: 'degraded', message: 'Stock unavailable.' }, 4000).state
  state = upsertNotice(state, { scope: { businessId: 'biz-1', outletId: 'outlet-2' }, subsystem: 'stock', reason: 'read-failed', severity: 'degraded', message: 'Stock unavailable.' }, 4100).state
  assert.equal(listNotices(state).length, 2)
})

// --- W06 wiring adapter (noticeCenterAdapter) with synthetic fixtures ---

test('adapter: RS09 health issue maps danger->blocked-action and warning->degraded, keeping producer identity', () => {
  const danger = healthIssueToNoticeInput({
    businessId: 'biz-1', source: 'recovery-status', cause: 'transient', deviceOrJobId: 'this-bar-service',
    severity: 'danger', message: 'Recovery status could not be verified.', nextAction: 'Check recovery.',
    count: 3, firstSeen: '2026-12-13T10:00:00.000Z',
  })
  assert.equal(danger.severity, 'blocked-action')
  assert.equal(danger.subsystem, 'recovery-status')
  assert.equal(danger.entityId, 'this-bar-service')
  assert.equal(danger.reason, 'transient')
  assert.equal(danger.scope.businessId, 'biz-1')
  assert.match(danger.message, /Next: Check recovery\./)
  assert.equal(danger.firstSeenMs, Date.parse('2026-12-13T10:00:00.000Z'))
  const warning = healthIssueToNoticeInput({
    businessId: 'biz-1', source: 'readiness', cause: 'denied', deviceOrJobId: 'this-bar-service',
    severity: 'warning', message: 'Permission refused.',
  })
  assert.equal(warning.severity, 'degraded')
  assert.equal(healthIssueToNoticeInput(null), null)
})

test('adapter: collapsed saved issues group repeats, keep business from the RS09 key, and never downgrade danger', () => {
  const groups = collapseHealthIssues([
    { business_id: 'biz-9', scope: 'financial_pos', message: 'Sale 12 failed', severity: 'error', at: '2026-12-13T10:00:00.000Z' },
    { business_id: 'biz-9', scope: 'financial_pos', message: 'Sale 99 failed', at: '2026-12-13T10:05:00.000Z' },
    { business_id: 'biz-9', scope: 'printer', message: 'Printer offline', at: '2026-12-13T10:10:00.000Z' },
  ])
  const inputs = groups.map((group) => collapsedIssueToNoticeInput(group, { outletId: 'outlet-1' }))
  assert.equal(inputs.length, 2)
  const financial = inputs.find((input) => input.subsystem === 'financial_pos')
  assert.equal(financial.severity, 'blocked-action', 'producer danger maps to blocked-action, never info/degraded')
  assert.equal(financial.scope.businessId, 'biz-9', 'business recovered from the collapsed key')
  assert.equal(financial.scope.outletId, 'outlet-1')
  assert.match(financial.message, /Same issue seen 2 times\./)
  assert.equal(financial.firstSeenMs, Date.parse('2026-12-13T10:00:00.000Z'))
  assert.equal(collapsedIssueToNoticeInput(null), null)
})

test('adapter: two unsettled payment operations stay two unresolved-money notices; non-payment work stays in the queue', () => {
  const scopeFixture = { businessId: 'biz-1', outletId: 'outlet-1' }
  const inputs = noticeInputsFromSignals({
    scope: scopeFixture,
    pendingOperations: [
      { operation_id: 'op-pay-1', command: 'sale.commit', state: 'unsettled' },
      { operation_id: 'op-stock-1', command: 'stock.batch.record', state: 'unsettled' },
      { id: 'op-pay-2', type: 'tab.settle', dependencyLabel: 'Unsettled local operation · sent' },
      { operation_id: '', command: 'sale.commit' },
    ],
  })
  assert.equal(inputs.length, 2, 'only identified payment-intent operations become notices')
  assert.ok(inputs.every((input) => input.severity === 'unresolved-money'))
  assert.equal(new Set(inputs.map((input) => noticeKey(input))).size, 2, 'distinct operation ids stay distinct')
  assert.equal(pendingOperationToNoticeInput({ operation_id: 'op-1', command: 'menu.update' }, scopeFixture), null)
  // Five reconciles of the same failing read collapse to one incident per payment.
  let state = createNoticeState()
  for (let i = 0; i < 5; i += 1) state = reconcileNotices(state, inputs, 5000 + i).state
  const notices = listNotices(state)
  assert.equal(notices.length, 2)
  assert.equal(notices[0].count, 5)
})

test('adapter reconcile: absent non-money resolves on verified read; money survives until the journal verifies settlement', () => {
  const scopeFixture = { businessId: 'biz-1', outletId: 'outlet-1' }
  const degraded = healthIssueToNoticeInput({
    businessId: 'biz-1', source: 'backup-list', cause: 'transient', deviceOrJobId: 'this-bar-service',
    severity: 'warning', message: 'Backups unverified.',
  }, scopeFixture)
  const money = pendingOperationToNoticeInput({ operation_id: 'op-pay-1', command: 'sale.commit' }, scopeFixture)
  let state = reconcileNotices(createNoticeState(), [degraded, money], 6000).state
  assert.equal(listNotices(state).length, 2)
  // Producer lists now empty, but the journal was NOT verified this load:
  // the read incident may clear, the payment incident must not.
  state = reconcileNotices(state, [], 6100).state
  const remaining = listNotices(state)
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].severity, 'unresolved-money')
  // Journal verified and the operation is gone from it: settled (receipt).
  state = reconcileNotices(state, [], 6200, { moneyJournalVerified: true }).state
  assert.equal(listNotices(state).length, 0)
})

test('adapter signature: stable for the same producer lists, changes when producer count/message changes', () => {
  const build = (count) => noticeInputsFromSignals({
    healthIssues: [{
      businessId: 'biz-1', source: 'readiness', cause: 'transient', deviceOrJobId: 'this-bar-service',
      severity: 'warning', message: `Still down (${count})`,
    }],
  })
  assert.equal(noticeInputSignature(build(2)), noticeInputSignature(build(2)))
  assert.notEqual(noticeInputSignature(build(2)), noticeInputSignature(build(3)))
  assert.equal(noticeInputSignature([]), '')
})

test('W06 mount contract: HposSystemHealth imports the adapter and mounts the notice banner; banner uses the reducer; nothing persists notices', () => {
  const health = readRepo('src/renderer/src/components/hospitality-pos/HposSystemHealth.jsx')
  assert.match(health, /noticeCenterAdapter/, 'System Health must import the wiring adapter')
  assert.match(health, /reconcileNotices/, 'System Health must fold producer lists through the reducer')
  const mounts = health.match(/<HposNoticeCenter/g) || []
  assert.equal(mounts.length, 2, 'one banner component mounted at page top and in the recovery tab')
  const banner = readRepo('src/renderer/src/components/hospitality-pos/HposNoticeCenter.jsx')
  assert.match(banner, /shared\/noticeCenter/, 'banner must consume the noticeCenter reducer')
  assert.match(banner, /listNotices/, 'banner must render the reducer ordering')
  const adapter = readRepo('src/shared/noticeCenterAdapter.js')
  assert.match(adapter, /from '\.\/noticeCenter\.js'/, 'adapter must build on the reducer, not a copy')
  // (HposSystemHealth.jsx has pre-existing unrelated localStorage for daily
  // checks, so the no-persistence rule is asserted on the new wired pieces.)
  for (const [name, source] of [['adapter', adapter], ['banner', banner]]) {
    assert.doesNotMatch(source, /localStorage|sessionStorage/, `${name} must not persist notices the module does not define persistence for`)
  }
})
