import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTodayTasks, classifyTodaySectionError, formatTodayCheckedAt, groupTodayTasks, todayTaskReasonText } from '../../src/renderer/src/components/hospitality-pos/bar-local/todayTasks.js'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const iso = (ms) => new Date(ms).toISOString()

test('projection derives all groups with stable ordering (W14a)', () => {
  const tasks = buildTodayTasks({
    now: NOW,
    unresolvedIntents: [
      { command: 'sale.commit', operation_id: 'op-1' },
      { command: 'shift.open', operation_id: 'op-x' }
    ],
    openTabs: [
      { id: 'tab-old', opened_at: iso(NOW - 4 * 3600_000) },
      { id: 'tab-new', opened_at: iso(NOW - 60000) }
    ],
    lowStockCount: 3,
    cashupPendingCount: 2,
    billsSummary: { due_today_outstanding: 10, due_in_seven_days_outstanding: 40, overdue_outstanding: 0 }
  })
  const kinds = tasks.map((t) => t.kind)
  assert.ok(kinds.includes('unresolved-payment'))
  assert.ok(!kinds.includes('shift.open'))
  assert.ok(kinds.includes('old-tab'))
  assert.ok(kinds.includes('open-tabs'))
  assert.ok(kinds.includes('low-stock'))
  assert.ok(kinds.includes('due-bills'))
  assert.ok(kinds.includes('cashup-review'))
  const during = tasks.filter((t) => t.stage === 'during-shift')
  assert.equal(during[0].kind, 'unresolved-payment', 'critical first')
})

test('empty snapshot yields no tasks; denied sections stay absent', () => {
  assert.deepEqual(buildTodayTasks({ now: NOW }), [])
  assert.deepEqual(buildTodayTasks(null), [])
})

test('verified protection issues link to local recovery without inventing a task for unknown states', () => {
  const tasks = buildTodayTasks({ now: NOW, protectionIssue: { kind: 'save_now', reasonCode: 'save_now', label: 'Save a backup now' } })
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].stage, 'before-opening')
  assert.equal(tasks[0].actionKey, 'local-protection')
  assert.equal(tasks[0].requiredCapability, 'backup.manage')
  assert.deepEqual(buildTodayTasks({ now: NOW, protectionIssue: { reasonCode: 'checking', label: 'Checking' } }), [])
})

test('grouping caps at three but never drops critical blockers', () => {
  const tasks = [
    { kind: 'unresolved-payment', id: 'u1', stage: 'during-shift', urgency: 0 },
    { kind: 'unresolved-payment', id: 'u2', stage: 'during-shift', urgency: 0 },
    { kind: 'low-stock', id: 'l1', stage: 'during-shift', urgency: 3 },
    { kind: 'old-tab', id: 't1', stage: 'during-shift', urgency: 2 },
    { kind: 'due-bills', id: 'b1', stage: 'during-shift', urgency: 3 }
  ]
  const grouped = groupTodayTasks(tasks, 3)
  assert.equal(grouped['during-shift'].visible.length, 3)
  assert.ok(grouped['during-shift'].visible.some((t) => t.id === 'u1'))
  assert.ok(grouped['during-shift'].visible.some((t) => t.id === 'u2'))
  assert.equal(grouped['during-shift'].overflow, 2)
})

test('section errors classify package/capability denials separately from transient failures', () => {
  assert.equal(classifyTodaySectionError(Object.assign(new Error('denied'), { code: 'ENTITLEMENT_DENIED' })), 'denied')
  assert.equal(classifyTodaySectionError(new Error('This feature is not enabled on your package')), 'denied')
  assert.equal(classifyTodaySectionError(new Error('Network request failed')), 'failed')
  assert.equal(classifyTodaySectionError(null), 'failed')
  assert.equal(classifyTodaySectionError(undefined), 'failed')
})

test('checked-at label is human and local, never raw ISO', () => {
  assert.equal(formatTodayCheckedAt(new Date(NOW - 5000).toISOString(), NOW), 'just now')
  assert.equal(formatTodayCheckedAt(new Date(NOW - 5 * 60000).toISOString(), NOW), '5 min ago')
  const today = formatTodayCheckedAt(new Date(NOW - 3 * 3600000).toISOString(), NOW)
  assert.match(today, /^Today at \d/)
  assert.ok(!/\dT\d\d:/.test(today) && !today.endsWith('Z') && today.length < 20, today)
  const yesterday = formatTodayCheckedAt(new Date(NOW - 26 * 3600000).toISOString(), NOW)
  assert.match(yesterday, /^(Yesterday|12 Dec) at \d/)
  assert.equal(formatTodayCheckedAt('not-a-date', NOW), '')
  assert.equal(formatTodayCheckedAt('', NOW), '')
})

test('report check labels use the verified business timezone across date and DST boundaries', () => {
  const now = Date.parse('2026-03-09T07:30:00Z')
  const checked = '2026-03-08T09:00:00Z'
  assert.match(formatTodayCheckedAt(checked, now, 'America/Los_Angeles'), /^Yesterday at /)
  assert.match(formatTodayCheckedAt(checked, now, 'Africa/Gaborone'), /^Yesterday at /)
  const midnight = '2026-03-09T00:30:00Z'
  assert.match(formatTodayCheckedAt(midnight, now, 'America/Los_Angeles'), /^Yesterday at /)
  assert.match(formatTodayCheckedAt(midnight, now, 'Africa/Gaborone'), /^Today at /)
  assert.equal(formatTodayCheckedAt(checked, now, 'Invalid/Timezone'), '')
  assert.equal(formatTodayCheckedAt('2026-03-10T00:00:00Z', now, 'Africa/Gaborone'), '')
})

test('task reason text is operator-readable, never the raw reasonCode', () => {
  assert.equal(todayTaskReasonText({ kind: 'due-bills', reasonCode: 'bills-due-today' }), 'Due today')
  assert.equal(todayTaskReasonText({ kind: 'open-tabs', reasonCode: 'open-tabs-remain' }), 'Settle or close before cash-up completes')
  assert.equal(todayTaskReasonText({ kind: 'cashup-review', reasonCode: 'cashup-awaiting-review' }), 'Awaiting manager review')
})
