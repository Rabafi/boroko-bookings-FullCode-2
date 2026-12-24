import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const HASH = /^[0-9a-f]{64}$/
const fail = message => { throw new Error(message) }
const id = v => typeof v === 'string' && ID.test(v)
const hash = v => typeof v === 'string' && HASH.test(v)
const safe = v => Number.isSafeInteger(v) && v >= 0

// The signed format contains only fixed fields, strings, numbers, booleans and
// an ordered manifest. This encoding is part of the proposed wire contract.
export function signedBytes(value) {
  const canonical = v => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v)
    if (typeof v === 'number' && Number.isSafeInteger(v)) return JSON.stringify(v)
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    }
    return fail('invalid-signed-value')
  }
  return Buffer.from(canonical(value), 'utf8')
}
function keys(value, names) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join('|') === names.slice().sort().join('|')
}
function validScope(s) {
  return s && [s.review_id, s.authority_id, s.business_id, s.outlet_id, s.requesting_device_id].every(id) &&
    safe(s.authority_epoch) && s.authority_epoch > 0 && safe(s.source_watermark) &&
    typeof s.transaction_id === 'string' && /^[0-9]+$/.test(s.transaction_id)
}
export function makeChallenge(scope, tillId, now = Date.now()) {
  if (!validScope(scope) || !id(tillId) || !safe(now)) fail('invalid-scope')
  return { format: 'bar-live-till-fence-v1', challenge_id: randomUUID(), nonce: randomBytes(32).toString('hex'),
    review_id: scope.review_id, authority_id: scope.authority_id, authority_epoch: scope.authority_epoch,
    business_id: scope.business_id, outlet_id: scope.outlet_id, requesting_device_id: scope.requesting_device_id,
    till_device_id: tillId, source_watermark: scope.source_watermark, issued_ms: now, expires_ms: now + 30000 }
}
export function verifyFenceResponse(challenge, registered, response, now = Date.now()) {
  if (!keys(response, ['challenge','hold_id','hold_until_terminal','last_sequence','row_count','journal_sha256','manifest','signature']) ||
      !id(response.hold_id) || response.hold_until_terminal !== true || !safe(response.last_sequence) ||
      !hash(response.journal_sha256) || !Array.isArray(response.manifest) || response.manifest.length > 2000 ||
      response.row_count !== response.last_sequence || !registered || registered.device_id !== challenge.till_device_id ||
      !hash(registered.fingerprint) || !safe(now) || now < challenge.issued_ms || now >= challenge.expires_ms ||
      !signedBytes(response.challenge).equals(signedBytes(challenge))) fail('invalid-or-expired-fence')
  const seen = new Set()
  for (const line of response.manifest) {
    if (!keys(line, ['operation_id','payload_hash','status']) || !id(line.operation_id) || !hash(line.payload_hash) ||
        !['committed','refused'].includes(line.status) || seen.has(line.operation_id)) fail('unresolved-journal')
    seen.add(line.operation_id)
  }
  let key
  try { key = createPublicKey(registered.public_key) } catch { fail('invalid-till-key') }
  if (key.asymmetricKeyType !== 'ed25519' ||
      createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex') !== registered.fingerprint) fail('invalid-till-key')
  const { signature, ...unsigned } = response
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) fail('invalid-till-signature')
  const bytes = Buffer.from(signature, 'base64')
  if (bytes.length !== 64 || bytes.toString('base64') !== signature || !verify(null, signedBytes(unsigned), key, bytes)) fail('invalid-till-signature')
  return response.manifest
}

// Dependencies are trusted service implementations, never renderer input.
// readScope is preliminary. lockScope must call lock_forecast_fence_scope in
// the save transaction and return its actual result. runTransaction must return
// a definitive committed/rolled_back result or "unknown" after connection loss.
export async function withLiveTillFence(review, deps) {
  for (const name of ['readScope','recordChallenge','acquire','runTransaction','lockScope','checkManifest',
    'save','recordOutcome','release']) if (typeof deps?.[name] !== 'function') fail('live-fence-unavailable')
  const scope = await deps.readScope(review)
  if (!validScope(scope) || !Array.isArray(scope.devices) || scope.devices.length < 1 || scope.devices.length > 64) fail('invalid-scope')
  const devices = [...scope.devices].sort((a, b) => a.device_id.localeCompare(b.device_id))
  if (devices.some((d, i) => !id(d.device_id) || !hash(d.fingerprint) || d.status !== 'active' ||
      typeof d.public_key !== 'string' || (i && d.device_id === devices[i-1].device_id))) fail('invalid-or-unretired-registry')
  const held = []
  // A timeout may have persisted a hold without returning it. Keep all holds
  // and recorded challenges for the explicit outcome resolver on any failure.
  for (const device of devices) {
    const challenge = makeChallenge(scope, device.device_id)
    await deps.recordChallenge(challenge)
    const response = await deps.acquire(device, challenge)
    const manifest = verifyFenceResponse(challenge, device, response)
    held.push({ device, challenge, response, manifest })
  }
  const outcome = await deps.runTransaction(async tx => {
    const locked = await deps.lockScope(tx, review)
    if (!validScope(locked) || ['review_id','authority_id','authority_epoch','business_id','outlet_id',
      'requesting_device_id','source_watermark'].some(k => locked[k] !== scope[k]) ||
      !Array.isArray(locked.devices) || locked.devices.length !== devices.length) fail('scope-changed')
    const current = [...locked.devices].sort((a, b) => a.device_id.localeCompare(b.device_id))
    for (let i = 0; i < held.length; i++) {
      const h = held[i], d = current[i]
      if (d.device_id !== h.device.device_id || d.fingerprint !== h.device.fingerprint ||
          d.public_key !== h.device.public_key) fail('registry-changed')
      verifyFenceResponse(h.challenge, d, h.response)
      if (await deps.checkManifest(tx, locked, d.device_id, h.manifest) !== true) fail('unreconciled-till')
    }
    // The eventual guard must bind verified evidence to locked.transaction_id.
    // Existing forecast SQL still refuses until that guard is implemented.
    return deps.save(tx, review, { transaction_id: locked.transaction_id, held })
  })
  if (!outcome || !['committed','rolled_back'].includes(outcome.state)) return { state: 'unknown' }
  // Persist definitive outcome before asking any till to release its hold.
  await deps.recordOutcome(held.map(h => h.challenge), outcome)
  for (const h of held) await deps.release(h.device, h.challenge, h.response.hold_id, outcome)
  return outcome
}
