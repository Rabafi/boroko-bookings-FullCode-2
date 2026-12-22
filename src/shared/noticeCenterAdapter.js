// @ts-check
/**
 * W06 wiring adapter: maps the producers that already exist inside
 * HposSystemHealth onto the noticeCenter reducer. No new producer, poll,
 * IPC read or persistence is introduced here or by its consumer.
 *
 * Producer shapes consumed (all already maintained by their owners):
 * - collapsed saved app issues (systemHealthIssues.collapseHealthIssues):
 *   { key: 'business|epoch|source|cause|device', primary, count, severity,
 *     firstSeen, lastSeen }
 * - RS09 keyed health issues (systemHealthIssues.upsertHealthIssue):
 *   { businessId, source, cause, deviceOrJobId, severity, message,
 *     nextAction, count, firstSeen, lastVerified }
 * - local unsettled operations (barLocal getOpenIntents rows, or the rows
 *   HposSystemHealth maps from them): { operation_id|id, command|type|table }
 *
 * Mapping choices (the noticeCenter vocabulary has no epoch field):
 * - severity: health 'danger' -> 'blocked-action', 'warning' -> 'degraded'.
 *   Saved-issue groups follow the same rule. Nothing is mapped to
 *   'unresolved-money' except a still-open payment-intent operation.
 * - key parts: subsystem = producer source, entity = producer
 *   device/job (or operation id for payments), reason = producer cause.
 *   NEXT-05: the RS09 epoch (collapsed key part 1) is carried as the
 *   fingerprint generation, typed kind/code/audience/retryPolicy are set
 *   per producer (unknown causes stay 'unknown'/'manual'), and the
 *   banner groups by business/generation/outlet/audience/source/entity/
 *   cause/operation exactly as noticeCenter defines.
 * - payment commands mirror bar-local/todayTasks.js
 *   PAYMENT_INTENT_COMMANDS; each unsettled payment operation becomes its
 *   own unresolved-money notice keyed by operation id, so two unknown
 *   payments stay two notices. Non-payment unsettled operations stay in
 *   the existing Sync & queue list and are deliberately not notices.
 *
 * Resolution follows noticeCenter's own rules via reconcileNotices:
 * - a non-money notice whose producer list no longer contains it resolves
 *   with source 'verified-read' (the producer list IS the verified read;
 *   this matches how HposSystemHealth already trusts an empty verified
 *   criticalErrors read);
 * - an unresolved-money notice resolves only when the caller confirms the
 *   authoritative open-intents journal was verified this load
 *   (moneyJournalVerified) and the operation is gone from it — journal
 *   settlement, passed as source 'receipt'. A generic read/ping never
 *   reaches this adapter, and money is never cleared by one.
 *
 * Dismissal/persistence: none. noticeCenter defines neither, so this
 * adapter adds neither — no storage reads or writes, no dismiss control.
 * Notices are rebuilt in memory from the current producer lists, so a
 * remount re-derives them from the durable journal exactly as plan W06 §3
 * requires.
 */
import { NOTICE_KINDS, NOTICE_RETRY_POLICIES, createNoticeState, noticeKey, resolveNotice, upsertNotice } from './noticeCenter.js'

const KIND_SET = new Set(NOTICE_KINDS)
const RETRY_POLICY_SET = new Set(NOTICE_RETRY_POLICIES)

/**
 * Narrow RS09 cause -> NEXT-05 typed kind/retryPolicy mapping. Unknown
 * causes stay 'unknown'/'manual' (never auto-retried) rather than being
 * guessed transient. Explicit producer kind/retryPolicy, when valid, win.
 * @param {Record<string, unknown>} record
 * @returns {{kind:string, retryPolicy:string, code:string}}
 */
function typedHealthFields(record) {
  const cause = String(record.cause || record.code || '').trim().toLowerCase()
  const mapped = cause === 'transient'
    ? { kind: 'transient-read', retryPolicy: 'auto-read' }
    : cause === 'denied'
      ? { kind: 'action-result', retryPolicy: 'never' }
      : cause === 'validation' || cause === 'invalid'
        ? { kind: 'field-error', retryPolicy: 'never' }
        : { kind: 'unknown', retryPolicy: 'manual' }
  const kind = KIND_SET.has(String(record.kind || '')) ? String(record.kind) : mapped.kind
  const retryPolicy = RETRY_POLICY_SET.has(String(record.retryPolicy || '')) ? String(record.retryPolicy) : mapped.retryPolicy
  return { kind, retryPolicy, code: String(record.code || record.cause || 'unknown') }
}

/** Mirrors PAYMENT_INTENT_COMMANDS in bar-local/todayTasks.js (W14a). */
export const PAYMENT_INTENT_COMMANDS = Object.freeze(['sale.commit', 'tab.settle', 'terminal.reconcile_no_charge', 'sale.comp'])
const PAYMENT_INTENT_COMMAND_SET = new Set(PAYMENT_INTENT_COMMANDS)

const healthSeverity = (severity) => (severity === 'danger' ? 'blocked-action' : 'degraded')

const firstSeenMsOf = (value) => {
  const ms = Date.parse(String(value ?? ''))
  return Number.isFinite(ms) ? ms : null
}

/**
 * @param {unknown} issue RS09 health issue record
 * @param {{businessId?:unknown, outletId?:unknown}} [scope]
 * @returns {Record<string, unknown> | null} noticeCenter input, or null when unusable
 */
export function healthIssueToNoticeInput(issue, scope = {}) {
  if (!issue || typeof issue !== 'object') return null
  const record = /** @type {Record<string, unknown>} */ (issue)
  const subsystem = String(record.source || 'system-health')
  if (!subsystem) return null
  const baseMessage = String(record.message || 'A System Health check needs attention.')
  const nextAction = String(record.nextAction || '').trim()
  const typed = typedHealthFields(record)
  const generation = String(record.generation || record.epoch || scope.generation || '')
  const audience = String(record.audience || scope.audience || 'operator')
  return {
    scope: {
      businessId: String(record.businessId || scope.businessId || ''),
      outletId: String(scope.outletId || ''),
      generation,
      audience,
    },
    generation,
    audience,
    kind: typed.kind,
    code: typed.code,
    retryPolicy: typed.retryPolicy,
    blockingActions: Array.isArray(record.blockingActions) ? record.blockingActions : [],
    evidenceRevision: Number.isSafeInteger(record.evidenceRevision) ? record.evidenceRevision : 0,
    source: subsystem,
    subsystem,
    entityId: String(record.deviceOrJobId || ''),
    reason: String(record.cause || 'check-needed'),
    severity: healthSeverity(record.severity),
    message: nextAction ? `${baseMessage} Next: ${nextAction}` : baseMessage,
    actionLabel: null,
    firstSeenMs: firstSeenMsOf(record.firstSeen),
  }
}

/**
 * @param {unknown} group collapseHealthIssues group
 * @param {{businessId?:unknown, outletId?:unknown}} [scope]
 * @returns {Record<string, unknown> | null} noticeCenter input, or null when unusable
 */
export function collapsedIssueToNoticeInput(group, scope = {}) {
  if (!group || typeof group !== 'object') return null
  const record = /** @type {Record<string, unknown>} */ (group)
  const primary = record.primary && typeof record.primary === 'object'
    ? /** @type {Record<string, unknown>} */ (record.primary)
    : {}
  // collapseHealthIssues keys are healthIssueKey output with '|' sanitised
  // out of every part, so a plain split recovers business/source/cause/device.
  const parts = String(record.key || '').split('|')
  const keyBusiness = parts[0] && parts[0] !== 'unknown-business' ? parts[0] : ''
  const subsystem = String(parts[2] || primary.scope || primary.operation || 'system')
  const entityId = String(parts[4] || primary.device_id || primary.deviceId || '')
  const reason = String(parts[3] || 'saved-app-issue')
  const count = Number(record.count) || 1
  const baseMessage = String(primary.message || primary.error || 'No message recorded.')
  // NEXT-05: the RS09 epoch (key part 1) is the fingerprint generation, so
  // a later epoch never coalesces into (or resolves) an earlier one here.
  const generation = String(parts[1] || primary.generation || primary.epoch || scope.generation || '')
  const audience = String(primary.audience || scope.audience || 'operator')
  const kind = KIND_SET.has(String(primary.kind || '')) ? String(primary.kind)
    : KIND_SET.has(String(record.kind || '')) ? String(record.kind) : 'unknown'
  const retryPolicy = RETRY_POLICY_SET.has(String(primary.retryPolicy || '')) ? String(primary.retryPolicy)
    : RETRY_POLICY_SET.has(String(record.retryPolicy || '')) ? String(record.retryPolicy) : 'manual'
  return {
    scope: {
      businessId: keyBusiness || String(scope.businessId || ''),
      outletId: String(primary.outlet_id || primary.outletId || scope.outletId || ''),
      generation,
      audience,
    },
    generation,
    audience,
    kind,
    code: String(primary.code || reason),
    retryPolicy,
    blockingActions: Array.isArray(primary.blockingActions) ? primary.blockingActions : [],
    evidenceRevision: Number.isSafeInteger(record.evidenceRevision) ? record.evidenceRevision
      : Number.isSafeInteger(primary.evidenceRevision) ? primary.evidenceRevision : 0,
    source: subsystem,
    subsystem,
    entityId,
    reason,
    severity: healthSeverity(record.severity),
    message: count > 1 ? `${baseMessage} Same issue seen ${count} times.` : baseMessage,
    actionLabel: null,
    firstSeenMs: firstSeenMsOf(record.firstSeen),
  }
}

/**
 * @param {unknown} row unsettled local operation row (getOpenIntents shape
 *   or the pending row HposSystemHealth maps from it)
 * @param {{businessId?:unknown, outletId?:unknown}} [scope]
 * @returns {Record<string, unknown> | null} unresolved-money input for a
 *   payment-intent operation, otherwise null (stays in the queue list)
 */
export function pendingOperationToNoticeInput(row, scope = {}) {
  if (!row || typeof row !== 'object') return null
  const record = /** @type {Record<string, unknown>} */ (row)
  const command = String(record.command || record.type || record.table || '')
  if (!PAYMENT_INTENT_COMMAND_SET.has(command)) return null
  const operationId = String(record.operation_id || record.id || '')
  if (!operationId) return null
  const generation = String(record.generation || scope.generation || '')
  const audience = String(record.audience || scope.audience || 'operator')
  return {
    scope: {
      businessId: String(scope.businessId || ''),
      outletId: String(scope.outletId || ''),
      generation,
      audience,
    },
    generation,
    audience,
    // NEXT-05: a pending intent is keyed by its operation id (above), is
    // never auto-retried (retryPolicy 'never' — no automatic re-charge),
    // and blocks charging again until authoritative evidence settles it.
    kind: 'pending-intent',
    code: 'unresolved-payment',
    retryPolicy: 'never',
    blockingActions: ['charge-again'],
    evidenceRevision: Number.isSafeInteger(record.evidenceRevision) ? record.evidenceRevision : 0,
    source: 'payments',
    subsystem: 'payments',
    entityId: operationId,
    reason: 'unresolved-payment',
    severity: 'unresolved-money',
    message: `Unresolved payment operation (${command}) — check the previous result before charging again.`,
    actionLabel: 'Review on the till',
    operationId,
    requestId: operationId,
    firstSeenMs: null,
  }
}

/**
 * Collect notice inputs from the three existing System Health producers.
 * Pure: same producer lists in, same inputs out.
 * @param {{collapsedIssues?: unknown[], healthIssues?: unknown[],
 *   pendingOperations?: unknown[], scope?: {businessId?:unknown, outletId?:unknown}}} signals
 * @returns {Record<string, unknown>[]}
 */
export function noticeInputsFromSignals({ collapsedIssues = [], healthIssues = [], pendingOperations = [], scope = {} } = {}) {
  const inputs = []
  for (const group of Array.isArray(collapsedIssues) ? collapsedIssues : []) {
    const input = collapsedIssueToNoticeInput(group, scope)
    if (input) inputs.push(input)
  }
  for (const issue of Array.isArray(healthIssues) ? healthIssues : []) {
    const input = healthIssueToNoticeInput(issue, scope)
    if (input) inputs.push(input)
  }
  for (const row of Array.isArray(pendingOperations) ? pendingOperations : []) {
    const input = pendingOperationToNoticeInput(row, scope)
    if (input) inputs.push(input)
  }
  return inputs
}

/**
 * Stable signature of an input set, so a consumer syncs the reducer once
 * per producer-list change instead of on every render (which would inflate
 * notice counts). Includes the producer-carried message/count text.
 * @param {Record<string, unknown>[]} inputs
 * @returns {string}
 */
export function noticeInputSignature(inputs) {
  return (Array.isArray(inputs) ? inputs : [])
    .map((input) => [
      noticeKey(input),
      String(input.severity || ''),
      String(input.kind || ''),
      String(input.code || input.reason || ''),
      String(input.audience || input.scope?.audience || ''),
      String(input.generation || input.scope?.generation || ''),
      String(input.evidenceRevision || ''),
      String(input.message || ''),
      String(input.actionLabel || ''),
    ].join('|'))
    .sort()
    .join('\n')
}

/**
 * Fold the current producer inputs into noticeCenter state and resolve
 * what the producers no longer report, under the module's own source
 * rules (see header). Pure.
 * @param {{notices: Record<string, unknown>[]}} state
 * @param {Record<string, unknown>[]} inputs current producer inputs
 * @param {number} [now] epoch ms used for notices without a producer first-seen
 * @param {{moneyJournalVerified?: boolean, evidenceRevision?: number}} [options] true only when the
 *   authoritative open-intents read was verified this load, so an absent
 *   payment operation means settled (receipt), not merely unread.
 *   evidenceRevision, when supplied, is this load's monotonic evidence
 *   revision: absent notices resolve only when it is strictly newer than
 *   the stored revision for the same scope+fingerprint (NEXT-05); stale
 *   or equal revisions leave the notice standing. Omitting it preserves
 *   the legacy source-only resolution for existing callers.
 * @returns {{state: {notices: Record<string, unknown>[]}, presentKeys: Set<string>}}
 */
export function reconcileNotices(state, inputs, now = Date.now(), { moneyJournalVerified = false, evidenceRevision } = {}) {
  const previous = state && Array.isArray(state.notices) ? state : createNoticeState()
  let next = previous
  const presentKeys = new Set()
  for (const input of Array.isArray(inputs) ? inputs : []) {
    // `now` is the observation (poll) time; upsertNotice derives firstSeen
    // from the producer's firstSeenMs when present, so lastSeen advances
    // per poll instead of being pinned to the producer's first sighting.
    const result = upsertNotice(next, input, now)
    next = result.state
    presentKeys.add(result.notice.key)
  }
  for (const existing of previous.notices) {
    const key = String(existing.key || existing.fingerprint || '')
    if (!key || presentKeys.has(key)) continue
    if (existing.severity === 'unresolved-money') {
      if (moneyJournalVerified) next = resolveNotice(next, key, { source: 'receipt', evidenceRevision })
    } else {
      next = resolveNotice(next, key, { source: 'verified-read', evidenceRevision })
    }
  }
  return { state: next, presentKeys }
}
