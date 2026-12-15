// @ts-check
// CC15 (bounded) — renderer-side durable intent for commercial billing.
//
// The server contract already supports retry safety (verified 2026-12-14 in
// supabase/migrations/20260721151000 + 20260721150000):
// admin_generate_commercial_invoice / admin_record_commercial_payment claim
// command_central_operations by operation_id with md5(p_payload) as the
// request hash; same key + same digest replays the original result, same key
// + different digest is refused, and the financial delta + allocation +
// audit commit together under row locks. What is missing in the renderer is
// key stability: handlers minted crypto.randomUUID() per submit, so an
// ambiguous outcome (timeout after commit) could never be reconciled.
//
// This module mirrors the existing durable-round pattern
// (utils/cashupSubmission.js): create ONE operation ID for the frozen intent,
// persist it (with a canonical payload fingerprint, target and kind) BEFORE
// the first write, verify the write landed, and reuse the same ID across
// retries. If durable storage is unavailable the caller must not send.
// A changed payload under a pending intent is a conflict: the previous
// ambiguity must be resolved first, never bypassed with a fresh key.
// Confirmed success clears the intent; refusal/ambiguity keeps it so the
// operator can retry the identical operation or reconcile by operation_id.

const PREFIX = 'tsa-bonno-cc-commercial-intent:v1:'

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
  return `cc-billing-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

/** @param {string} kind @param {string} targetKey */
export function commercialIntentKey(kind, targetKey) {
  return `${PREFIX}${encodeURIComponent(String(kind))}:${encodeURIComponent(String(targetKey))}`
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
    throw new Error('saved billing intent is invalid')
  }
  return /** @type {IntentRecord} */ (parsed)
}

/**
 * Return the durable operation ID for a frozen billing intent, creating and
 * persisting it on first use. Existing pending intent with the same payload
 * fingerprint is reused; a different payload is a conflict (resolve the
 * previous attempt first — never mint a replacement key for ambiguity).
 *
 * @param {{kind:string, targetKey:string, payload:Record<string, unknown>, storage?:StorageLike|null, operationIdFactory?:()=>string}} request
 * @returns {{ok:true, operationId:string, reused:boolean, key:string}|{ok:false, error:string, conflict:boolean, key:string|null}}
 */
export function getOrCreateCommercialIntent({ kind, targetKey, payload, storage, operationIdFactory } = {}) {
  const key = kind && targetKey ? commercialIntentKey(kind, targetKey) : null
  if (!key) return { ok: false, error: 'A billing target is required before posting.', conflict: false, key: null }
  const targetStorage = storageOrDefault(storage)
  const fingerprint = stableStringify(payload || {})
  try {
    const existing = readIntent(targetStorage, key)
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return {
          ok: false,
          error: 'A previous billing attempt for this record is still unresolved. Retry the original amount and details, or check its outcome before changing them — a new submission would risk a duplicate.',
          conflict: true,
          key
        }
      }
      return { ok: true, operationId: String(existing.operationId), reused: true, key }
    }
  } catch (error) {
    return { ok: false, error: `The saved billing intent could not be read safely (${error?.message || 'storage error'}). Do not submit until this device is reviewed.`, conflict: true, key }
  }
  const intent = {
    operationId: operationIdFactory ? operationIdFactory() : newOperationId(),
    kind: String(kind),
    targetKey: String(targetKey),
    fingerprint,
    payload: JSON.parse(JSON.stringify(payload || {})),
    createdAt: new Date().toISOString(),
    status: 'pending'
  }
  if (!writeIntent(targetStorage, key, intent)) {
    return { ok: false, error: 'The billing intent could not be saved durably on this device, so nothing was sent. Free space / check storage and retry.', conflict: false, key }
  }
  return { ok: true, operationId: intent.operationId, reused: false, key }
}

/**
 * Clear a confirmed intent. Call only after an authoritative success receipt;
 * ambiguous/refused outcomes keep the intent for reconciliation.
 * @param {{kind:string, targetKey:string, storage?:StorageLike|null}} request
 */
export function clearCommercialIntent({ kind, targetKey, storage } = {}) {
  const targetStorage = storageOrDefault(storage)
  if (!targetStorage || !kind || !targetKey) return false
  try {
    targetStorage.removeItem(commercialIntentKey(kind, targetKey))
    return targetStorage.getItem(commercialIntentKey(kind, targetKey)) === null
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
