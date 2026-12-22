// @ts-check
/**
 * Durable split/transfer recovery envelope (Bar Open Tabs).
 * Client-side companion to the server idempotency contracts:
 * - split_pos_tab_evenly keyed by idempotency_key (22000 on conflict, replay on match)
 * - transfer_pos_tab_waiter keyed by p_operation_id (idempotency_conflict on mismatch, replay on match)
 *
 * Outcome vocabulary:
 * - not_sent: local validation failed before dispatch (safe to correct locally)
 * - in_flight: dispatched, not yet resolved (duplicate submission disabled)
 * - unknown: timeout/transport loss/crash/ambiguous response (replay original key only)
 * - committed: authoritative success for the exact key (archive local attempt)
 * - rejected: proven terminal server rejection, no side effects (corrected attempt gets a new key)
 * - needs_review: conflicting/inaccessible/corrupt evidence (keep record, support path)
 */

/** @typedef {'split' | 'transfer'} RecoveryKind */
/** @typedef {'not_sent' | 'in_flight' | 'unknown' | 'committed' | 'rejected' | 'needs_review'} RecoveryOutcome */
/** @typedef {{operationId: string | null, kind: RecoveryKind, tenantId: string | null, outletId: string | null, sourceTabId: string | null, actorId: string | null, expectedVersion: unknown, payload: Record<string, unknown>, payloadFingerprint: string | undefined, request: Record<string, unknown> | null, createdAt: unknown, lastCheckedAt: unknown, outcome: unknown, authoritativeResult: unknown, lastCode: unknown, [field: string]: unknown}} RecoveryEnvelope */
/** @typedef {{tenantId?: string | null, sourceTabId?: string}} RecoveryScope */
/** @typedef {{length: number, getItem(key: string): string | null, setItem(key: string, value: string): void, removeItem(key: string): void, key(index: number): string | null}} RecoveryStorage */
/** @typedef {{outcome: RecoveryOutcome, code: unknown, terminal: boolean}} RecoveryClassification */
/** @typedef {{envelope: RecoveryEnvelope | null, corrupt: boolean, key: string | null, storageError?: boolean, raw?: string}} RecoveryReadResult */
/** @typedef {{ok: true, key: string} | {ok: false, key: string, error: string}} RecoveryWriteResult */
/** @typedef {{envelope?: RecoveryEnvelope | null, actorId?: unknown, actorRole?: unknown}} ReplayAuthOptions */
/** @typedef {{kind: RecoveryKind, tenantId?: unknown, sourceTabId?: unknown, outletId?: unknown, actorId?: unknown, expectedVersion?: unknown, payload?: Record<string, unknown>, operationId?: unknown, request?: Record<string, unknown> | null}} NewRecoveryEnvelopeInput */
/** @typedef {{kind?: RecoveryKind, tenantId?: string | null, sourceTabId?: string, actorId?: unknown, actorRole?: unknown, canReplay?: (options: ReplayAuthOptions) => boolean, dispatch?: (args: Record<string, unknown>) => unknown, storageKey?: string | null}} ReplayOperationOptions */
/** @typedef {{kind?: RecoveryKind, tenantId?: string | null, sourceTabId?: string, outletId?: string | null, actorId?: string | null, expectedVersion?: unknown, payload?: Record<string, unknown>, request?: Record<string, unknown>, corrected?: boolean, dispatch?: (args: Record<string, unknown>) => unknown}} SubmitOperationOptions */
/** @typedef {{key: string, kind: RecoveryKind, corrupt: true, raw: string} | {key: string, kind: RecoveryKind, corrupt: false, legacy: boolean, envelope: RecoveryEnvelope}} RecoveryListItem */

export const TAB_RECOVERY_SCHEMA_VERSION = 1

export const TAB_RECOVERY_OUTCOMES = Object.freeze({
  NOT_SENT: 'not_sent',
  IN_FLIGHT: 'in_flight',
  UNKNOWN: 'unknown',
  COMMITTED: 'committed',
  REJECTED: 'rejected',
  NEEDS_REVIEW: 'needs_review'
})

// Where a domain/IPC result came from. The classifier must never treat a
// transport-layer failure as proof about server state, and must never treat
// a bare success:false without a verified pre-mutation contract as proof
// that nothing was written.
export const TAB_RECOVERY_PROVENANCE = Object.freeze({
  LOCAL_VALIDATION: 'local-validation',
  SERVER_RPC_RESPONSE: 'server-rpc-response',
  TRANSPORT_ERROR: 'transport-error',
  IPC_TRANSPORT_ERROR: 'ipc-transport-error'
})

// Rejection codes whose server contract has been verified to return BEFORE
// any mutation, for both split_pos_tab_evenly and transfer_pos_tab_waiter:
// every `success:false` return in the deployed definitions precedes the
// operation-row insert and all tab writes (see the operation-table contract
// assertions in the recovery test suite). A code outside this set proves
// nothing about side effects, even on a first attempt.
const TERMINAL_REJECTION_CODES = new Set([
  'invalid_transfer',
  'invalid_split',
  'tab_version_required',
  'tab_version_conflict',
  'tab_not_found',
  'bar_scope_required',
  'waiter_shift_required',
  'target_waiter_shift_required',
  'operator_proof_invalid',
  'till_operator_session_expired',
  'tab_not_owned',
  'offline_split_blocked',
  'offline_transfer_blocked'
])

// Terminal even when the same key was dispatched before: a committed
// original always leaves an operation row, and both RPCs consult that row
// before validating versions, so a version conflict on replay proves the
// original did not commit. Every other code on replay stays unknown because
// a still-running original (or a rotated proof/owner) cannot be excluded.
const REPLAY_TERMINAL_CODES = new Set([
  'tab_version_conflict'
])

const REVIEW_CODES = new Set([
  'idempotency_conflict'
])

const CONFLICT_TEXT_PATTERN = /already used for different|different payload/i

/** @param {unknown} value @returns {string | null} */
function asId(value) {
  const text = String(value || '').trim()
  return text || null
}

/** @returns {RecoveryStorage | null} */
function storage() {
  try {
    const browser = /** @type {typeof globalThis & {window?: {localStorage?: RecoveryStorage}}} */ (globalThis)
    if (typeof browser.window !== 'undefined' && browser.window.localStorage) return browser.window.localStorage
    const globalStorage = /** @type {typeof globalThis & {localStorage?: RecoveryStorage}} */ (globalThis)
    if (typeof globalStorage.localStorage !== 'undefined') return globalStorage.localStorage
  } catch {}
  return null
}

/** @param {RecoveryKind} kind @param {RecoveryScope} [scope] @returns {string} */
export function scopedRecoveryKey(kind, { tenantId = null, sourceTabId = '' } = {}) {
  const tabId = asId(sourceTabId) || 'unknown-tab'
  const tenant = asId(tenantId)
  // Scoped key first; legacy tab-only key remains readable for migration.
  if (tenant) return `hpos:pending-tab-op:${kind}:${tenant}:${tabId}`
  return `hpos:pending-tab-op:${kind}:${tabId}`
}

/** @param {RecoveryKind} kind @param {string} [sourceTabId] @returns {string} */
export function legacyRecoveryKey(kind, sourceTabId = '') {
  const tabId = asId(sourceTabId) || 'unknown-tab'
  if (kind === 'split') return `hpos:pending-split:${tabId}`
  return `hpos:pending-waiter-transfer:${tabId}`
}

/** @param {RecoveryKind} kind @param {string} [sourceTabId] @returns {string} */
export function quarantineKey(kind, sourceTabId = '') {
  const tabId = asId(sourceTabId) || 'unknown-tab'
  return `hpos:quarantine-tab-op:${kind}:${tabId}:${new Date().toISOString().replace(/[:.]/g, '-')}`
}

/** @param {unknown} [payload] @returns {string | undefined} */
export function stableFingerprint(payload = {}) {
  return JSON.stringify(payload)
}

/** @param {{splitCount: unknown, sourceTabVersion: unknown}} input */
export function buildSplitPayload({ splitCount, sourceTabVersion }) {
  return {
    split_count: Number(splitCount),
    source_tab_version: Number(sourceTabVersion)
  }
}

/** @param {{targetWaiterId: unknown, targetShiftId: unknown, expectedTabVersion: unknown, notes: unknown}} input */
export function buildTransferPayload({ targetWaiterId, targetShiftId, expectedTabVersion, notes }) {
  return {
    target_waiter_id: asId(targetWaiterId),
    target_shift_id: asId(targetShiftId),
    expected_tab_version: Number(expectedTabVersion),
    notes: notes ? String(notes).trim().slice(0, 1000) || null : null
  }
}

/** @param {{kind: RecoveryKind, tenantId?: unknown, outletId?: unknown, sourceTabId: unknown, actorId?: unknown, expectedVersion?: unknown, payload?: Record<string, unknown>, operationId?: unknown, request?: Record<string, unknown> | null}} input @returns {RecoveryEnvelope} */
export function newRecoveryEnvelope({ kind, tenantId = null, outletId = null, sourceTabId, actorId = null, expectedVersion = null, payload = {}, operationId = null, request = null }) {
  const now = new Date().toISOString()
  const runtime = /** @type {typeof globalThis & {crypto?: {randomUUID?: () => string}}} */ (globalThis)
  return {
    schemaVersion: TAB_RECOVERY_SCHEMA_VERSION,
    operationId: asId(operationId) || (typeof runtime.crypto !== 'undefined' && runtime.crypto.randomUUID ? runtime.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`),
    kind,
    tenantId: asId(tenantId),
    outletId: asId(outletId),
    sourceTabId: asId(sourceTabId),
    actorId: asId(actorId),
    expectedVersion: Number.isInteger(Number(expectedVersion)) && Number(expectedVersion) > 0 ? Number(expectedVersion) : null,
    payload: { ...(payload || {}) },
    payloadFingerprint: stableFingerprint(payload || {}),
    // The exact dispatch arguments, stored verbatim at submit time. Replays
    // resubmit THIS object plus the operation key: never rebuilt from
    // current form state, tab cache, or shift listings.
    request: request && typeof request === 'object' ? /** @type {Record<string, unknown>} */ ({ ...request }) : null,
    createdAt: now,
    lastCheckedAt: null,
    outcome: TAB_RECOVERY_OUTCOMES.UNKNOWN,
    authoritativeResult: null,
    lastCode: null
  }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isEnvelope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = /** @type {Record<string, unknown>} */ (value)
  const operationId = record.operationId || record.operationKey || record.operation_id
  if (typeof operationId !== 'string' || !operationId.trim()) return false
  if (typeof record.payloadFingerprint !== 'string' || !record.payloadFingerprint) return false
  // Legacy unstamped records predate schemaVersion/kind/outcome. When any of
  // them is stamped it must be a value this build can replay exactly;
  // anything else is a corrupt shape for quarantine, never a guess.
  if (record.schemaVersion !== undefined && record.schemaVersion !== null
    && Number(record.schemaVersion) !== TAB_RECOVERY_SCHEMA_VERSION) return false
  if (record.kind !== undefined && record.kind !== null && record.kind !== 'split' && record.kind !== 'transfer') return false
  if (record.outcome !== undefined && record.outcome !== null
    && !Object.values(TAB_RECOVERY_OUTCOMES).includes(/** @type {RecoveryOutcome} */ (record.outcome))) return false
  if (record.payload !== undefined && record.payload !== null
    && (typeof record.payload !== 'object' || Array.isArray(record.payload))) return false
  if (record.request !== undefined && record.request !== null
    && (typeof record.request !== 'object' || Array.isArray(record.request))) return false
  // The fingerprint binds the stored payload to the operation key. Legacy
  // records without a payload keep their historic readable shape.
  if (record.payload && typeof record.payload === 'object' && !Array.isArray(record.payload)
    && record.payloadFingerprint !== stableFingerprint(/** @type {Record<string, unknown>} */ (record.payload))) return false
  return true
}

/** @param {unknown} raw @returns {RecoveryEnvelope | null} */
function normalizeEnvelope(raw) {
  if (!isEnvelope(raw)) return null
  return {
    schemaVersion: Number(raw.schemaVersion) || TAB_RECOVERY_SCHEMA_VERSION,
    operationId: asId(raw.operationId || raw.operationKey || raw.operation_id),
    kind: raw.kind === 'transfer' ? 'transfer' : 'split',
    tenantId: asId(raw.tenantId),
    outletId: asId(raw.outletId),
    sourceTabId: asId(raw.sourceTabId),
    actorId: asId(raw.actorId),
    expectedVersion: raw.expectedVersion ?? null,
    payload: raw.payload && typeof raw.payload === 'object' ? /** @type {Record<string, unknown>} */ (raw.payload) : {},
    payloadFingerprint: String(raw.payloadFingerprint || ''),
    request: raw.request && typeof raw.request === 'object' ? /** @type {Record<string, unknown>} */ ({ ...raw.request }) : null,
    createdAt: raw.createdAt || null,
    lastCheckedAt: raw.lastCheckedAt || null,
    outcome: raw.outcome || TAB_RECOVERY_OUTCOMES.UNKNOWN,
    authoritativeResult: raw.authoritativeResult || null,
    lastCode: raw.lastCode || null
  }
}

/** @param {RecoveryKind} kind @param {RecoveryScope} [scope] @returns {RecoveryReadResult} */
export function readRecoveryEnvelope(kind, { tenantId = null, sourceTabId = '' } = {}) {
  const keys = [scopedRecoveryKey(kind, { tenantId, sourceTabId }), legacyRecoveryKey(kind, sourceTabId)]
  const store = storage()
  if (!store) return { envelope: null, corrupt: false, key: keys[0], storageError: true }
  const requestedTenant = asId(tenantId)
  const requestedTab = asId(sourceTabId)
  for (const key of keys) {
    let raw = null
    try {
      raw = store.getItem(key)
    } catch {
      return { envelope: null, corrupt: false, key, storageError: true }
    }
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw)
      const envelope = normalizeEnvelope(parsed)
      if (!envelope) return { envelope: null, corrupt: true, key, raw }
      // A stamped record from another tenant/tab found under this key (for
      // example the shared legacy key) is not this scope's pending work:
      // never surface it here, mirroring the inbox tenant filter. The
      // record itself is left untouched for its own scope.
      if (requestedTenant && envelope.tenantId
        && envelope.tenantId.toLowerCase() !== requestedTenant.toLowerCase()) continue
      if (requestedTab && envelope.sourceTabId && envelope.sourceTabId !== requestedTab) continue
      return { envelope, corrupt: false, key }
    } catch {
      return { envelope: null, corrupt: true, key, raw }
    }
  }
  return { envelope: null, corrupt: false, key: keys[0] }
}

/** @param {RecoveryKind} kind @param {RecoveryEnvelope} envelope @param {RecoveryScope} [scope] @returns {RecoveryWriteResult} */
export function writeRecoveryEnvelope(kind, envelope, { tenantId = null, sourceTabId = '' } = {}) {
  const store = storage()
  const key = scopedRecoveryKey(kind, { tenantId: envelope?.tenantId || tenantId, sourceTabId: envelope?.sourceTabId || sourceTabId })
  if (!store) return { ok: false, key, error: 'Local recovery storage is unavailable.' }
  try {
    store.setItem(key, JSON.stringify(envelope))
    return { ok: true, key }
  } catch (error) {
    const detail = /** @type {{message?: unknown} | null | undefined} */ (error)?.message || 'Local recovery storage is full or unavailable.'
    return { ok: false, key, error: `Local recovery storage failed (${detail}).` }
  }
}

/**
 * Exact-key companions to the derived-key helpers above. The inbox lists by
 * scanning stored keys, but replay re-derives `[scoped, legacy]` keys — a
 * record stored under any other key shape (tenant segment from another
 * session, pre-scoping layout) is listed yet unreplayable, surfacing as
 * "no saved operation". Reading and writing back the exact listed key keeps
 * one record, never duplicates, and lets the server answer truthfully.
 */
/** @param {string} key @returns {RecoveryReadResult} */
export function readRecoveryEnvelopeByKey(key) {
  const store = storage()
  if (!store) return { envelope: null, corrupt: false, key, storageError: true }
  let raw = null
  try {
    raw = store.getItem(key)
  } catch {
    return { envelope: null, corrupt: false, key, storageError: true }
  }
  if (!raw) return { envelope: null, corrupt: false, key }
  try {
    const envelope = normalizeEnvelope(JSON.parse(raw))
    if (!envelope) return { envelope: null, corrupt: true, key, raw }
    return { envelope, corrupt: false, key }
  } catch {
    return { envelope: null, corrupt: true, key, raw }
  }
}

/** @param {string} key @param {RecoveryEnvelope} envelope @returns {RecoveryWriteResult} */
export function writeRecoveryEnvelopeByKey(key, envelope) {
  const store = storage()
  if (!store) return { ok: false, key, error: 'Local recovery storage is unavailable.' }
  try {
    store.setItem(key, JSON.stringify(envelope))
    return { ok: true, key }
  } catch (error) {
    const detail = /** @type {{message?: unknown} | null | undefined} */ (error)?.message || 'Local recovery storage is full or unavailable.'
    return { ok: false, key, error: `Local recovery storage failed (${detail}).` }
  }
}

/** @param {string} key */
export function removeRecoveryKey(key) {
  const store = storage()
  if (!store) return
  try {
    store.removeItem(key)
  } catch {}
}

/** @param {RecoveryKind} kind @param {RecoveryScope} [scope] */
export function clearRecoveryEnvelope(kind, { tenantId = null, sourceTabId = '' } = {}) {
  const store = storage()
  if (!store) return
  for (const key of [scopedRecoveryKey(kind, { tenantId, sourceTabId }), legacyRecoveryKey(kind, sourceTabId)]) {
    try {
      store.removeItem(key)
    } catch {}
  }
}

/** @param {RecoveryKind} kind @param {{sourceTabId?: string, raw?: unknown}} [options] @returns {string | null} */
export function quarantineRecoveryRecord(kind, { sourceTabId = '', raw = null } = {}) {
  const store = storage()
  if (!store) return null
  const key = quarantineKey(kind, sourceTabId)
  try {
    store.setItem(key, typeof raw === 'string' ? raw : JSON.stringify({ quarantinedAt: new Date().toISOString(), raw }))
    return key
  } catch {
    return null
  }
}

/** @param {unknown} result @returns {boolean} */
function hasServerEvidence(result) {
  if (!result || typeof result !== 'object') return false
  const evidence = /** @type {Record<string, unknown>} */ (result)
  return Boolean(
    evidence.tab || evidence.source_tab || evidence.new_tabs ||
    evidence.replayed === true || evidence.already_applied === true
  )
}

/**
 * Classify a domain/IPC result into the recovery outcome vocabulary.
 *
 * Provenance-aware rules (see A1):
 * - Thrown transport errors, timeouts, crashes, and null results are always
 *   unknown, except explicit idempotency-conflict evidence (needs_review).
 * - An explicit domain-asserted `outcome: 'unknown'` always wins: the domain
 *   is closer to the transport than this classifier.
 * - `success: true` commits ONLY with server evidence (tab/source_tab/
 *   new_tabs/replayed flag). A bare `{ success: true }` is unknown, never
 *   manufactured commitment.
 * - `success: false` with a review code (or SQLSTATE 22000 plus
 *   conflict text) is needs_review. SQLSTATE or message text alone never
 *   decides anything else.
 * - `success: false` with a verified terminal code is rejected on a FRESH
 *   key (nothing left this device under it before this synchronous
 *   pre-mutation rejection). On a PREVIOUSLY SENT key only
 *   `tab_version_conflict` stays terminal (a committed original would have
 *   replayed its stored result instead); every other replay failure is
 *   unknown because a still-running original, rotated proof, or new owner
 *   cannot be excluded.
 * - Generic `success: false` without a verified code is unknown.
 *
 * @param {unknown} [result] domain/IPC envelope (may carry outcome/code/provenance)
 * @param {unknown} [error] thrown transport error, if any
 * @param {{keyPreviouslySent?: boolean}} [context] `{ keyPreviouslySent: boolean }`
 * @returns {RecoveryClassification}
 */
export function classifyTabOperationOutcome(result = null, error = null, context = {}) {
  const { keyPreviouslySent = false } = context || {}
  if (error != null || result == null) {
    const message = String(/** @type {{message?: unknown} | null | undefined} */ (error)?.message || error || '')
    if (CONFLICT_TEXT_PATTERN.test(message)) {
      return { outcome: TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW, code: 'idempotency_conflict', terminal: false }
    }
    return { outcome: TAB_RECOVERY_OUTCOMES.UNKNOWN, code: null, terminal: false }
  }
  // The result may be a primitive or partial RPC envelope; direct property reads are retained and values stay unknown.
  const response = /** @type {Record<string, unknown>} */ (result)
  if (response.outcome === TAB_RECOVERY_OUTCOMES.UNKNOWN) {
    return { outcome: TAB_RECOVERY_OUTCOMES.UNKNOWN, code: response.code || null, terminal: false }
  }
  if (response.success === true) {
    if (!hasServerEvidence(result)) {
      return { outcome: TAB_RECOVERY_OUTCOMES.UNKNOWN, code: response.code || null, terminal: false }
    }
    return { outcome: TAB_RECOVERY_OUTCOMES.COMMITTED, code: response.code || null, terminal: true }
  }
  if (response.success === false) {
    const code = String(response.code || response.error_code || '').trim() || null
    const errorRecord = /** @type {{code?: unknown} | null | undefined} */ (response.error)
    const sqlState = String(response.sqlState || response.sqlstate || errorRecord?.code || '').trim() || null
    const message = String(response.error || '')
    if ((code && REVIEW_CODES.has(code)) || (sqlState === '22000' && CONFLICT_TEXT_PATTERN.test(message))) {
      return { outcome: TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW, code: code || 'idempotency_conflict', terminal: false }
    }
    if (code && TERMINAL_REJECTION_CODES.has(code)) {
      if (!keyPreviouslySent) return { outcome: TAB_RECOVERY_OUTCOMES.REJECTED, code, terminal: true }
      if (REPLAY_TERMINAL_CODES.has(code)) return { outcome: TAB_RECOVERY_OUTCOMES.REJECTED, code, terminal: true }
      return { outcome: TAB_RECOVERY_OUTCOMES.UNKNOWN, code, terminal: false }
    }
    return { outcome: TAB_RECOVERY_OUTCOMES.UNKNOWN, code, terminal: false }
  }
  return { outcome: TAB_RECOVERY_OUTCOMES.UNKNOWN, code: null, terminal: false }
}

/** @param {RecoveryEnvelope | null | undefined} envelope @returns {string | null} */
export function describeRecoveryEnvelope(envelope) {
  if (!envelope) return null
  const shortKey = String(envelope.operationId || '').slice(0, 8)
  if (envelope.kind === 'split') {
    return `Split ${envelope.payload?.split_count || '?'} ways (key ${shortKey}…, ${envelope.createdAt ? new Date(/** @type {string | number} */ (envelope.createdAt)).toLocaleString() : 'unknown time'})`
  }
  return `Waiter transfer (key ${shortKey}…, ${envelope.createdAt ? new Date(/** @type {string | number} */ (envelope.createdAt)).toLocaleString() : 'unknown time'})`
}

const OFFLINE_REUSABLE_CODES = new Set(['offline_split_blocked', 'offline_transfer_blocked'])

/**
 * Operator-facing copy for an execution result. Terminal rejections may
 * state that nothing was posted; every uncertain outcome states uncertainty
 * explicitly and never offers a corrected key.
 */
/** @param {RecoveryKind} kind @param {Partial<RecoveryClassification>} [classification] @param {unknown} [result] @param {string | null} [operationId] @returns {string | null} */
export function recoveryResultMessage(kind, classification = {}, result = null, operationId = null) {
  const noun = kind === 'split' ? 'split' : 'transfer'
  const serverError = String(/** @type {{error?: unknown} | null | undefined} */ (result)?.error || '').trim()
  const shortKey = operationId ? String(operationId).slice(0, 8) : null
  if (classification.outcome === TAB_RECOVERY_OUTCOMES.COMMITTED) return null
  if (classification.outcome === TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW) {
    return `This ${noun} key conflicts with different details (${classification.code || 'idempotency_conflict'}). Outcome not confirmed: keep this record and ask support to inspect operation ${shortKey || 'unknown'}… before posting a correction.`
  }
  if (classification.outcome === TAB_RECOVERY_OUTCOMES.REJECTED) {
    if (typeof classification.code === 'string' && OFFLINE_REUSABLE_CODES.has(classification.code)) {
      return 'The server could not be reached, so nothing was sent. Retry the original when back online.'
    }
    const prefix = serverError ? `${serverError} ` : `The server rejected this ${noun}. `
    return `${prefix}No ${noun} was posted. Correct the details and use Start corrected attempt for a new key.`
  }
  const prefix = serverError ? `${serverError} ` : `Could not confirm this ${noun}. `
  return `${prefix}Outcome not confirmed: use Check status to replay the original operation under its saved key. Do not change the details until it resolves.`
}

// ---------------------------------------------------------------------------
// Operation-oriented execution (A2). Form-based new attempts and
// journal-based replays are separate entry paths sharing one classifier.
// The component never rebuilds a replay from editable fields.
// ---------------------------------------------------------------------------

/** @param {RecoveryKind} kind @param {RecoveryScope} [scope] @returns {string} */
export function resolvedRecoveryKey(kind, { tenantId = null, sourceTabId = '' } = {}) {
  const tabId = asId(sourceTabId) || 'unknown-tab'
  const tenant = asId(tenantId) || 'unknown-tenant'
  return `hpos:resolved-tab-op:${kind}:${tenant}:${tabId}`
}

/**
 * Archive a terminal attempt before it is replaced or forgotten. This MOVES
 * the envelope (with outcome, server result, and code) into a bounded
 * latest-resolved slot instead of deleting it. Never call removeItem an
 * archive.
 */
/** @param {RecoveryKind} kind @param {RecoveryEnvelope | null | undefined} envelope @param {RecoveryScope} [scope] @returns {{archived: Record<string, unknown>, key: string, persisted: boolean}} */
export function archiveRecoveryEnvelope(kind, envelope, { tenantId = null, sourceTabId = '' } = {}) {
  const store = storage()
  const resolved = {
    ...(envelope || {}),
    resolvedAt: new Date().toISOString()
  }
  const key = resolvedRecoveryKey(kind, { tenantId: envelope?.tenantId || tenantId, sourceTabId: envelope?.sourceTabId || sourceTabId })
  // The archive copy must persist before the pending original is cleared:
  // on a full/denied disk the original stays exactly where recovery reads it.
  let persisted = false
  if (store) {
    try {
      store.setItem(key, JSON.stringify(resolved))
      persisted = true
    } catch {}
  }
  if (persisted) {
    clearRecoveryEnvelope(kind, { tenantId: envelope?.tenantId || tenantId, sourceTabId: envelope?.sourceTabId || sourceTabId })
  }
  return { archived: resolved, key, persisted }
}

/** @returns {string[] | null} */
function storageKeys() {
  const store = storage()
  if (!store) return []
  const keys = []
  try {
    const length = Number(store.length) || 0
    for (let i = 0; i < length; i++) {
      const key = store.key(i)
      if (key) keys.push(key)
    }
  } catch {
    return null
  }
  return keys
}

/** @param {string} key @returns {RecoveryKind | null} */
function kindFromKey(key) {
  if (!key.startsWith('hpos:pending-tab-op:') && !key.startsWith('hpos:pending-split:') && !key.startsWith('hpos:pending-waiter-transfer:')) {
    // Resolved archives and quarantine records are evidence, not pending work.
    return null
  }
  if (key.startsWith('hpos:pending-split:') || key.includes(':split:')) return 'split'
  if (key.startsWith('hpos:pending-waiter-transfer:') || key.includes(':transfer:')) return 'transfer'
  return null
}

/**
 * Pending-operation discovery independent of the active tab list, current
 * ownership, and editable form state. Returns normalized envelopes (plus
 * corrupt markers) for the tenant scope.
 */
/** @param {{tenantId?: unknown}} [options] @returns {{envelopes: Array<{key: string, kind: RecoveryKind, corrupt: true, raw: string} | {key: string, kind: RecoveryKind, corrupt: false, legacy: boolean, envelope: RecoveryEnvelope}>, storageError: boolean}} */
export function listRecoveryEnvelopes({ tenantId = null } = {}) {
  const store = storage()
  if (!store) return { envelopes: [], storageError: true }
  const tenant = asId(tenantId)
  /** @type {RecoveryListItem[]} */
  const envelopes = []
  const keys = storageKeys()
  if (keys === null) return { envelopes, storageError: true }
  for (const key of keys) {
    const kind = kindFromKey(key)
    if (!kind) continue
    let raw = null
    try {
      raw = store.getItem(key)
    } catch {
      return { envelopes, storageError: true }
    }
    if (!raw) continue
    try {
      const envelope = normalizeEnvelope(JSON.parse(raw))
      if (!envelope) {
        envelopes.push({ key, kind, corrupt: true, raw })
        continue
      }
      // Strict tenant binding: a stamped envelope from another tenant is
      // never surfaced here. Legacy unstamped envelopes stay listed so
      // their original key can still be recovered, clearly marked.
      if (envelope.tenantId && tenant && envelope.tenantId.toLowerCase() !== tenant.toLowerCase()) continue
      // The body is the source of truth for kind: keys from older builds can
      // label a record differently than the operation stored inside, and the
      // inbox replays by this kind — a key-derived mismatch replays nothing.
      envelopes.push({ key, kind: envelope.kind, corrupt: false, legacy: !envelope.tenantId, envelope })
    } catch {
      envelopes.push({ key, kind, corrupt: true, raw })
    }
  }
  return { envelopes, storageError: false }
}

/** @type {Set<string>} */
export const REPLAY_MANAGER_ROLES = new Set(['manager', 'admin', 'super_admin', 'owner'])

/**
 * Authorize inspection/replay of one saved operation WITHOUT granting
 * control over unrelated tabs: same tenant scope (enforced by the read),
 * plus the originating actor or a manager-role operator. The server still
 * enforces ownership, proof, version, and shift on every replay.
 */
/** @param {ReplayAuthOptions} [options] @returns {boolean} */
export function defaultCanReplayOperation({ envelope, actorId = null, actorRole = null } = {}) {
  if (!envelope?.operationId) return false
  if (actorId && envelope.actorId && String(actorId).trim() === String(envelope.actorId).trim()) return true
  if (actorRole && REPLAY_MANAGER_ROLES.has(String(actorRole).trim().toLowerCase())) return true
  return false
}

/** @param {string} code @param {string} message @returns {Error & {recoveryCode: string}} */
function recoveryError(code, message) {
  const failure = /** @type {Error & {recoveryCode: string}} */ (new Error(message))
  // The existing custom field is attached to Error instances at runtime.
  failure.recoveryCode = code
  return failure
}

/**
 * Rebuild dispatch arguments for envelopes predating stored `request`.
 * Current envelopes always carry `request`; this path exists only for
 * legacy migration and is never preferred over the verbatim request.
 */
/** @param {RecoveryKind} kind @param {RecoveryEnvelope | null | undefined} envelope @returns {Record<string, unknown>} */
export function buildReplayArgs(kind, envelope) {
  if (envelope?.request && typeof envelope.request === 'object') return { ...envelope.request }
  const tabId = envelope?.sourceTabId
  if (kind === 'split') {
    return {
      source_tab_id: tabId,
      split_count: Number(envelope?.payload?.split_count) || 2,
      target_table_names: [],
      source_tab_version: Number(envelope?.payload?.source_tab_version ?? envelope?.expectedVersion) || 1
    }
  }
  return {
    tab_id: tabId,
    target_waiter_id: envelope?.payload?.target_waiter_id || null,
    target_shift_id: envelope?.payload?.target_shift_id || null,
    expected_tab_version: Number(envelope?.payload?.expected_tab_version ?? envelope?.expectedVersion) || 1,
    notes: envelope?.payload?.notes ?? null
  }
}

// Serializes concurrent executions of the same operation key: a second
// caller awaits the first attempt's promise instead of dispatching again,
// so two concurrent replay calls yield exactly one effect.
/** @type {Map<string, Promise<unknown>>} */
const activeExecutions = new Map()

/** @param {string} key @param {() => Promise<unknown>} fn @returns {{promise: Promise<unknown>, duplicate: boolean}} */
function withSingleExecution(key, fn) {
  const running = activeExecutions.get(key)
  if (running) return { promise: running, duplicate: true }
  const holder = /** @type {{promise: Promise<unknown> | null}} */ ({ promise: null })
  const promise = (async () => {
    try {
      return await fn()
    } finally {
      if (activeExecutions.get(key) === holder.promise) activeExecutions.delete(key)
    }
  })()
  holder.promise = promise
  activeExecutions.set(key, promise)
  return { promise, duplicate: false }
}

/** @param {RecoveryKind} kind @param {RecoveryEnvelope | null} envelope @param {RecoveryScope} [scope] @returns {{ok: true} | {ok: false, code: string, message: string}} */
function validateReplayScope(kind, envelope, { tenantId = null, sourceTabId = '' } = {}) {
  if (!envelope) return { ok: false, code: 'no_saved_operation', message: 'There is no saved operation to replay. Submit it from the form first.' }
  if (envelope.kind !== kind) {
    return { ok: false, code: 'kind_mismatch', message: 'The saved operation is a different kind and cannot be replayed here.' }
  }
  if (sourceTabId && envelope.sourceTabId && String(envelope.sourceTabId) !== String(sourceTabId)) {
    return { ok: false, code: 'tab_mismatch', message: 'The saved operation belongs to a different tab.' }
  }
  const tenant = asId(tenantId)
  if (tenant && envelope.tenantId && envelope.tenantId.toLowerCase() !== tenant.toLowerCase()) {
    return { ok: false, code: 'tenant_mismatch', message: 'The saved operation belongs to a different business and cannot be replayed in this session.' }
  }
  return { ok: true }
}

/** @param {{kind: RecoveryKind, envelope: RecoveryEnvelope, tenantId: string | null, sourceTabId: string, result: unknown, error: unknown, keyPreviouslySent: boolean, storageKey?: string | null}} input @returns {Promise<{classification: RecoveryClassification, result: unknown, envelope: RecoveryEnvelope, archivedKey?: string, outcome: unknown}>} */
async function finishExecution({ kind, envelope, tenantId, sourceTabId, result, error, keyPreviouslySent, storageKey = null }) {
  const classification = classifyTabOperationOutcome(result, error, { keyPreviouslySent })
  const stored = {
    ...envelope,
    outcome: classification.outcome,
    lastCheckedAt: new Date().toISOString(),
    // Preserve the existing direct optional property lookup on dispatch results.
    lastCode: classification.code || /** @type {{code?: unknown} | null} */ (result)?.code || null,
    authoritativeResult: result && typeof result === 'object' ? result : null
  }
  if (classification.outcome === TAB_RECOVERY_OUTCOMES.COMMITTED) {
    const { key, persisted } = archiveRecoveryEnvelope(kind, stored, { tenantId, sourceTabId })
    // An exact-key replay may resolve a record stored outside the derived
    // keys; the archive clears derived keys, so drop the listed key too —
    // one logical record, never two rows. Only when the archive copy
    // actually persisted: otherwise the pending record stays for a later
    // same-key check instead of vanishing unevidenced.
    if (persisted && storageKey && storageKey !== key) removeRecoveryKey(storageKey)
    return { classification, result, envelope: stored, archivedKey: key, archivedPersisted: persisted, outcome: stored.outcome }
  }
  const persisted = storageKey
    ? writeRecoveryEnvelopeByKey(storageKey, stored)
    : writeRecoveryEnvelope(kind, stored, { tenantId, sourceTabId })
  if (!persisted.ok) {
    throw recoveryError(
      'storage_write_failed',
      `The outcome could not be recorded locally (${persisted.error || 'storage unavailable'}). Treat the operation as unknown and retry Check status before doing anything else.`
    )
  }
  return { classification, result, envelope: stored, outcome: stored.outcome }
}

/**
 * Replay the SAVED operation verbatim: same request arguments, same
 * operation key, `is_replay: true` so stale local pre-checks defer to the
 * server. Never reads editable form state, the tab cache, or shift
 * listings. A status check IS this replay: the server returns the stored
 * result for a committed key without duplicating, or executes the
 * never-received intent exactly once under its key.
 */
/** @param {ReplayOperationOptions} [options] @returns {Promise<unknown>} */
export async function replaySavedTabOperation({
  kind, tenantId = null, sourceTabId = '', actorId = null, actorRole = null,
  canReplay = defaultCanReplayOperation, dispatch, storageKey = null
} = {}) {
  // Callers supply a supported operation kind; retain the historic empty-object fallback at runtime.
  const operationKind = /** @type {RecoveryKind} */ (kind)
  if (typeof dispatch !== 'function') throw recoveryError('missing_dispatch', 'No dispatch channel was provided for the replay.')
  // Inbox replays pass the exact listed storage key: records stored under
  // any other key shape must still replay instead of reporting no record.
  const read = storageKey ? readRecoveryEnvelopeByKey(storageKey) : readRecoveryEnvelope(operationKind, { tenantId, sourceTabId })
  if (read.storageError) {
    throw recoveryError('storage_read_failed', 'Local recovery storage could not be read, so no dispatch was attempted. Free device storage and retry Check status.')
  }
  if (read.corrupt) {
    quarantineRecoveryRecord(operationKind, { sourceTabId, raw: read.raw })
    throw recoveryError('corrupt_record', 'A previous record is unreadable, so it was quarantined for support review. Outcome not confirmed: do not retry until support confirms whether the operation committed.')
  }
  const scope = validateReplayScope(operationKind, read.envelope, { tenantId, sourceTabId })
  if (!scope.ok) throw recoveryError(scope.code, scope.message)
  const envelope = /** @type {RecoveryEnvelope} */ (read.envelope)
  if (!canReplay({ envelope, actorId, actorRole })) {
    throw recoveryError('replay_forbidden', 'Only the originating operator (or a manager) can inspect or replay this saved operation.')
  }
  // A record without its tab reference can never dispatch: every server
  // contract and local validation needs the tab. Route it to manager review
  // with a truthful message instead of looping "not confirmed" forever.
  if (!asId(envelope.sourceTabId)) {
    const stored = {
      ...envelope,
      outcome: TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW,
      lastCheckedAt: new Date().toISOString(),
      lastCode: 'missing_source_tab',
      authoritativeResult: null
    }
    const persisted = storageKey
      ? writeRecoveryEnvelopeByKey(storageKey, stored)
      : writeRecoveryEnvelope(operationKind, stored, { tenantId, sourceTabId })
    if (!persisted.ok) {
      throw recoveryError(
        'storage_write_failed',
        `The review state could not be recorded locally (${persisted.error || 'storage unavailable'}). Free device storage and try again.`
      )
    }
    throw recoveryError(
      'missing_source_tab',
      'This saved record is missing its tab reference, so it cannot be replayed. Keep this record and ask support to verify whether the operation committed before clearing it.'
    )
  }
  const args = {
    ...buildReplayArgs(operationKind, envelope),
    ...(operationKind === 'split' ? { idempotency_key: envelope.operationId } : { operation_id: envelope.operationId }),
    is_replay: true
  }
  const execKey = `${operationKind}:${envelope.operationId}`
  const { promise } = withSingleExecution(execKey, async () => {
    const persisted = storageKey
      ? writeRecoveryEnvelopeByKey(storageKey, { ...envelope, outcome: TAB_RECOVERY_OUTCOMES.IN_FLIGHT })
      : writeRecoveryEnvelope(operationKind, { ...envelope, outcome: TAB_RECOVERY_OUTCOMES.IN_FLIGHT }, { tenantId, sourceTabId })
    if (!persisted.ok) {
      throw recoveryError(
        'storage_write_failed',
        `The replay could not be recorded locally (${persisted.error || 'storage unavailable'}), so it was blocked before dispatch. Free device storage and try again.`
      )
    }
    let result = null
    let error = null
    try {
      result = await dispatch(args)
    } catch (dispatchError) {
      error = dispatchError
    }
    return finishExecution({ kind: operationKind, envelope, tenantId, sourceTabId, result, error, keyPreviouslySent: true, storageKey })
  })
  return promise
}

/**
 * Submit a NEW attempt from explicit caller-supplied intent (form values).
 * Enforces the saved-envelope rules itself: an unresolved saved operation
 * with a different fingerprint blocks; a corrected new key requires the
 * saved operation to be a proven terminal rejection. Never mints a key
 * when blocked.
 */
/** @param {SubmitOperationOptions} [options] @returns {Promise<unknown>} */
export async function submitNewTabOperation({
  kind, tenantId = null, sourceTabId = '', outletId = null, actorId = null,
  expectedVersion = null, payload = {}, request = {}, corrected = false, dispatch
} = {}) {
  // Callers supply a supported operation kind; retain the historic empty-object fallback at runtime.
  const operationKind = /** @type {RecoveryKind} */ (kind)
  if (typeof dispatch !== 'function') throw recoveryError('missing_dispatch', 'No dispatch channel was provided.')
  const fingerprint = stableFingerprint(payload || {})
  const read = readRecoveryEnvelope(operationKind, { tenantId, sourceTabId })
  if (read.storageError) {
    throw recoveryError('storage_read_failed', 'Local recovery storage could not be read, so no dispatch was attempted. Free device storage and try again.')
  }
  if (read.corrupt) {
    quarantineRecoveryRecord(operationKind, { sourceTabId, raw: read.raw })
    throw recoveryError('corrupt_record', 'A previous record is unreadable, so it was quarantined for support review. Outcome not confirmed: do not retry until support confirms whether the operation committed.')
  }
  const saved = read.envelope
  if (corrected) {
    // The corrected path validates terminal rejection itself, even when a
    // visible button was conditionally hidden: unknown outcomes never mint.
    if (!saved || saved.outcome !== TAB_RECOVERY_OUTCOMES.REJECTED) {
      throw recoveryError(
        'correction_not_allowed',
        'A corrected attempt needs a proven terminal server rejection first. The saved operation is still unresolved: use Check status to replay the original.'
      )
    }
  } else if (saved && saved.payloadFingerprint !== fingerprint) {
    if (saved.outcome === TAB_RECOVERY_OUTCOMES.REJECTED) {
      throw recoveryError(
        'correction_required',
        'A previous attempt was rejected by the server. Review it, then use the corrected-attempt path to post a deliberate correction under a new key.'
      )
    }
    throw recoveryError(
      'unresolved_original',
      'A previous attempt for this tab is unresolved. Check its status or replay the original before changing the details.'
    )
  }
  let envelope
  if (corrected) {
    const archived = archiveRecoveryEnvelope(operationKind, saved, { tenantId, sourceTabId })
    if (!archived.persisted) {
      throw recoveryError(
        'storage_write_failed',
        'The rejected attempt could not be archived locally, so no corrected attempt was started and no new key was minted. Free device storage and try again.'
      )
    }
    envelope = newRecoveryEnvelope({
      kind: operationKind, tenantId, outletId, sourceTabId, actorId, expectedVersion,
      payload, request, operationId: null
    })
  } else if (saved && saved.payloadFingerprint === fingerprint) {
    envelope = saved
  } else {
    envelope = newRecoveryEnvelope({
      kind: operationKind, tenantId, outletId, sourceTabId, actorId, expectedVersion,
      payload, request, operationId: null
    })
  }
  const execKey = `${operationKind}:${envelope.operationId}`
  const { promise } = withSingleExecution(execKey, async () => {
    const persisted = writeRecoveryEnvelope(operationKind, { ...envelope, outcome: TAB_RECOVERY_OUTCOMES.IN_FLIGHT }, { tenantId, sourceTabId })
    if (!persisted.ok) {
      throw recoveryError(
        'storage_write_failed',
        `The attempt could not be recorded locally (${persisted.error || 'storage unavailable'}), so it was blocked before dispatch. Free device storage and try again.`
      )
    }
    const args = {
      ...(request || {}),
      ...(operationKind === 'split' ? { idempotency_key: envelope.operationId } : { operation_id: envelope.operationId }),
      is_replay: false
    }
    let result = null
    let error = null
    try {
      result = await dispatch(args)
    } catch (dispatchError) {
      error = dispatchError
    }
    return finishExecution({ kind: operationKind, envelope, tenantId, sourceTabId, result, error, keyPreviouslySent: false })
  })
  return promise
}
