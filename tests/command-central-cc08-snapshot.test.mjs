import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  applyBarSupportSnapshot,
  buildBarSupportSnapshot,
  canonicalBarSupportSnapshotJson
} from '../src/shared/barSupportSnapshot.js'

const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

function snapshot(revision, overrides = {}) {
  return buildBarSupportSnapshot({
    authorityId: 'auth-1', businessId: 'biz-1', revision, generation: 3,
    productId: 'hospitality-pos', productVersion: '1.5.7', observedAt: '2026-12-15T08:00:00Z',
    complete: true,
    categories: { licence: { last_verified_sequence: 10, last_verified_at: '2026-12-15T07:00:00Z' } },
    licence: { assignment_state: 'assigned', signed_grant_version: 2, delivery_state: 'installed', installation_ack: true },
    localState: { trading_active: true, pending_operations: 0 },
    ...overrides
  })
}

test('CC08 builder keeps unknown evidence unknown and marks identity-incomplete snapshots incomplete', () => {
  const full = snapshot(6)
  assert.equal(full.complete, true)
  assert.equal(full.categories.reporting.last_verified_sequence, null, 'unreported categories stay unknown, never zero-invented')
  assert.equal(full.licence.installation_ack, true)
  const noIdentity = buildBarSupportSnapshot({ revision: 1, complete: true })
  assert.equal(noIdentity.complete, false, 'missing authority/business/revision can never be complete')
  const noAck = snapshot(1, { licence: { assignment_state: 'assigned' } })
  assert.equal(noAck.licence.installation_ack, null, 'assignment alone never implies installation acknowledgement')
})

test('CC08 retained-revision projection: 6 before 5, replay 6, incomplete 7 pauses at 6', () => {
  const six = snapshot(6)
  const sixHash = sha256(canonicalBarSupportSnapshotJson(six))
  const applied = applyBarSupportSnapshot(null, six, sixHash)
  assert.equal(applied.reason, 'accepted')
  assert.equal(applied.projection.revision, 6)

  const five = snapshot(5)
  const stale = applyBarSupportSnapshot(applied.projection, five, sha256(canonicalBarSupportSnapshotJson(five)), sixHash)
  assert.equal(stale.reason, 'stale')
  assert.equal(stale.projection.revision, 6, 'late older revision never displaces the newer projection')

  const replay = applyBarSupportSnapshot(applied.projection, six, sixHash, sixHash)
  assert.equal(replay.reason, 'replay')
  assert.equal(replay.accepted, true)

  const changedSix = snapshot(6, { productVersion: '9.9.9' })
  const conflict = applyBarSupportSnapshot(applied.projection, changedSix, sha256(canonicalBarSupportSnapshotJson(changedSix)), sixHash)
  assert.equal(conflict.reason, 'conflict')
  assert.equal(conflict.projection.product_version, '1.5.7')

  const incompleteSeven = snapshot(7, { complete: false })
  assert.equal(incompleteSeven.complete, false)
  const paused = applyBarSupportSnapshot(applied.projection, incompleteSeven, sha256(canonicalBarSupportSnapshotJson(incompleteSeven)), sixHash)
  assert.equal(paused.reason, 'incomplete')
  assert.equal(paused.projection.revision, 6, 'halfway-through-7 never displaces complete 6')

  const wrongAuthority = snapshot(8, { authorityId: 'auth-2' })
  assert.equal(applyBarSupportSnapshot(applied.projection, wrongAuthority, 'x'.repeat(64), sixHash).reason, 'invalid')
})

test('CC08 canonical JSON is key-order stable for producer/verifier hashing', () => {
  const a = snapshot(6)
  const shuffled = JSON.parse(canonicalBarSupportSnapshotJson(a))
  assert.equal(canonicalBarSupportSnapshotJson(shuffled), canonicalBarSupportSnapshotJson(a))
  assert.match(sha256(canonicalBarSupportSnapshotJson(a)), /^[0-9a-f]{64}$/)
})

test('CC08 hosted revision store enforces retained-revision semantics (source only)', () => {
  const sql = read('supabase/migrations/20261215128000_command_central_bar_support_snapshots.sql')
  assert.match(sql, /create table if not exists public\.cc_bar_snapshots/)
  assert.match(sql, /primary key \(authority_id, revision\)/)
  assert.match(sql, /payload_hash text not null check \(payload_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/)
  assert.match(sql, /idempotency_conflict/)
  assert.match(sql, /incomplete_snapshot/)
  assert.match(sql, /payload_identity_mismatch/)
  assert.match(sql, /order by revision desc/, 'projection reads the latest complete revision only')
  assert.match(sql, /grant execute on function public\.cc_submit_bar_snapshot\(uuid,uuid,bigint,bigint,text,jsonb,text\) to service_role/)
  assert.doesNotMatch(sql, /grant execute on function public\.cc_submit_bar_snapshot[^;]*authenticated/)
  assert.match(sql, /grant execute on function public\.cc_get_bar_snapshot_projection\(uuid\) to authenticated, service_role/)
  assert.match(sql, /not deployed/i)
})
