import test from 'node:test'
import assert from 'node:assert/strict'
import { paginateRecoveryTimeline, sortRecoveryTimeline, recoveryEvidenceTimeline } from '../../src/renderer/src/components/hospitality-pos/barRecoveryTimeline.js'

function pack(id, createdAt) {
  return { id, created_at: createdAt }
}

test('RS04 timeline order is newest-first with id tie-break and invalid dates last', () => {
  const items = [
    pack('b', '2026-12-10T08:00:00Z'),
    pack('a', '2026-12-10T08:00:00Z'),
    pack('c', '2026-12-12T08:00:00Z'),
    pack('z', 'not-a-date'),
    pack('y', '')
  ]
  assert.deepEqual(sortRecoveryTimeline(items).map((i) => i.id), ['c', 'b', 'a', 'z', 'y'])
})

test('RS04 cursor paging partitions exactly, including timestamp ties', () => {
  const items = []
  for (let i = 0; i < 25; i += 1) {
    items.push(pack(`id-${String(i).padStart(2, '0')}`, i < 5 ? '2026-12-14T08:00:00Z' : `2026-12-${String(20 - i).padStart(2, '0')}T08:00:00Z`))
  }
  const seen = []
  let cursor = null
  for (let page = 0; page < 10; page += 1) {
    const result = paginateRecoveryTimeline(items, { limit: 10, cursor })
    seen.push(...result.items.map((i) => i.id))
    assert.equal(result.total, 25)
    if (!result.hasMore) break
    cursor = result.nextCursor
    assert.ok(cursor)
  }
  assert.equal(new Set(seen).size, 25, 'no repeats across pages')
  assert.deepEqual(seen, sortRecoveryTimeline(items).map((i) => i.id), 'pages concatenate to the full stable order')
})

test('RS04 limit clamps and empty input pages cleanly', () => {
  assert.deepEqual(paginateRecoveryTimeline([], { limit: 10 }), { items: [], total: 0, hasMore: false, nextCursor: null })
  assert.equal(paginateRecoveryTimeline([pack('a', '2026-12-01T00:00:00Z')], { limit: 500 }).items.length, 1)
  assert.equal(paginateRecoveryTimeline([pack('a', '2026-12-01T00:00:00Z')], { limit: -3 }).items.length, 1)
  assert.equal(paginateRecoveryTimeline(null).total, 0)
})

test('owner activity includes dated verified facts and preserves failed attempts', () => {
  const rows = recoveryEvidenceTimeline({
    pcSave: { read: 'available', value: { createdAt: '2026-12-10T08:00:00Z' } },
    independentCopy: { read: 'unavailable', value: { state: 'available', createdAt: '2026-12-12T08:00:00Z' } },
    lastTest: { read: 'available', value: { completedAt: 'invalid' } },
    mostRecentAttempt: { at: '2026-12-11T08:00:00Z', result: 'failed' }
  })
  assert.deepEqual(rows.map(row => row.id), ['attempt', 'local-save'])
  assert.match(rows[0].label, /failed/)
})
