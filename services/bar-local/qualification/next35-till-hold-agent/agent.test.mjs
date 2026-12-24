import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openIntentJournal } from '../../../../src/main/bar-local/intents.js'
import { makeChallenge, signedBytes, verifyFenceResponse } from '../next35-live-till-fence/fence.mjs'
import { createHoldStore, openHoldStore } from './store.mjs'
import { createTillHoldAgent, readVerifiedJournal } from './agent.mjs'

const id = n => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const fp = key => createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex')
const signed = (body, key) => ({ ...body, signature: sign(null, signedBytes(body), key).toString('base64') })

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bar-next35-hold-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const till = generateKeyPairSync('ed25519'), authority = generateKeyPairSync('ed25519'), other = generateKeyPairSync('ed25519')
  const identity = { authority_id: id(1), authority_epoch: 1, business_id: id(2), outlet_id: id(3), device_id: id(4),
    journal_key_fingerprint: fp(till.publicKey) }
  const path = join(root, 'hold'), journalPath = join(root, 'intent.jsonl')
  let journal = openIntentJournal({ filePath: journalPath }), time = 1700000000000
  createHoldStore(path, identity)
  const open = () => createTillHoldAgent({ store: openHoldStore(path, identity), identity, tillPrivateKey: till.privateKey,
    authorityPublicKey: authority.publicKey.export({ format: 'pem', type: 'spki' }), authorityFingerprint: fp(authority.publicKey), journal, clock: () => time })
  const scope = { ...identity, review_id: id(5), requesting_device_id: id(6), source_watermark: 7, transaction_id: '10' }
  const challenge = () => makeChallenge(scope, identity.device_id, time)
  const auth = c => signed({ format: 'bar-live-till-fence-auth-v1', challenge: c }, authority.privateKey)
  const outcome = (c, hold, state = 'committed', key = authority.privateKey) => signed({ format: 'bar-live-till-fence-outcome-v1',
    challenge: c, hold_id: hold, transaction_id: '123', state, recorded_ms: time }, key)
  const envelope = (n = 8, payload = { quantity: '1' }) => ({ contract_version: 1, payload_version: 1, authority_id: identity.authority_id,
    authority_epoch: identity.authority_epoch, business_id: identity.business_id, outlet_id: identity.outlet_id,
    device_id: identity.device_id, operation_id: id(n), command: 'stock.adjust', payload, expected_versions: {}, dependencies: [], client_occurred_at: null })
  const commit = e => { journal.createIntent(e); journal.markSending(e.operation_id); journal.markCommitted(e.operation_id, { operation_id: e.operation_id }) }
  return { root, path, identity, till, authority, other, journalPath, open, challenge, auth, outcome, envelope, commit,
    get journal() { return journal }, restart() { journal.close(); journal = openIntentJournal({ filePath: journalPath }); return open() },
    advance(ms) { time += ms } }
}

test('durable hold survives restart, blocks admission, verifies manifest and accepts definitive release replay', t => {
  const f = fixture(t), e = f.envelope(), agent = f.open()
  assert.equal(agent.beginMutation(e).kind, 'admitted')
  // The synthetic command has stopped and has a durable terminal journal.
  const ticket = openHoldStore(f.path, f.identity).transact(s => s.admissions[e.operation_id])
  f.commit(e); agent.completeMutation(ticket)
  const c = f.challenge(), response = agent.acquire(f.auth(c))
  const registered = { device_id: f.identity.device_id, public_key: f.till.publicKey.export({ format: 'pem', type: 'spki' }), fingerprint: f.identity.journal_key_fingerprint }
  assert.equal(verifyFenceResponse(c, registered, response, 1700000000000)[0].status, 'committed')
  const restarted = f.restart()
  assert.throws(() => restarted.beginMutation(f.envelope(9)), /till-held/)
  assert.deepEqual(restarted.acquire(f.auth(c)), response)
  f.advance(40000)
  assert.throws(() => restarted.acquire(f.auth(c)), /invalid-or-expired-challenge/)
  assert.throws(() => restarted.beginMutation(f.envelope(9)), /till-held/)
  const proof = f.outcome(c, response.hold_id)
  assert.deepEqual(restarted.release(proof), { released: true, replayed: false })
  assert.deepEqual(restarted.release(proof), { released: true, replayed: true })
  assert.deepEqual(restarted.beginMutation(e), { kind: 'replay', status: 'committed' })
  assert.throws(() => restarted.beginMutation(f.envelope(8, { quantity: '2' })), /operation-payload-conflict/)
  assert.equal(restarted.beginMutation(f.envelope(9)).kind, 'admitted')
})

test('a persisted draining hold rejects new work and cannot certify an uncertain operation', t => {
  const f = fixture(t), agent = f.open(), e = f.envelope(), admission = agent.beginMutation(e), c = f.challenge()
  assert.throws(() => agent.acquire(f.auth(c)), /hold-draining/)
  const restarted = f.restart()
  assert.throws(() => restarted.beginMutation(f.envelope(9)), /till-held/)
  assert.throws(() => restarted.completeMutation(admission.ticket), /mutation-uncertain/)
  f.journal.createIntent(e); f.journal.markSending(e.operation_id); f.journal.markOutcomeUnknown(e.operation_id, 'TIMEOUT')
  assert.throws(() => restarted.completeMutation(admission.ticket), /mutation-uncertain/)
  assert.throws(() => restarted.acquire(f.auth(c)), /hold-draining/)
  // Recovery uses the original operation and journal after an independently
  // confirmed outcome. No automatic dispatch or release is performed here.
  f.journal.markCommitted(e.operation_id, { operation_id: e.operation_id })
  assert.equal(restarted.completeMutation(admission.ticket), true)
  assert.equal(restarted.acquire(f.auth(c)).manifest.length, 1)
})

test('forged, mismatched, expired and uncertain messages never release a hold', t => {
  const f = fixture(t), agent = f.open(), c = f.challenge()
  const forged = signed({ format: 'bar-live-till-fence-auth-v1', challenge: c }, f.other.privateKey)
  assert.throws(() => agent.acquire(forged), /invalid-authority-signature/)
  assert.throws(() => agent.acquire(f.auth({ ...c, outlet_id: id(99) })), /invalid-or-expired-challenge/)
  const response = agent.acquire(f.auth(c))
  assert.throws(() => agent.release(f.outcome(c, response.hold_id, 'unknown')), /outcome-not-definitive/)
  assert.throws(() => agent.release(f.outcome(c, response.hold_id, 'committed', f.other.privateKey)), /invalid-authority-signature/)
  assert.throws(() => agent.release(f.outcome(c, id(99))), /outcome-hold-mismatch/)
  f.advance(40000)
  assert.throws(() => agent.beginMutation(f.envelope()), /till-held/)
  assert.equal(agent.release(f.outcome(c, response.hold_id, 'rolled_back')).released, true)
  assert.throws(() => agent.release(f.outcome(c, response.hold_id, 'committed')), /outcome-replay-conflict/)
})

test('expired challenge never creates a hold and a timed out draining hold remains closed', t => {
  const f = fixture(t), agent = f.open(), expired = f.challenge()
  f.advance(30000)
  assert.throws(() => agent.acquire(f.auth(expired)), /invalid-or-expired-challenge/)
  const admission = agent.beginMutation(f.envelope())
  assert.equal(admission.kind, 'admitted')
  const c = f.challenge()
  assert.throws(() => agent.acquire(f.auth(c)), /hold-draining/)
  f.advance(30001)
  assert.throws(() => f.restart().acquire(f.auth(c)), /invalid-or-expired-challenge/)
  assert.throws(() => f.open().beginMutation(f.envelope(9)), /till-held/)
})

test('corrupt journals, changed held journals and abandoned writer locks fail closed', t => {
  const f = fixture(t), agent = f.open(), c = f.challenge()
  const response = agent.acquire(f.auth(c))
  // An out of band write is a violation of the proposed admission boundary.
  f.commit(f.envelope())
  assert.throws(() => agent.acquire(f.auth(c)), /held-journal-changed/)
  assert.throws(() => agent.beginMutation(f.envelope(9)), /till-held/)
  const broken = { recovery: { torn_tail_bytes: 0, repaired: false }, exportFrames: () => [
    { sequence: 1, operation_id: id(8), revision: 1, frame: '{broken' } ] }
  assert.throws(() => readVerifiedJournal(broken, null, f.identity), /journal-frame-invalid/)
  writeFileSync(join(f.path, 'writer.lock'), 'unresolved-writer', 'utf8')
  assert.throws(() => agent.release(f.outcome(c, response.hold_id)), /store-locked-recovery-required/)
  assert.equal(readFileSync(join(f.path, 'writer.lock'), 'utf8'), 'unresolved-writer')
})

test('terminal refusals are included, cancelled work is excluded, and conflicting challenges cannot replace a hold', t => {
  const f = fixture(t), agent = f.open(), refused = f.envelope(8), cancelled = f.envelope(9)
  const first = agent.beginMutation(refused)
  f.journal.createIntent(refused); f.journal.markSending(refused.operation_id)
  f.journal.markRefused(refused.operation_id, { code: 'SYNTHETIC_REFUSAL' })
  agent.completeMutation(first.ticket)
  const second = agent.beginMutation(cancelled)
  f.journal.createIntent(cancelled); f.journal.transition(cancelled.operation_id, 'cancelled')
  agent.completeMutation(second.ticket)
  const c = f.challenge(), response = agent.acquire(f.auth(c))
  assert.deepEqual(response.manifest.map(x => [x.operation_id, x.status]), [[refused.operation_id, 'refused']])
  assert.equal(response.last_sequence, 5)
  assert.throws(() => agent.acquire(f.auth(f.challenge())), /another-hold-active/)
  agent.release(f.outcome(c, response.hold_id, 'rolled_back'))
  assert.throws(() => agent.acquire(f.auth(c)), /challenge-replay-conflict/)
  assert.deepEqual(agent.beginMutation(refused), { kind: 'replay', status: 'refused' })
  assert.deepEqual(agent.beginMutation(cancelled), { kind: 'cancelled' })
})
