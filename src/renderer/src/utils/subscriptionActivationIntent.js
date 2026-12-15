// @ts-check
// CC13 — renderer-side frozen intent for subscription-request activation.
//
// The server contract already supports retry safety (verified 2026-12-14):
// admin_governed_activate_subscription_request claims command_central_operations
// by operation_id with md5(p_payload) as the request hash; the same key with
// the same digest replays the original result, and the same key with a
// different digest is refused (command_central_claim_operation). Activation
// itself is conditional on the request still being approved, and the RPC sets
// activated_at authoritatively. What was missing in the renderer was key
// stability: activateRequest minted crypto.randomUUID() per click, so an
// ambiguous outcome (timeout after commit) could never be reconciled — a
// retry issued a brand-new operation instead of replaying the original.
//
// This module mirrors the durable-intent pattern in
// utils/commercialBillingIntent.js (and utils/cashupSubmission.js): create ONE
// operation ID for the frozen activation payload, persist it (with a canonical
// payload fingerprint) BEFORE the first dispatch, and reuse the same ID across
// retries. If durable storage is unavailable the caller must not send. A
// changed payload under a pending intent (different license, company, product,
// package or add-ons) is a conflict: the previous ambiguity must be resolved
// first, never bypassed with a fresh key. Confirmed success and known server
// refusals (an explicit success:false envelope, where no activation took
// effect) clear the intent; ambiguous failures (throws/timeouts) keep it so
// the operator retries the identical operation and the server replays it.

const PREFIX = 'tsa-bonno-cc-subscription-activation-intent:v1:'

/** @typedef {{getItem(key:string):string|null,setItem(key:string,value:string):void,removeItem(key:string):void}} StorageLike */
/** @typedef {Record<string, unknown>} IntentRecord */

/** @param {unknown} value */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  const record = /** @type {Record<string, unknown>} */ (value)
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

/** @param {StorageLike|null|undefined} storage @returns {StorageLike|null} */
function storageOrDefault(storage) {
  if (storage) return storage
  if (typeof window !== 'undefined') return window.localStorage
  return null
}

function newOperationId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  return `cc-subscription-activation-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

/** Fixed reason recorded with every governed activation (server requires >= 8 chars). */
export const SUBSCRIPTION_ACTIVATION_REASON = 'Manual Command Central activation after payment approval'

/**
 * Build the frozen activation payload for one request + target license. The
 * returned object is exactly what is fingerprinted and later dispatched
 * (plus the intent's operation_id), so a retry with the same intent always
 * carries byte-identical business fields: license, company, product,
 * requested package and add-ons cannot drift between attempts.
 *
 * @param {{request?:Record<string, unknown>|null, licenseId?:string|null, lodgeId?:string|null}} input
 */
export function buildSubscriptionActivationPayload({ request, licenseId, lodgeId } = {}) {
  const requestView = /** @type {Record<string, unknown>|null|undefined} */ (request)
  return {
    license_id: licenseId || null,
    lodge_id: lodgeId || null,
    plan: requestView?.requested_plan || null,
    product_id: requestView?.product_id || null,
    commercial_package_key: requestView?.commercial_package_key || null,
    enterprise_addons: Array.isArray(requestView?.requested_addons) ? [...requestView.requested_addons] : [],
    activation_reason: SUBSCRIPTION_ACTIVATION_REASON
  }
}

/** @param {string} requestId */
export function subscriptionActivationIntentKey(requestId) {
  return `${PREFIX}${encodeURIComponent(String(requestId))}`
}

/** @param {StorageLike|null} storage @param {string} key @param {IntentRecord} intent */
function writeIntent(storage, key, intent) {
  if (!storage) return false
  const serialized = JSON.stringify(intent)
  try {
    storage.setItem(key, serialized)
    const stored = JSON.parse(storage.getItem(key) || 'null')
    return stored?.operationId === intent.operationId && stored?.fingerprint === intent.fingerprint
  } catch {
    return false
  }
}

/** @param {StorageLike|null} storage @param {string} key */
function readIntent(storage, key) {
  if (!storage) throw new Error('Durable local storage is unavailable.')
  const raw = storage.getItem(key)
  if (!raw) return null
  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || !parsed.operationId || !parsed.fingerprint) {
    throw new Error('saved subscription activation intent is invalid')
  }
  return /** @type {IntentRecord} */ (parsed)
}

/**
 * Return the durable operation ID for a frozen activation intent, creating
 * and persisting it on first use. An existing pending intent with the same
 * payload fingerprint is reused; a different payload is a conflict (resolve
 * the previous attempt first — never mint a replacement key for ambiguity).
 *
 * @param {{requestId:string, payload:Record<string, unknown>, storage?:StorageLike|null, operationIdFactory?:()=>string}} request
 * @returns {{ok:true, operationId:string, reused:boolean, key:string}|{ok:false, error:string, conflict:boolean, key:string|null}}
 */
export function getOrCreateSubscriptionActivationIntent({ requestId, payload, storage, operationIdFactory } = {}) {
  const key = requestId ? subscriptionActivationIntentKey(requestId) : null
  if (!key) return { ok: false, error: 'A subscription request is required before activation.', conflict: false, key: null }
  const targetStorage = storageOrDefault(storage)
  const fingerprint = stableStringify(payload || {})
  try {
    const existing = readIntent(targetStorage, key)
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return {
          ok: false,
          error: 'A previous activation attempt for this request is still unresolved. Retry the original license and details, or check its outcome before changing them — a new submission would risk a duplicate activation.',
          conflict: true,
          key
        }
      }
      return { ok: true, operationId: String(existing.operationId), reused: true, key }
    }
  } catch (error) {
    return { ok: false, error: `The saved activation intent could not be read safely (${error?.message || 'storage error'}). Do not activate until this device is reviewed.`, conflict: true, key }
  }
  const intent = {
    operationId: operationIdFactory ? operationIdFactory() : newOperationId(),
    requestId: String(requestId),
    fingerprint,
    payload: JSON.parse(JSON.stringify(payload || {})),
    createdAt: new Date().toISOString(),
    status: 'pending'
  }
  if (!writeIntent(targetStorage, key, intent)) {
    return { ok: false, error: 'The activation intent could not be saved durably on this device, so nothing was sent. Free space / check storage and retry.', conflict: false, key }
  }
  return { ok: true, operationId: intent.operationId, reused: false, key }
}

/**
 * Clear a settled intent. Call only after a confirmed success receipt or a
 * known server refusal (explicit success:false envelope — no activation took
 * effect). Ambiguous outcomes must keep the intent for reconciliation.
 * @param {{requestId:string, storage?:StorageLike|null}} request
 */
export function clearSubscriptionActivationIntent({ requestId, storage } = {}) {
  const targetStorage = storageOrDefault(storage)
  if (!targetStorage || !requestId) return false
  try {
    targetStorage.removeItem(subscriptionActivationIntentKey(requestId))
    return targetStorage.getItem(subscriptionActivationIntentKey(requestId)) === null
  } catch {
    return false
  }
}

/**
 * Synchronous in-flight guard. React state updates are not synchronous, so a
 * ref-backed guard is flipped before the first await to make duplicate
 * submits (double-click / Enter spam) impossible in the same tick.
 */
export function createSubmitGuard() {
  let inFlight = false
  return {
    /** @returns {boolean} true when this caller acquired the guard */
    tryStart() {
      if (inFlight) return false
      inFlight = true
      return true
    },
    finish() { inFlight = false },
    isInFlight() { return inFlight }
  }
}
