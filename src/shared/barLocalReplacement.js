// @ts-check
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
// Checked JS keeps the same proof contract usable by Electron 22 / Node 16.
/** @typedef {{ body: { device_id: string, client_nonce: string }, deviceToken?: undefined, sessionToken?: undefined, deviceId?: undefined }} BarReplacementChallengeExchangeOptions */
/** @typedef {{ body: { outlet_id: string, email?: string | undefined, password?: string | undefined, staff_id?: string | undefined, pin?: string | undefined }, deviceToken: string, sessionToken?: undefined, deviceId?: undefined }} BarReplacementLoginExchangeOptions */
/** @typedef {{ body?: undefined, sessionToken: string, deviceId: string, deviceToken?: undefined }} BarReplacementStatusExchangeOptions */
/** @typedef {{ body: { session_id: unknown }, sessionToken: string, deviceId: string, deviceToken?: undefined }} BarReplacementRevokeExchangeOptions */
/** @typedef {BarReplacementChallengeExchangeOptions | BarReplacementLoginExchangeOptions | BarReplacementStatusExchangeOptions | BarReplacementRevokeExchangeOptions} BarReplacementExchangeOptions */
/** @typedef {{ status: number, body: unknown }} BarReplacementExchangeResponse */
/** @typedef {('GET' | 'POST')} BarReplacementExchangeMethod */
/** @typedef {('/v1/replacement/challenge' | '/v1/sessions' | '/v1/admin/replacement' | '/v1/sessions/revoke')} BarReplacementExchangePath */
/** @typedef {(method: BarReplacementExchangeMethod, pathname: BarReplacementExchangePath, options: BarReplacementExchangeOptions) => Promise<BarReplacementExchangeResponse>} BarReplacementExchange */

/** @param {unknown} value @returns {Record<string, unknown>} */
function object(value) {
  // Preserve the existing object/non-array guard. The view names fields read
  // after that guard; it does not validate any response property.
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}
}
/** @param {string} message */
function refuse(message) { throw Object.assign(new Error(message), { code: 'REPLACEMENT_NOT_VERIFIED' }) }

/**
 * Verify with the original device credential plus fresh owner credentials before
 * changing any protected profile. Never returns or saves the temporary token.
 * @param {{authority_id:string,authority_epoch:number,business_id:string,outlet_id:string}} current
 * @param {{device_id:string,device_token:string}} credential
 * @param {{confirm:string,staff_id?:string,pin?:string,email?:string,password?:string}} request
 * @param {BarReplacementExchange} exchange
 * @param {{base_url:string,fingerprint:string|null}} endpoint
 * @returns {Promise<{authority_epoch:number}>}
 */
export async function verifyBarReplacement(current, credential, request, exchange, endpoint) {
  const passwordMode = request.email !== undefined || request.password !== undefined
  const validCredential = passwordMode
    ? typeof request.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(request.email.trim()) && request.email.length <= 254 && typeof request.password === 'string' && request.password.length >= 12 && request.password.length <= 128 && request.staff_id === undefined && request.pin === undefined
    : typeof request.staff_id === 'string' && /^[a-f0-9-]{36}$/i.test(request.staff_id) && typeof request.pin === 'string' && /^\d{4,12}$/.test(request.pin)
  if (request.confirm !== 'RECONNECT_SERVER' || !validCredential) refuse('Enter the owner email and password, or the original owner staff ID and PIN, then confirm RECONNECT_SERVER.')
  if (!endpoint) refuse('A pinned replacement endpoint is required before releasing any credential.')
  const address = new URL(endpoint.base_url)
  const host = address.hostname.replace(/^\[|\]$/g, '')
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(host.toLowerCase())
  if (address.protocol !== 'https:' && !(address.protocol === 'http:' && loopback)) refuse('Use a pinned HTTPS LAN address, or loopback for local recovery.')
  if (address.protocol === 'https:' && (typeof endpoint.fingerprint !== 'string' || !/^(?:[a-f0-9]{64}|(?:[a-f0-9]{2}:){31}[a-f0-9]{2})$/i.test(endpoint.fingerprint))) refuse('A pinned replacement certificate is required before reconnecting.')
  const nonce = randomBytes(32).toString('hex')
  // No PIN or credential is sent until the peer proves possession of the
  // original replicated credential hash, bound to its actual TLS endpoint.
  const challenge = await exchange('POST', '/v1/replacement/challenge', { body: { device_id: credential.device_id, client_nonce: nonce } })
  const challengeBody = object(challenge.body), payload = object(challengeBody.proof)
  const signature = challengeBody.signature
  const key = createHash('sha256').update(credential.device_token).digest()
  // The exchange producer returns JSON-parsed response objects; this view
  // keeps the existing serialization/error behavior without validating data.
  const expected = createHmac('sha256', key).update(/** @type {string} */ (JSON.stringify(payload))).digest('hex')
  const validSignature = typeof signature === 'string' && /^[a-f0-9]{64}$/.test(signature)
    && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'))
  const signedAddress = typeof payload.server_address === 'string' ? payload.server_address.toLowerCase().replace(/^::ffff:/, '') : ''
  const expectedPort = Number(address.port || (address.protocol === 'https:' ? 443 : 80))
  const fingerprint = typeof endpoint.fingerprint === 'string' ? endpoint.fingerprint.replace(/[^a-f0-9]/gi, '').toLowerCase() : null
  const proofFingerprint = typeof payload.server_fingerprint === 'string' ? payload.server_fingerprint.replace(/[^a-f0-9]/gi, '').toLowerCase() : null
  const exactLoopback = address.protocol === 'http:' && (host.toLowerCase() === 'localhost'
    ? ['127.0.0.1', '::1'].includes(signedAddress)
    : signedAddress === host.toLowerCase())
  const endpointPinMatches = address.protocol === 'https:' ? proofFingerprint === fingerprint : payload.server_fingerprint === null
  if (challenge.status !== 200 || !validSignature || payload.client_nonce !== nonce || payload.device_id !== credential.device_id || payload.authority_id !== current.authority_id || payload.business_id !== current.business_id || payload.outlet_id !== current.outlet_id || payload.server_port !== expectedPort || !endpointPinMatches || address.protocol === 'http:' && !exactLoopback) refuse('The selected server did not prove possession of this Bar’s replicated device secret at this endpoint. No PIN or device credential was sent.')
  /** @type {string|null} */
  let token = null
  /** @type {unknown} */
  let sessionId = null
  try {
    const login = passwordMode ? { email: request.email?.trim().toLowerCase(), password: request.password } : { staff_id: request.staff_id, pin: request.pin }
    const response = await exchange('POST', '/v1/sessions', { deviceToken: credential.device_token, body: { ...login, outlet_id: current.outlet_id } })
    const body = object(response.body), staff = object(body.staff), device = object(body.device)
    token = typeof body.session_token === 'string' ? body.session_token : null
    sessionId = body.session_id
    // The UUID regex retains its original RegExp.test coercion for malformed
    // peer values; this is a compile-time view, not a new string guard.
    if (response.status !== 201 || !token || token.length < 20 || staff.role !== 'owner' || !/^[a-f0-9-]{36}$/i.test(/** @type {string} */ (staff.staff_id)) || !passwordMode && staff.staff_id !== request.staff_id || device.device_id !== credential.device_id || body.business_id !== current.business_id || body.outlet_id !== current.outlet_id || !Number.isSafeInteger(/** @type {number} */ (body.authority_epoch)) || /** @type {number} */ (body.authority_epoch) <= current.authority_epoch) refuse('The replacement did not authenticate this Bar owner, original device and a newer authority epoch. The saved profile was not changed.')
    // The preceding guard establishes a non-empty token of at least 20 chars;
    // this view preserves the original session token value.
    const proof = await exchange('GET', '/v1/admin/replacement', { sessionToken: /** @type {string} */ (token), deviceId: credential.device_id })
    const identity = object(object(proof.body).replacement)
    if (proof.status !== 200 || identity.authority_id !== current.authority_id || identity.business_id !== current.business_id || identity.authority_epoch !== body.authority_epoch || identity.promoted_epoch !== body.authority_epoch || identity.fenced !== false || identity.in_recovery !== false) refuse('This server is not the promoted, unfenced copy of your original Bar. No profile or saved operation was changed.')
    // Number.isSafeInteger and the epoch comparison above establish this
    // return view; the assertion does not coerce or rewrite the stored epoch.
    return { authority_epoch: /** @type {number} */ (body.authority_epoch) }
  } finally {
    if (token && sessionId) await exchange('POST', '/v1/sessions/revoke', { sessionToken: token, deviceId: credential.device_id, body: { session_id: sessionId } }).catch(() => {})
  }
}
