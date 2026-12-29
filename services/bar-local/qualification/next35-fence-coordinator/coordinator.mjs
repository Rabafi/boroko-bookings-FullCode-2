import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { signedBytes, verifyFenceResponse } from '../next35-live-till-fence/fence.mjs'

// Qualification only. The store and resolver must be trusted service components.
// This module exposes no generic signing function or caller-supplied outcome proof.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const HASH = /^[0-9a-f]{64}$/
const id = v => typeof v === 'string' && UUID.test(v)
const hash = v => typeof v === 'string' && HASH.test(v)
const integer = v => Number.isSafeInteger(v) && v >= 0
const txid = v => typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v)
const exact = (v, fields) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).sort().join('|') === [...fields].sort().join('|')
const same = (a, b) => signedBytes(a).equals(signedBytes(b))
const fail = code => { throw new Error(code) }
const check = (ok, code) => { if (!ok) fail(code) }
const scopeFields = ['authority_id','authority_epoch','business_id','outlet_id']
const challengeFields = ['format','challenge_id','nonce','review_id',...scopeFields,'requesting_device_id',
  'till_device_id','source_watermark','issued_ms','expires_ms']
const fingerprint = key => createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex')

export function createFenceCoordinator({ store, identity, signingPrivateKey, expectedFingerprint, resolveOutcome, clock = Date.now }) {
  check(exact(identity, scopeFields) && [identity.authority_id,identity.business_id,identity.outlet_id].every(id) &&
    integer(identity.authority_epoch) && identity.authority_epoch > 0 && store && typeof store.transact === 'function' &&
    typeof resolveOutcome === 'function' && typeof clock === 'function' && hash(expectedFingerprint), 'invalid-coordinator-config')
  let key
  try { key = signingPrivateKey?.type === 'private' ? signingPrivateKey : createPrivateKey(signingPrivateKey) }
  catch { fail('invalid-coordinator-key') }
  check(key.asymmetricKeyType === 'ed25519' && fingerprint(createPublicKey(key)) === expectedFingerprint, 'invalid-coordinator-key')
  const now = () => { const time = clock(); check(integer(time), 'invalid-clock'); return time }
  const validChallenge = c => exact(c, challengeFields) && c.format === 'bar-live-till-fence-v1' &&
    [c.challenge_id,c.review_id,c.authority_id,c.business_id,c.outlet_id,c.requesting_device_id,c.till_device_id].every(id) &&
    scopeFields.every(k => c[k] === identity[k]) && hash(c.nonce) && integer(c.source_watermark) &&
    integer(c.issued_ms) && integer(c.expires_ms) && c.expires_ms > c.issued_ms && c.expires_ms - c.issued_ms <= 30000
  const signBody = body => ({ ...body, signature: sign(null, signedBytes(body), key).toString('base64') })
  // Store acquisition and commit may be asynchronous. The callback itself
  // stays synchronous and the result is exposed only after commit completes.
  const transaction = async work => await store.transact(s => {
    check(s.version === 1 && same(s.identity, identity) && s.challenges && typeof s.challenges === 'object', 'coordinator-store-mismatch')
    return work(s.challenges)
  })
  return {
    // registered must come from the service's trusted pairing registry.
    async recordChallenge(c, registered) {
      check(validChallenge(c) && registered?.device_id === c.till_device_id && registered.status === 'active' &&
        hash(registered.fingerprint) && typeof registered.public_key === 'string', 'invalid-challenge-registration')
      const time = now()
      check(time >= c.issued_ms && time < c.expires_ms, 'challenge-expired')
      return transaction(records => {
        const old = records[c.challenge_id]
        if (old) {
          check(same(old.challenge, c) && same(old.registered, registered), 'challenge-conflict')
          return true
        }
        check(Object.keys(records).length < 10000, 'coordinator-history-limit')
        records[c.challenge_id] = { challenge: c, registered, response: null, outcome: null }
        return true
      })
    },
    async challengeMessage(challengeId) {
      check(id(challengeId), 'invalid-challenge-id')
      return transaction(records => {
        const r = records[challengeId], time = now()
        check(r && validChallenge(r.challenge) && !r.outcome && time >= r.challenge.issued_ms && time < r.challenge.expires_ms,
          'challenge-unavailable')
        return signBody({ format: 'bar-live-till-fence-auth-v1', challenge: r.challenge })
      })
    },
    async recordHeld(challengeId, response) {
      check(id(challengeId), 'invalid-challenge-id')
      return transaction(records => {
        const r = records[challengeId]
        check(r && !r.outcome, 'challenge-unavailable')
        verifyFenceResponse(r.challenge, r.registered, response, now())
        if (r.response) check(same(r.response, response), 'hold-conflict')
        else r.response = response
        return true
      })
    },
    async recordOutcome(challenges, hint) {
      check(Array.isArray(challenges) && challenges.length > 0 && challenges.length <= 64 && txid(hint?.transaction_id) &&
        ['committed','rolled_back'].includes(hint.state), 'invalid-outcome-hint')
      const ids = challenges.map(c => c.challenge_id).sort()
      check(ids.every(id) && new Set(ids).size === ids.length, 'invalid-outcome-hint')
      const held = await transaction(records => ids.map(challengeId => {
        const r = records[challengeId], supplied = challenges.find(c => c.challenge_id === challengeId)
        check(r && r.response && same(r.challenge, supplied), 'hold-not-recorded')
        return { challenge_id: challengeId, hold_id: r.response.hold_id, review_id: r.challenge.review_id }
      }))
      check(held.every(h => h.review_id === held[0].review_id), 'outcome-scope-mismatch')
      // A hint is never proof. The resolver must independently read durable
      // transaction evidence, including the exact challenge and hold bindings.
      const proof = await resolveOutcome(hint.transaction_id, held.map(h => ({ ...h })))
      check(exact(proof, ['transaction_id','state','review_id',...scopeFields,'holds']) &&
        proof.transaction_id === hint.transaction_id && proof.state === hint.state &&
        proof.review_id === held[0].review_id && scopeFields.every(k => proof[k] === identity[k]) &&
        Array.isArray(proof.holds) && same([...proof.holds].sort((a,b) => a.challenge_id.localeCompare(b.challenge_id)), held),
      'outcome-not-proven')
      return transaction(records => {
        const time = now()
        for (const h of held) {
          const r = records[h.challenge_id]
          check(r && r.response?.hold_id === h.hold_id && time >= r.challenge.issued_ms, 'hold-not-recorded')
          if (r.outcome) check(r.outcome.transaction_id === proof.transaction_id && r.outcome.state === proof.state, 'outcome-conflict')
          else r.outcome = { transaction_id: proof.transaction_id, state: proof.state, recorded_ms: time }
        }
        return true
      })
    },
    async outcomeMessage(challengeId) {
      check(id(challengeId), 'invalid-challenge-id')
      return transaction(records => {
        const r = records[challengeId]
        check(r?.response && r.outcome, 'outcome-not-proven')
        return signBody({ format: 'bar-live-till-fence-outcome-v1', challenge: r.challenge, hold_id: r.response.hold_id, ...r.outcome })
      })
    }
  }
}
