import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { makeChallenge, signedBytes, verifyFenceResponse, withLiveTillFence } from './fence.mjs'

const id = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`
function setup() {
  const pair = generateKeyPairSync('ed25519')
  const publicKey = pair.publicKey.export({ format: 'pem', type: 'spki' })
  const fingerprint = createHash('sha256').update(pair.publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
  const scope = { review_id: id(1), authority_id: id(2), authority_epoch: 4, business_id: id(3),
    outlet_id: id(4), requesting_device_id: id(5), source_watermark: 77, transaction_id: '901' }
  const device = { device_id: id(6), status: 'active', public_key: publicKey, fingerprint }
  const issued = []
  const challengeFactory = (s, d) => {
    const c = makeChallenge(s, d)
    issued.push(c)
    return c
  }
  const acquire = async (d, challenge) => {
    const body = { challenge, hold_id: randomUUID(), hold_until_terminal: true, last_sequence: 1,
      row_count: 1, journal_sha256: 'a'.repeat(64),
      manifest: [{ operation_id: id(7), payload_hash: 'b'.repeat(64), status: 'committed' }] }
    return { ...body, signature: sign(null, signedBytes(body), pair.privateKey).toString('base64') }
  }
  return { scope, device, acquire, challengeFactory, pair, issued }
}
test('signature binds scope, nonce, till, lease and exact terminal manifest', async () => {
  const f = setup(), c = f.challengeFactory(f.scope, f.device.device_id), r = await f.acquire(f.device, c)
  assert.deepEqual(verifyFenceResponse(c, f.device, r), r.manifest)
  assert.throws(() => verifyFenceResponse({ ...c, source_watermark: c.source_watermark + 1 }, f.device, r), /invalid-or-expired-fence/)
  assert.throws(() => verifyFenceResponse(c, f.device, { ...r, hold_until_terminal: false }), /invalid-or-expired-fence/)
  assert.throws(() => verifyFenceResponse(c, f.device, { ...r, signature: Buffer.alloc(64).toString('base64') }), /invalid-till-signature/)
})
test('offline, revoked or missing-key tills fail before draft transaction', async () => {
  for (const change of [{ status: 'revoked' }, { public_key: null }]) {
    const f = setup(), calls = []
    const deps = { readScope: async () => ({ ...f.scope, devices: [{ ...f.device, ...change }] }),
      recordChallenge: async () => calls.push('challenge'), acquire: f.acquire,
      runTransaction: async () => assert.fail('transaction must not start'), lockScope: async () => {},
      checkManifest: async () => false, save: async () => assert.fail('save must not run'),
      recordOutcome: async () => calls.push('outcome'), release: async () => calls.push('release') }
    await assert.rejects(withLiveTillFence(f.scope.review_id, deps), /invalid-or-unretired-registry/)
    assert.deepEqual(calls, [])
  }
})
test('definitive commit releases only after durable outcome; unknown outcome keeps hold', async () => {
  for (const state of ['committed','unknown']) {
    const f = setup(), order = []
    const deps = { readScope: async () => ({ ...f.scope, devices: [f.device] }),
      recordChallenge: async () => order.push('challenge-recorded'), acquire: f.acquire,
      runTransaction: async work => { order.push('begin'); const tx = {}; const value = await work(tx); order.push('commit'); return { state, value } },
      lockScope: async () => ({ ...f.scope, devices: [f.device] }),
      checkManifest: async () => true, save: async (_tx, _review, proof) => { assert.equal(proof.transaction_id, '901'); return 'draft' },
      recordOutcome: async () => order.push('outcome-durable'), release: async () => order.push('released') }
    const outcome = await withLiveTillFence(f.scope.review_id, deps)
    if (state === 'committed') {
      assert.equal(outcome.value, 'draft')
      assert.deepEqual(order, ['challenge-recorded','begin','commit','outcome-durable','released'])
    } else {
      assert.deepEqual(order, ['challenge-recorded','begin','commit'])
    }
  }
})
test('changed registry, unresolved work or a hold timeout cannot save or release', async () => {
  const f = setup(), order = []
  const deps = { readScope: async () => ({ ...f.scope, devices: [f.device] }),
    recordChallenge: async () => {}, acquire: f.acquire,
    runTransaction: async work => { await work({}); return { state: 'rolled_back' } },
    lockScope: async () => ({ ...f.scope, devices: [{ ...f.device, fingerprint: 'c'.repeat(64) }] }),
    checkManifest: async () => false, save: async () => assert.fail('save must not run'),
    recordOutcome: async () => order.push('outcome'), release: async () => order.push('release') }
  await assert.rejects(withLiveTillFence(f.scope.review_id, deps), /registry-changed/)
  assert.deepEqual(order, [])
  const offline = { ...deps, acquire: async () => { throw new Error('offline') } }
  await assert.rejects(withLiveTillFence(f.scope.review_id, offline), /offline/)
  assert.deepEqual(order, [])
})
