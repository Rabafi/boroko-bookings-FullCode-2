// @ts-check
// CC12 (bounded) — frozen assignment intent for LicensingWorkbench.
//
// Server contract (verified 2026-12-14): admin_governed_assign_commercial_subscription
// claims command_central_operations by operation_id with md5(p_payload) as the
// request hash (20261021090000:412). The shared claim function refuses the same
// key with a different hash (DUPLICATE_OPERATION, 20260721150000:148-149) and
// replays the stored result for the same key + same hash. The main IPC handler
// returns {success:false} envelopes for thrown errors (src/main/index.js:6449,
// admin:assignCommercialSubscription catch), so a renderer envelope is
// NOT proof the server never claimed the operation; ambiguous outcomes keep
// the frozen intent here.
//
// Mirrors utils/subscriptionActivationIntent.js and
// utils/commercialBillingIntent.js: freeze the exact payload at submit,
// fingerprint it, reuse the same operation ID on an identical retry, and
// block a changed payload while the previous attempt is unresolved. Deliberate
// rotation stays with the caller: fresh assignment reviews, confirmed success,
// and the server-completed pending_remediation outcome (whose stored result
// would otherwise replay forever) release the intent explicitly.

/** @typedef {Record<string, unknown>} AssignmentPayload */
/** @typedef {{operationId: string, fingerprint: string, payload: AssignmentPayload}} LicensingAssignmentIntent */

/** @param {unknown} value */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  const record = /** @type {Record<string, unknown>} */ (value)
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

/**
 * Canonical fingerprint of a frozen assignment payload. Key order does not
 * matter; array order does (selected_addon_keys order is part of the payload
 * the server hashes).
 * @param {AssignmentPayload} payload
 * @returns {string}
 */
export function fingerprintLicensingAssignmentPayload(payload) {
  return stableStringify(payload || {})
}

export const LICENSING_ASSIGNMENT_CONFLICT_MESSAGE = 'A previous assignment attempt is still unresolved. Retry with the same assignment details to reconcile its outcome, or reopen the assignment for a fresh review if the desk confirms the previous attempt was refused. Submitting changed details under the same operation would be refused as a duplicate.'

/**
 * Freeze one assignment payload under its stable operation ID. The payload is
 * deep-copied so later form edits cannot mutate what an unresolved attempt
 * will dispatch on retry.
 * @param {{operationId: string, payload: AssignmentPayload}} input
 * @returns {LicensingAssignmentIntent}
 */
export function freezeLicensingAssignmentIntent({ operationId, payload } = {}) {
  const frozenPayload = /** @type {AssignmentPayload} */ (JSON.parse(JSON.stringify(payload || {})))
  return {
    operationId: String(operationId || ''),
    fingerprint: fingerprintLicensingAssignmentPayload(frozenPayload),
    payload: frozenPayload
  }
}

/**
 * Resolve the intent for one submit. Identical retry reuses the frozen
 * intent (dispatched payload and operation ID stay byte-identical); a changed
 * payload conflicts and must never dispatch under the pending operation ID.
 * @param {{existingIntent?: LicensingAssignmentIntent|null, operationId?: string|null, payload: AssignmentPayload}} input
 * @returns {{ok:true, intent:LicensingAssignmentIntent, reused:boolean}|{ok:false, conflict:boolean, error:string}}
 */
export function resolveLicensingAssignmentIntent({ existingIntent, operationId, payload } = {}) {
  if (existingIntent) {
    if (existingIntent.fingerprint !== fingerprintLicensingAssignmentPayload(payload || {})) {
      return { ok: false, conflict: true, error: LICENSING_ASSIGNMENT_CONFLICT_MESSAGE }
    }
    return { ok: true, intent: existingIntent, reused: true }
  }
  if (!String(operationId || '').trim()) {
    return { ok: false, conflict: false, error: 'A stable operation ID is required before saving this assignment. Reopen the assignment and try again.' }
  }
  return { ok: true, intent: freezeLicensingAssignmentIntent({ operationId: String(operationId), payload: payload || {} }), reused: false }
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
