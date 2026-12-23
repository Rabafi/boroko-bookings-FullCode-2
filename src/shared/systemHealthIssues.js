// RS09 pure policy for System Health retries, keyed issues and signed-out
// diagnostics. No React, IPC or storage access lives here: callers inject
// time/randomness so every decision is unit-testable with synthetic fixtures.

export const HEALTH_RETRY_BASE_MS = 15000
export const HEALTH_RETRY_MAX_MS = 300000

const SIGNED_OUT_CODES = new Set(['AUTH_REQUIRED', 'AUTH_INVALID', 'SESSION_EXPIRED', 'SESSION_REVOKED'])
const DENIED_CODES = new Set([
  'CAPABILITY_DENIED', 'ENTITLEMENT_DENIED', 'TENANT_SCOPE_MISMATCH', 'OUTLET_SCOPE_MISMATCH',
  'DEVICE_UNKNOWN', 'DEVICE_REVOKED',
])
const UNSUPPORTED_CODES = new Set([
  'LOCAL_SERVICE_UPDATE_REQUIRED', 'ROUTE_NOT_FOUND', 'QUERY_NOT_REGISTERED', 'COMMAND_NOT_REGISTERED',
])
const TRANSIENT_CODES = new Set([
  'SERVICE_UNAVAILABLE', 'DATABASE_UNAVAILABLE', 'DISK_UNAVAILABLE', 'UNKNOWN_OUTCOME', 'RECOVERY_REQUIRED',
])

const severityRank = (severity) => (severity === 'danger' ? 2 : severity === 'warning' ? 1 : 0)
const maxSeverity = (a, b) => (severityRank(a) >= severityRank(b) ? a : b)

function sanitizeKeyPart(value, fallback) {
  const text = String(value ?? '').trim().replaceAll('|', '/').replace(/\s+/g, ' ')
  return text || fallback
}

/**
 * Bounded exponential backoff with jitter for transient health-read failures.
 * Attempt 0 keeps the historical 15s cadence; the cap is 5 minutes and the
 * jitter keeps a room of tills from retrying in lockstep.
 */
export function nextHealthBackoffMs(attempt, random = Math.random) {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0
  const capped = Math.min(HEALTH_RETRY_MAX_MS, HEALTH_RETRY_BASE_MS * 2 ** safeAttempt)
  const roll = typeof random === 'function' ? random() : 0.5
  const factor = 0.85 + 0.3 * Math.min(1, Math.max(0, Number.isFinite(roll) ? roll : 0.5))
  return Math.min(HEALTH_RETRY_MAX_MS, Math.max(1000, Math.round(capped * factor)))
}

/** Delay before the next automatic retry, or null when retries must stop. */
export function healthRetryDelayMs(classification, attempt, random = Math.random) {
  if (!classification || classification.stop) return null
  return nextHealthBackoffMs(attempt, random)
}

/**
 * Extract a machine code from a structured error or from the support-coded
 * message prefix (`CODE [support …]: …`) that survives Electron IPC.
 */
export function healthErrorCode(error) {
  const record = error && typeof error === 'object' ? error : {}
  if (typeof record.code === 'string' && /^[A-Z_]{3,}$/.test(record.code)) return record.code
  const message = typeof record.message === 'string' ? record.message : (error instanceof Error ? error.message : '')
  const prefix = message.match(/^([A-Z_]{3,})(?:\s\[support [^\]]+\])?:\s/)
  if (prefix && (SIGNED_OUT_CODES.has(prefix[1]) || DENIED_CODES.has(prefix[1])
    || UNSUPPORTED_CODES.has(prefix[1]) || TRANSIENT_CODES.has(prefix[1]) || prefix[1] === 'VALIDATION_FAILED')) {
    return prefix[1]
  }
  return null
}

/**
 * Classify a failed health/status read. `stop` means automatic retries end
 * (permission denial, unsupported service, permanent invalid input, signed
 * out); the operator can still use the one explicit Recheck/Refresh action.
 */
export function classifyHealthFailure(error) {
  const code = healthErrorCode(error)
  const message = error && typeof error === 'object' && typeof error.message === 'string'
    ? error.message
    : (error instanceof Error ? error.message : String(error ?? ''))
  if (code && SIGNED_OUT_CODES.has(code)) {
    return { category: 'signed-out', code, stop: true, severity: 'warning', nextAction: 'Sign in to this Bar again, then press Refresh status.' }
  }
  if (code && DENIED_CODES.has(code)) {
    return { category: 'denied', code, stop: true, severity: 'warning', nextAction: 'Sign in with a role that can manage backups, or ask the Bar owner to check this.' }
  }
  if ((code && UNSUPPORTED_CODES.has(code))
    || /no such local bar service route|route[_ ]?not[_ ]?found|route.{0,80}not registered|unknown query|does not support/i.test(message)) {
    return { category: 'unsupported', code: code || 'LOCAL_SERVICE_UPDATE_REQUIRED', stop: true, severity: 'warning', nextAction: 'Update the local Bar app and service together, then press Refresh status.' }
  }
  if (code === 'VALIDATION_FAILED') {
    return { category: 'invalid', code, stop: true, severity: 'warning', nextAction: 'Sign in to this Bar again and press Refresh status; the saved check was not valid.' }
  }
  if (/sign in to (the )?local bar|sign in to this bar|not signed in/i.test(message)) {
    return { category: 'signed-out', code, stop: true, severity: 'warning', nextAction: 'Sign in to this Bar again, then press Refresh status.' }
  }
  const danger = code === 'RECOVERY_REQUIRED'
  return {
    category: 'transient',
    code,
    stop: false,
    severity: danger ? 'danger' : 'warning',
    nextAction: danger
      ? 'The Bar owner needs to check recovery on this host. Trading truth stays on screen; retrying will not clear this on its own.'
      : 'Retrying automatically with growing pauses. Press Refresh status to check now.',
  }
}

/** Stable identity of one health issue (RS09 §2). */
export function healthIssueKey({ businessId, authorityEpoch, source, cause, deviceOrJobId } = {}) {
  return [
    sanitizeKeyPart(businessId, 'unknown-business'),
    sanitizeKeyPart(authorityEpoch != null && authorityEpoch !== '' ? String(authorityEpoch) : '', 'unknown-epoch'),
    sanitizeKeyPart(source, 'unknown-source'),
    sanitizeKeyPart(cause, 'unknown-cause'),
    sanitizeKeyPart(deviceOrJobId, 'this-device'),
  ].join('|')
}

/**
 * Insert or refresh one issue. An existing key keeps its firstSeen time;
 * lastVerified always moves to the latest failed verification.
 */
export function upsertHealthIssue(issues, issue, nowIso) {
  const list = Array.isArray(issues) ? issues : []
  const key = issue?.key || healthIssueKey(issue || {})
  const stamp = typeof nowIso === 'string' && nowIso ? nowIso : new Date().toISOString()
  const existing = list.find((entry) => entry?.key === key)
  const next = existing
    ? {
        ...existing,
        severity: maxSeverity(existing.severity, issue?.severity),
        message: issue?.message ?? existing.message,
        nextAction: issue?.nextAction ?? existing.nextAction,
        cause: issue?.cause ?? existing.cause,
        lastVerified: stamp,
        count: (Number(existing.count) || 1) + 1,
      }
    : {
        key,
        businessId: sanitizeKeyPart(issue?.businessId, 'unknown-business'),
        authorityEpoch: sanitizeKeyPart(issue?.authorityEpoch != null && issue?.authorityEpoch !== '' ? String(issue?.authorityEpoch) : '', 'unknown-epoch'),
        source: sanitizeKeyPart(issue?.source, 'unknown-source'),
        cause: sanitizeKeyPart(issue?.cause, 'unknown-cause'),
        deviceOrJobId: sanitizeKeyPart(issue?.deviceOrJobId, 'this-device'),
        severity: issue?.severity === 'danger' ? 'danger' : 'warning',
        message: typeof issue?.message === 'string' ? issue.message : '',
        nextAction: typeof issue?.nextAction === 'string' ? issue.nextAction : '',
        firstSeen: stamp,
        lastVerified: stamp,
        count: 1,
      }
  const merged = existing ? list.map((entry) => (entry?.key === key ? next : entry)) : [...list, next]
  return merged.sort((a, b) => severityRank(b.severity) - severityRank(a.severity)
    || String(a.firstSeen).localeCompare(String(b.firstSeen)))
}

/**
 * Resolve issues only from matching positive evidence: a verified read for
 * the same business, authority epoch, source and device/job. A success for a
 * different scope or source never clears the issue.
 */
export function resolveHealthIssues(issues, evidence) {
  const list = Array.isArray(issues) ? issues : []
  const proven = (Array.isArray(evidence) ? evidence : []).filter((item) => item && typeof item === 'object')
  if (!proven.length) return list
  return list.filter((issue) => !proven.some((item) => (
    sanitizeKeyPart(item.businessId, 'unknown-business') === issue.businessId
    && sanitizeKeyPart(item.authorityEpoch != null && item.authorityEpoch !== '' ? String(item.authorityEpoch) : '', 'unknown-epoch') === issue.authorityEpoch
    && sanitizeKeyPart(item.source, 'unknown-source') === issue.source
    && sanitizeKeyPart(item.deviceOrJobId, 'this-device') === issue.deviceOrJobId
  )))
}

function pickField(entry, fields) {
  for (const field of fields) {
    const value = entry?.[field]
    if (typeof value === 'string' && value.trim()) return value
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function entryTimeMs(entry) {
  for (const field of ['at', 'created_at', 'timestamp', 'time']) {
    const value = entry?.[field]
    const ms = typeof value === 'number' ? value : Date.parse(String(value ?? ''))
    if (Number.isFinite(ms)) return ms
  }
  return null
}

function entrySeverity(entry) {
  const level = String(entry?.severity || entry?.level || '').toLowerCase()
  const scope = String(entry?.scope || entry?.operation || '').toLowerCase()
  return level === 'error' || level === 'critical' || level === 'fatal' || scope.includes('financial') || scope.includes('db_init')
    ? 'danger'
    : 'warning'
}

/**
 * Collapse dependent/repeated saved app issues under one keyed cause. The
 * group keeps the earliest first-seen and latest last-seen times, a count,
 * and the strongest severity; nothing financial is ever downgraded.
 */
export function collapseHealthIssues(entries) {
  const groups = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const message = String(entry?.message || entry?.error || 'No message recorded.')
    const cause = message.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 96) || 'unknown-cause'
    const key = healthIssueKey({
      businessId: pickField(entry, ['business_id', 'lodge_id']),
      authorityEpoch: pickField(entry, ['authority_epoch']),
      source: pickField(entry, ['scope', 'operation', 'source']),
      cause,
      deviceOrJobId: pickField(entry, ['device_id', 'deviceId']),
    })
    const atMs = entryTimeMs(entry)
    const group = groups.get(key)
    if (!group) {
      groups.set(key, {
        key,
        primary: entry,
        entries: [entry],
        count: 1,
        severity: entrySeverity(entry),
        firstSeenMs: atMs,
        lastSeenMs: atMs,
      })
    } else {
      group.entries.push(entry)
      group.count += 1
      group.severity = maxSeverity(group.severity, entrySeverity(entry))
      if (atMs !== null) {
        group.firstSeenMs = group.firstSeenMs === null ? atMs : Math.min(group.firstSeenMs, atMs)
        group.lastSeenMs = group.lastSeenMs === null ? atMs : Math.max(group.lastSeenMs, atMs)
      }
    }
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      firstSeen: group.firstSeenMs !== null ? new Date(group.firstSeenMs).toISOString() : null,
      lastSeen: group.lastSeenMs !== null ? new Date(group.lastSeenMs).toISOString() : null,
    }))
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity)
      || String(a.firstSeen ?? '').localeCompare(String(b.firstSeen ?? '')))
}

/**
 * Signed-out diagnosis categories for the sign-in recovery panel (RS09 §3).
 * Only fields the unauthenticated liveness probe actually returns are read;
 * permission/expired categories appear only when the service sends a code.
 */
export function classifySignedOutStatus(status) {
  if (!status || typeof status !== 'object') {
    return { category: 'unreachable', label: 'Local Bar service unreachable', code: null, nextStep: 'Check that the paired Bar PC is on and its local Bar service is running, then wait here — sign-in resumes automatically. Nothing on this PC needs to be deleted or reset.' }
  }
  const record = status
  const phase = typeof record.phase === 'string' ? record.phase : 'unknown'
  const disk = record.disk && typeof record.disk === 'object' ? record.disk : null
  const diskState = typeof disk?.state === 'string' ? disk.state : null
  const code = typeof record.error_code === 'string' && record.error_code
    ? record.error_code
    : (typeof record.code === 'string' && record.code ? record.code : null)
  if (code && (code === 'SESSION_EXPIRED' || code === 'SESSION_REVOKED' || code === 'AUTH_REQUIRED' || code === 'AUTH_INVALID')) {
    return { category: 'expired-session', label: 'Sign-in session expired', code, nextStep: 'Sign in again on this PC. Your saved Bar, baskets and sales on this PC stay preserved.' }
  }
  if (code && (code === 'CAPABILITY_DENIED' || code === 'ENTITLEMENT_DENIED' || code.endsWith('_DENIED') || code.endsWith('_MISMATCH'))) {
    return { category: 'permission-refusal', label: 'Permission refused by the local service', code, nextStep: 'Sign in with the Bar owner account, or ask the owner to check this role. Do not reinstall or delete local files.' }
  }
  if (record.service_reachable === false || phase === 'service_down') {
    return { category: 'unreachable', label: 'Local Bar service unreachable', code, nextStep: 'Check that the paired Bar PC is on and its local Bar service is running, then wait here — sign-in resumes automatically. Nothing on this PC needs to be deleted or reset.' }
  }
  if (phase === 'restarting') {
    return { category: 'starting', label: 'Local service starting', code, nextStep: 'Wait without turning off this PC. Sign-in becomes available as soon as the local database answers.' }
  }
  if (phase === 'database_disabled') {
    return { category: 'recovery-required', label: 'Recovery help needed', code, nextStep: 'This Bar is set not to restart its local database automatically. Ask the Bar owner or support to check this Bar — do not reinstall or delete local files.' }
  }
  if (diskState === 'critical' || diskState === 'warning') {
    return { category: 'disk', label: diskState === 'critical' ? 'Critically low disk space' : 'Low disk space', code, nextStep: 'Free space on this PC or ask the owner to copy recovery backups to another drive, then sign in again. Saved sales are preserved.' }
  }
  if (phase === 'database_down') {
    return { category: 'database-down', label: 'Local database not responding', code, nextStep: 'The local service keeps retrying. If this lasts more than a few minutes, ask the Bar owner or manager for help.' }
  }
  if (phase === 'ready') {
    return { category: 'ready', label: 'Local database ready', code, nextStep: 'You can sign in now.' }
  }
  return { category: 'unknown', label: 'Could not confirm the local database', code, nextStep: 'Checking again automatically. If this keeps failing, share the safe summary below with the Bar owner or support.' }
}

/**
 * Allowlisted, versioned signed-out diagnostic summary (RS09 §4). Reads only
 * phase/reachability/disk-code fields — never paths, business or device
 * identity, credentials or operation bodies — so a locked-out person can
 * preview and copy it locally. Nothing is ever sent automatically.
 */
export function buildSignedOutDiagnosticSummary({ status, checkedAtIso, lastReadyAtIso, appVersion } = {}) {
  const record = status && typeof status === 'object' ? status : {}
  // This preview is available before sign-in. Never interpolate arbitrary
  // service strings or caller-provided classification text into it.
  const phases = new Set(['service_down', 'database_down', 'restarting', 'database_disabled', 'ready', 'unknown'])
  const codes = new Set([...SIGNED_OUT_CODES, ...DENIED_CODES, ...UNSUPPORTED_CODES, ...TRANSIENT_CODES])
  const phase = phases.has(record.phase) ? record.phase : 'unknown'
  const rawCode = record.error_code || record.code
  const code = codes.has(rawCode) ? rawCode : null
  const disk = record.disk && typeof record.disk === 'object' ? record.disk : null
  const diskState = ['ok', 'warning', 'critical', 'unknown'].includes(disk?.state) ? disk.state : 'unknown'
  const freeBytes = typeof disk?.free_bytes === 'number' ? disk.free_bytes : NaN
  const safeTime = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? value : null
  const checked = safeTime(checkedAtIso)
  const lastReady = safeTime(lastReadyAtIso)
  const result = classifySignedOutStatus({ phase, error_code: code, service_reachable: record.service_reachable, disk: { state: diskState } })
  const safeVersion = typeof appVersion === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:[-+][A-Za-z\d.\-]{1,16})?$/.test(appVersion.trim())
    ? appVersion.trim()
    : 'unknown'
  const reachable = record.service_reachable === true ? 'yes' : record.service_reachable === false ? 'no' : 'unknown'
  const lines = [
    'Tsa Bonno HospitalityOS (Bar) — sign-in diagnostic (format 1)',
    `Category: ${result.category || 'unknown'}`,
    `Local service reachable: ${reachable}`,
    `Database phase: ${phase}`,
    `Disk state: ${diskState}${Number.isFinite(freeBytes) && freeBytes >= 0 ? ` (${Math.round(freeBytes)} bytes free)` : ''}`,
    `Result code: ${result.code || phase}`,
    `Last successful stage: ${lastReady ? `database ready at ${lastReady}` : 'not reached this session'}`,
    `App version: ${safeVersion}`,
    `Reference: ${checked || 'not recorded'}`,
    `Next step: ${result.nextStep || 'Ask the Bar owner or support and share this summary.'}`,
    'Nothing was sent automatically. Share this only with support you contacted.',
  ]
  return lines.join('\n')
}
