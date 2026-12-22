// @ts-check
import { useEffect, useRef } from 'react'

const DEFAULT_DELAYS = Object.freeze([2000, 5000, 10000, 20000, 30000])

/**
 * NEXT-05 read-failure classification (pure, fail-closed).
 *
 * `classifyReadFailure(error)` accepts an Error, an API/transport error
 * object ({status, code, name, message, response.status}), a legacy
 * string error state, or null/empty. It returns
 * { transient, code, kind, retryPolicy, status, diagnosticId } where:
 * - network / timeout / 408 / 429 / 5xx  -> transient:true,  kind 'transient-read',  retryPolicy 'auto-read'
 * - validation / field problems          -> transient:false, kind 'field-error',    retryPolicy 'never'
 * - permission / auth / conflict / 404   -> transient:false, kind 'action-result',  retryPolicy 'never'
 * - anything else (unknown)              -> transient:false, kind 'unknown',        retryPolicy 'manual'
 * - no error                             -> transient:false, code 'no-error',       retryPolicy 'none'
 *
 * Unknown errors are never auto-retried by default: they surface for a
 * manual refresh instead of looping a possibly permanent failure. The
 * diagnosticId is derived only from code/status/error-name — never from
 * message text — so PINs, tokens or credentials in a message cannot leak
 * into ids, logs or notices built from it.
 *
 * Permanent signals are checked before transient ones, so e.g. a 403 or a
 * validation message is never retried just because its text also mentions
 * a connection. Message matching is a fallback for legacy string error
 * states (My Shift / My Cash-up / Stock currently store only
 * `error.message`); the primary path should pass the raw caught error.
 *
 * This classifier is side-effect free: it never clears form input, moves
 * focus, or scrolls. Callers must keep their existing dirty guards
 * (not saving, no dialog/edit open, no typed count) around the retry.
 */

const TRANSIENT_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
  'ERR_NETWORK', 'ERR_TIMEOUT', 'TIMEOUT', 'NETWORK_ERROR', 'ERR_CONNECTION_RESET',
  'SERVER_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'TOO_MANY_REQUESTS', 'RATE_LIMITED',
  'TEMPORARILY_UNAVAILABLE', 'ERR_TEMPORARILY_UNAVAILABLE',
])
const PERMISSION_CODES = new Set([
  'PERMISSION_DENIED', 'ACCESS_DENIED', 'FORBIDDEN', 'UNAUTHORIZED', 'UNAUTHENTICATED',
  'NOT_AUTHORIZED', 'INSUFFICIENT_PERMISSION', 'ERR_FORBIDDEN', 'ERR_UNAUTHORIZED',
])
const VALIDATION_CODES = new Set([
  'VALIDATION_ERROR', 'VALIDATION_FAILED', 'INVALID_INPUT', 'ERR_VALIDATION', 'BAD_REQUEST',
  'ERR_BAD_REQUEST',
])

const PERMISSION_MESSAGE = /(permission denied|access denied|not authorized|not authorised|\bunauthorized\b|\bunauthorised\b|\bforbidden\b|insufficient (permission|rights|privileges)|authentication (failed|required|expired)|session expired|sign[-\s]?in (required|again)|\bdenied\b)/
const VALIDATION_MESSAGE = /(enter (the|a|an|your)\b|enter a valid\b|select a\b|add a short\b|is required\b|invalid (input|amount|quantity|code|pin|email|date|name)\b|validation failed|check the expression|characters or fewer|at least one\b.*required|no .*selected)/
const TRANSIENT_MESSAGE = /(failed to fetch|network|offline|connection (failed|refused|reset|closed|error|lost)|timed?\s?out|\btimeout\b|temporarily unavailable|service unavailable|server (error|unavailable)|bad gateway|gateway timeout|too many requests|rate[-\s]?limit|reconnect|could not (be )?(refreshed|loaded|load|refresh|fetch|checked yet)|\bunavailable\b)/

function diagnosticIdFor(code, status, name) {
  const text = `${code}|${status ?? ''}|${String(name || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 32).toLowerCase()}`
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `diag-${hash.toString(16).padStart(8, '0')}`
}

function result(transient, code, kind, retryPolicy, status, name) {
  return Object.freeze({
    transient,
    code,
    kind,
    retryPolicy,
    status: Number.isSafeInteger(status) ? status : null,
    diagnosticId: diagnosticIdFor(code, status, name),
  })
}

/**
 * @param {unknown} error Error, transport error object, legacy string, or null/empty
 * @returns {{transient:boolean, code:string, kind:string, retryPolicy:string, status:number|null, diagnosticId:string}}
 */
export function classifyReadFailure(error) {
  if (error === null || error === undefined || error === '') {
    return result(false, 'no-error', 'unknown', 'none', null, '')
  }
  const record = typeof error === 'object' ? /** @type {Record<string, any>} */ (error) : null
  const rawMessage = typeof error === 'string'
    ? error
    : record && typeof record.message === 'string' ? record.message : ''
  const message = rawMessage.trim().toLowerCase()
  if (!message && !record) {
    return result(false, 'no-error', 'unknown', 'none', null, '')
  }
  const name = record && typeof record.name === 'string' ? record.name.slice(0, 64) : ''
  const nameLower = name.toLowerCase()
  const codeRaw = record && (typeof record.code === 'string' || typeof record.code === 'number')
    ? String(record.code).trim().toUpperCase().slice(0, 64)
    : ''

  // HTTP status is the strongest signal.
  let status = null
  if (record) {
    const candidates = [
      record.status, record.statusCode, record.httpStatus,
      record.response && typeof record.response === 'object' ? record.response.status : null,
      /^\d{3}$/.test(codeRaw) ? Number(codeRaw) : null,
    ]
    for (const candidate of candidates) {
      const parsed = Number(candidate)
      if (Number.isSafeInteger(parsed) && parsed >= 100 && parsed <= 599) { status = parsed; break }
    }
  }
  if (status !== null) {
    if (status === 401 || status === 403) return result(false, 'permission-denied', 'action-result', 'never', status, name)
    if (status === 400 || status === 422) return result(false, 'validation-failed', 'field-error', 'never', status, name)
    if (status === 404) return result(false, 'not-found', 'action-result', 'never', status, name)
    if (status === 409) return result(false, 'conflict', 'action-result', 'never', status, name)
    if (status === 408 || status === 429) return result(true, 'transient-read-failed', 'transient-read', 'auto-read', status, name)
    if (status >= 500) return result(true, 'server-unavailable', 'transient-read', 'auto-read', status, name)
    if (status >= 400) return result(false, 'permanent-read-failure', 'unknown', 'never', status, name)
    // 1xx-3xx on an error object is not a read failure we can classify transient.
    return result(false, 'unknown-read-failure', 'unknown', 'manual', status, name)
  }

  if (PERMISSION_CODES.has(codeRaw) || nameLower.includes('permission') || nameLower.includes('forbidden') || nameLower.includes('unauthorized') || nameLower.includes('unauthorised')) {
    return result(false, 'permission-denied', 'action-result', 'never', null, name)
  }
  if (VALIDATION_CODES.has(codeRaw) || nameLower === 'validationerror' || nameLower.includes('validation')) {
    return result(false, 'validation-failed', 'field-error', 'never', null, name)
  }
  if (TRANSIENT_CODES.has(codeRaw) || name.toLowerCase() === 'timeouterror') {
    return result(true, 'transient-read-failed', 'transient-read', 'auto-read', null, name)
  }
  if (nameLower === 'aborterror') {
    // A cancelled/aborted read is not ours to blindly re-fire.
    return result(false, 'unknown-read-failure', 'unknown', 'manual', null, name)
  }

  // Legacy string / message fallback: permanent wording wins over transient.
  if (PERMISSION_MESSAGE.test(message)) {
    return result(false, 'permission-denied', 'action-result', 'never', null, name)
  }
  if (VALIDATION_MESSAGE.test(message)) {
    return result(false, 'validation-failed', 'field-error', 'never', null, name)
  }
  if (TRANSIENT_MESSAGE.test(message)) {
    return result(true, 'transient-read-failed', 'transient-read', 'auto-read', null, name)
  }
  return result(false, 'unknown-read-failure', 'unknown', 'manual', null, name)
}

/**
 * Hook-compatible predicate: use as
 * `active: isTransientReadFailure(readError) && !saving && ...dirty guards`.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isTransientReadFailure(error) {
  return classifyReadFailure(error).transient
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isPermanentReadFailure(error) {
  const classified = classifyReadFailure(error)
  return !classified.transient && classified.retryPolicy === 'never'
}

/**
 * Silent auto-retry for read-only loads: while `active` is true, invokes
 * `retry` with capped backoff, immediately on window focus / tab-visible
 * return. Callers gate `active` on their failure state (and on no dirty
 * form / in-flight save), so retries only run while a human is not typing
 * and never touch submit/mutation handlers. The next attempt is scheduled
 * only after the previous attempt settles (one in flight at a time), and
 * the latest `retry` closure is always used via ref.
 *
 * NEXT-05: prefer `useSelfHealingReadRetry` (below) at read sites so a
 * generic Boolean(error) gate is replaced by explicit transient-read
 * classification; this hook's behaviour and delay ladder are unchanged
 * for existing callers.
 *
 * @param {{ active: boolean, retry: () => (void | Promise<unknown>), delays?: readonly number[] }} options
 */
export function useSelfHealingRetry({ active, retry, delays = DEFAULT_DELAYS }) {
  const retryRef = useRef(retry)
  retryRef.current = retry

  useEffect(() => {
    if (!active) return undefined
    let cancelled = false
    let timer = null
    let step = 0
    let inFlight = false
    const schedule = (delay) => {
      if (cancelled) return
      timer = window.setTimeout(() => { void attempt() }, delay)
    }
    const attempt = async () => {
      if (cancelled || inFlight) return
      if (document.visibilityState === 'hidden') {
        schedule(5000)
        return
      }
      inFlight = true
      try {
        await retryRef.current?.()
      } catch {
        /* the caller's own failure state drives the next retry */
      } finally {
        inFlight = false
      }
      if (cancelled) return
      step += 1
      schedule(delays[Math.min(step, delays.length - 1)])
    }
    schedule(delays[0])
    const retrigger = () => {
      if (document.visibilityState === 'hidden') return
      if (timer) window.clearTimeout(timer)
      schedule(400)
    }
    document.addEventListener('visibilitychange', retrigger)
    window.addEventListener('focus', retrigger)
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', retrigger)
      window.removeEventListener('focus', retrigger)
    }
  }, [active, delays])
}

/**
 * Read-site wrapper (NEXT-05): self-heals only while the retained raw
 * read error classifies transient. Pass the raw caught error (not only
 * its message string) as `error`; keep the caller's existing dirty-form
 * guards in `active`. Retrying runs the caller's read-only refresh —
 * this wrapper never clears input, steals focus, or scrolls.
 * @param {{ error: unknown, active: boolean, retry: () => (void | Promise<unknown>), delays?: readonly number[] }} options
 */
export function useSelfHealingReadRetry({ error, active, retry, delays }) {
  useSelfHealingRetry({ active: Boolean(active) && isTransientReadFailure(error), retry, delays })
}
