import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildBulkReview } from '../src/renderer/src/components/command-central/bulkReview.js'

const input = { rows: [{ id: 'a', lodge_id: 'one', updated_at: 'r1' }, { id: 'b', lodge_id: 'two', updated_at: 'r2' }],
  ids: ['b', 'a'], entityType: 'ticket', action: 'status', value: 'resolved', operatorId: 'operator' }

test('local bulk review freezes exact target revisions and rejects missing or duplicate targets', () => {
  const result = buildBulkReview(input)
  assert.equal(result.ok, true)
  assert.deepEqual(result.review.targets.map(t => [t.id, t.lodgeId, t.revision]), [['a', 'one', 'r1'], ['b', 'two', 'r2']])
  assert.ok(Object.isFrozen(result.review.targets[0]))
  assert.equal(buildBulkReview({ ...input, ids: ['a', 'a'] }).ok, false)
  assert.equal(buildBulkReview({ ...input, ids: ['missing'] }).ok, false)
  assert.equal(buildBulkReview({ ...input, rows: [{ id: 'a' }], ids: ['a'] }).ok, false)
  assert.equal(buildBulkReview({ ...input, operatorId: '' }).ok, false)
})

test('bulk and notification review never emit unsupported dispatch or aggregate mutations', () => {
  const bulk = readFileSync(new URL('../src/renderer/src/components/BulkActions.jsx', import.meta.url), 'utf8')
  const notices = readFileSync(new URL('../src/renderer/src/components/Notifications.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(bulk, /callAdminApi\('bulk(?:UpdateStatus|Delete|Notify)'/)
  assert.doesNotMatch(notices, /admin\.markEventsDispatched\(/)
})
