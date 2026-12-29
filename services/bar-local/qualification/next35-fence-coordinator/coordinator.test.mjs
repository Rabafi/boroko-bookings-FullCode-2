import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import { makeChallenge, signedBytes } from '../next35-live-till-fence/fence.mjs'
import { createFenceCoordinator } from './coordinator.mjs'

const id = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const fingerprint = key => createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex')
function fixture() {
  const authority = generateKeyPairSync('ed25519'), till = generateKeyPairSync('ed25519')
  const identity = { authority_id: id(1), authority_epoch: 2, business_id: id(3), outlet_id: id(4) }
  const scope = { ...identity, review_id: id(5), requesting_device_id: id(6), source_watermark: 42, transaction_id: '901' }
  const device = { device_id: id(7), status: 'active', fingerprint: fingerprint(till.publicKey),
    public_key: till.publicKey.export({ format: 'pem', type: 'spki' }) }
  let state = { version: 1, identity, challenges: {} }, time = 100000, proof = null
  let tail = Promise.resolve()
  const store = { transact(work) {
    const task = tail.then(async () => {
      await Promise.resolve()
      const copy = structuredClone(state), result = work(copy)
      assert.equal(typeof result?.then, 'undefined', 'transaction callback must be synchronous')
      state = copy
      return structuredClone(result)
    })
    tail = task.catch(() => {})
    return task
  } }
  const config = { store, identity, signingPrivateKey: authority.privateKey, expectedFingerprint: fingerprint(authority.publicKey),
    clock: () => time, resolveOutcome: async () => proof }
  const challenge = makeChallenge(scope, device.device_id, time)
  const response = { challenge, hold_id: randomUUID(), hold_until_terminal: true, last_sequence: 1, row_count: 1,
    journal_sha256: 'a'.repeat(64), manifest: [{ operation_id: id(8), payload_hash: 'b'.repeat(64), status: 'committed' }] }
  response.signature = sign(null, signedBytes(response), till.privateKey).toString('base64')
  return { config, authority, identity, device, challenge, response,
    setTime: value => { time = value }, setProof: value => { proof = value } }
}

test('signs only registered fresh challenges and verifies the till before recording a hold', async () => {
  const f = fixture(), c = createFenceCoordinator(f.config)
  await assert.rejects(c.challengeMessage(f.challenge.challenge_id), /unavailable/)
  await assert.rejects(c.recordChallenge({ ...f.challenge, outlet_id: id(90) }, f.device), /registration/)
  await c.recordChallenge(f.challenge, f.device)
  const { signature, ...body } = await c.challengeMessage(f.challenge.challenge_id)
  assert.ok(verify(null, signedBytes(body), f.authority.publicKey, Buffer.from(signature, 'base64')))
  await assert.rejects(c.recordHeld(f.challenge.challenge_id, { ...f.response, hold_until_terminal: false }))
  await c.recordHeld(f.challenge.challenge_id, f.response)
  await assert.rejects(c.outcomeMessage(f.challenge.challenge_id), /not-proven/)
  f.setTime(f.challenge.expires_ms)
  await assert.rejects(c.challengeMessage(f.challenge.challenge_id), /unavailable/)
})

test('unknown or mismatched outcomes never release; proven outcomes survive coordinator restart', async () => {
  const f = fixture(), c = createFenceCoordinator(f.config)
  await c.recordChallenge(f.challenge, f.device)
  await c.recordHeld(f.challenge.challenge_id, f.response)
  const hint = { transaction_id: '901', state: 'committed' }
  await assert.rejects(c.recordOutcome([f.challenge], hint), /not-proven/)
  const proof = { ...f.identity, transaction_id: '901', state: 'committed', review_id: f.challenge.review_id,
    holds: [{ challenge_id: f.challenge.challenge_id, hold_id: f.response.hold_id, review_id: f.challenge.review_id }] }
  f.setProof({ ...proof, holds: [{ ...proof.holds[0], hold_id: id(99) }] })
  await assert.rejects(c.recordOutcome([f.challenge], hint), /not-proven/)
  await assert.rejects(c.outcomeMessage(f.challenge.challenge_id), /not-proven/)
  f.setProof(proof)
  f.setTime(f.challenge.expires_ms + 100)
  await c.recordOutcome([f.challenge], hint)
  const first = await c.outcomeMessage(f.challenge.challenge_id)
  const restarted = createFenceCoordinator(f.config)
  await restarted.recordOutcome([f.challenge], hint)
  assert.deepEqual(await restarted.outcomeMessage(f.challenge.challenge_id), first)
  const { signature, ...body } = first
  assert.equal(body.hold_id, f.response.hold_id)
  assert.ok(verify(null, signedBytes(body), f.authority.publicKey, Buffer.from(signature, 'base64')))
  f.setProof({ ...proof, state: 'rolled_back' })
  await assert.rejects(restarted.recordOutcome([f.challenge], hint), /not-proven/)
  await assert.rejects(restarted.recordOutcome([f.challenge], { ...hint, state: 'rolled_back' }), /outcome-conflict/)
})

test('serialized async transactions prevent competing challenge and outcome writes', async () => {
  const f = fixture(), first = createFenceCoordinator(f.config), second = createFenceCoordinator(f.config)
  const conflict = { ...f.challenge, nonce: 'f'.repeat(64) }
  const registrations = await Promise.allSettled([
    first.recordChallenge(f.challenge, f.device), second.recordChallenge(conflict, f.device)
  ])
  assert.deepEqual(registrations.map(r => r.status), ['fulfilled', 'rejected'])
  assert.match(registrations[1].reason.message, /challenge-conflict/)
  await first.recordHeld(f.challenge.challenge_id, f.response)
  let resolutions = 0
  f.config.resolveOutcome = async () => {
    const state = ++resolutions === 1 ? 'committed' : 'rolled_back'
    await Promise.resolve()
    return { ...f.identity, transaction_id: '901', state, review_id: f.challenge.review_id,
      holds: [{ challenge_id: f.challenge.challenge_id, hold_id: f.response.hold_id, review_id: f.challenge.review_id }] }
  }
  const a = createFenceCoordinator(f.config), b = createFenceCoordinator(f.config)
  const outcomes = await Promise.allSettled([
    a.recordOutcome([f.challenge], { transaction_id: '901', state: 'committed' }),
    b.recordOutcome([f.challenge], { transaction_id: '901', state: 'rolled_back' })
  ])
  assert.deepEqual(outcomes.map(r => r.status), ['fulfilled', 'rejected'])
  assert.match(outcomes[1].reason.message, /outcome-conflict/)
  assert.equal((await createFenceCoordinator(f.config).outcomeMessage(f.challenge.challenge_id)).state, 'committed')
})

test('a failed asynchronous commit exposes no challenge or release', async () => {
  const f = fixture(), original = f.config.store
  f.config.store = { transact: async () => { throw new Error('commit-unavailable') } }
  const unavailable = createFenceCoordinator(f.config)
  await assert.rejects(unavailable.recordChallenge(f.challenge, f.device), /commit-unavailable/)
  await assert.rejects(unavailable.challengeMessage(f.challenge.challenge_id), /commit-unavailable/)
  f.config.store = original
  await assert.rejects(createFenceCoordinator(f.config).challengeMessage(f.challenge.challenge_id), /unavailable/)
})
