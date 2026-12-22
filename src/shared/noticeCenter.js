// @ts-check
/**
 * Consolidated operator notices (W06 / NEXT-05). Pure reducer over typed
 * incident records keyed by fingerprint — business / generation / outlet /
 * audience / resource (subsystem+entity) / cause (code) / operation — never
 * by message text.
 *
 * Typed issue fields (NEXT-05): kind, code, source, scopeKey, entityId,
 * operationId, firstSeen, lastSeen, occurrences, severity, audience,
 * blockingActions, retryPolicy, evidenceRevision. Legacy fields are kept
 * for compatibility: key (= fingerprint), scope, subsystem, reason (= code),
 * requestId, actionLabel and count (= occurrences).
 *
 * Kinds: 'transient-read' | 'field-error' | 'action-result' |
 * 'pending-intent' | 'unknown'. Unknown/invalid kinds, codes, severities,
 * audiences and retry policies fall back to safe values ('unknown' kind,
 * 'manual' retry policy, 'info' severity, 'operator' audience) — never to
 * an auto-retrying or escalated default.
 *
 * Financial incidents (unresolved-money / pending-intent) are keyed by
 * their operation identity, so two unknown payments stay two distinct
 * notices, and they resolve ONLY from authoritative receipt or provider
 * evidence — never from a generic successful read or ping. A pending
 * intent with no operation identity is never coalesced with another.
 *
 * Resolution and evidenceRevision: when a caller supplies an
 * evidenceRevision it must be strictly newer than the stored revision for
 * the same scope+fingerprint, otherwise the resolution is ignored as
 * stale. Callers that supply no revision keep the pre-NEXT-05 source-only
 * rules (transitional compatibility for existing callers/tests).
 *
 * Raw error text is never stored beyond the producer's capped message,
 * and diagnostic ids are derived only from fingerprint parts — never from
 * message content — so credentials, PINs and tokens cannot leak into ids.
 */

const SEVERITY_RANK = Object.freeze({ info: 0, degraded: 1, 'blocked-action': 2, 'unresolved-money': 3 })

export const NOTICE_KINDS = Object.freeze(['transient-read', 'field-error', 'action-result', 'pending-intent', 'unknown'])
export const NOTICE_RETRY_POLICIES = Object.freeze(['auto-read', 'manual', 'never', 'none'])
export const NOTICE_AUDIENCES = Object.freeze(['operator', 'manager', 'supervisor', 'system'])

const KIND_SET = new Set(NOTICE_KINDS)
const RETRY_POLICY_SET = new Set(NOTICE_RETRY_POLICIES)
const AUDIENCE_SET = new Set(NOTICE_AUDIENCES)

/** @param {unknown} value @returns {string} key-safe scalar text ('|' neutralised) */
function part(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).trim().slice(0, 160).replaceAll('|', '/')
}

/** @param {unknown} value @returns {string} */
function messageText(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).trim().slice(0, 500)
}

/** @param {unknown} value @returns {number} non-negative safe integer revision, else 0 */
function revisionOf(value) {
  return Number.isSafeInteger(value) && /** @type {number} */ (value) > 0 ? /** @type {number} */ (value) : 0
}

/** @param {string} severity @returns {number} */
export function noticeSeverityRank(severity) {
  return SEVERITY_RANK[severity] ?? SEVERITY_RANK.info
}

/** @param {unknown} value @returns {string} validated audience, else the safe 'operator' fallback */
function audienceOf(value) {
  const audience = part(value)
  return AUDIENCE_SET.has(audience) ? audience : 'operator'
}

/** @param {string} kind @returns {string} safe default retry policy for a kind */
function defaultRetryPolicy(kind) {
  if (kind === 'transient-read') return 'auto-read'
  if (kind === 'field-error' || kind === 'pending-intent') return 'never'
  if (kind === 'action-result') return 'manual'
  return 'manual'
}

/** @param {unknown} value @param {string} kind @returns {string[]} sanitised blocking actions */
function blockingActionsOf(value, kind) {
  if (Array.isArray(value)) {
    const seen = new Set()
    for (const entry of value) {
      if (typeof entry !== 'string') continue
      const action = part(entry).slice(0, 48)
      if (action) seen.add(action)
      if (seen.size >= 8) break
    }
    return [...seen]
  }
  return kind === 'pending-intent' ? ['charge-again'] : []
}

/**
 * Stable non-message diagnostic id for support conversations.
 * @param {string} text fingerprint-derived text only (ids/codes, never messages)
 * @returns {string}
 */
export function diagnosticIdFor(text) {
  let hash = 0x811c9dc5
  const source = String(text || '')
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `diag-${hash.toString(16).padStart(8, '0')}`
}

/**
 * Normalise any producer/stored notice shape into the NEXT-05 typed shape.
 * Idempotent for already-normalised notices. Pure; never copies arbitrary
 * producer fields (raw errors are not retained).
 * @param {Record<string, any>} [input]
 * @returns {Record<string, any>}
 */
export function normalizeNoticeInput(input = {}) {
  const record = input && typeof input === 'object' ? input : {}
  const scope = record.scope && typeof record.scope === 'object' ? record.scope : {}
  const businessId = part(record.businessId ?? scope.businessId)
  const outletId = part(record.outletId ?? scope.outletId)
  const generation = part(record.generation ?? scope.generation ?? record.epoch ?? scope.epoch)
  const audience = audienceOf(record.audience ?? scope.audience)
  const severityRaw = part(record.severity)
  const severity = SEVERITY_RANK[severityRaw] !== undefined ? severityRaw : 'info'
  const kindRaw = part(record.kind)
  const kind = KIND_SET.has(kindRaw)
    ? kindRaw
    : severity === 'unresolved-money'
      ? 'pending-intent'
      : 'unknown'
  const subsystem = part(record.subsystem || record.source)
  const source = part(record.source || subsystem)
  const codeRaw = part(record.code || record.reason)
  const code = codeRaw || 'unknown'
  const reason = part(record.reason) || code
  const entityId = part(record.entityId)
  const operationId = part(record.operationId)
  const requestId = part(record.requestId)
  const operationPart = operationId || requestId
  const scopeKey = [businessId, generation, outletId, audience].join('|')
  const fingerprint = [businessId, generation, outletId, audience, kind, source || subsystem, entityId, code, operationPart].join('|')
  const retryRaw = part(record.retryPolicy)
  return {
    key: fingerprint,
    fingerprint,
    scopeKey,
    scope: { businessId, outletId, generation, audience },
    generation,
    audience,
    kind,
    code,
    source,
    subsystem,
    entityId,
    reason,
    severity,
    message: messageText(record.message),
    actionLabel: part(record.actionLabel) ? part(record.actionLabel).slice(0, 80) : null,
    operationId: operationId || null,
    requestId: requestId || null,
    blockingActions: blockingActionsOf(record.blockingActions, kind),
    retryPolicy: RETRY_POLICY_SET.has(retryRaw) ? retryRaw : defaultRetryPolicy(kind),
    evidenceRevision: revisionOf(record.evidenceRevision),
    diagnosticId: diagnosticIdFor(fingerprint),
  }
}

/**
 * Scope key: business | generation | outlet | audience.
 * @param {Record<string, any>} [input]
 * @returns {string}
 */
export function noticeScopeKey(input = {}) {
  return normalizeNoticeInput(input).scopeKey
}

/**
 * Fingerprint: business | generation | outlet | audience | kind |
 * source/subsystem | entity | code/cause | operation. Two pending
 * payments with distinct operation ids therefore never share one.
 * @param {Record<string, any>} notice
 * @returns {string} stable dedupe key
 */
export function noticeFingerprint(notice) {
  return normalizeNoticeInput(notice).fingerprint
}

/**
 * Backwards-compatible name for the dedupe key. The value is now the
 * NEXT-05 fingerprint (see noticeFingerprint); all in-repo consumers
 * derive keys through this function in the same version, and notices are
 * never persisted, so the widened key parts are safe.
 * @param {Record<string, any>} notice
 * @returns {string}
 */
export function noticeKey(notice) {
  return noticeFingerprint(notice)
}

/** @returns {{notices: Record<string, unknown>[]}} */
export function createNoticeState() {
  return { notices: [] }
}

/**
 * Upsert one incident. Returns a new state plus whether its display is
 * new or materially changed (escalation) — the only moments worth
 * announcing to assistive technology. Repeated observations coalesce by
 * fingerprint and increment occurrences (aliased as count).
 * @param {{notices: Record<string, unknown>[]}} state
 * @param {Record<string, any>} noticeInput
 * @param {number} [now] poll/observation time, epoch ms
 * @returns {{state:{notices:Record<string,unknown>[]}, notice:Record<string,unknown>, announced:boolean}}
 */
export function upsertNotice(state, noticeInput, now = Date.now()) {
  const input = noticeInput && typeof noticeInput === 'object' ? noticeInput : {}
  const normalized = normalizeNoticeInput(input)
  const pollTime = Number.isFinite(now) ? Number(now) : Date.now()
  const producerFirstSeenRaw = input.firstSeenMs ?? input.firstSeen
  const producerFirstSeen = Number.isFinite(producerFirstSeenRaw) ? Number(producerFirstSeenRaw) : null
  const existingList = state && Array.isArray(state.notices) ? state.notices : []
  const isPending = normalized.kind === 'pending-intent' || normalized.severity === 'unresolved-money'
  const hasOperationIdentity = Boolean(normalized.operationId || normalized.requestId || normalized.entityId)

  let key = normalized.fingerprint
  let existing = existingList.find((entry) => String(entry?.key || '') === key || String(entry?.fingerprint || '') === key)
  if (!existing) {
    // Legacy hand-built entries without a fingerprint: match by recomputed key.
    existing = existingList.find((entry) => entry && typeof entry === 'object' && noticeKey(entry) === key)
  }
  if (isPending && !hasOperationIdentity) {
    // Fail closed: an unidentified pending payment must never coalesce
    // with (and thereby hide) another pending payment.
    const sequence = existingList.filter((entry) => String(entry?.fingerprint || noticeKey(entry)) === normalized.fingerprint).length + 1
    key = `${normalized.fingerprint}#unidentified-pending-${sequence}-${pollTime}`
    existing = undefined
  }

  const severity = normalized.severity
  if (!existing) {
    const firstSeen = producerFirstSeen ?? pollTime
    const notice = {
      ...normalized,
      key,
      firstSeen,
      lastSeen: Math.max(pollTime, firstSeen),
      occurrences: 1,
      count: 1,
    }
    return { state: { notices: [...existingList, notice] }, notice, announced: true }
  }
  const escalated = noticeSeverityRank(severity) > noticeSeverityRank(existing.severity)
  const occurrences = (Number(existing.occurrences ?? existing.count) || 1) + 1
  const notice = {
    ...existing,
    key: String(existing.key || key),
    fingerprint: String(existing.fingerprint || normalized.fingerprint),
    scopeKey: String(existing.scopeKey || normalized.scopeKey),
    scope: existing.scope && typeof existing.scope === 'object' ? existing.scope : normalized.scope,
    kind: KIND_SET.has(String(existing.kind || '')) ? existing.kind : normalized.kind,
    code: part(existing.code) || normalized.code,
    source: part(existing.source) || normalized.source,
    generation: part(existing.generation ?? (existing.scope && existing.scope.generation)) || normalized.generation,
    audience: audienceOf(existing.audience ?? (existing.scope && existing.scope.audience)),
    reason: part(existing.reason) || normalized.reason,
    severity: escalated ? severity : existing.severity,
    message: normalized.message || String(existing.message || ''),
    actionLabel: normalized.actionLabel || existing.actionLabel || null,
    operationId: normalized.operationId || existing.operationId || null,
    requestId: normalized.requestId || existing.requestId || null,
    blockingActions: Array.isArray(input.blockingActions) ? normalized.blockingActions : (Array.isArray(existing.blockingActions) ? existing.blockingActions : normalized.blockingActions),
    retryPolicy: RETRY_POLICY_SET.has(part(input.retryPolicy)) ? normalized.retryPolicy : (RETRY_POLICY_SET.has(part(existing.retryPolicy)) ? existing.retryPolicy : normalized.retryPolicy),
    evidenceRevision: Math.max(revisionOf(existing.evidenceRevision), normalized.evidenceRevision),
    diagnosticId: String(existing.diagnosticId || normalized.diagnosticId),
    firstSeen: producerFirstSeen !== null
      ? Math.min(Number(existing.firstSeen ?? pollTime), producerFirstSeen)
      : (existing.firstSeen ?? pollTime),
    lastSeen: Math.max(Number(existing.lastSeen ?? pollTime), pollTime),
    occurrences,
    count: occurrences,
  }
  if (!notice.diagnosticId) notice.diagnosticId = normalized.diagnosticId
  return {
    state: { notices: existingList.map((entry) => (entry === existing ? notice : entry)) },
    notice,
    announced: escalated,
  }
}

const RESOLVING_SOURCES = new Set(['verified-read', 'receipt', 'provider-evidence'])

/**
 * Resolve exactly one incident, addressed by key or fingerprint. Read
 * successes resolve only their own read incident; unresolved-money
 * resolves only from receipt/provider evidence. Any other source is
 * ignored by design. When evidenceRevision is supplied it must be
 * strictly newer than the stored revision for the same scope (and
 * scopeKey, when supplied, must match) — stale evidence never resolves.
 * @param {{notices: Record<string, unknown>[]}} state
 * @param {string} keyOrFingerprint
 * @param {{source?:string, evidenceRevision?:number, scopeKey?:string}} [options]
 * @returns {{notices: Record<string, unknown>[]}}
 */
export function resolveNotice(state, keyOrFingerprint, { source, evidenceRevision, scopeKey } = {}) {
  const notices = state && Array.isArray(state.notices) ? state.notices : []
  const id = String(keyOrFingerprint || '')
  if (!id) return state
  let existing = notices.find((entry) => String(entry?.key || '') === id || String(entry?.fingerprint || '') === id)
  if (!existing) {
    existing = notices.find((entry) => entry && typeof entry === 'object' && noticeKey(entry) === id)
  }
  if (!existing) return state
  if (scopeKey !== undefined && scopeKey !== null && String(scopeKey) !== String(existing.scopeKey || noticeScopeKey(existing))) return state
  if (Number.isSafeInteger(evidenceRevision) && !(/** @type {number} */ (evidenceRevision) > revisionOf(existing.evidenceRevision))) return state
  if (!RESOLVING_SOURCES.has(String(source || ''))) return state
  if (existing.severity === 'unresolved-money' && source === 'verified-read') return state
  return { notices: notices.filter((entry) => entry !== existing) }
}

/**
 * @param {{notices: Record<string, unknown>[]}} state
 * @returns {Record<string, unknown>[]} active notices, most severe first
 */
export function listNotices(state) {
  const notices = state && Array.isArray(state.notices) ? state.notices : []
  return [...notices].sort((a, b) =>
    (noticeSeverityRank(b.severity) - noticeSeverityRank(a.severity)) || (Number(a.firstSeen ?? 0) - Number(b.firstSeen ?? 0)))
}
