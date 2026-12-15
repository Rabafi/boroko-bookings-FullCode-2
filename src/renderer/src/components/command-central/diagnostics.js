// @ts-check
/**
 * Command Central diagnostics coverage (CC18, bounded).
 * Pure logic for SystemHealth: per-check classification, bounded run pool,
 * run guards, last-verified preservation and history payload shaping.
 *
 * Coverage semantics: a successful IPC transport proves only that the call
 * returned a valid shape. It does NOT prove data freshness — freshness is
 * reported separately as `sourceTime` (the newest evidence timestamp found
 * in the payload, or null when the payload carries none). Denied,
 * unsupported, offline, timed-out and malformed outcomes are distinct from
 * an ordinary failure and never overwrite the last verified value.
 */

export const DIAGNOSTIC_CONCURRENCY = 3
export const DIAGNOSTIC_SLOW_MS = 5000

export const DIAGNOSTIC_STATUSES = Object.freeze([
  'healthy', 'slow', 'failed', 'denied', 'unsupported', 'offline', 'timed_out', 'malformed'
])

export const DIAGNOSTIC_STATUS_LABELS = Object.freeze({
  healthy: 'Healthy',
  slow: 'Slow',
  failed: 'Failed',
  denied: 'Denied',
  unsupported: 'Unsupported',
  offline: 'Offline',
  timed_out: 'Timed out',
  malformed: 'Malformed response'
})

export const DIAGNOSTIC_REMEDIATION = Object.freeze({
  denied: 'Your current permission revision does not allow this check. Ask a master administrator with the required capability to run it.',
  unsupported: 'This app build does not expose this check. Update the desktop app; older builds cannot verify it.',
  offline: 'No connection to the hosted service. Reconnect and retry this check; saved evidence from other checks is kept.',
  timed_out: 'The check did not finish within its timeout. Retry this check alone; a late response from the timed-out attempt is discarded.',
  malformed: 'The service returned a shape this build cannot trust. Retry after updating; do not treat the result as evidence.',
  failed: 'Retry this check. If it keeps failing, open a support case with the check name and the time it ran.'
})

const SOURCE_TIME_FIELDS = Object.freeze([
  'generated_at', 'checked_at', 'reported_at', 'created_at', 'updated_at', 'last_seen_at', 'paid_at', 'issued_at'
])
const ROW_CONTAINER_FIELDS = Object.freeze(['data', 'rows', 'results', 'queue', 'devices', 'leads', 'items'])

/** @param {unknown} value */
function text(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

/**
 * @param {unknown} input
 */
function errorMessageOf(input) {
  if (!input) return ''
  if (typeof input === 'string') return input.trim()
  if (typeof input === 'object') {
    const message = Reflect.get(Object(input), 'message')
    if (typeof message === 'string' && message.trim()) return message.trim()
    const nested = Reflect.get(Object(input), 'error')
    if (typeof nested === 'string' && nested.trim()) return nested.trim()
  }
  return ''
}

/**
 * Classify a failure message into denied / offline / unsupported / timed_out,
 * or null for an ordinary failure. Order matters: an explicit timeout is not
 * "offline", and a permission refusal is not a generic failure.
 * @param {string} message
 * @returns {'denied'|'offline'|'unsupported'|'timed_out'|null}
 */
export function classifyErrorCategory(message) {
  const msg = text(message)
  if (!msg) return null
  if (/timed?\s?out|timeout/i.test(msg)) return 'timed_out'
  if (/method_unavailable|is unavailable\. restart|not a function|unknown (?:admin )?method|no such function|not implemented/i.test(msg)) return 'unsupported'
  if (/permission denied|access denied|not authorised|not authorized|unauthori[sz]ed|forbidden|42501|insufficient privilege|admin only|super_admin required|master admin/i.test(msg)) return 'denied'
  if (/offline|require[sd]? (?:an online|internet)|no internet|internet connection|network|fetch failed|failed to fetch|econnrefused|enotfound|socket hang up/i.test(msg)) return 'offline'
  return null
}

/** @param {unknown} result @returns {unknown[]|null} */
export function diagnosticRowsOf(result) {
  if (Array.isArray(result)) return result
  if (!result || typeof result !== 'object') return null
  for (const field of ROW_CONTAINER_FIELDS) {
    const rows = Reflect.get(Object(result), field)
    if (Array.isArray(rows)) return rows
  }
  return null
}

/** @param {Record<string, unknown>} row */
function rowSourceTime(row) {
  let max = 0
  for (const field of SOURCE_TIME_FIELDS) {
    const value = row[field]
    if (!value) continue
    const time = new Date(String(value)).getTime()
    if (Number.isFinite(time) && time > max) max = time
  }
  return max
}

/**
 * Newest evidence timestamp carried by a payload, or null when it carries
 * none. Null never becomes "fresh": callers must show it as unknown.
 * @param {unknown} result
 * @returns {string|null}
 */
export function extractDiagnosticSourceTime(result) {
  if (!result || typeof result !== 'object') return null
  const obj = /** @type {Record<string, unknown>} */ (result)
  for (const field of ['generated_at', 'checked_at']) {
    const value = obj[field]
    if (value && Number.isFinite(new Date(String(value)).getTime())) return new Date(String(value)).toISOString()
  }
  const rows = diagnosticRowsOf(result)
  if (!rows) return null
  let max = 0
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const time = rowSourceTime(/** @type {Record<string, unknown>} */ (row))
    if (time > max) max = time
  }
  return max ? new Date(max).toISOString() : null
}

/**
 * @param {Record<string, unknown>|undefined} check
 * @param {string} status
 */
function remediationFor(check, status) {
  const specific = check?.remediation
  if (specific && typeof specific === 'object') {
    const value = specific[status]
    if (typeof value === 'string' && value.trim()) return value
  }
  if (status === 'failed' && typeof specific === 'string' && specific.trim()) return specific
  return DIAGNOSTIC_REMEDIATION[status] || null
}

/**
 * Classify one check outcome into the CC18 result record.
 * @param {{id: string, method: string, coverage?: string, remediation?: unknown, expect?: string, allowNull?: boolean}} check
 * @param {{type: 'resolved', result: unknown}|{type: 'rejected', error: unknown}|{type: 'timeout', timeoutMs?: number, label?: string}} outcome
 * @param {{elapsedMs?: number, checkedAt?: string, runId?: string|null, timeoutMs?: number}} [ctx]
 */
export function classifyDiagnosticOutcome(check, outcome, ctx = {}) {
  const elapsedMs = Math.max(0, Math.round(Number(ctx.elapsedMs || 0)))
  const base = {
    id: check.id,
    source: check.method,
    checkedAt: ctx.checkedAt || new Date().toISOString(),
    ms: elapsedMs,
    elapsedMs,
    runId: ctx.runId || null,
    coverage: check.coverage || null
  }
  const notValidated = (status, error, extra = {}) => ({
    ...base,
    status,
    supported: status !== 'unsupported',
    authorised: status === 'denied' ? false : null,
    validated: false,
    sourceTime: null,
    rowCount: null,
    empty: false,
    error: error || DIAGNOSTIC_STATUS_LABELS[status] || 'Check failed',
    remediation: remediationFor(check, status),
    ...extra
  })

  if (outcome?.type === 'timeout') {
    const timeoutMs = outcome.timeoutMs || ctx.timeoutMs || check.timeout || 0
    return notValidated('timed_out', `${check.id} did not respond within ${Math.round(timeoutMs / 1000)} seconds`)
  }

  if (outcome?.type === 'rejected') {
    const message = errorMessageOf(outcome.error) || 'Check failed'
    const category = classifyErrorCategory(message)
    return notValidated(category || 'failed', message)
  }

  const result = outcome?.result

  if (result && typeof result === 'object' && !Array.isArray(result) && Reflect.get(result, 'unavailable') === true) {
    return notValidated('unsupported', errorTextOf(result) || `Command Central API "${check.method}" is unavailable.`)
  }

  const explicitError = result && typeof result === 'object' && !Array.isArray(result)
    ? errorTextOf(result)
    : ''
  const okFalse = !!result && typeof result === 'object' && !Array.isArray(result)
    && (Reflect.get(result, 'ok') === false || Reflect.get(result, 'success') === false)
  if (explicitError || okFalse) {
    const message = explicitError || 'Service returned a failure'
    const category = classifyErrorCategory(message)
    if (category) return notValidated(category, message)
    if (/malformed|unexpected|invalid (?:response|shape)|did not return|missing [a-z_]+|shape/i.test(message)) {
      return notValidated('malformed', message)
    }
    return notValidated('failed', message)
  }

  // Documented null summary (e.g. fleet summary with no rows yet) is a
  // validated empty result for that check, never a malformed response.
  if (result === null && check.allowNull === true) {
    return {
      ...base, status: elapsedMs >= DIAGNOSTIC_SLOW_MS ? 'slow' : 'healthy',
      supported: true, authorised: true, validated: true, sourceTime: null,
      rowCount: null, empty: true, error: null, remediation: null
    }
  }

  if (!result || typeof result !== 'object') {
    return notValidated('malformed', `${check.method} returned an unexpected response`)
  }

  const rows = diagnosticRowsOf(result)
  if (check.expect === 'array' && rows === null) {
    return notValidated('malformed', `${check.method} did not return a row list`)
  }
  if (check.expect === 'object' && Array.isArray(result) && rows === result) {
    return notValidated('malformed', `${check.method} did not return an object`)
  }
  if (rows !== null && rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
    return notValidated('malformed', `${check.method} returned a malformed row`)
  }

  return {
    ...base,
    status: elapsedMs >= DIAGNOSTIC_SLOW_MS ? 'slow' : 'healthy',
    supported: true,
    authorised: true,
    validated: true,
    sourceTime: extractDiagnosticSourceTime(result),
    rowCount: rows ? rows.length : null,
    empty: rows ? rows.length === 0 : false,
    error: null,
    remediation: null
  }
}

/** @param {Record<string, unknown>} result */
function errorTextOf(result) {
  const error = Reflect.get(result, 'error')
  return errorMessageOf(error)
}

/** @param {Record<string, unknown>} result */
function verifiedSnapshot(result) {
  return {
    status: result.status,
    checkedAt: result.checkedAt || null,
    sourceTime: result.sourceTime || null,
    rowCount: result.rowCount ?? null,
    elapsedMs: result.elapsedMs ?? result.ms ?? null,
    runId: result.runId || null
  }
}

/**
 * Merge a new outcome over the previous row state. A validated outcome
 * becomes the new last-verified snapshot; any other outcome (failed,
 * denied, unsupported, offline, timed-out, malformed) preserves the
 * previous last-verified value and its timestamp untouched.
 * @param {Record<string, unknown>|null|undefined} previous
 * @param {Record<string, unknown>} next
 */
export function mergeDiagnosticResult(previous, next) {
  const previousVerified = previous?.lastVerified
    || (previous?.validated ? verifiedSnapshot(previous) : null)
  const lastVerified = next?.validated ? verifiedSnapshot(next) : previousVerified
  return { ...next, lastVerified: lastVerified || null }
}

/**
 * Run guard with a global epoch plus per-key sequences, so a full run and a
 * single-row retry never invalidate each other, while a new full run or a
 * cancel invalidates every earlier token (including A → B → A repeats).
 */
export function createDiagnosticRunGuard() {
  let epoch = 0
  /** @type {Map<string, number>} */
  const sequences = new Map()
  return {
    /** @param {string} [key] */
    begin(key = 'diagnostics-run') {
      const sequence = (sequences.get(key) || 0) + 1
      sequences.set(key, sequence)
      return { key, sequence, epoch }
    },
    /** @param {string} [key] omit to invalidate every key (cancel) */
    invalidate(key) {
      if (key === undefined) { epoch += 1; return }
      sequences.set(key, (sequences.get(key) || 0) + 1)
    },
    /** @param {{key: string, sequence: number, epoch: number}|null|undefined} token */
    isCurrent(token) {
      return !!token && token.epoch === epoch && sequences.get(token.key) === token.sequence
    }
  }
}

/**
 * Bounded worker pool: at most `concurrency` checks in flight, new checks
 * stop being dispatched once `isCurrent()` is false, and late settlements
 * from superseded runs are dropped instead of overwriting the new run.
 * @template T
 * @param {Array<{id: string}>} checks
 * @param {(check: {id: string}) => Promise<T & {id: string}>} executeOne
 * @param {{concurrency?: number, isCurrent?: (() => boolean)|null, onSettled?: ((result: T) => void)|null}} [options]
 */
export async function runDiagnosticPool(checks, executeOne, options = {}) {
  const concurrency = Math.max(1, Math.floor(options.concurrency || DIAGNOSTIC_CONCURRENCY))
  const isCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : null
  /** @type {Map<string, T>} */
  const byId = new Map()
  let dropped = false
  let nextIndex = 0
  const worker = async () => {
    while (nextIndex < checks.length) {
      if (isCurrent && !isCurrent()) { dropped = true; return }
      const check = checks[nextIndex]
      nextIndex += 1
      /** @type {T} */
      let result
      try {
        result = await executeOne(check)
      } catch (error) {
        result = /** @type {T} */ ({ id: check.id, status: 'failed', error: errorMessageOf(error) || 'Check failed', validated: false })
      }
      if (isCurrent && !isCurrent()) { dropped = true; continue }
      byId.set(result.id, result)
      options.onSettled?.(result)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, checks.length) }, () => worker()))
  return {
    // Snapshot in check order, built only from this run's own settlements.
    // A row retry settling during the run cannot enter this snapshot.
    results: checks.map((c) => byId.get(c.id)).filter(Boolean),
    dropped
  }
}

/** @param {unknown[]} results */
export function summarizeDiagnosticResults(results = []) {
  const rows = (Array.isArray(results) ? results : []).filter(
    (r) => r && typeof r === 'object' && !['pending', 'running'].includes(/** @type {any} */ (r).status)
  )
  const count = (status) => rows.filter((r) => /** @type {any} */ (r).status === status).length
  const failed = count('failed')
  const denied = count('denied')
  const unsupported = count('unsupported')
  const offline = count('offline')
  const timedOut = count('timed_out')
  const malformed = count('malformed')
  return {
    completed: rows.length,
    healthy: count('healthy'),
    slow: count('slow'),
    failed,
    denied,
    unsupported,
    offline,
    timedOut,
    timed_out: timedOut,
    malformed,
    notValidated: failed + denied + unsupported + offline + timedOut + malformed
  }
}

/** @param {unknown[]} results */
export function diagnosticRunStatus(results = []) {
  const rows = Array.isArray(results) ? results : []
  if (rows.length === 0) return 'failed'
  if (rows.some((r) => ['failed', 'malformed'].includes(/** @type {any} */ (r).status))) return 'failed'
  if (rows.some((r) => ['denied', 'unsupported', 'offline', 'timed_out', 'slow'].includes(/** @type {any} */ (r).status))) return 'degraded'
  return 'healthy'
}

/**
 * History payload for one completed run, built from that run's snapshot
 * only. Recording is a separate step from running checks: a failed write
 * leaves the visible results intact and the same payload can be retried.
 * @param {{startedAt: Date|string, completedAt: Date|string, results: Record<string, any>[]}} input
 */
export function buildDiagnosticHistoryPayload({ startedAt, completedAt, results = [] }) {
  const toIso = (value) => (value instanceof Date ? value.toISOString() : String(value || new Date().toISOString()))
  return {
    started_at: toIso(startedAt),
    completed_at: toIso(completedAt),
    status: diagnosticRunStatus(results),
    results: results.map((r) => ({
      id: r.id,
      status: r.status,
      source: r.source,
      checked_at: r.checkedAt,
      latency_ms: Math.round(Number(r.elapsedMs ?? r.ms ?? 0)),
      row_count: r.rowCount ?? undefined,
      error_code: r.validated ? undefined : r.status,
      error_message: r.error || undefined,
      coverage: r.coverage || undefined,
      source_time: r.sourceTime || undefined,
      validated: r.validated ?? undefined,
      run_id: r.runId || undefined
    }))
  }
}
