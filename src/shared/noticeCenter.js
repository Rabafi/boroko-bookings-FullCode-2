// @ts-check
/**
 * Consolidated operator notices (W06). Pure reducer over incident records
 * keyed by verified scope + subsystem + entity + reason — never by text.
 * Financial incidents (unresolved-money) are keyed additionally by their
 * provider request / operation identity, so two unknown payments stay two
 * distinct notices, and they resolve ONLY from authoritative receipt or
 * provider evidence — never from a generic successful read or ping.
 */

const SEVERITY_RANK = Object.freeze({ info: 0, degraded: 1, 'blocked-action': 2, 'unresolved-money': 3 })

/** @param {string} severity @returns {number} */
export function noticeSeverityRank(severity) {
  return SEVERITY_RANK[severity] ?? SEVERITY_RANK.info
}

/**
 * @param {{businessId?:unknown, outletId?:unknown, subsystem:string, entityId?:unknown, reason:string,
 *   severity:string, message:string, actionLabel?:string, operationId?:unknown, requestId?:unknown}} notice
 * @returns {string} stable dedupe key
 */
export function noticeKey(notice) {
  const entity = notice.severity === 'unresolved-money'
    ? String(notice.requestId || notice.operationId || notice.entityId || '')
    : String(notice.entityId || '')
  return [String(notice.scope?.businessId || notice.businessId || ''), String(notice.scope?.outletId || notice.outletId || ''),
    String(notice.subsystem || ''), entity, String(notice.reason || '')].join('|')
}

/** @returns {{notices: Record<string, unknown>[]}} */
export function createNoticeState() {
  return { notices: [] }
}

/**
 * Upsert one incident. Returns a new state plus whether its display is
 * new or materially changed (escalation) — the only moments worth
 * announcing to assistive technology.
 * @param {{notices: Record<string, unknown>[]}} state
 * @param {Record<string, unknown>} noticeInput
 * @param {number} now epoch ms
 * @returns {{state:{notices:Record<string,unknown>[]}, notice:Record<string,unknown>, announced:boolean}}
 */
export function upsertNotice(state, noticeInput, now = Date.now()) {
  const key = noticeKey(noticeInput)
  const existing = state.notices.find((entry) => entry.key === key)
  const severity = SEVERITY_RANK[noticeInput.severity] !== undefined ? noticeInput.severity : 'info'
  if (!existing) {
    const notice = {
      key,
      scope: noticeInput.scope || { businessId: noticeInput.businessId || '', outletId: noticeInput.outletId || '' },
      subsystem: String(noticeInput.subsystem || ''),
      entityId: String(noticeInput.entityId || ''),
      reason: String(noticeInput.reason || ''),
      severity,
      message: String(noticeInput.message || ''),
      actionLabel: noticeInput.actionLabel ? String(noticeInput.actionLabel) : null,
      operationId: noticeInput.operationId ? String(noticeInput.operationId) : null,
      requestId: noticeInput.requestId ? String(noticeInput.requestId) : null,
      firstSeen: now,
      lastSeen: now,
      count: 1
    }
    return { state: { notices: [...state.notices, notice] }, notice, announced: true }
  }
  const escalated = noticeSeverityRank(severity) > noticeSeverityRank(existing.severity)
  const notice = {
    ...existing,
    severity: escalated ? severity : existing.severity,
    message: String(noticeInput.message || existing.message),
    actionLabel: noticeInput.actionLabel ? String(noticeInput.actionLabel) : existing.actionLabel,
    operationId: noticeInput.operationId ? String(noticeInput.operationId) : existing.operationId,
    requestId: noticeInput.requestId ? String(noticeInput.requestId) : existing.requestId,
    lastSeen: now,
    count: existing.count + 1
  }
  return {
    state: { notices: state.notices.map((entry) => (entry.key === key ? notice : entry)) },
    notice,
    announced: escalated
  }
}

const RESOLVING_SOURCES = new Set(['verified-read', 'receipt', 'provider-evidence'])

/**
 * Resolve exactly one incident. Read successes resolve only their own
 * read incident; unresolved-money resolves only from receipt/provider
 * evidence. Any other source is ignored by design.
 * @param {{notices: Record<string, unknown>[]}} state
 * @param {string} key
 * @param {{source:string}} options
 * @returns {{notices: Record<string, unknown>[]}}
 */
export function resolveNotice(state, key, { source } = {}) {
  const existing = state.notices.find((entry) => entry.key === key)
  if (!existing || !RESOLVING_SOURCES.has(source)) return state
  if (existing.severity === 'unresolved-money' && source === 'verified-read') return state
  return { notices: state.notices.filter((entry) => entry.key !== key) }
}

/**
 * @param {{notices: Record<string, unknown>[]}} state
 * @returns {Record<string, unknown>[]} active notices, most severe first
 */
export function listNotices(state) {
  return [...state.notices].sort((a, b) =>
    (noticeSeverityRank(b.severity) - noticeSeverityRank(a.severity)) || (a.firstSeen - b.firstSeen))
}
