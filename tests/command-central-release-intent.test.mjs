import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareReleaseIntent, completeReleaseIntent, isConfirmedReleaseIntent, isDefinitiveReleaseRefusal, reconcileReleaseIntent } from '../src/renderer/src/utils/releaseIntentJournal.js'

const release = { product_id: 'hospitality-pos', channel: 'stable', version: '1.2.3', revision: 4, artifact_fingerprint: 'sha512:a' }
function store() {
  const rows = new Map()
  return { getItem: key => rows.get(key) ?? null, setItem: (key, value) => rows.set(key, value), removeItem: key => rows.delete(key) }
}

test('release retries retain the original operation across reload and reject changed intent', () => {
  const storage = store()
  const first = prepareReleaseIntent(storage, 'actor-a', release, 'approve_staged', 20, () => 'op-1')
  const retry = prepareReleaseIntent(storage, 'actor-a', release, 'approve_staged', 20, () => { throw Error('must reuse') })
  assert.deepEqual(retry, first)
  for (const [row, action, pct] of [[release, 'approve_staged', 30], [{ ...release, revision: 5 }, 'approve_staged', 20], [release, 'retire', null]]) {
    assert.throws(() => prepareReleaseIntent(storage, 'actor-a', row, action, pct, () => 'op-2'), /unresolved/)
  }
  const other = prepareReleaseIntent(storage, 'actor-b', release, 'approve_staged', 20, () => 'op-3')
  assert.notEqual(other.key, first.key)
  assert.equal(completeReleaseIntent(storage, { ...first, operationId: 'wrong' }), false)
  assert.equal(completeReleaseIntent(storage, first), true)
  assert.equal(prepareReleaseIntent(storage, 'actor-a', release, 'retire', null, () => 'op-4').operationId, 'op-4')
})

test('missing identity, corrupt or unavailable recovery storage never permits dispatch', () => {
  const storage = store()
  assert.throws(() => prepareReleaseIntent(storage, '', release, 'retire', null, () => 'id'), /complete release identity/)
  assert.throws(() => prepareReleaseIntent(storage, 'actor', { ...release, revision: null }, 'retire', null, () => 'id'), /complete release identity/)
  assert.throws(() => prepareReleaseIntent(storage, 'actor', release, 'retire', null, () => ''), /secure operation ID/)
  assert.throws(() => prepareReleaseIntent({ ...storage, setItem() { throw Error('quota') } }, 'actor', release, 'retire', null, () => 'id'), /could not be saved/)
  assert.throws(() => prepareReleaseIntent({ ...storage, getItem() { return '{' } }, 'actor', release, 'retire', null, () => 'id'), /storage is unavailable/)
})

test('only matching ordinary or replayed authoritative receipts complete an intent', () => {
  const result = { ok: true, product_id: release.product_id, version: release.version, action: 'pause', operation_id: 'op-1' }
  assert.equal(isConfirmedReleaseIntent(result, release, 'pause', 'op-1'), true)
  assert.equal(isConfirmedReleaseIntent({ ok: true, replayed: true, action: 'pause', operation_id: 'op-1', after_state: release }, release, 'pause', 'op-1'), true)
  for (const bad of [{}, { ...result, operation_id: 'op-2' }, { ...result, action: 'retire' }, { ...result, product_id: 'hotel' }]) {
    assert.equal(isConfirmedReleaseIntent(bad, release, 'pause', 'op-1'), false)
  }
})

test('only known server transition refusals can clear a pending operation', () => {
  assert.equal(isDefinitiveReleaseRefusal({ ok: false, code: 'STALE_REVISION' }), true)
  for (const result of [null, {}, { ok: false }, { ok: false, code: 'OPERATION_ID_CONFLICT' }, { ok: false, code: 'NETWORK_POLICY' }]) {
    assert.equal(isDefinitiveReleaseRefusal(result), false)
  }
})

test('audit reconciliation requires the original actor, payload, revision and artifact', () => {
  const storage = store()
  const intent = prepareReleaseIntent(storage, 'actor-a', release, 'approve_staged', 20, () => 'op-1')
  const event = {
    operation_id: 'op-1', actor_kind: 'user', actor_id: 'actor-a', product_id: release.product_id,
    version: release.version, action: 'approve_staged', before_state: release, after_state: { ...release, revision: 5 },
    operation_payload: { product_id: release.product_id, version: release.version, action: 'approve_staged',
      expected_revision: 4, rollout_pct: 20, artifact_fingerprint: 'sha512:a', detail: {} }
  }
  for (const bad of [{ ...event, actor_id: 'other' }, { ...event, operation_id: 'op-2' },
    { ...event, before_state: { ...release, revision: 3 } },
    { ...event, operation_payload: { ...event.operation_payload, rollout_pct: 30 } }]) {
    assert.equal(reconcileReleaseIntent(storage, 'actor-a', release, [bad]), false)
    assert.ok(storage.getItem(intent.key))
  }
  assert.equal(reconcileReleaseIntent(storage, 'actor-a', { ...release, revision: 5 }, [event]), true)
  assert.equal(storage.getItem(intent.key), null)
})
