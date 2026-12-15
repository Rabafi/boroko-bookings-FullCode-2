// @ts-check
// RS01/RS02 pure helpers for the Bar recovery audit dialog and saved-job
// polling. No React, storage or IPC here: the panel owns effects and calls,
// this module owns the validation/latch/scope rules so they stay testable
// with plain node --test. The service enforces the same reason bounds
// (admin.ts stringField min 8 / max 500 on every recovery boundary).

export const AUDIT_REASON_MIN_LENGTH = 8
export const AUDIT_REASON_MAX_LENGTH = 500

/** @typedef {'base'|'copy'|'drill'|'keys'|'till-journal'|'recovery-operations'} RecoveryAuditAction */

/** @type {Record<RecoveryAuditAction, {title: string, consequence: string, confirmLabel: string, confirmLiteral: string|null}>} */
export const RECOVERY_AUDIT_ACTION_META = {
  base: {
    title: 'Save a backup on this PC',
    consequence: 'Creates an encrypted recovery base on this PC. It does not by itself put a copy on a separate drive.',
    confirmLabel: 'Save backup',
    confirmLiteral: 'CREATE_RECOVERY_BASE'
  },
  copy: {
    title: 'Copy recovery set to another drive',
    consequence: 'Copies the latest recovery set to the configured separate destination. A folder on the same disk does not survive losing this PC.',
    confirmLabel: 'Copy recovery set',
    confirmLiteral: 'COPY_RECOVERY_SET'
  },
  drill: {
    title: 'Test a backup (isolated restore)',
    consequence: 'Restores the selected base into an isolated temporary database and checks it. Live trading data is not changed.',
    confirmLabel: 'Start test',
    confirmLiteral: 'VERIFY_RECOVERY_POINT'
  },
  keys: {
    title: 'Save encrypted recovery keys',
    consequence: 'Writes the encrypted recovery-key bundle to a file you choose. Keep it somewhere separate from the database and backup drive; earlier backups still need these keys.',
    confirmLabel: 'Save recovery keys',
    confirmLiteral: 'EXPORT_RECOVERY_KEYS'
  },
  'till-journal': {
    title: 'Save signed till journal',
    consequence: 'Exports the signed till-journal header bundle to a file you choose. The original journal is not changed.',
    confirmLabel: 'Save journal',
    confirmLiteral: null
  },
  'recovery-operations': {
    title: 'Save encrypted recovery operations',
    consequence: 'Saves an encrypted recovery-operations package to a file you choose. In offline mode this also freezes this till until it rejoins a verified replacement.',
    confirmLabel: 'Save package',
    confirmLiteral: null
  }
}

/**
 * Trim and validate an audit reason against the same bounds the service
 * enforces. The returned reason is the exact value to send; callers must
 * not substitute a remembered or previously entered reason.
 * @param {unknown} raw
 * @returns {{ok: true, reason: string} | {ok: false, reason: string, error: string}}
 */
export function validateAuditReason(raw) {
  const reason = typeof raw === 'string' ? raw.trim() : ''
  if (reason.length < AUDIT_REASON_MIN_LENGTH) {
    return {
      ok: false,
      reason,
      error: `Enter an audit reason of at least ${AUDIT_REASON_MIN_LENGTH} characters. It is recorded with this action.`
    }
  }
  if (reason.length > AUDIT_REASON_MAX_LENGTH) {
    return {
      ok: false,
      reason,
      error: `Keep the audit reason to ${AUDIT_REASON_MAX_LENGTH} characters or fewer. It is recorded with this action.`
    }
  }
  return { ok: true, reason }
}

/**
 * Synchronous one-shot submission latch. claim() must be called before any
 * await in the confirm handler so a double click, a second Enter press or a
 * shortcut in the same frame cannot dispatch twice.
 */
export function createSubmissionLatch() {
  let claimed = false
  return {
    /** @returns {boolean} true only for the first claim while unclaimed */
    claim() {
      if (claimed) return false
      claimed = true
      return true
    },
    release() { claimed = false },
    get claimed() { return claimed }
  }
}

/**
 * Compare a captured dialog intent scope against a fresh profile identity.
 * Both the per-operator job key and the full scope key must still match;
 * a changed Bar, outlet, authority epoch or operator fails closed.
 * @param {{key: string, scopeKey: string}|null|undefined} captured
 * @param {{key: string, scopeKey: string}|null|undefined} current
 * @returns {boolean}
 */
export function sameRecoveryScope(captured, current) {
  return Boolean(captured && current)
    && typeof captured.key === 'string' && captured.key.length > 0
    && captured.key === current.key
    && captured.scopeKey === current.scopeKey
}

// RS02 bounded polling for a saved recovery job. The panel persists the
// request before the first send and only ever status-checks it; these
// helpers bound that checking and verify a terminal reply belongs to the
// exact saved request before pending state is cleared.

export const RECOVERY_POLL_MAX_ATTEMPTS = 24
const RECOVERY_POLL_BASE_MS = 2000
const RECOVERY_POLL_CAP_MS = 30000
const RECOVERY_POLL_JITTER_MS = 1000

/**
 * Bounded exponential backoff with jitter for status checks: attempt 0
 * waits ~2s, doubling to a 30s cap, plus up to 1s of injected jitter.
 * @param {number} attempt zero-based poll attempt
 * @param {number} [random01] uniform in [0, 1); injected by tests
 * @returns {number} delay in milliseconds
 */
export function recoveryPollDelay(attempt, random01 = Math.random()) {
  const safeAttempt = Number.isSafeInteger(attempt) && attempt > 0 ? attempt : 0
  const capped = Math.min(RECOVERY_POLL_BASE_MS * 2 ** safeAttempt, RECOVERY_POLL_CAP_MS)
  const unit = Number.isFinite(random01) ? Math.min(1, Math.max(0, random01)) : 0
  return capped + Math.floor(unit * RECOVERY_POLL_JITTER_MS)
}

/** @param {unknown} state @returns {boolean} */
export function isTerminalRecoveryJobState(state) {
  return state === 'complete' || state === 'failed' || state === 'interrupted'
}

/**
 * A terminal job reply may clear saved pending state only when it echoes
 * the exact request ID (and, when the saved record knows it, the kind).
 * The service job record carries both fields (recoveryJobs.ts Job).
 * @param {unknown} job
 * @param {string} requestId
 * @param {unknown} [kind] saved kind, when known
 * @returns {boolean}
 */
export function recoveryJobMatchesRequest(job, requestId, kind) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) return false
  const record = /** @type {Record<string, unknown>} */ (job)
  if (record.id !== requestId) return false
  if (typeof kind === 'string' && kind.length > 0 && record.kind !== kind) return false
  return true
}

/**
 * RS02 crash-resume decision for one saved-job poll.
 *
 * A restarted panel rehydrates the persisted record (exact request ID +
 * kind) and asks the service for that job's status — it never
 * re-dispatches. This pure decision says what the poll may do with the
 * reply:
 * - 'clear'    terminal reply echoing the exact saved request: pending
 *              state may clear (the only path that removes the record).
 * - 'poll'     non-terminal reply for the saved request: keep polling.
 * - 'preserve' terminal reply for a DIFFERENT request/kind, or a reply
 *              with no usable state: the saved record stays untouched
 *              for owner review; nothing is cleared or repeated.
 * @param {unknown} saved parsed persisted record ({kind, request:{request_id}})
 * @param {unknown} job unwrapped job status reply
 * @returns {{action: 'clear'|'poll'|'preserve', reason?: 'terminal-mismatch'|'missing-state', requestId?: string, kind?: string}}
 */
export function decideSavedJobPoll(saved, job) {
  const savedRecord = saved && typeof saved === 'object' && !Array.isArray(saved)
    ? /** @type {Record<string, unknown>} */ (saved) : {}
  const request = savedRecord.request && typeof savedRecord.request === 'object' && !Array.isArray(savedRecord.request)
    ? /** @type {Record<string, unknown>} */ (savedRecord.request) : {}
  const requestId = typeof request.request_id === 'string' ? request.request_id : ''
  const kind = typeof savedRecord.kind === 'string' && savedRecord.kind.length > 0 ? savedRecord.kind : undefined
  if (!job || typeof job !== 'object' || Array.isArray(job) || typeof (/** @type {Record<string, unknown>} */ (job).state) !== 'string') {
    return { action: 'preserve', reason: 'missing-state', requestId, kind }
  }
  const state = /** @type {Record<string, unknown>} */ (job).state
  if (isTerminalRecoveryJobState(state)) {
    return recoveryJobMatchesRequest(job, requestId, kind)
      ? { action: 'clear', requestId, kind }
      : { action: 'preserve', reason: 'terminal-mismatch', requestId, kind }
  }
  return { action: 'poll', requestId, kind }
}
