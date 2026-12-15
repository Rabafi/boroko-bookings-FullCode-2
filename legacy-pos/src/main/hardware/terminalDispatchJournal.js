// @ts-check
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const requireElectron = createRequire(import.meta.url)
/** @type {{ getPath?: (name: string) => string } | null} */
let electronApp = null
try {
  const electron = requireElectron('electron')
  electronApp = electron && typeof electron === 'object' ? electron.app ?? null : null
} catch { electronApp = null }

/**
 * Durable Main-process evidence for card-terminal dispatches (R12, journal
 * v2). The renderer-localStorage intent is NOT authorization; this
 * append-only JSONL in the app data directory is the Main-side reservation:
 * a qualified dispatch claims its request_id here BEFORE any bridge call,
 * and the claim is refused when the same request is already active,
 * approved, ambiguously unresolved, or legacy-quarantined. Simulated crash
 * recovery reads the original reservation tuple (checkout, planned
 * operation, frozen tender/quote) from this journal even when renderer
 * storage is lost.
 *
 * Durability: a record counts as durable only when writeSync + fsyncSync
 * have both returned (appended != durable until flushed). On successful
 * first creation the parent directory is fsynced best-effort (POSIX);
 * Windows cannot fsync a directory handle, so the file fsync is the
 * documented durability boundary there. Every append is read back and
 * verified before the caller may act on it.
 *
 * Journal v1 records (pre-reservation: {request_id, amount, currency,
 * reference, state: sent|approved|declined|unresolved}) carry no
 * reservation tuple. They are never re-dispatched as fresh: a v1
 * sent/unresolved/approved latest record quarantines the request_id for
 * manager completion, while a v1 exact-declined latest permits a new
 * explicit claim under a v2 reservation.
 */

/** @type {string|null} */
let overridePath = null

/** @param {string|null} filePath */
export function setTerminalDispatchJournalPath(filePath) {
  overridePath = filePath || null
}

/** @returns {string|null} */
export function terminalDispatchJournalPath() {
  if (overridePath) return overridePath
  const fromEnv = process.env.TSA_TERMINAL_DISPATCH_JOURNAL
  if (fromEnv) return fromEnv
  try {
    if (electronApp?.getPath) return join(electronApp.getPath('userData'), 'bar-local', 'terminal-dispatch.jsonl')
  } catch { /* fall through */ }
  return null
}

/** True only inside the real Electron Main process (never plain-node tests). */
export function hasTerminalDispatchElectronApp() {
  return Boolean(electronApp?.getPath)
}

/**
 * One fsync-flushed append. Returns false on any failure (no path, IO
 * error, fsync error) so callers fail closed instead of dispatching.
 * @param {Record<string, unknown>} record
 * @returns {boolean}
 */
export function appendTerminalDispatch(record) {
  const filePath = terminalDispatchJournalPath()
  if (!filePath) return false
  let fd = null
  try {
    const existed = existsSync(filePath)
    mkdirSync(dirname(filePath), { recursive: true })
    fd = openSync(filePath, 'a')
    writeSync(fd, `${JSON.stringify(record)}\n`)
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    if (!existed) {
      // Best-effort directory flush so a newly created file itself is
      // durable (POSIX); unsupported on Windows, where the file fsync
      // above is the boundary.
      try {
        const dirFd = openSync(dirname(filePath), 'r')
        try { fsyncSync(dirFd) } finally { closeSync(dirFd) }
      } catch { /* documented Windows limitation */ }
    }
    return true
  } catch {
    if (fd !== null) { try { closeSync(fd) } catch { /* ignore */ } }
    return false
  }
}

/**
 * All journal records in append order (torn tail lines tolerated).
 * @returns {Record<string, unknown>[]}
 */
export function readAllTerminalDispatchRecords() {
  const filePath = terminalDispatchJournalPath()
  if (!filePath || !existsSync(filePath)) return []
  /** @type {Record<string, unknown>[]} */
  const records = []
  try {
    for (const line of readFileSync(filePath, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const record = JSON.parse(line)
        if (record && typeof record === 'object' && record.request_id) records.push(record)
      } catch { /* tolerate a torn tail line */ }
    }
  } catch { /* unreadable journal reads as empty; writes stay fail-closed */ }
  return records
}

/**
 * Latest record per request_id, in first-seen order.
 * @returns {Record<string, unknown>[]}
 */
export function readTerminalDispatchRecords() {
  /** @type {Map<string, Record<string, unknown>>} */ const latest = new Map()
  for (const record of readAllTerminalDispatchRecords()) latest.set(String(record.request_id), record)
  return [...latest.values()]
}

/** @param {string} requestId @returns {Record<string, unknown>|null} */
export function readTerminalDispatchRecord(requestId) {
  return readTerminalDispatchRecords().find((record) => String(record.request_id) === String(requestId)) || null
}

/**
 * Normalize the trusted reservation tuple carried by a qualified dispatch.
 * Returns null when the call carries no binding identity (fingerprint,
 * checkout or planned operation) — such calls are not qualified
 * reservations. Fields are enumerated completely; absent scope stays null
 * (never invented) so recovery can tell exactly what was frozen.
 * @param {Record<string, any>} data
 * @returns {Record<string, unknown>|null}
 */
export function normalizeTerminalReservation(data = {}) {
  const nested = data?.reservation && typeof data.reservation === 'object' ? data.reservation : {}
  const metadata = data?.metadata && typeof data.metadata === 'object' ? data.metadata : {}
  const pick = (/** @type {string} */ key, ...aliases) => {
    for (const source of [nested, data, metadata]) {
      for (const alias of [key, ...aliases]) {
        const value = source?.[alias]
        if (value !== undefined && value !== null && value !== '') return value
      }
    }
    return null
  }
  const requestId = pick('request_id', 'requestId', 'id')
  const fingerprint = pick('fingerprint')
  const checkoutId = pick('checkout_id', 'checkoutId') || fingerprint
  const plannedOperationId = pick('planned_operation_id', 'plannedOperationId')
  if (!requestId || (!fingerprint && !checkoutId && !plannedOperationId)) return null
  const amount = Number(data?.amount ?? nested.amount ?? 0)
  const tip = Number(pick('tip_amount', 'tipAmount') ?? 0)
  const splitCash = Number(pick('split_cash_amount', 'splitCashAmount') ?? 0)
  // Epochs/versions compare numerically (JSON may carry either type);
  // a non-numeric value is kept raw so the tuple compare fails closed.
  const intOrRaw = (/** @type {unknown} */ value) => {
    if (value === null || value === undefined || value === '') return null
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : value
  }
  return {
    journal_version: 2,
    request_id: String(requestId),
    checkout_id: checkoutId ? String(checkoutId) : null,
    planned_operation_id: plannedOperationId ? String(plannedOperationId) : null,
    fingerprint: fingerprint ? String(fingerprint) : null,
    business_id: pick('business_id', 'businessId') ? String(pick('business_id', 'businessId')) : null,
    outlet_id: pick('outlet_id', 'outletId', 'cashier_outlet_id') ? String(pick('outlet_id', 'outletId')) : null,
    device_id: pick('device_id', 'deviceId') ? String(pick('device_id', 'deviceId')) : null,
    operator_id: pick('operator_id', 'operatorId', 'serving_actor_id') ? String(pick('operator_id', 'operatorId', 'serving_actor_id')) : null,
    shift_id: pick('shift_id', 'shiftId') ? String(pick('shift_id', 'shiftId')) : null,
    authority_id: pick('authority_id', 'authorityId') ? String(pick('authority_id', 'authorityId')) : null,
    authority_epoch: intOrRaw(pick('authority_epoch', 'authorityEpoch')),
    binding_kind: pick('binding_kind', 'bindingKind') ? String(pick('binding_kind', 'bindingKind')) : null,
    tab_id: pick('tab_id', 'tabId') ? String(pick('tab_id', 'tabId')) : null,
    tab_version: intOrRaw(pick('tab_version', 'tabVersion')),
    quote_hash: pick('quote_hash', 'quoteHash') ? String(pick('quote_hash', 'quoteHash')) : null,
    card_amount: Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0,
    card_amount_cents: Number.isFinite(amount) ? Math.round(amount * 100) : 0,
    currency: String(pick('currency') || data?.currency || 'BWP').toUpperCase(),
    tip_amount: Number.isFinite(tip) ? Math.round(tip * 100) / 100 : 0,
    tip_cents: Number.isFinite(tip) ? Math.round(tip * 100) : 0,
    split_cash_amount: Number.isFinite(splitCash) ? Math.round(splitCash * 100) / 100 : 0,
    reference: pick('reference') ? String(pick('reference')) : null
  }
}

/**
 * The whole trusted reservation tuple (§1 completion). Reuse/recovery of a
 * recorded attempt is only ever exact-match: every field below must agree
 * between the journaled record and the new reservation. Any mismatch,
 * missing-validity or non-scalar value is a conflict — the attempt stays
 * unresolved and its approval evidence is never exposed to the caller.
 */
export const TERMINAL_TUPLE_FIELDS = Object.freeze([
  'authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id',
  'operator_id', 'shift_id', 'quote_hash', 'binding_kind', 'tab_id',
  'tab_version', 'card_amount_cents', 'tip_cents', 'split_cash_amount',
  'currency', 'planned_operation_id', 'checkout_id', 'fingerprint'
])

const TERMINAL_NUMERIC_TUPLE_FIELDS = new Set([
  'authority_epoch', 'tab_version', 'card_amount_cents', 'tip_cents', 'split_cash_amount'
])
const INVALID_TUPLE_VALUE = Object.freeze({ invalid: true })

/** @param {Record<string, unknown>} record @param {string} key @returns {unknown} */
function tupleFieldValue(record, key) {
  const raw = record?.[key]
  if (raw === undefined || raw === null || raw === '') return null
  if (TERMINAL_NUMERIC_TUPLE_FIELDS.has(key)) {
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : INVALID_TUPLE_VALUE
  }
  if (typeof raw === 'object' || typeof raw === 'function') return INVALID_TUPLE_VALUE
  return String(raw)
}

/**
 * Field groups that differ between a journaled record and a new reservation
 * (empty array = exact tuple match, recovery permitted).
 * @param {Record<string, unknown>} existing @param {Record<string, unknown>} reservation
 * @returns {string[]}
 */
export function terminalReservationTupleConflicts(existing, reservation) {
  /** @type {string[]} */ const conflicts = []
  for (const key of TERMINAL_TUPLE_FIELDS) {
    if (tupleFieldValue(existing, key) !== tupleFieldValue(reservation, key)) conflicts.push(key)
  }
  return conflicts
}

/**
 * A journal record with its approval evidence removed, for outcomes where
 * the approval reference must NOT be exposed (tuple conflicts, competing
 * checkouts, unreadable states).
 * @param {Record<string, unknown>|null} record
 * @returns {Record<string, unknown>|null}
 */
function withoutApprovalEvidence(record) {
  if (!record) return record
  const { approval_code: _approvalCode, provider_reference: _providerReference, ...rest } = record
  return rest
}

/**
 * Claim a qualified request BEFORE dispatch: synchronously inspect the
 * latest record, append 'prepared' (state_version 1) with fsync + read-back
 * verification. The caller transitions prepared -> 'sent' immediately
 * before the provider call (after the service mark_sent CAS when wired).
 * No await exists between inspection and append, so concurrent in-process
 * callers cannot both claim. Any persistence failure refuses the dispatch.
 *
 * Reuse is exact-tuple only (§1 completion): for a v2 record, EVERY field
 * of TERMINAL_TUPLE_FIELDS must match the new reservation or the claim is
 * a tuple_conflict — unresolved, no dispatch, and the recorded approval
 * evidence is stripped from the returned record. A different request_id
 * for an already active/approved checkout or planned operation on this
 * device is likewise refused (duplicate_active_checkout).
 * @param {Record<string, unknown>} reservation normalized v2 tuple (no state)
 * @returns {{ok:true, record:Record<string,unknown>} | {ok:false, reason:string, existing:Record<string,unknown>|null, conflicts?:string[], error?:string}}
 */
export function claimTerminalDispatch(reservation) {
  const requestId = String(reservation.request_id)
  const existing = readTerminalDispatchRecord(requestId)
  if (existing) {
    const version = Number(existing.journal_version || 1)
    const state = String(existing.state || '')
    if (version < 2) {
      if (state === 'sent' || state === 'unresolved' || state === 'approved') {
        return {
          ok: false,
          reason: 'legacy_quarantined',
          existing: withoutApprovalEvidence(existing),
          error: 'An earlier card attempt for this request was recorded before trusted reservations existed and its outcome needs manager completion. It was NOT dispatched again.'
        }
      }
      // v1 exact-declined latest: a new explicit v2 claim is permitted.
    } else {
      const conflicts = terminalReservationTupleConflicts(existing, reservation)
      if (conflicts.length > 0) {
        return {
          ok: false,
          reason: 'tuple_conflict',
          existing: withoutApprovalEvidence(existing),
          conflicts,
          error: 'This card request was recorded for a different checkout, operator, tender or quote, so its outcome cannot be reused here. It was NOT dispatched again — check the card machine for the original amount and ask a manager to reconcile the original request.'
        }
      }
      if (state === 'prepared' || state === 'sent') {
        return {
          ok: false,
          reason: 'duplicate_active',
          existing,
          error: 'A card attempt for this request is already active. It was NOT dispatched again — check the card machine for the original amount before acting.'
        }
      }
      if (state === 'approved') {
        return {
          ok: false,
          reason: 'already_approved',
          existing,
          error: 'This exact card request was already approved. Complete that sale; do not charge again.'
        }
      }
      if (state === 'unresolved') {
        return {
          ok: false,
          reason: 'ambiguous_unresolved',
          existing,
          error: 'An earlier attempt for this request ended unresolved, so its charge outcome is unknown. It was NOT dispatched again — check the terminal or ask a manager to reconcile.'
        }
      }
      if (state === 'declined') {
        return {
          ok: false,
          reason: 'already_resolved_declined',
          existing,
          error: 'This exact card request already ended in a confirmed no-charge decline. Start a new card attempt instead of reusing this request.'
        }
      }
      if (state === 'resolved_no_charge') {
        return {
          ok: false,
          reason: 'already_resolved_no_charge',
          existing,
          error: 'This exact card request was already reconciled as no charge taken. Start a new card attempt instead of reusing this request.'
        }
      }
      if (state === 'not_dispatched') {
        // A prior claim that never reached the provider (service refusal):
        // the same exact tuple may claim again explicitly.
      } else {
        return {
          ok: false,
          reason: 'unknown_journal_state',
          existing: withoutApprovalEvidence(existing),
          error: 'The recorded card attempt for this request is unreadable, so its charge outcome is unknown. It was NOT dispatched again — check the terminal or ask a manager to reconcile.'
        }
      }
    }
  }
  // Cross-request guard on this device: one active or money-bearing attempt
  // per checkout / planned operation, whatever request id a retry invents.
  const checkoutId = reservation.checkout_id ? String(reservation.checkout_id) : null
  const plannedId = reservation.planned_operation_id ? String(reservation.planned_operation_id) : null
  if (checkoutId || plannedId) {
    for (const other of readTerminalDispatchRecords()) {
      if (String(other.request_id) === requestId) continue
      if (Number(other.journal_version || 1) < 2) continue
      const otherState = String(other.state || '')
      if (!['prepared', 'sent', 'approved', 'unresolved'].includes(otherState)) continue
      if (reservation.business_id && other.business_id
        && String(other.business_id) !== String(reservation.business_id)) continue
      const sameCheckout = Boolean(checkoutId && other.checkout_id && String(other.checkout_id) === checkoutId)
      const samePlanned = Boolean(plannedId && other.planned_operation_id && String(other.planned_operation_id) === plannedId)
      if (sameCheckout || samePlanned) {
        return {
          ok: false,
          reason: 'duplicate_active_checkout',
          existing: withoutApprovalEvidence(other),
          error: 'Another card attempt for this checkout is already active or approved on this computer. It was NOT dispatched again — complete or reconcile the original attempt before charging again.'
        }
      }
    }
  }
  const at = new Date().toISOString()
  const prepared = { ...reservation, state: 'prepared', state_version: 1, at }
  if (!appendTerminalDispatch(prepared)) {
    return { ok: false, reason: 'journal_unavailable', existing, error: 'The card dispatch could not be recorded safely on this computer, so the terminal was NOT charged. Free device storage and retry.' }
  }
  if (!verifyPersisted(requestId, 'prepared', 1)) {
    return { ok: false, reason: 'journal_unavailable', existing, error: 'The card reservation could not be verified on this computer, so the terminal was NOT charged. Free device storage and retry.' }
  }
  return { ok: true, record: prepared }
}

/**
 * @param {string} requestId @param {string} state @param {number} stateVersion
 * @returns {boolean}
 */
function verifyPersisted(requestId, state, stateVersion) {
  const latest = readTerminalDispatchRecord(requestId)
  return Boolean(latest && latest.state === state && Number(latest.state_version || 0) === stateVersion)
}

/**
 * Append the classified final evidence for a claimed request, preserving
 * the original reservation tuple, with fsync + read-back verification.
 * Returns false when persistence fails so the caller reports the outcome
 * as unresolved (never paid / never safely declined) instead of trusting
 * an unrecorded provider reply.
 * @param {string} requestId @param {Record<string, unknown>} patch
 * @returns {boolean}
 */
export function transitionTerminalDispatch(requestId, patch) {
  const existing = readTerminalDispatchRecord(requestId)
  if (!existing) return false
  const { state, at: _ignoredAt, ...rest } = patch
  // Reservation fields come from the claimed record; patch evidence
  // (approval_code/provider_reference/error) is layered on top. Tuple
  // fields in a patch are dropped so no transition can rewrite the
  // reserved identity the claim froze.
  for (const key of TERMINAL_TUPLE_FIELDS) delete rest[key]
  const { state: _s, state_version: _sv, journal_version: _jv, at: _a, ...base } = existing
  const next = {
    ...base,
    ...rest,
    state: String(state),
    state_version: Number(existing.state_version || 1) + 1,
    journal_version: Number(existing.journal_version || 2),
    at: new Date().toISOString()
  }
  if (!appendTerminalDispatch(next)) return false
  return verifyPersisted(String(requestId), String(state), Number(next.state_version))
}

/**
 * Dispatch-startup reconciliation: classify every latest journal record
 * so an operator/manager can recover or quarantine original attempts
 * after a crash or renderer-storage loss. Nothing here re-dispatches:
 * inflight v2 attempts need a terminal check, approved v2 attempts carry
 * usable approval evidence under their planned operation, unresolved v2
 * attempts need manager reconciliation, and every non-final v1 record
 * (plus v1 approvals, which lack the reservation tuple needed to bind a
 * sale) is quarantined for manual completion.
 * @returns {{recoverable: Record<string,unknown>[], quarantined: Record<string,unknown>[], resolved: Record<string,unknown>[]}}
 */
export function recoverTerminalDispatches() {
  /** @type {Record<string,unknown>[]} */ const recoverable = []
  /** @type {Record<string,unknown>[]} */ const quarantined = []
  /** @type {Record<string,unknown>[]} */ const resolved = []
  for (const record of readTerminalDispatchRecords()) {
    const version = Number(record.journal_version || 1)
    const state = String(record.state || '')
    if (version < 2) {
      if (state === 'declined') resolved.push({ ...record, recovery_reason: 'legacy_exact_declined' })
      else quarantined.push({ ...record, recovery_reason: 'legacy_missing_reservation' })
      continue
    }
    if (state === 'declined' || state === 'resolved_no_charge' || state === 'not_dispatched') {
      resolved.push({
        ...record,
        recovery_reason: state === 'declined'
          ? 'exact_no_charge_declined'
          : state === 'not_dispatched' ? 'not_dispatched_no_charge' : 'manager_reconciled_no_charge'
      })
    } else if (state === 'prepared' || state === 'sent') {
      recoverable.push({ ...record, recovery_reason: 'inflight_no_final_outcome' })
    } else if (state === 'approved') {
      recoverable.push({ ...record, recovery_reason: 'approved_under_reservation' })
    } else if (state === 'unresolved') {
      recoverable.push({ ...record, recovery_reason: 'unresolved_final_outcome' })
    } else {
      quarantined.push({ ...record, recovery_reason: 'unknown_journal_state' })
    }
  }
  return { recoverable, quarantined, resolved }
}
