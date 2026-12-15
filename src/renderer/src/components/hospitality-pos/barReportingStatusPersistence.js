// Durable reporting-status retention for LocalBarReportingSetup (§3,
// F10/F16/F17). The last VERIFIED cloud-sync status view is persisted in
// renderer localStorage, scoped to the exact signed-in Bar
// (business/outlet/account, plus authority when the caller can supply it),
// so a cold restart with the local service unreachable restores it labelled
// stale - never fresh. Records are re-validated on load; a scope mismatch,
// tampered shape or a fresh "not available" status discards them instead of
// resurrecting stale receiver-acknowledgement evidence.

export const BAR_REPORTING_STATUS_STORAGE_PREFIX = 'tsa-bonno-bar-reporting-status-v1'
export const BAR_REPORTING_STATUS_RECORD_VERSION = 1
export const BAR_REPORTING_STATUS_STALE_AFTER_MS = 20 * 60_000
const FUTURE_SKEW_MS = 5 * 60_000

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isoOrNull(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && !Number.isNaN(Date.parse(value)) ? value : null
}

function idPart(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** @returns {boolean} */
export function reportingStorageAvailable(storage) {
  return Boolean(storage) && typeof storage.getItem === 'function'
    && typeof storage.setItem === 'function' && typeof storage.removeItem === 'function'
}

/** @returns {Storage|null} */
export function defaultReportingStatusStorage() {
  try {
    return typeof window !== 'undefined' && reportingStorageAvailable(window.localStorage) ? window.localStorage : null
  } catch {
    return null
  }
}

/**
 * Exact scope identity for a signed-in local Bar. Persistence requires the
 * business, outlet and account ids; the authority id is included when the
 * caller knows it (recorded at save time, enforced on load when both sides
 * have it). Returns '' when the scope is incomplete - nothing is persisted
 * or restored unscoped.
 * @param {unknown} scope
 * @returns {string}
 */
export function reportingStatusScopeKey(scope) {
  if (!isRecord(scope)) return ''
  const business = idPart(scope.business_id)
  const outlet = idPart(scope.outlet_id)
  const account = idPart(scope.account_id)
  if (!business || !outlet || !account) return ''
  return [business, outlet, account].map((part) => encodeURIComponent(part)).join('|')
}

/** @param {unknown} scope @returns {string} */
export function reportingStatusStorageKey(scope) {
  return `${BAR_REPORTING_STATUS_STORAGE_PREFIX}:${reportingStatusScopeKey(scope)}`
}

/**
 * Best-effort authority id from a barLocal getStatus() response, bound to
 * the expected business/outlet. Returns null when absent or mismatched -
 * the caller then saves without an authority binding rather than failing.
 * @param {unknown} status @param {unknown} scope
 * @returns {string|null}
 */
export function authorityIdFromStatus(status, scope) {
  if (!isRecord(status) || !isRecord(scope)) return null
  const authority = isRecord(status.adapter) && isRecord(status.adapter.authority) ? status.adapter.authority : null
  if (!authority) return null
  const authorityId = idPart(authority.authority_id)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(authorityId)) return null
  if (authority.business_id && String(authority.business_id) !== idPart(scope.business_id)) return null
  const activeOutlet = authority.active_outlet_id ? String(authority.active_outlet_id) : ''
  if (activeOutlet && activeOutlet !== idPart(scope.outlet_id)) return null
  return authorityId
}

/**
 * Persist a freshly VERIFIED status view. A view that reports the service
 * unavailable is revocation-class evidence: any earlier saved record for
 * this scope is cleared instead of being kept as a fallback.
 * @param {Storage|null} storage
 * @param {{scope: unknown, status: unknown, verifiedAt: string, nowMs?: number}} input
 * @returns {object|null} the stored record, or null when refused/cleared
 */
export function saveReportingStatus(storage, { scope, status, verifiedAt, nowMs = Date.now() }) {
  if (!reportingStorageAvailable(storage) || !reportingStatusScopeKey(scope) || !isRecord(status)) return null
  const key = reportingStatusStorageKey(scope)
  if (status.available !== true || typeof status.available !== 'boolean') {
    try { storage.removeItem(key) } catch { /* clear is best-effort */ }
    return null
  }
  const verified = isoOrNull(verifiedAt)
  if (!verified) return null
  const scopeRecord = {
    business_id: idPart(scope.business_id),
    authority_id: idPart(scope.authority_id) || null,
    outlet_id: idPart(scope.outlet_id),
    account_id: idPart(scope.account_id),
    receiver_url: typeof status.receiver_url === 'string' && status.receiver_url ? status.receiver_url : null
  }
  const record = {
    version: BAR_REPORTING_STATUS_RECORD_VERSION,
    scope: scopeRecord,
    status,
    evidence: {
      last_acknowledged_at: isoOrNull(status.last_acknowledged_at),
      acknowledged_watermark: status.acknowledged_watermark === null || status.acknowledged_watermark === undefined
        ? null : String(status.acknowledged_watermark),
      receiver_acknowledged: status.receiver_acknowledged === true
    },
    verified_at: verified,
    saved_at: new Date(nowMs).toISOString()
  }
  try { storage.setItem(key, JSON.stringify(record)) } catch { return null }
  return record
}

/**
 * Validate one raw stored record against the expected scope. Anything
 * malformed, tampered or out of scope returns null (and the caller removes
 * the key) - restored data is never rendered from an unvalidated record.
 * @param {unknown} raw @param {unknown} scope
 * @returns {object|null}
 */
export function validatedReportingStatusRecord(raw, scope) {
  if (!reportingStatusScopeKey(scope) || typeof raw !== 'string' || !raw) return null
  let value
  try { value = JSON.parse(raw) } catch { return null }
  if (!isRecord(value) || value.version !== BAR_REPORTING_STATUS_RECORD_VERSION) return null
  const storedScope = value.scope
  if (!isRecord(storedScope) || !isRecord(value.status) || typeof value.status.available !== 'boolean') return null
  if (storedScope.business_id !== idPart(scope.business_id)
    || storedScope.outlet_id !== idPart(scope.outlet_id)
    || storedScope.account_id !== idPart(scope.account_id)) return null
  const expectedAuthority = idPart(scope.authority_id)
  if (expectedAuthority && storedScope.authority_id && storedScope.authority_id !== expectedAuthority) return null
  if (!isoOrNull(value.verified_at) || !isoOrNull(value.saved_at)) return null
  if (!isRecord(value.evidence)) return null
  if (value.evidence.last_acknowledged_at !== null && value.evidence.last_acknowledged_at !== undefined
    && !isoOrNull(value.evidence.last_acknowledged_at)) return null
  return value
}

/**
 * Load the stored record for one exact scope. Mismatch or damage discards
 * the record (removed, never rendered).
 * @param {Storage|null} storage @param {unknown} scope
 * @returns {object|null}
 */
export function loadReportingStatus(storage, scope) {
  if (!reportingStorageAvailable(storage) || !reportingStatusScopeKey(scope)) return null
  const key = reportingStatusStorageKey(scope)
  let raw = null
  try { raw = storage.getItem(key) } catch { return null }
  if (!raw) return null
  const record = validatedReportingStatusRecord(raw, scope)
  if (!record) {
    try { storage.removeItem(key) } catch { /* discard is best-effort */ }
    return null
  }
  return record
}

/** @param {Storage} storage @returns {string[]} */
function storedKeys(storage) {
  const keys = []
  try {
    const count = typeof storage.length === 'number' ? storage.length : 0
    for (let index = 0; index < count; index += 1) {
      const key = typeof storage.key === 'function' ? storage.key(index) : null
      if (typeof key === 'string' && key.startsWith(`${BAR_REPORTING_STATUS_STORAGE_PREFIX}:`)) keys.push(key)
    }
  } catch { /* fall through */ }
  if (keys.length === 0) {
    try {
      for (const key of Object.keys(storage)) {
        if (key.startsWith(`${BAR_REPORTING_STATUS_STORAGE_PREFIX}:`)) keys.push(key)
      }
    } catch { /* storage unavailable */ }
  }
  return keys
}

/**
 * Remove stored records for one scope, or (with accountId) every record
 * belonging to that signed-in account - the sign-out path.
 * @param {Storage|null} storage @param {{scope?: unknown, accountId?: string}} input
 * @returns {number} keys removed
 */
export function clearReportingStatus(storage, { scope = null, accountId = '' } = {}) {
  if (!reportingStorageAvailable(storage)) return 0
  if (scope && reportingStatusScopeKey(scope)) {
    try { storage.removeItem(reportingStatusStorageKey(scope)); return 1 } catch { return 0 }
  }
  const account = idPart(accountId)
  if (!account) return 0
  let removed = 0
  for (const key of storedKeys(storage)) {
    let raw = null
    try { raw = storage.getItem(key) } catch { continue }
    let parsed = null
    try { parsed = raw ? JSON.parse(raw) : null } catch { parsed = null }
    const owner = isRecord(parsed) && isRecord(parsed.scope) ? idPart(parsed.scope.account_id) : ''
    if (!parsed || owner === account) {
      try { storage.removeItem(key); removed += 1 } catch { /* best-effort */ }
    }
  }
  return removed
}

/**
 * Freshness classification for a RESTORED record. Restored data is never
 * fresh: missing/unparseable/future verification evidence is "unknown";
 * usable evidence is "stale" with the verified-at time pinned for the label.
 * @param {unknown} record @param {number} [nowMs]
 * @returns {{label: 'stale'|'unknown', verifiedAt: string|null, evidenceAt: string|null, ageMs: number|null}}
 */
export function classifyReportingStatusRecord(record, nowMs = Date.now()) {
  if (!isRecord(record)) return { label: 'unknown', verifiedAt: null, evidenceAt: null, ageMs: null }
  const verifiedAt = isoOrNull(record.verified_at)
  const evidenceAt = isRecord(record.evidence) ? isoOrNull(record.evidence.last_acknowledged_at) : null
  if (!verifiedAt) return { label: 'unknown', verifiedAt: null, evidenceAt, ageMs: null }
  const parsed = Date.parse(verifiedAt)
  if (Number.isNaN(parsed) || parsed > nowMs + FUTURE_SKEW_MS) {
    return { label: 'unknown', verifiedAt: null, evidenceAt, ageMs: null }
  }
  return { label: 'stale', verifiedAt, evidenceAt, ageMs: nowMs - parsed }
}
