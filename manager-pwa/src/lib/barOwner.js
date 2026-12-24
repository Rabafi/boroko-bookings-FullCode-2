// @ts-check
import { parsePublishedBriefing, selectPublishedBriefing } from './publishedBriefing.js'
const SESSION_KEY = 'tsa_bonno_bar_owner_session_v1'
/** @type {(Record<string, unknown> & {token:string})|null} */
let ownerSession = null
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const KEY_ID = /^[A-Za-z0-9._:-]{1,120}$/
const MONEY = /^-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const QUANTITY = /^-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,6})?$/
const REQUEST_TIMEOUT_MS = 12_000
const MAX_RESPONSE_BYTES = 1_000_000

/** @typedef {{key_id: string, authority_id: string, business_id: string, business_name: string, active: boolean, revoked: boolean, stale: boolean, last_ingested_at: string|null, max_ingested_sequence: string|null}} BarOwnerLink */
/** @typedef {{event_type: 'sale.committed'|'sale.returned'|'sale.voided'|'sale.corrected_after_close', operation_id: string, commit_sequence: string, business_date: string, sale_id: string|null, receipt_number: string|null, receipt_series: string|null, status: string|null, subtotal: string|null, discount: string|null, tax: string|null, tip: string|null, total: string|null, original_sale_id: string|null, items_count: number, received_at: string}} BarOwnerTransaction */
/** @typedef {{gross_sales: string, returns: string, voids: string, other_corrections_signed: string, net_sales: string, committed_sales: number, tax: string, tips: string}} BarOwnerTotals */
/** @typedef {{business_date: string, gross_sales: string, signed_adjustments: string, net_sales: string, committed_sales: number}} BarOwnerDay */
/** @typedef {{bar: {key_id: string, business_id: string, outlet_id: string}, period: {from: string, to: string}, complete: boolean, totals: BarOwnerTotals|null, by_day: BarOwnerDay[], transactions: BarOwnerTransaction[], last_ingested_at: string|null, max_ingested_sequence: string|null, received_at: string, stale: boolean}} BarOwnerSales */
/** @typedef {{event_type: string, operation_id: string, commit_sequence: string, business_date: string, product_id: string, sku: string|null, delta: string, quantity: string|null, remaining_quantity: string|null, received_at: string}} BarOwnerStockMovement */
/** @typedef {{event_type: string, operation_id: string, commit_sequence: string, business_date: string, cashup_id: string, shift_id: string, counted_cash: string, expected_cash: string, variance: string, status: string|null, reviewed_by: string|null, submitted_by: string|null, received_at: string}} BarOwnerCashup */
/** @typedef {{event_type: 'stock.lot.released', operation_id: string, commit_sequence: string, business_date: string, product_id: string, lot_id: string, received_at: string}} BarOwnerStockLotEvent */
/** @typedef {{bar: {key_id: string, business_id: string, outlet_id: string}, period: {from: string, to: string}, complete: boolean, truncated: boolean, summary: {stock_movement_count: number, cashup_count: number, submitted_variance_total: string}, stock_movements: BarOwnerStockMovement[], stock_lot_events: BarOwnerStockLotEvent[], cashups: BarOwnerCashup[], last_ingested_at: string|null, max_ingested_sequence: string|null, received_at: string, stale: boolean}} BarOwnerOperations */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const record = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
/** @param {unknown} value @param {RegExp} pattern @returns {value is string} */
const requiredString = (value, pattern) => typeof value === 'string' && pattern.test(value)
/** @param {unknown} value @param {RegExp} pattern @returns {value is string|null} */
const nullableString = (value, pattern) => value === null || requiredString(value, pattern)
/** Copy only fields in the owner projection contract. @param {Record<string,unknown>} row @param {string[]} fields */
const pickFields = (row, fields) => Object.fromEntries(fields.map(field => [field, row[field]]))

function baseUrl() {
  const value = import.meta.env.VITE_BAR_OWNER_API_URL?.trim()
  if (!value) throw new Error('The Bar owner sync service is not configured for this Manager app.')
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('The Bar owner sync service address is invalid.')
  }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '::1'].includes(url.hostname.replace(/^\[|\]$/g, '').toLowerCase())) {
    throw new Error('The Bar owner sync service must use HTTPS.')
  }
  return url.toString().replace(/\/$/, '')
}

/** @returns {(Record<string, unknown> & {token: string})|null} */
export function getBarOwnerSession() {
  return ownerSession
}

/** @param {unknown} token @param {unknown} email */
export function setBarOwnerSession(token, email) {
  if (typeof token !== 'string' || token.length < 40 || typeof email !== 'string') throw new Error('The owner service returned an invalid session.')
  ownerSession = { token, email, saved_at: new Date().toISOString() }
  try { sessionStorage.removeItem(SESSION_KEY) } catch { /* remove legacy storage when available */ }
}

export function clearBarOwnerSession() {
  ownerSession = null
  try { sessionStorage.removeItem(SESSION_KEY) } catch { /* Storage may be unavailable in a restricted browser. */ }
}

/** @param {string} path @param {{method?: string, body?: unknown, token?: string|null, signal?: AbortSignal}} [options] */
async function request(path, { method = 'GET', body, token = null, signal } = {}) {
  if (signal?.aborted) throw new DOMException('Request cancelled.', 'AbortError')
  const controller = new AbortController()
  /** @type {ReadableStreamDefaultReader<Uint8Array>|null} */
  let reader = null
  /** @type {(reason: unknown) => void} */
  let rejectInterrupt
  const interrupted = new Promise((_, reject) => { rejectInterrupt = reject })
  /** @param {unknown} reason */
  const interrupt = (reason) => {
    if (!controller.signal.aborted) controller.abort(reason)
    if (reader) void reader.cancel(reason).catch(() => {})
    rejectInterrupt(reason)
  }
  const timeoutError = new Error('The Bar owner sync request timed out. Retry when the connection is stable.')
  const timeout = setTimeout(() => interrupt(timeoutError), REQUEST_TIMEOUT_MS)
  const abort = () => interrupt(new DOMException('Request cancelled.', 'AbortError'))
  signal?.addEventListener('abort', abort, { once: true })
  const perform = async () => {
    const response = await fetch(`${baseUrl()}${path}`, {
      method,
      redirect: 'error',
      credentials: 'omit',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal
    })
    let result
    if (response.body) {
      reader = response.body.getReader()
      if (controller.signal.aborted) {
        void reader.cancel(controller.signal.reason).catch(() => {})
        throw controller.signal.reason
      }
      /** @type {Uint8Array[]} */
      const chunks = []
      let bytes = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > MAX_RESPONSE_BYTES) {
          const tooLarge = new Error('The Bar owner sync service response exceeds the 1 MB limit.')
          void reader.cancel(tooLarge).catch(() => {})
          throw tooLarge
        }
        chunks.push(value)
      }
      const payload = new Uint8Array(bytes)
      let offset = 0
      for (const chunk of chunks) { payload.set(chunk, offset); offset += chunk.byteLength }
      result = JSON.parse(new TextDecoder().decode(payload))
    } else {
      const payload = await response.text()
      if (new TextEncoder().encode(payload).byteLength > MAX_RESPONSE_BYTES) {
        throw new Error('The Bar owner sync service response exceeds the 1 MB limit.')
      }
      result = JSON.parse(payload)
    }
    return { response, result }
  }
  try {
    const { response, result } = await Promise.race([perform(), interrupted])
    if (!response.ok || !record(result) || result.ok !== true) {
      if (response.status === 401 && getBarOwnerSession()?.token === token) clearBarOwnerSession()
      // Tag the HTTP status so callers can distinguish proven access
      // denial/revocation (403: purge retained scope) from transport
      // failure (retain last verified data, labelled stale).
      const refused = new Error(record(result) && typeof result.message === 'string' ? result.message : 'The Bar owner sync request was refused.')
      refused.status = response.status
      throw refused
    }
    return result
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Request cancelled.', 'AbortError')
    if (error === timeoutError) throw timeoutError
    if (error instanceof Error && error.message.includes('1 MB limit')) throw error
    if (controller.signal.aborted) throw timeoutError
    if (error instanceof SyntaxError) throw new Error('The Bar owner sync service returned an unreadable response.')
    if (error instanceof TypeError) throw new Error('The Bar owner sync service could not be reached. Check connectivity and retry; local Bar trading is unaffected.')
    throw error
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}

/** @param {unknown} value @returns {BarOwnerLink[]} */
function parseLinks(value) {
  if (!Array.isArray(value)) throw new Error('The owner service returned an invalid Bar list.')
  return /** @type {unknown[]} */ (value).map((entry) => {
    if (!record(entry) || !requiredString(entry.key_id, KEY_ID) || !requiredString(entry.authority_id, UUID)
      || !requiredString(entry.business_id, UUID) || typeof entry.business_name !== 'string'
      || typeof entry.active !== 'boolean' || typeof entry.revoked !== 'boolean' || typeof entry.stale !== 'boolean'
      || !nullableString(entry.last_ingested_at, /^\d{4}-\d\d-\d\dT/)
      || !nullableString(entry.max_ingested_sequence, /^[0-9]+$/)) throw new Error('The owner service returned an invalid Bar link.')
    return /** @type {BarOwnerLink} */ (entry)
  })
}

/** @param {unknown} value @returns {value is string} */
function validMoney(value) { return requiredString(value, MONEY) }
/** @param {string} value */
function moneyUnits(value) {
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.')
  const units = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  return negative ? -units : units
}

/** @param {unknown} value @returns {BarOwnerSales} */
function parseSales(value) {
  if (!record(value) || value.ok !== true || value.complete !== true || typeof value.stale !== 'boolean' || !record(value.bar) || !record(value.period)
    || !requiredString(value.bar.key_id, KEY_ID) || !requiredString(value.bar.business_id, UUID) || !requiredString(value.bar.outlet_id, UUID)
    || !requiredString(value.period.from, DATE) || !requiredString(value.period.to, DATE)
    || !nullableString(value.last_ingested_at, /^\d{4}-\d\d-\d\dT/)
    || !nullableString(value.max_ingested_sequence, /^[0-9]+$/) || !requiredString(value.received_at, /^\d{4}-\d\d-\d\dT/)
    || !record(value.totals) || !Array.isArray(value.by_day) || !Array.isArray(value.transactions)) {
    throw new Error('The received Bar sales projection is incomplete or has an unsupported shape. Financial totals are withheld.')
  }
  const totals = value.totals
  for (const field of ['gross_sales', 'returns', 'voids', 'other_corrections_signed', 'net_sales', 'tax', 'tips']) {
    if (!validMoney(totals[field])) throw new Error('The received Bar sales projection contains an invalid amount. Financial totals are withheld.')
  }
  if (!Number.isInteger(/** @type {number} */ (totals.committed_sales)) || /** @type {number} */ (totals.committed_sales) < 0) throw new Error('The received Bar sales projection contains an invalid sale count.')
  const byDay = /** @type {unknown[]} */ (value.by_day).map((day) => {
    if (!record(day) || !requiredString(day.business_date, DATE) || !validMoney(day.gross_sales)
      || !validMoney(day.signed_adjustments) || !validMoney(day.net_sales)
      || !Number.isInteger(/** @type {number} */ (day.committed_sales)) || /** @type {number} */ (day.committed_sales) < 0) throw new Error('The received Bar chart data is incomplete.')
    return /** @type {BarOwnerDay} */ (pickFields(day, ['business_date', 'gross_sales', 'signed_adjustments', 'net_sales', 'committed_sales']))
  })
  const amount = (/** @type {string} */ field) => moneyUnits(/** @type {string} */ (totals[field]))
  if (new Set(byDay.map(day => day.business_date)).size !== byDay.length
    || byDay.some(day => day.business_date < value.period.from || day.business_date > value.period.to
      || moneyUnits(day.gross_sales) + moneyUnits(day.signed_adjustments) !== moneyUnits(day.net_sales))
    || byDay.reduce((sum, day) => sum + moneyUnits(day.gross_sales), 0n) !== amount('gross_sales')
    || byDay.reduce((sum, day) => sum + moneyUnits(day.net_sales), 0n) !== amount('net_sales')
    || byDay.reduce((sum, day) => sum + day.committed_sales, 0) !== totals.committed_sales
    || amount('gross_sales') - amount('returns') - amount('voids') + amount('other_corrections_signed') !== amount('net_sales')) {
    throw new Error('The received Bar sales totals do not reconcile with their business dates. Financial totals are withheld.')
  }
  const transactions = /** @type {unknown[]} */ (value.transactions).map((row) => {
    if (!record(row) || !['sale.committed', 'sale.returned', 'sale.voided', 'sale.corrected_after_close'].includes(/** @type {string} */ (row.event_type))
      || !requiredString(row.operation_id, UUID) || !requiredString(row.commit_sequence, /^[0-9]+$/)
      || !requiredString(row.business_date, DATE) || !nullableString(row.sale_id, UUID)
      || !nullableString(row.original_sale_id, UUID) || !Number.isInteger(/** @type {number} */ (row.items_count)) || /** @type {number} */ (row.items_count) < 0
      || !requiredString(row.received_at, /^\d{4}-\d\d-\d\dT/)
      || !nullableString(row.total, MONEY) || !nullableString(row.tax, MONEY) || !nullableString(row.tip, MONEY)) {
      throw new Error('The received Bar transaction history is incomplete.')
    }
    return /** @type {BarOwnerTransaction} */ ({
      ...pickFields(row, ['event_type', 'operation_id', 'commit_sequence', 'business_date', 'sale_id', 'original_sale_id', 'items_count', 'received_at', 'total', 'tax', 'tip']),
      receipt_number: nullableString(row.receipt_number, /^[A-Za-z0-9._/-]{1,80}$/) ? row.receipt_number : null,
      receipt_series: nullableString(row.receipt_series, /^[A-Za-z0-9._/-]{1,80}$/) ? row.receipt_series : null,
      status: nullableString(row.status, /^[a-z_]{1,40}$/) ? row.status : null,
      subtotal: nullableString(row.subtotal, MONEY) ? row.subtotal : null,
      discount: nullableString(row.discount, MONEY) ? row.discount : null
    })
  })
  return /** @type {BarOwnerSales} */ ({ ok: true, complete: true, stale: value.stale,
    bar: pickFields(value.bar, ['key_id', 'business_id', 'outlet_id']), period: pickFields(value.period, ['from', 'to']),
    totals: pickFields(totals, ['gross_sales', 'returns', 'voids', 'other_corrections_signed', 'net_sales', 'committed_sales', 'tax', 'tips']),
    by_day: byDay, transactions, ...pickFields(value, ['last_ingested_at', 'max_ingested_sequence', 'received_at']) })
}

/** @param {unknown} value @returns {BarOwnerOperations} */
function parseOperations(value) {
  if (!record(value) || value.ok !== true || typeof value.complete !== 'boolean' || typeof value.truncated !== 'boolean'
    || typeof value.stale !== 'boolean' || !record(value.bar) || !record(value.period)
    || !requiredString(value.bar.key_id, KEY_ID) || !requiredString(value.bar.business_id, UUID) || !requiredString(value.bar.outlet_id, UUID)
    || !requiredString(value.period.from, DATE) || !requiredString(value.period.to, DATE)
    || !nullableString(value.last_ingested_at, /^\d{4}-\d\d-\d\dT/) || !nullableString(value.max_ingested_sequence, /^[0-9]+$/)
    || !requiredString(value.received_at, /^\d{4}-\d\d-\d\dT/)) {
    throw new Error('The received Bar operations projection is incomplete. Stock and cash-up figures are withheld.')
  }
  if (!value.complete || value.truncated || value.summary === null) throw new Error('The received Bar operations projection is incomplete or exceeds its 500-event limit. Narrow the date range; figures are withheld.')
  if (!record(value.summary) || !Number.isInteger(/** @type {number} */ (value.summary.stock_movement_count)) || /** @type {number} */ (value.summary.stock_movement_count) < 0
    || !Number.isInteger(/** @type {number} */ (value.summary.cashup_count)) || /** @type {number} */ (value.summary.cashup_count) < 0 || !validMoney(value.summary.submitted_variance_total)
    || !Array.isArray(value.stock_movements) || !Array.isArray(value.stock_lot_events) || !Array.isArray(value.cashups)) {
    throw new Error('The received Bar operations projection has an invalid summary.')
  }
  const stockMovements = /** @type {unknown[]} */ (value.stock_movements).map((row) => {
    if (!record(row) || typeof row.event_type !== 'string' || !row.event_type.startsWith('stock.')
      || !requiredString(row.operation_id, UUID) || !requiredString(row.commit_sequence, /^[0-9]+$/)
      || !requiredString(row.business_date, DATE) || !requiredString(row.product_id, UUID)
      || !nullableString(row.sku, /^[A-Za-z0-9._:/-]{1,120}$/) || !requiredString(row.delta, QUANTITY)
      || !nullableString(row.quantity, QUANTITY) || !nullableString(row.remaining_quantity, QUANTITY)
      || (row.quantity === null && row.remaining_quantity === null) || !requiredString(row.received_at, /^\d{4}-\d\d-\d\dT/)) {
      throw new Error('The received stock movement history is incomplete.')
    }
    return /** @type {BarOwnerStockMovement} */ (pickFields(row, ['event_type', 'operation_id', 'commit_sequence', 'business_date', 'product_id', 'sku', 'delta', 'quantity', 'remaining_quantity', 'received_at']))
  })
  const cashups = /** @type {unknown[]} */ (value.cashups).map((row) => {
    if (!record(row) || !['cashup.submitted', 'cashup.reviewed', 'cashup.reopened'].includes(/** @type {string} */ (row.event_type))
      || !requiredString(row.operation_id, UUID) || !requiredString(row.commit_sequence, /^[0-9]+$/)
      || !requiredString(row.business_date, DATE) || !requiredString(row.cashup_id, UUID) || !requiredString(row.shift_id, UUID)
      || !validMoney(row.counted_cash) || !validMoney(row.expected_cash) || !validMoney(row.variance)
      || !nullableString(row.status, /^[a-z_]{1,40}$/) || !nullableString(row.reviewed_by, UUID)
      || !nullableString(row.submitted_by, UUID) || !requiredString(row.received_at, /^\d{4}-\d\d-\d\dT/)) {
      throw new Error('The received cash-up history is incomplete.')
    }
    return /** @type {BarOwnerCashup} */ (pickFields(row, ['event_type', 'operation_id', 'commit_sequence', 'business_date', 'cashup_id', 'shift_id', 'counted_cash', 'expected_cash', 'variance', 'status', 'reviewed_by', 'submitted_by', 'received_at']))
  })
  const lotEvents = /** @type {unknown[]} */ (value.stock_lot_events).map((row) => {
    if (!record(row) || row.event_type !== 'stock.lot.released' || !requiredString(row.operation_id, UUID)
      || !requiredString(row.commit_sequence, /^[0-9]+$/) || !requiredString(row.business_date, DATE)
      || !requiredString(row.product_id, UUID) || !requiredString(row.lot_id, UUID)
      || !requiredString(row.received_at, /^\d{4}-\d\d-\d\dT/)) {
      throw new Error('The received stock lot history is incomplete.')
    }
    return pickFields(row, ['event_type', 'operation_id', 'commit_sequence', 'business_date', 'product_id', 'lot_id', 'received_at'])
  })
  if (stockMovements.length !== value.summary.stock_movement_count || cashups.filter((row) => row.event_type === 'cashup.submitted').length !== value.summary.cashup_count) {
    throw new Error('The Bar operations summary does not match its received records.')
  }
  return /** @type {BarOwnerOperations} */ ({ ok: true, complete: true, truncated: value.truncated, stale: value.stale,
    bar: pickFields(value.bar, ['key_id', 'business_id', 'outlet_id']), period: pickFields(value.period, ['from', 'to']),
    summary: pickFields(value.summary, ['stock_movement_count', 'cashup_count', 'submitted_variance_total']),
    ...pickFields(value, ['last_ingested_at', 'max_ingested_sequence', 'received_at']), stock_movements: stockMovements, stock_lot_events: lotEvents, cashups })
}

/** @param {string} email @param {string} password */
export async function registerBarOwner(email, password) {
  return request('/v1/register', { method: 'POST', body: { email, password } })
}

/** @param {string} email @param {string} password */
export async function loginBarOwner(email, password) {
  const result = await request('/v1/login', { method: 'POST', body: { email, password } })
  setBarOwnerSession(result.token, result.email)
  return getBarOwnerSession()
}

/** @param {string} token @param {AbortSignal} [signal] */
export async function getBarOwnerBars(token, signal) {
  return parseLinks((await request('/v1/owner/bars', { token, signal })).bars)
}

/** @param {string} token */
export async function createBarOwnerEnrollment(token) {
  const result = await request('/v1/owner/enrollment', { method: 'POST', token, body: {} })
  if (typeof result.enrollment_code !== 'string' || !/^bol_[A-Za-z0-9_-]{40,100}$/.test(result.enrollment_code)
    || !Number.isInteger(result.expires_in) || /** @type {number} */ (result.expires_in) < 1 || /** @type {number} */ (result.expires_in) > 600) throw new Error('The owner service returned an invalid connection code.')
  return { code: result.enrollment_code, expiresIn: /** @type {number} */ (result.expires_in) }
}

/** @param {string} token @param {string} keyId */
export async function approveBarOwnerLink(token, keyId) {
  if (!requiredString(keyId, KEY_ID)) throw new Error('The Bar connection identifier is invalid.')
  await request(`/v1/owner/links/${encodeURIComponent(keyId)}/approve`, { method: 'POST', token, body: {} })
}

/** @param {string} token @param {string} keyId */
export async function revokeBarOwnerLink(token, keyId) {
  if (!requiredString(keyId, KEY_ID)) throw new Error('The Bar connection identifier is invalid.')
  await request(`/v1/owner/links/${encodeURIComponent(keyId)}/revoke`, { method: 'POST', token, body: {} })
}

/**
 * Verify a parsed projection answers the exact request: same Bar link
 * and same date period. A mismatch is refused here — before display or
 * persistence — never trusted because the shape looks valid.
 * @param {string} keyId @param {string} from @param {string} to @param {{bar: {key_id: string}, period: {from: string, to: string}}} parsed
 */
function assertProjectionMatchesRequest(keyId, from, to, parsed) {
  if (parsed.bar.key_id !== keyId || parsed.period.from !== from || parsed.period.to !== to) {
    throw new Error('The owner service returned a projection for a different Bar or period. It was not displayed or saved.')
  }
}

/** @param {string} token @param {string} keyId @param {string} from @param {string} to @param {AbortSignal} [signal] */
export async function getBarOwnerSales(token, keyId, from, to, signal) {
  if (!requiredString(keyId, KEY_ID) || !requiredString(from, DATE) || !requiredString(to, DATE) || from > to) throw new Error('Choose a valid Bar and date range.')
  const parsed = parseSales(await request(`/v1/owner/bars/${encodeURIComponent(keyId)}/sales?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { token, signal }))
  assertProjectionMatchesRequest(keyId, from, to, parsed)
  return parsed
}

/**
 * Projection-retention scope (F10/F17): a verified sales/operations
 * projection may only be retained across a failed refresh when the refresh
 * was for the exact same Bar link and date period. Any scope change -
 * different Bar, different period, sign-out, revocation - must make the
 * retained projection inaccessible instead of showing another Bar's (or
 * another period's) verified figures as if they were current.
 * @param {{key_id: string, from: string, to: string}} scope
 * @returns {string}
 */
export function projectionScopeKey(scope) {
  return `${scope.key_id}|${scope.from}|${scope.to}`
}

/** @param {string} a @param {string} b @returns {boolean} */
export function sameProjectionScope(a, b) {
  return typeof a === 'string' && a !== '' && a === b
}

/**
 * Evidence timestamp carried by a verified projection. The label shown with
 * retained data is pinned to this receiver evidence, never to the moment a
 * local refresh happened to fail.
 * @param {unknown} projection
 * @returns {string|null}
 */
export function projectionVerifiedAt(projection) {
  if (!record(projection)) return null
  if (requiredString(projection.received_at, /^\d{4}-\d\d-\d\dT/)) return projection.received_at
  if (nullableString(projection.last_ingested_at, /^\d{4}-\d\d-\d\dT/)) return projection.last_ingested_at
  return null
}

/** @param {string} token @param {string} keyId @param {string} from @param {string} to @param {AbortSignal} [signal] */
export async function getBarOwnerOperations(token, keyId, from, to, signal) {
  if (!requiredString(keyId, KEY_ID) || !requiredString(from, DATE) || !requiredString(to, DATE) || from > to) throw new Error('Choose a valid Bar and date range.')
  const parsed = parseOperations(await request(`/v1/owner/bars/${encodeURIComponent(keyId)}/operations?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { token, signal }))
  assertProjectionMatchesRequest(keyId, from, to, parsed)
  return parsed
}

/** @param {string} token @param {string} keyId @param {string} day @param {AbortSignal} [signal] */
export async function getBarOwnerBriefing(token, keyId, day, signal) {
  if (!requiredString(keyId, KEY_ID) || !requiredString(day, DATE)) throw new Error('Choose a valid Bar and date.')
  const result = await request(`/v1/owner/bars/${encodeURIComponent(keyId)}/briefing?date=${encodeURIComponent(day)}`, { token, signal })
  if (record(result) && result.ok === true && result.snapshot === null) {
    if (!record(result.bar) || result.bar.key_id !== keyId || !requiredString(result.bar.business_id, UUID)
      || !requiredString(result.bar.outlet_id, UUID) || !record(result.period)
      || result.period.from !== day || result.period.to !== day) throw new Error('The empty briefing belongs to another Bar or date.')
    return null
  }
  const parsed = parsePublishedBriefing(result)
  if (!parsed) throw new Error('The published briefing could not be verified.')
  assertProjectionMatchesRequest(keyId, day, day, parsed)
  return parsed
}

/**
 * Scoped projection records use separate keys in the caller's storage
 * adapter. The owner view supplies an in-memory adapter and seals records
 * in the encrypted vault only after explicit authorization. Restored records
 * are revalidated and labelled stale.
 */
export const BAR_OWNER_PROJECTION_STORAGE_PREFIX = 'tsa_bonno_bar_owner_projection_v1'
export const BAR_OWNER_PROJECTION_RECORD_VERSION = 1
export const BAR_OWNER_PROJECTION_STALE_AFTER_MS = 20 * 60_000
const PROJECTION_FUTURE_SKEW_MS = 5 * 60_000

/** @typedef {{key_id: string, authority_id: string|null, business_id: string, outlet_id: string|null, business_name?: string, from: string, to: string}} BarOwnerProjectionScope */
/** @typedef {{version: number, purpose: string, scope: {key_id: string, authority_id: string|null, business_id: string, outlet_id: string, business_name: string, account_email: string, from: string, to: string}, projection: BarOwnerSales|BarOwnerOperations|NonNullable<ReturnType<typeof parsePublishedBriefing>>, evidence_timestamps: {sales: string|null, stock: string|null, cashup: string|null, other: string|null}, saved_at: string}} BarOwnerStoredProjection */

/** @param {unknown} email @returns {string} */
function projectionAccountKey(email) {
  return encodeURIComponent(typeof email === 'string' ? email.trim().toLowerCase() : '')
}

/**
 * @param {{accountEmail: unknown, purpose: string, scopeKey: string}} input
 * @returns {string}
 */
export function barOwnerProjectionStorageKey({ accountEmail, purpose, scopeKey }) {
  return `${BAR_OWNER_PROJECTION_STORAGE_PREFIX}:${projectionAccountKey(accountEmail)}:${purpose}:${scopeKey}`
}

/** @param {unknown} value @returns {string|null} */
function evidenceIso(value) {
  return requiredString(value, /^\d{4}-\d\d-\d\dT/) && !Number.isNaN(Date.parse(value)) ? value : null
}

/** @param {unknown[]} values @returns {string|null} */
function maxEvidenceIso(values) {
  return values.reduce((/** @type {string|null} */ best, value) => {
    const candidate = evidenceIso(value)
    return candidate && (!best || candidate > best) ? candidate : best
  }, null)
}

/**
 * Receiver evidence timestamps per category carried by a verified
 * projection. The label for retained/restored data is pinned to these,
 * never to the moment a local refresh happened to fail.
 * @param {string} purpose @param {unknown} projection
 * @returns {{sales: string|null, stock: string|null, cashup: string|null, other: string|null}}
 */
export function projectionEvidenceTimestamps(purpose, projection) {
  const empty = { sales: null, stock: null, cashup: null, other: null }
  if (!record(projection)) return empty
  if (purpose === 'sales') {
    return { ...empty, sales: evidenceIso(projection.received_at) || evidenceIso(projection.last_ingested_at) }
  }
  if (purpose === 'briefing') return { ...empty, other: evidenceIso(projection.received_at) }
  if (purpose === 'operations') {
    const rows = (/** @type {unknown[]} */ value) => Array.isArray(value) ? value.map((row) => record(row) ? row.received_at : null) : []
    return {
      sales: null,
      stock: maxEvidenceIso([...rows(projection.stock_movements), ...rows(projection.stock_lot_events)]),
      cashup: maxEvidenceIso(rows(projection.cashups)),
      other: evidenceIso(projection.received_at) || evidenceIso(projection.last_ingested_at)
    }
  }
  return empty
}

/**
 * Persist a VERIFIED projection (re-parsed here exactly as the network path
 * parses it; an invalid shape is refused, never stored). Returns the stored
 * record or null when storage/scope validation refuses it - the in-session
 * retention still applies either way.
 * @param {Storage|null} storage
 * @param {{accountEmail: unknown, purpose: string, scope: BarOwnerProjectionScope, projection: unknown, nowMs?: number}} input
 * @returns {BarOwnerStoredProjection|null}
 */
export function saveBarOwnerProjection(storage, { accountEmail, purpose, scope, projection, nowMs = Date.now() }) {
  if (!storage || !['sales','operations','briefing'].includes(purpose) || !record(scope)
    || typeof accountEmail !== 'string' || !accountEmail.trim()) return null
  let parsed
  try {
    parsed = purpose === 'sales' ? parseSales(projection) : purpose === 'operations' ? parseOperations(projection) : parsePublishedBriefing(projection)
  } catch { return null }
  if (!parsed || (purpose === 'briefing' && (!scope.authority_id || !('snapshot' in parsed) || parsed.snapshot.authority_id !== scope.authority_id))) return null
  const authorityId = scope.authority_id ?? null
  if (!nullableString(authorityId, UUID)
    || !requiredString(scope.from, DATE) || !requiredString(scope.to, DATE) || scope.from > scope.to
    || parsed.bar.key_id !== scope.key_id
    || parsed.period.from !== scope.from || parsed.period.to !== scope.to
    || (scope.business_id && parsed.bar.business_id !== scope.business_id)
    || (scope.outlet_id && parsed.bar.outlet_id !== scope.outlet_id)) return null
  if (purpose === 'briefing' && 'snapshot' in parsed) {
    const previous = loadBarOwnerProjection(storage, { accountEmail, purpose, scope })
    if (previous && 'snapshot' in previous.projection
      && selectPublishedBriefing(previous.projection, parsed) === previous.projection) return previous
  }
  /** @type {BarOwnerStoredProjection} */
  const stored = {
    version: BAR_OWNER_PROJECTION_RECORD_VERSION,
    purpose,
    scope: {
      key_id: parsed.bar.key_id,
      authority_id: authorityId,
      business_id: parsed.bar.business_id,
      outlet_id: parsed.bar.outlet_id,
      business_name: typeof scope.business_name === 'string' ? scope.business_name : '',
      account_email: accountEmail.trim().toLowerCase(),
      from: scope.from,
      to: scope.to
    },
    projection: parsed,
    evidence_timestamps: projectionEvidenceTimestamps(purpose, parsed),
    saved_at: new Date(nowMs).toISOString()
  }
  try {
    storage.setItem(barOwnerProjectionStorageKey({
      accountEmail,
      purpose,
      scopeKey: projectionScopeKey({ key_id: scope.key_id, from: scope.from, to: scope.to })
    }), JSON.stringify(stored))
  } catch { return null }
  return stored
}

/**
 * Validate a raw stored record on its own terms (shape, version, scope
 * self-consistency, and a full re-parse of the projection). Returns null
 * for anything tampered or malformed.
 * @param {unknown} raw @param {string} purpose
 * @returns {BarOwnerStoredProjection|null}
 */
function validatedStoredRecord(raw, purpose) {
  if (typeof raw !== 'string' || !raw) return null
  let value
  try { value = JSON.parse(raw) } catch { return null }
  if (!record(value) || value.version !== BAR_OWNER_PROJECTION_RECORD_VERSION || value.purpose !== purpose) return null
  const scope = value.scope
  if (!record(scope) || !requiredString(scope.key_id, KEY_ID) || !requiredString(scope.business_id, UUID)
    || !requiredString(scope.outlet_id, UUID) || !nullableString(scope.authority_id, UUID)
    || typeof scope.account_email !== 'string' || !scope.account_email
    || typeof scope.business_name !== 'string'
    || !requiredString(scope.from, DATE) || !requiredString(scope.to, DATE) || scope.from > scope.to
    || !requiredString(value.saved_at, /^\d{4}-\d\d-\d\dT/) || Number.isNaN(Date.parse(value.saved_at))
    || !record(value.evidence_timestamps)) return null
  for (const category of ['sales', 'stock', 'cashup', 'other']) {
    const stamp = value.evidence_timestamps[category]
    if (stamp !== null && stamp !== undefined && !evidenceIso(stamp)) return null
  }
  let parsed
  try {
    parsed = purpose === 'sales' ? parseSales(value.projection) : purpose === 'operations' ? parseOperations(value.projection) : parsePublishedBriefing(value.projection)
  } catch { return null }
  if (!parsed || (purpose === 'briefing' && (!('snapshot' in parsed) || parsed.snapshot.authority_id !== scope.authority_id))) return null
  if (parsed.bar.key_id !== scope.key_id || parsed.bar.business_id !== scope.business_id
    || parsed.bar.outlet_id !== scope.outlet_id || parsed.period.from !== scope.from || parsed.period.to !== scope.to) return null
  return /** @type {BarOwnerStoredProjection} */ ({ ...value, scope, projection: parsed })
}

/** @param {Storage} storage @param {string} prefix @returns {string[]} */
function storedProjectionKeys(storage, prefix) {
  /** @type {string[]} */
  const keys = []
  try {
    const count = typeof storage.length === 'number' ? storage.length : 0
    for (let index = 0; index < count; index += 1) {
      const key = typeof storage.key === 'function' ? storage.key(index) : null
      if (typeof key === 'string') keys.push(key)
    }
  } catch { /* fall through to the object-keys path below */ }
  if (keys.length === 0) {
    try { keys.push(...Object.keys(storage)) } catch { /* storage unavailable */ }
  }
  return keys.filter((key) => key.startsWith(prefix))
}

/**
 * Load the stored record for one exact purpose+scope+account. A record
 * whose scope/account does not match the expected scope (or whose content
 * no longer validates) is discarded - removed, not rendered.
 * @param {Storage|null} storage
 * @param {{accountEmail: unknown, purpose: string, scope: BarOwnerProjectionScope}} input
 * @returns {BarOwnerStoredProjection|null}
 */
export function loadBarOwnerProjection(storage, { accountEmail, purpose, scope }) {
  if (!storage || !['sales','operations','briefing'].includes(purpose) || !record(scope)
    || typeof accountEmail !== 'string' || !accountEmail.trim()) return null
  const key = barOwnerProjectionStorageKey({
    accountEmail,
    purpose,
    scopeKey: projectionScopeKey({ key_id: scope.key_id, from: scope.from, to: scope.to })
  })
  let raw = null
  try { raw = storage.getItem(key) } catch { return null }
  if (!raw) return null
  const stored = validatedStoredRecord(raw, purpose)
  const expectedAccount = accountEmail.trim().toLowerCase()
  const mismatched = !stored
    || stored.scope.account_email.toLowerCase() !== expectedAccount
    || stored.scope.key_id !== scope.key_id
    || stored.scope.from !== scope.from || stored.scope.to !== scope.to
    || (scope.business_id && stored.scope.business_id !== scope.business_id)
    || (scope.outlet_id && stored.scope.outlet_id !== scope.outlet_id)
    || (scope.authority_id && stored.scope.authority_id && stored.scope.authority_id !== scope.authority_id)
  if (mismatched) {
    try { storage.removeItem(key) } catch { /* discard is best-effort */ }
    return null
  }
  return stored
}

/**
 * Latest stored record per purpose for one account, across scopes (used for
 * an offline cold start before the Bar list can be fetched). Invalid
 * records encountered are discarded; a bad sales record never clears a
 * good operations record and vice versa.
 * @param {Storage|null} storage @param {unknown} accountEmail
 * @returns {{sales: BarOwnerStoredProjection|null, operations: BarOwnerStoredProjection|null, briefing: BarOwnerStoredProjection|null}}
 */
export function loadLatestBarOwnerProjections(storage, accountEmail) {
  const latest = { sales: null, operations: null, briefing: null }
  if (!storage || typeof accountEmail !== 'string' || !accountEmail.trim()) return latest
  const prefix = `${BAR_OWNER_PROJECTION_STORAGE_PREFIX}:${projectionAccountKey(accountEmail)}:`
  for (const key of storedProjectionKeys(storage, prefix)) {
    const purpose = key.slice(prefix.length).split(':')[0]
    if (purpose !== 'sales' && purpose !== 'operations' && purpose !== 'briefing') continue
    let raw = null
    try { raw = storage.getItem(key) } catch { continue }
    const stored = validatedStoredRecord(raw, purpose)
    if (!stored || stored.scope.account_email.toLowerCase() !== accountEmail.trim().toLowerCase()) {
      try { storage.removeItem(key) } catch { /* discard is best-effort */ }
      continue
    }
    const current = latest[purpose]
    if (!current || stored.saved_at > current.saved_at) latest[purpose] = stored
  }
  return latest
}

/**
 * Remove stored projections for an account - one exact scope when scopeKey
 * is given, otherwise every scope (sign-out / session change). Returns the
 * number of keys removed.
 * @param {Storage|null} storage
 * @param {{accountEmail: unknown, scopeKey?: string|null}} input
 * @returns {number}
 */
export function clearBarOwnerProjections(storage, { accountEmail, scopeKey = null }) {
  if (!storage || typeof accountEmail !== 'string' || !accountEmail.trim()) return 0
  const prefix = `${BAR_OWNER_PROJECTION_STORAGE_PREFIX}:${projectionAccountKey(accountEmail)}:`
  let removed = 0
  if (scopeKey) {
    for (const purpose of ['sales', 'operations', 'briefing']) {
      try {
        storage.removeItem(barOwnerProjectionStorageKey({ accountEmail, purpose, scopeKey }))
        removed += 1
      } catch { /* storage unavailable */ }
    }
    return removed
  }
  for (const key of storedProjectionKeys(storage, prefix)) {
    try { storage.removeItem(key); removed += 1 } catch { /* storage unavailable */ }
  }
  return removed
}

/**
 * Remove every stored projection for one Bar link (all periods/purposes) -
 * used when the server confirms the link is revoked.
 * @param {Storage|null} storage
 * @param {{accountEmail: unknown, keyId: string}} input
 * @returns {number}
 */
export function clearBarOwnerProjectionsForLink(storage, { accountEmail, keyId }) {
  if (!storage || typeof accountEmail !== 'string' || !accountEmail.trim()
    || !requiredString(keyId, KEY_ID)) return 0
  const prefix = `${BAR_OWNER_PROJECTION_STORAGE_PREFIX}:${projectionAccountKey(accountEmail)}:`
  let removed = 0
  for (const key of storedProjectionKeys(storage, prefix)) {
    const scopeKey = key.slice(prefix.length).split(':').slice(1).join(':')
    if (scopeKey.startsWith(`${keyId}|`)) {
      try { storage.removeItem(key); removed += 1 } catch { /* storage unavailable */ }
    }
  }
  return removed
}

/**
 * Freshness classification for a RESTORED record. Restored data is never
 * fresh: missing, unparseable or future evidence is "unknown" (receiver
 * state could not be established); usable evidence is "stale" with its
 * receiver timestamp pinned for the label.
 * @param {unknown} storedRecord @param {number} [nowMs]
 * @returns {{label: 'stale'|'unknown', evidenceAt: string|null, savedAt: string|null, ageMs: number|null}}
 */
export function classifyRestoredProjection(storedRecord, nowMs = Date.now()) {
  if (!record(storedRecord)) return { label: 'unknown', evidenceAt: null, savedAt: null, ageMs: null }
  const evidence = record(storedRecord.evidence_timestamps) ? storedRecord.evidence_timestamps : {}
  const evidenceAt = storedRecord.purpose === 'sales'
    ? evidenceIso(evidence.sales)
    : maxEvidenceIso([evidence.other, evidence.stock, evidence.cashup])
  const savedAt = evidenceIso(storedRecord.saved_at)
  if (!evidenceAt) return { label: 'unknown', evidenceAt: null, savedAt, ageMs: null }
  const parsed = Date.parse(evidenceAt)
  if (Number.isNaN(parsed) || parsed > nowMs + PROJECTION_FUTURE_SKEW_MS) {
    return { label: 'unknown', evidenceAt: null, savedAt, ageMs: null }
  }
  return { label: 'stale', evidenceAt, savedAt, ageMs: nowMs - parsed }
}
