// @ts-check
export function getAdminApi() {
  return window?.api?.admin || {}
}

/** @param {string} name */
export function isAdminApiAvailable(name) {
  const api = getAdminApi()
  return typeof Reflect.get(Object(api), name) === 'function'
}

/** @param {string} name @param {Record<string, unknown>} [fallback] */
export function unavailableAdminApiResult(name, fallback = {}) {
  return {
    ok: false,
    unavailable: true,
    error: `Command Central API "${name}" is unavailable. Restart or update the desktop app.`,
    ...fallback
  }
}

/** @param {string} name @param {Iterable<unknown>} [args] @param {Record<string, unknown>} [fallback] */
export async function callAdminApi(name, args = [], fallback = {}) {
  const api = getAdminApi()
  const candidate = Reflect.get(Object(api), name)
  if (typeof candidate !== 'function') return unavailableAdminApiResult(name, fallback)
  return candidate(...args)
}

// ── CC04 method-specific decoder ─────────────────────────────────────────────
// A failed read must never look like a valid empty one. decodeAdminResult
// rejects, in order: missing/null responses, explicit errors, ok:false and
// success:false envelopes, malformed containers, rows without identity,
// rows of the wrong type and rows outside the requested scope. A documented
// empty array/object stays a distinct success with `empty: true`.

/**
 * @typedef {{container?: 'array'|'object'|'receipt', arrayField?: string, rowIdField?: string, requiredStringFields?: string[], requiredFields?: string[], scopeField?: string, scopeId?: unknown, allowNull?: boolean}} AdminReadSpec
 * @typedef {{ok: true, method: string, value: unknown, empty: boolean}|{ok: false, method: string, value: null, empty: false, error: {code: string, message: string}}} DecodedAdminResult
 */

/** @param {string} method @param {string} code @param {string} message @returns {DecodedAdminResult} */
function adminFailure(method, code, message) {
  return { ok: false, method, value: null, empty: false, error: { code, message } }
}

/** @param {unknown} value */
function errorText(value) {
  if (typeof value === 'string' && value.trim()) return value
  if (value && typeof value === 'object') {
    const message = Reflect.get(value, 'message')
    if (typeof message === 'string' && message.trim()) return message
  }
  return ''
}

/**
 * @param {string} method
 * @param {unknown} result
 * @param {AdminReadSpec} [spec]
 * @returns {DecodedAdminResult}
 */
export function decodeAdminResult(method, result, spec = {}) {
  if (result === undefined) return adminFailure(method, 'missing_response', `${method} returned no response`)
  if (result === null) {
    if (spec.container === 'object' && spec.allowNull === true) return { ok: true, method, value: null, empty: true }
    return adminFailure(method, 'null_response', `${method} returned no data`)
  }
  if (typeof result !== 'object') return adminFailure(method, 'malformed_response', `${method} returned an unexpected response`)

  const explicitError = errorText(Reflect.get(result, 'error'))
  if (explicitError) return adminFailure(method, 'explicit_error', explicitError)
  if (Reflect.get(result, 'ok') === false) return adminFailure(method, 'ok_false', errorText(Reflect.get(result, 'error')) || `${method} failed`)
  if (Reflect.get(result, 'success') === false) return adminFailure(method, 'success_false', errorText(Reflect.get(result, 'error')) || `${method} failed`)

  if (spec.container === 'array') {
    const rows = Array.isArray(result)
      ? result
      : (spec.arrayField && Array.isArray(Reflect.get(result, spec.arrayField)) ? Reflect.get(result, spec.arrayField) : null)
    if (!rows) return adminFailure(method, 'malformed_container', `${method} did not return a row list`)
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return adminFailure(method, 'malformed_row', `${method} returned a malformed row`)
      if (spec.rowIdField) {
        const id = Reflect.get(row, spec.rowIdField)
        if (typeof id !== 'string' && typeof id !== 'number') return adminFailure(method, 'missing_row_identity', `${method} returned a row without ${spec.rowIdField}`)
        if (typeof id === 'string' && !id.trim()) return adminFailure(method, 'missing_row_identity', `${method} returned a row without ${spec.rowIdField}`)
      }
      for (const field of spec.requiredStringFields || []) {
        if (typeof Reflect.get(row, field) !== 'string') return adminFailure(method, 'malformed_row', `${method} returned a row without a valid ${field}`)
      }
      if (spec.scopeField && spec.scopeId !== undefined && spec.scopeId !== null && spec.scopeId !== '') {
        if (String(Reflect.get(row, spec.scopeField) ?? '') !== String(spec.scopeId)) {
          return adminFailure(method, 'scope_mismatch', `${method} returned a row outside the requested scope`)
        }
      }
    }
    return { ok: true, method, value: rows, empty: rows.length === 0 }
  }

  if (spec.container === 'receipt') {
    if (Array.isArray(result)) return adminFailure(method, 'missing_receipt', `${method} returned no positive receipt`)
    if (Reflect.get(result, 'ok') !== true && Reflect.get(result, 'success') !== true) {
      return adminFailure(method, 'missing_receipt', `${method} returned no positive receipt`)
    }
    return { ok: true, method, value: result, empty: false }
  }

  if (spec.container === 'object') {
    if (Array.isArray(result)) return adminFailure(method, 'malformed_container', `${method} did not return an object`)
    for (const field of spec.requiredFields || []) {
      if (Reflect.get(result, field) === undefined) return adminFailure(method, 'malformed_container', `${method} is missing ${field}`)
    }
    return { ok: true, method, value: result, empty: false }
  }

  return { ok: true, method, value: result, empty: Array.isArray(result) && result.length === 0 }
}

/**
 * Call an admin method and decode its exact success shape. Transport
 * rejections and unavailable methods are failures, never empty successes.
 * @param {string} name
 * @param {unknown[]} [args]
 * @param {AdminReadSpec} [spec]
 * @returns {Promise<DecodedAdminResult>}
 */
export async function callDecodedAdminApi(name, args = [], spec = {}) {
  const api = getAdminApi()
  const candidate = Reflect.get(Object(api), name)
  if (typeof candidate !== 'function') {
    return adminFailure(name, 'method_unavailable', `Command Central API "${name}" is unavailable. Restart or update the desktop app.`)
  }
  let result
  try {
    result = await candidate(...args)
  } catch (error) {
    return adminFailure(name, 'transport_error', errorText(error) || (error instanceof Error ? error.message : '') || `${name} request failed`)
  }
  return decodeAdminResult(name, result, spec)
}

/** Method-specific success shapes for the surfaces decoded in CC01/CC04. */
export const ADMIN_READ_SPECS = Object.freeze({
  getActivityLogs: Object.freeze({ container: 'array', rowIdField: 'id', scopeField: 'lodge_id' }),
  getMarketingLeads: Object.freeze({ container: 'array', arrayField: 'leads', rowIdField: 'id' }),
  // Fleet rows may carry a null device_id in legacy reports (CC19 owns the
  // scoped device identity), so fleet specs validate the container and row
  // objects without requiring device_id on every row.
  getFleetHealthRollup: Object.freeze({ container: 'array' }),
  getFleetHealthSummary: Object.freeze({ container: 'object', allowNull: true }),
  getSyncQueueStatus: Object.freeze({ container: 'array', arrayField: 'devices' }),
  globalSearch: Object.freeze({ container: 'array', arrayField: 'results', rowIdField: 'id', requiredStringFields: ['type'] }),
  getAdminToday: Object.freeze({ container: 'object', requiredFields: ['summary'] }),
  pushUpdateNotification: Object.freeze({ container: 'receipt' })
})

/**
 * Scoped-read sequence guard (CC04). A request may apply its result (or end
 * loading) only while it is still the current key AND sequence, so
 * A → B → A cannot resurrect the first A response.
 */
export function createScopedReadGuard() {
  let sequence = 0
  /** @type {string|null} */
  let currentKey = null
  return {
    /** @param {string} key */
    begin(key) {
      sequence += 1
      currentKey = key
      return { key, sequence }
    },
    /** @param {string} [key] omit to invalidate whatever is current */
    invalidate(key) {
      if (key !== undefined && key !== currentKey) return { key: currentKey, sequence }
      sequence += 1
      currentKey = null
      return { key: currentKey, sequence }
    },
    /** @param {{key: string, sequence: number}|null|undefined} request */
    isCurrent(request) {
      return !!request && request.key === currentKey && request.sequence === sequence
    },
    currentKey() { return currentKey },
    sequence() { return sequence }
  }
}
