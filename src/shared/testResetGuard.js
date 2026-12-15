// @ts-check
/**
 * CC24 pure guard logic for the disposable test-data reset surface.
 * Shared by the trusted main process (preview binding issuer/verifier in
 * src/main/domains/admin.js) and the Command Central renderer. No DOM,
 * Electron or Supabase access lives here; every decision is a pure function
 * of its inputs so both sides agree on eligibility and invalidation.
 *
 * Core separation: authorisation to ENABLE test mode is not approval to
 * reset. Execution requires a bound preview (issued by the trusted service
 * after capability checks) plus a distinct reset approval, never the
 * test-mode visibility flag alone.
 */

export const TEST_RESET_PREVIEW_TTL_MS = 5 * 60 * 1000

export const TEST_RESET_MODES = Object.freeze(['recent_activity', 'tagged_test_data', 'full_demo_reset'])

/** @param {unknown} value @returns {string} */
function asText(value) {
  return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
}

/**
 * Normalise a counts object into a sorted-key record of finite numbers so
 * key order or string/number drift in an RPC payload cannot change the
 * fingerprint of otherwise identical counts.
 * @param {unknown} counts
 * @returns {Record<string, number>}
 */
export function normalizeResetCounts(counts) {
  /** @type {Record<string, number>} */
  const normalized = {}
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return normalized
  for (const key of Object.keys(counts).sort()) {
    const raw = Reflect.get(counts, key)
    const num = typeof raw === 'number' ? raw : Number(raw)
    normalized[key] = Number.isFinite(num) ? Math.trunc(num) : 0
  }
  return normalized
}

/**
 * Canonical string form of a preview intent: actor, disposable target,
 * mode, days, affected counts, revision and audit identity.
 * @param {{actorId?: unknown, targetId?: unknown, mode?: unknown, days?: unknown, counts?: unknown, revision?: unknown, auditIdentity?: unknown}} input
 * @returns {string}
 */
export function canonicalResetPreviewInput(input = {}) {
  return JSON.stringify({
    v: 1,
    actorId: asText(input.actorId),
    targetId: asText(input.targetId),
    mode: asText(input.mode),
    days: Number(input.days || 0),
    counts: normalizeResetCounts(input.counts),
    revision: asText(input.revision),
    auditIdentity: asText(input.auditIdentity)
  })
}

/**
 * Deterministic fingerprint (cyrb53, two seeds) of the canonical preview
 * intent. Integrity in the trusted service comes from the stored binding
 * record itself; the fingerprint lets renderer and main detect any edit,
 * scope change or new data between preview and execution.
 * @param {{actorId?: unknown, targetId?: unknown, mode?: unknown, days?: unknown, counts?: unknown, revision?: unknown, auditIdentity?: unknown}} input
 * @returns {string}
 */
export function resetPreviewFingerprint(input = {}) {
  const text = canonicalResetPreviewInput(input)
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0')
  return `trp1:${hex(h2)}${hex(h1)}`
}

/**
 * @typedef {{
 *   id: string, actorId: string, targetId: string, mode: string, days: number,
 *   counts: Record<string, number>, revision: string, auditIdentity: string,
 *   fingerprint: string, issuedAt: string, expiresAt: string,
 *   previewId: string|null, previewDigest: string|null, governedContractAvailable: boolean
 * }} ResetPreviewBinding
 */

/**
 * Create a preview binding. The caller (trusted main process) supplies the
 * id; renderer code must never mint bindings. `previewId`/`previewDigest`
 * identify the server-side governed preview record (null on the retained
 * pre-deployment diagnostics path, where execution stays unavailable).
 * @param {{id: string, actorId?: unknown, targetId?: unknown, mode?: unknown, days?: unknown, counts?: unknown, revision?: unknown, auditIdentity?: unknown, previewId?: unknown, previewDigest?: unknown, governedContractAvailable?: boolean, nowMs?: number, ttlMs?: number}} input
 * @returns {ResetPreviewBinding}
 */
export function createResetPreviewBinding(input) {
  const nowMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now()
  const ttlMs = Number.isFinite(input.ttlMs) ? Number(input.ttlMs) : TEST_RESET_PREVIEW_TTL_MS
  const binding = {
    id: asText(input.id),
    actorId: asText(input.actorId),
    targetId: asText(input.targetId),
    mode: asText(input.mode),
    days: Number(input.days || 0),
    counts: normalizeResetCounts(input.counts),
    revision: asText(input.revision),
    auditIdentity: asText(input.auditIdentity),
    fingerprint: '',
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
    previewId: asText(input.previewId) || null,
    previewDigest: asText(input.previewDigest) || null,
    governedContractAvailable: input.governedContractAvailable === true
  }
  binding.fingerprint = resetPreviewFingerprint(binding)
  return binding
}

/**
 * Synchronously consume a preview binding from the main-process store.
 * The get and the delete happen in the same synchronous step with no
 * intervening await, and the delete result is honoured: exactly one
 * concurrent caller can win a given binding. Callers must invoke this
 * before any await on every execution entry (IPC handler and direct
 * domain callers alike) — a binding object read earlier across an await
 * must never be trusted again.
 * @param {{get: (id: string) => unknown, delete: (id: string) => boolean}} bindings
 * @param {unknown} bindingId
 * @returns {object|null} the consumed binding, or null when missing/already consumed
 */
export function consumeResetPreviewBindingOnce(bindings, bindingId) {
  const id = asText(bindingId)
  if (!id || !bindings || typeof bindings.get !== 'function' || typeof bindings.delete !== 'function') return null
  const binding = bindings.get(id)
  if (!binding || typeof binding !== 'object') return null
  if (!bindings.delete(id)) return null
  return binding
}

/**
 * Whether an RPC error means the governed test-reset contract is absent
 * (migration not deployed). PostgREST reports a missing function with
 * code PGRST202; direct PostgreSQL reports 42883 / "does not exist".
 * Any other error is a real failure, not contract absence.
 * @param {{code?: unknown, message?: unknown}|null|undefined} error
 * @returns {boolean}
 */
export function isGovernedTestResetContractAbsentError(error) {
  if (!error || typeof error !== 'object') return false
  const code = asText(Reflect.get(error, 'code')).trim().toUpperCase()
  if (code === 'PGRST202' || code === '42883') return true
  const message = asText(Reflect.get(error, 'message')).toLowerCase()
  return /cc_(create_test_reset_preview|run_governed_test_reset|get_test_reset_receipt)/.test(message)
    && /could not find|does not exist|not found|schema cache/.test(message)
}

export const GOVERNED_TEST_RESET_CONTRACT_ABSENT_MESSAGE = 'The governed transactional test-reset contract is not deployed on this backend yet, so Run Reset stays unavailable. Preview diagnostics are retained; deploy the governed test-reset migration (and classify the lodge disposable), then preview again. No reset was performed.'

/** @param {unknown} binding @param {number} [nowMs] @returns {boolean} */
export function isResetPreviewExpired(binding, nowMs = Date.now()) {
  if (!binding || typeof binding !== 'object') return true
  const expiresAt = Date.parse(asText(Reflect.get(binding, 'expiresAt')))
  return !Number.isFinite(expiresAt) || nowMs > expiresAt
}

/**
 * Validate a stored binding against the current intent. Any mismatch is a
 * distinct reason code; callers must perform zero mutations on failure.
 * @param {{binding?: unknown, actorId?: unknown, targetId?: unknown, mode?: unknown, days?: unknown, counts?: unknown, revision?: unknown, auditIdentity?: unknown, nowMs?: number, consumed?: boolean}} input
 * @returns {{ok: boolean, reasons: string[]}}
 */
export function validateResetPreviewBinding(input = {}) {
  const reasons = []
  const binding = input.binding && typeof input.binding === 'object' ? input.binding : null
  if (!binding || !asText(Reflect.get(binding, 'id'))) {
    return { ok: false, reasons: ['preview_missing'] }
  }
  if (input.consumed) reasons.push('preview_consumed')
  if (isResetPreviewExpired(binding, Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now())) {
    reasons.push('preview_expired')
  }
  if (asText(input.actorId) !== asText(Reflect.get(binding, 'actorId'))) reasons.push('preview_actor_mismatch')
  if (asText(input.targetId) !== asText(Reflect.get(binding, 'targetId'))) reasons.push('preview_target_mismatch')
  if (asText(input.mode) !== asText(Reflect.get(binding, 'mode'))) reasons.push('preview_mode_mismatch')
  if (Number(input.days || 0) !== Number(Reflect.get(binding, 'days') || 0)) reasons.push('preview_days_mismatch')
  if (asText(input.auditIdentity) !== asText(Reflect.get(binding, 'auditIdentity'))) reasons.push('preview_audit_mismatch')
  const currentFingerprint = resetPreviewFingerprint({
    actorId: Reflect.get(binding, 'actorId'),
    targetId: Reflect.get(binding, 'targetId'),
    mode: Reflect.get(binding, 'mode'),
    days: Reflect.get(binding, 'days'),
    counts: input.counts,
    revision: input.revision,
    auditIdentity: Reflect.get(binding, 'auditIdentity')
  })
  if (currentFingerprint !== asText(Reflect.get(binding, 'fingerprint'))) reasons.push('preview_counts_mismatch')
  return { ok: reasons.length === 0, reasons }
}

/**
 * @typedef {'unknown'|'enabled'|'disabled'|'error'} TestResetFeatureState
 * @typedef {'unknown'|'ok'|'error'} TestResetAuditState
 */

/**
 * Eligibility decision for the reset surface. `authorisedToEnable` (may
 * switch test mode on) and `resetApproved` (may execute a bound preview)
 * are deliberately separate inputs: neither implies the other. Unknown
 * feature state, a failed audit read or a missing preview all fail closed.
 * @param {{featureState?: string, auditState?: string, binding?: unknown, resetApproved?: boolean, confirmationValid?: boolean, authorisedToEnable?: boolean, governedContractAvailable?: boolean}} input
 * @returns {{canEnable: boolean, canPreview: boolean, canExecute: boolean, blockedReasons: string[]}}
 */
export function evaluateTestResetEligibility(input = {}) {
  const reasons = []
  if (input.featureState === 'error') reasons.push('feature_error')
  else if (input.featureState === 'unknown' || !input.featureState) reasons.push('feature_unknown')
  else if (input.featureState === 'disabled') reasons.push('feature_disabled')
  else if (input.featureState !== 'enabled') reasons.push('feature_unknown')

  if (input.auditState === 'error') reasons.push('audit_failed')
  else if (input.auditState !== 'ok') reasons.push('audit_unknown')

  const hasBinding = Boolean(input.binding && typeof input.binding === 'object' && asText(Reflect.get(input.binding, 'id')))
  if (!hasBinding) reasons.push('preview_missing')
  if (input.resetApproved !== true) reasons.push('reset_not_approved')
  if (input.confirmationValid !== true) reasons.push('confirmation_missing')

  // Execution additionally requires the deployed governed transactional
  // contract. Preview/diagnostics stay available without it; Run Reset
  // does not. The binding's own flag counts only alongside the explicit
  // top-level availability reported by the trusted service for this preview.
  const bindingGoverned = Boolean(input.binding && typeof input.binding === 'object' && Reflect.get(input.binding, 'governedContractAvailable') === true)
  const governedAvailable = input.governedContractAvailable === true && bindingGoverned
  if (!governedAvailable) reasons.push('governed_contract_absent')

  const canPreview = input.featureState === 'enabled' && input.auditState === 'ok'
  return {
    canEnable: input.authorisedToEnable === true && input.featureState === 'disabled',
    canPreview,
    canExecute: canPreview && hasBinding && input.resetApproved === true && input.confirmationValid === true && governedAvailable,
    blockedReasons: reasons
  }
}

/**
 * Mask an identifier for diagnostic display: operators/evidence stay
 * recognisable enough to correlate, secrets and emails never render raw.
 * @param {unknown} value
 * @returns {string}
 */
export function maskDiagnosticId(value) {
  const text = asText(value).trim()
  if (!text) return '—'
  const at = text.indexOf('@')
  if (at > 0) return `${text.slice(0, 1)}***@${text.slice(at + 1)}`
  if (text.length > 8) return `${text.slice(0, 4)}…${text.slice(-4)}`
  return `${text.slice(0, 1)}***`
}
