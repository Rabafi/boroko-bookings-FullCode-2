import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto'
import { assertCommandEnvelope, approvalHashForEnvelope, canonicalJson, hashCanonical, payloadHashForEnvelope } from '../../../../src/main/bar-local/intents.js'
import { decodeJournalRecord, hasJournalSecret } from '../../../../src/shared/barLocalJournalProtection.js'
import { signedBytes } from '../next35-live-till-fence/fence.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const HASH = /^[0-9a-f]{64}$/
const id = v => typeof v === 'string' && UUID.test(v)
const hash = v => typeof v === 'string' && HASH.test(v)
const integer = v => Number.isSafeInteger(v) && v >= 0
const fail = code => { throw new Error(code) }
const check = (ok, code) => { if (!ok) fail(code) }
const exact = (v, fields) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).sort().join('|') === [...fields].sort().join('|')
const same = (a, b) => signedBytes(a).equals(signedBytes(b))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const fingerprint = key => sha(key.export({ format: 'der', type: 'spki' }))
const transition = {
  draft: ['durable_intent', 'cancelled'], durable_intent: ['sending', 'cancelled'],
  sending: ['committed_local', 'terminal_refusal', 'outcome_unknown'],
  outcome_unknown: ['sending', 'committed_local', 'terminal_refusal'],
  committed_local: [], terminal_refusal: [], cancelled: []
}
const terminal = state => state === 'committed_local' ? 'committed' : state === 'terminal_refusal' ? 'refused' : null

function identityValid(i) {
  return exact(i, ['authority_id','authority_epoch','business_id','outlet_id','device_id','journal_key_fingerprint']) &&
    [i.authority_id,i.business_id,i.outlet_id,i.device_id].every(id) && integer(i.authority_epoch) && i.authority_epoch > 0 && hash(i.journal_key_fingerprint)
}
function challengeValid(c, i) {
  return exact(c, ['format','challenge_id','nonce','review_id','authority_id','authority_epoch','business_id','outlet_id',
    'requesting_device_id','till_device_id','source_watermark','issued_ms','expires_ms']) &&
    c.format === 'bar-live-till-fence-v1' && [c.challenge_id,c.review_id,c.authority_id,c.business_id,c.outlet_id,
      c.requesting_device_id,c.till_device_id].every(id) && hash(c.nonce) && integer(c.source_watermark) &&
    integer(c.issued_ms) && integer(c.expires_ms) && c.expires_ms > c.issued_ms && c.expires_ms - c.issued_ms <= 30000 &&
    c.authority_id === i.authority_id && c.authority_epoch === i.authority_epoch && c.business_id === i.business_id &&
    c.outlet_id === i.outlet_id && c.till_device_id === i.device_id
}
function verifyMessage(message, key, fields, format) {
  check(exact(message, [...fields, 'signature']) && message.format === format && typeof message.signature === 'string' &&
    /^[A-Za-z0-9+/]{86}==$/.test(message.signature), 'invalid-authority-message')
  const { signature, ...body } = message
  const bytes = Buffer.from(signature, 'base64')
  check(bytes.length === 64 && bytes.toString('base64') === signature && verify(null, signedBytes(body), key, bytes), 'invalid-authority-signature')
  return body
}

// Read the original till journal, including protected frames. No caller may
// supply a manifest or declare a local operation terminal. The installed
// journal reader and OS protection must be supplied by the trusted till.
export function readVerifiedJournal(journal, protection, identity) {
  check(journal && typeof journal.exportFrames === 'function' && journal.recovery &&
    journal.recovery.torn_tail_bytes === 0 && journal.recovery.repaired === false, 'journal-recovery-required')
  const frames = journal.exportFrames()
  check(Array.isArray(frames) && frames.length <= 20000, 'journal-limit')
  const latest = new Map()
  let bytes = 0
  for (const [index, frame] of frames.entries()) {
    check(exact(frame, ['sequence','operation_id','revision','frame']) && frame.sequence === index + 1 && id(frame.operation_id) &&
      integer(frame.revision) && frame.revision > 0 && typeof frame.frame === 'string', 'journal-frame-invalid')
    bytes += Buffer.byteLength(frame.frame, 'utf8')
    check(bytes <= 32 * 1024 * 1024, 'journal-limit')
    let raw, record, envelope
    try {
      raw = JSON.parse(frame.frame)
      record = decodeJournalRecord(raw, protection)
      envelope = assertCommandEnvelope(record.envelope)
    } catch { fail('journal-frame-invalid') }
    const { checksum, ...unsigned } = record
    check(record.version === 1 && record.authority === 'bar_local' && hash(checksum) && hashCanonical(unsigned) === checksum &&
      (raw.protected_journal_record === 1 || !hasJournalSecret(record)) && record.operation_id === frame.operation_id &&
      envelope.operation_id === frame.operation_id && record.revision === frame.revision &&
      record.authority_id === identity.authority_id && record.authority_epoch === identity.authority_epoch &&
      record.business_id === identity.business_id && record.outlet_id === identity.outlet_id && record.device_id === identity.device_id &&
      envelope.authority_id === identity.authority_id && envelope.authority_epoch === identity.authority_epoch &&
      envelope.business_id === identity.business_id && envelope.outlet_id === identity.outlet_id && envelope.device_id === identity.device_id &&
      record.command === envelope.command && hash(record.payload_hash) && payloadHashForEnvelope(envelope) === record.payload_hash &&
      approvalHashForEnvelope(envelope) === record.approval_hash, 'journal-scope-or-integrity')
    const previous = latest.get(frame.operation_id)
    check(frame.revision === (previous?.revision ?? 0) + 1 &&
      (previous ? transition[previous.state]?.includes(record.state) && previous.envelope === canonicalJson(envelope) :
        ['draft','durable_intent'].includes(record.state)), 'journal-transition-invalid')
    if (record.state === 'committed_local') check(record.receipt?.operation_id === frame.operation_id, 'journal-receipt-invalid')
    if (record.state === 'terminal_refusal') check(record.refusal && typeof record.refusal === 'object' && !Array.isArray(record.refusal), 'journal-refusal-invalid')
    latest.set(frame.operation_id, { operation_id: frame.operation_id, payload_hash: record.payload_hash, state: record.state,
      revision: frame.revision, sequence: frame.sequence, envelope: canonicalJson(envelope) })
  }
  return { latest, lastSequence: frames.length, journalSha256: sha(Buffer.from(canonicalJson(frames), 'utf8')) }
}

export function createTillHoldAgent({ store, identity, tillPrivateKey, authorityPublicKey, authorityFingerprint, journal, protection = null, clock = Date.now }) {
  check(identityValid(identity) && store && typeof store.transact === 'function' && typeof clock === 'function', 'invalid-agent-config')
  let tillKey, authorityKey
  try {
    tillKey = tillPrivateKey?.type === 'private' ? tillPrivateKey : createPrivateKey(tillPrivateKey)
    authorityKey = authorityPublicKey?.type === 'public' ? authorityPublicKey : createPublicKey(authorityPublicKey)
  } catch { fail('invalid-agent-key') }
  check(tillKey.asymmetricKeyType === 'ed25519' && authorityKey.asymmetricKeyType === 'ed25519' &&
    fingerprint(createPublicKey(tillKey)) === identity.journal_key_fingerprint && hash(authorityFingerprint) &&
    fingerprint(authorityKey) === authorityFingerprint, 'invalid-agent-key')
  const snapshot = () => readVerifiedJournal(journal, protection, identity)
  const now = () => { const n = clock(); check(integer(n), 'invalid-clock'); return n }

  return {
    // Must precede every journal write, dispatch, retry and other mutation.
    // A returned ticket owns exactly one command until completion is proven.
    beginMutation(input) {
      const e = assertCommandEnvelope(input)
      check(e.authority_id === identity.authority_id && e.authority_epoch === identity.authority_epoch && e.business_id === identity.business_id &&
        e.outlet_id === identity.outlet_id && e.device_id === identity.device_id, 'mutation-scope-mismatch')
      const payloadHash = payloadHashForEnvelope(e)
      return store.transact(s => {
        check(s.active_hold === null, 'till-held')
        const j = snapshot(), old = j.latest.get(e.operation_id), pending = s.admissions[e.operation_id]
        if (old) {
          check(old.payload_hash === payloadHash && old.envelope === canonicalJson(e), 'operation-payload-conflict')
          if (terminal(old.state)) return { kind: 'replay', status: terminal(old.state) }
          if (old.state === 'cancelled') return { kind: 'cancelled' }
          return { kind: 'uncertain' }
        }
        if (pending) {
          check(pending.payload_hash === payloadHash, 'operation-payload-conflict')
          return { kind: 'uncertain' }
        }
        check(Object.keys(s.admissions).length === 0 && [...j.latest.values()].every(x => terminal(x.state) || x.state === 'cancelled'), 'mutation-uncertain')
        const ticket = { operation_id: e.operation_id, payload_hash: payloadHash, token: randomUUID() }
        s.admissions[e.operation_id] = ticket
        return { kind: 'admitted', ticket }
      })
    },
    // Call only after the admitted command has stopped all work and its
    // original terminal journal frame is durable. Unknown outcomes stay held.
    completeMutation(ticket) {
      check(exact(ticket, ['operation_id','payload_hash','token']) && id(ticket.operation_id) && hash(ticket.payload_hash) && id(ticket.token), 'invalid-ticket')
      return store.transact(s => {
        const pending = s.admissions[ticket.operation_id]
        check(pending && same(pending, ticket), 'invalid-ticket')
        const found = snapshot().latest.get(ticket.operation_id)
        check(found && found.payload_hash === ticket.payload_hash && (terminal(found.state) || found.state === 'cancelled'), 'mutation-uncertain')
        delete s.admissions[ticket.operation_id]
        return true
      })
    },
    acquire(message) {
      check(exact(message, ['format','challenge','signature']) && challengeValid(message.challenge, identity), 'invalid-or-expired-challenge')
      const body = verifyMessage(message, authorityKey, ['format','challenge'], 'bar-live-till-fence-auth-v1')
      const c = body.challenge, time = now()
      check(challengeValid(c, identity) && time >= c.issued_ms && time < c.expires_ms, 'invalid-or-expired-challenge')
      // Persist the hold before draining. Any later failure, timeout or process
      // restart leaves admission blocked until a definitive signed outcome.
      store.transact(s => {
        const old = s.holds[c.challenge_id]
        if (old) {
          check(same(old.challenge, c) && old.state !== 'released' && s.active_hold === c.challenge_id, 'challenge-replay-conflict')
          return
        }
        check(s.active_hold === null, 'another-hold-active')
        check(Object.keys(s.holds).length < 10000, 'hold-history-limit')
        s.active_hold = c.challenge_id
        s.holds[c.challenge_id] = { challenge: c, hold_id: randomUUID(), state: 'draining', response: null, outcome: null }
      })
      return store.transact(s => {
        const hold = s.holds[c.challenge_id]
        check(s.active_hold === c.challenge_id && hold && hold.state !== 'released', 'hold-mismatch')
        check(Object.keys(s.admissions).length === 0, 'hold-draining')
        check(now() < c.expires_ms, 'invalid-or-expired-challenge')
        const j = snapshot(), manifest = [...j.latest.values()].sort((a,b) => a.sequence - b.sequence)
        check(manifest.every(x => terminal(x.state) || x.state === 'cancelled'), 'journal-unresolved')
        const lines = manifest.filter(x => terminal(x.state)).map(x => ({ operation_id: x.operation_id, payload_hash: x.payload_hash, status: terminal(x.state) }))
        check(lines.length <= 2000, 'manifest-limit')
        const response = { challenge: c, hold_id: hold.hold_id, hold_until_terminal: true, last_sequence: j.lastSequence,
          row_count: j.lastSequence, journal_sha256: j.journalSha256, manifest: lines }
        if (hold.state === 'held') {
          const { signature: _sig, ...previous } = hold.response
          check(same(previous, response), 'held-journal-changed')
          return hold.response
        }
        const signed = { ...response, signature: sign(null, signedBytes(response), tillKey).toString('base64') }
        hold.state = 'held'; hold.response = signed
        return signed
      })
    },
    release(message) {
      check(exact(message, ['format','challenge','hold_id','transaction_id','state','recorded_ms','signature']) &&
        challengeValid(message.challenge, identity) && id(message.hold_id) && typeof message.transaction_id === 'string' &&
        message.transaction_id.length <= 19 && typeof message.state === 'string' && message.state.length <= 16 && integer(message.recorded_ms),
      'invalid-authority-message')
      const body = verifyMessage(message, authorityKey, ['format','challenge','hold_id','transaction_id','state','recorded_ms'],
        'bar-live-till-fence-outcome-v1')
      const c = body.challenge
      check(challengeValid(c, identity) && id(body.hold_id) && typeof body.transaction_id === 'string' && /^[1-9][0-9]{0,18}$/.test(body.transaction_id) &&
        ['committed','rolled_back'].includes(body.state) && integer(body.recorded_ms) && body.recorded_ms >= c.issued_ms && body.recorded_ms <= now(), 'outcome-not-definitive')
      return store.transact(s => {
        const hold = s.holds[c.challenge_id]
        check(hold && same(hold.challenge, c) && hold.hold_id === body.hold_id, 'outcome-hold-mismatch')
        if (hold.state === 'released') {
          check(same(hold.outcome, message), 'outcome-replay-conflict')
          return { released: true, replayed: true }
        }
        check(s.active_hold === c.challenge_id && hold.state === 'held', 'hold-mismatch')
        hold.state = 'released'; hold.outcome = message; s.active_hold = null
        return { released: true, replayed: false }
      })
    }
  }
}
