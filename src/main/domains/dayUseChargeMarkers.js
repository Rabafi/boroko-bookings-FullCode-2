// @ts-check
/**
 * Durable local markers for Day Use charge-to-booking.
 *
 * The marker must outlive the `pool-day-use` cache. That cache is replaced
 * whenever a different date range is loaded or a background refresh runs, so a
 * marker stored on the row disappears exactly when it is still needed. This
 * module keeps markers in their own cache file, keyed by day-use entry id.
 */
import { readCache, writeCache } from './cacheStore.js'
import { DAY_USE_CHARGE_PENDING } from '../../shared/dayUseCharge.js'

export const DAY_USE_CHARGE_MARKER_CACHE = 'day-use-charge-markers'

/** @typedef {'pending'|'posted'|'failed'|'queued'|'unknown'} DayUseChargeMarkerState */
/** @typedef {Record<string, unknown> & {id?: unknown, service_notes?: unknown}} DayUseChargeMarkerSourceRowExpectedData */
/**
 * @typedef {Record<string, unknown> & {
 *   id?: unknown,
 *   service_notes?: unknown,
 *   _booking_charge_state?: DayUseChargeMarkerState,
 *   _booking_charge_error?: string|null,
 *   _booking_charge_booking_id?: string|null,
 *   _booking_charge_booking_number?: string|null,
 *   _booking_charge_total?: number,
 *   _booking_charge_previous_method?: string|null,
 *   _booking_charge_tender_updated?: boolean,
 *   _booking_charge_expected_updated_at?: string|null,
 *   _booking_charge_queued_charge_id?: string|null,
 *   _booking_charge_intent?: object|null
 * }} DayUseChargeMarkerMergedRowExpectedData
 */
/**
 * @typedef {object} DayUseChargeMarker
 * @property {string} entryId
 * @property {DayUseChargeMarkerState} state
 * @property {string} bookingId
 * @property {string} bookingNumber
 * @property {number} total
 * @property {string|null} error
 * @property {string|null} previousPaymentMethod
 * @property {boolean} tenderUpdated
 * @property {string} guestName
 * @property {string} date
 * @property {string} activityName
 * @property {string} status
 * @property {string} updatedAt
 * @property {string|null} expectedUpdatedAt
 * @property {string} queuedChargeId
 * @property {object|null} intent
 */
/** @typedef {Omit<Partial<DayUseChargeMarker>, 'queuedChargeId'> & {queuedChargeId?: unknown}} DayUseChargeMarkerPatchExpectedData */

/** @param {unknown} value @returns {DayUseChargeMarker|null} */
function normalizeMarker(value) {
  const row = /** @type {Record<string, unknown>} */ (value || {})
  const entryId = String(row.entryId || '').trim()
  if (!entryId) return null
  const state = row.state === 'posted' || row.state === 'failed' || row.state === 'pending' || row.state === 'queued' || row.state === 'unknown'
    ? /** @type {DayUseChargeMarkerState} */ (row.state)
    : 'pending'
  return {
    entryId,
    state,
    bookingId: String(row.bookingId || ''),
    bookingNumber: String(row.bookingNumber || ''),
    total: Number(row.total || 0),
    error: row.error ? String(row.error) : null,
    previousPaymentMethod: row.previousPaymentMethod ? String(row.previousPaymentMethod) : null,
    tenderUpdated: row.tenderUpdated === true,
    guestName: String(row.guestName || ''),
    date: String(row.date || ''),
    activityName: String(row.activityName || ''),
    status: String(row.status || ''),
    updatedAt: String(row.updatedAt || ''),
    expectedUpdatedAt: row.expectedUpdatedAt ? String(row.expectedUpdatedAt) : null,
    queuedChargeId: String(row.queuedChargeId || ''),
    intent: row.intent && typeof row.intent === 'object' ? row.intent : null
  }
}

/** @returns {DayUseChargeMarker[]} */
export function readDayUseChargeMarkers() {
  const raw = readCache(DAY_USE_CHARGE_MARKER_CACHE)
  if (!Array.isArray(raw)) return []
  /** @type {DayUseChargeMarker[]} */
  const markers = []
  for (const value of raw) {
    const marker = normalizeMarker(value)
    if (marker) markers.push(marker)
  }
  return markers
}

/** @param {DayUseChargeMarker[]} markers */
function writeDayUseChargeMarkers(markers) {
  writeCache(DAY_USE_CHARGE_MARKER_CACHE, markers, { source: 'local', requireDurable: true })
}

/**
 * Insert or update one marker. The marker is written even when the
 * `pool-day-use` row is not cached, because the marker is the durable record.
 * @param {string} entryId
 * @param {DayUseChargeMarkerPatchExpectedData} patch
 * @returns {DayUseChargeMarker}
 */
export function upsertDayUseChargeMarker(entryId, patch = {}) {
  const id = String(entryId || '').trim()
  if (!id) throw new Error('Day-use entry ID is required')
  const markers = readDayUseChargeMarkers()
  const index = markers.findIndex((marker) => marker.entryId === id)
  const existing = index >= 0 ? markers[index] : null
  const requestedState = patch?.state || existing?.state || 'pending'
  const protectedState = existing?.state === 'posted'
    ? 'posted'
    : existing?.state === 'unknown' && requestedState !== 'posted'
      ? 'unknown'
      : existing?.state === 'queued' && ['pending', 'failed'].includes(requestedState)
        ? 'queued'
        : requestedState
  /** @type {DayUseChargeMarker} */
  const defaults = {
    entryId: id,
    state: 'pending',
    bookingId: '',
    bookingNumber: '',
    total: 0,
    error: null,
    previousPaymentMethod: null,
    tenderUpdated: false,
    guestName: '',
    date: '',
    activityName: '',
    status: '',
    updatedAt: '',
    expectedUpdatedAt: null,
    queuedChargeId: '',
    intent: null
  }
  /** @type {DayUseChargeMarker} */
  const next = {
    ...defaults,
    ...(existing || {}),
    ...(patch || {}),
    state: protectedState,
    tenderUpdated: existing?.tenderUpdated === true || patch?.tenderUpdated === true,
    queuedChargeId: String(patch?.queuedChargeId || existing?.queuedChargeId || ''),
    intent: patch?.intent || existing?.intent || null
  }
  next.entryId = id
  next.updatedAt = new Date().toISOString()
  if (index >= 0) markers[index] = next
  else markers.push(next)
  writeDayUseChargeMarkers(markers)
  return next
}

/** @param {string} entryId */
export function removeDayUseChargeMarker(entryId) {
  const id = String(entryId || '').trim()
  if (!id) return
  const markers = readDayUseChargeMarkers()
  const next = markers.filter((marker) => marker.entryId !== id)
  if (next.length !== markers.length) writeDayUseChargeMarkers(next)
}

/** @param {string} entryId @returns {DayUseChargeMarker|null} */
export function getDayUseChargeMarker(entryId) {
  const id = String(entryId || '').trim()
  if (!id) return null
  return readDayUseChargeMarkers().find((marker) => marker.entryId === id) || null
}

/** Persist queue replay receipts independently of the date-scoped entry cache. @param {string} queueId @param {'posted'|'entry-updated'} outcome */
export function reconcileQueuedDayUseCharge(queueId, outcome, expectedEntryId = '') {
  const id = String(queueId || '').trim()
  const entryId = String(expectedEntryId || '').replace(/^dayuse-/, '').trim()
  if (!id && !entryId) return false
  const marker = readDayUseChargeMarkers().find((row) => row.queuedChargeId === id || `booking-charge-${row.queuedChargeId}` === id || (!!entryId && row.entryId === entryId))
  if (!marker) return false
  upsertDayUseChargeMarker(marker.entryId, {
    state: 'posted',
    tenderUpdated: outcome === 'entry-updated' ? true : marker.tenderUpdated,
    error: null
  })
  return true
}

/** Remove locally-written "Booking: <number>" lines. The RPC cannot write service_notes. @param {unknown} value */
function stripLocalBookingLines(value) {
  return String(value || '')
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('Booking: '))
    .join('\n')
    .trim()
}

/** @param {DayUseChargeMarkerSourceRowExpectedData} row @param {DayUseChargeMarker} marker @returns {DayUseChargeMarkerMergedRowExpectedData} */
function applyMarker(row, marker) {
  const notes = stripLocalBookingLines(String(row.service_notes || ''))
  const bookingLine = marker.state === 'posted' && marker.bookingNumber ? `Booking: ${marker.bookingNumber}` : ''
  return {
    ...row,
    _booking_charge_state: marker.state,
    _booking_charge_error: marker.error,
    _booking_charge_booking_id: marker.bookingId || null,
    _booking_charge_booking_number: marker.bookingNumber || null,
    _booking_charge_total: marker.total,
    _booking_charge_previous_method: marker.previousPaymentMethod,
    _booking_charge_tender_updated: marker.tenderUpdated,
    _booking_charge_expected_updated_at: marker.expectedUpdatedAt,
    _booking_charge_queued_charge_id: marker.queuedChargeId || null,
    _booking_charge_intent: marker.intent || null,
    service_notes: bookingLine ? (notes ? `${notes}\n${bookingLine}` : bookingLine) : notes
  }
}

/**
 * Merge the durable markers into whichever rows were read. This is the only
 * place marker fields are added, so a raw cache refresh cannot make a posted
 * charge look pending or a pending charge look resolved.
 * The input comes from the day-use query/cache projections. This expected view
 * describes only fields read here; it does not validate cache or RPC data.
 * The result deliberately does not promise to preserve an arbitrary caller's
 * generic row type: marker fields are added or removed and service_notes is
 * rewritten by the existing merge behavior. Other enumerable row fields are
 * carried through the existing object spreads.
 * @param {unknown} rows
 * @returns {DayUseChargeMarkerMergedRowExpectedData[]}
 */
export function mergeDayUseChargeMarkers(rows) {
  const markers = readDayUseChargeMarkers()
  const byId = new Map(markers.map((marker) => [marker.entryId, marker]))
  /** @type {unknown[]} */
  const sourceRows = Array.isArray(rows) ? rows : []
  return sourceRows.map((sourceRow) => {
    // This is an expected-data view from existing query/cache callers, not a
    // runtime validation step. Preserve the previous malformed-row behavior.
    const row = /** @type {DayUseChargeMarkerSourceRowExpectedData} */ (sourceRow)
    const marker = byId.get(String(row?.id || ''))
    if (marker) return applyMarker(row, marker)
    // No durable marker for this row. Any marker field on the row is a
    // leftover from the old row-cache implementation, so it is not trusted and
    // the local booking line is dropped.
    const cleaned = /** @type {Record<string, unknown>} */ ({ ...row })
    delete cleaned._booking_charge_state
    delete cleaned._booking_charge_error
    delete cleaned._booking_charge_booking_id
    delete cleaned._booking_charge_booking_number
    delete cleaned._booking_charge_total
    delete cleaned._booking_charge_previous_method
    delete cleaned._booking_charge_tender_updated
    delete cleaned._booking_charge_expected_updated_at
    delete cleaned._booking_charge_queued_charge_id
    delete cleaned._booking_charge_intent
    if (cleaned['service_notes']) cleaned['service_notes'] = stripLocalBookingLines(String(cleaned['service_notes']))
    return cleaned
  })
}

/**
 * Entries that still need an operator decision. A posted marker with
 * `tenderUpdated: false` means the charge posted but the entry still shows the
 * internal pending tender, so it is recoverable as well.
 * @returns {Record<string, unknown>[]}
 */
export function pendingDayUseMarkerRows() {
  return readDayUseChargeMarkers()
    .filter((marker) => marker.state !== 'posted' || marker.tenderUpdated !== true)
    .map((marker) => ({
      id: marker.entryId,
      date: marker.date,
      guest_name: marker.guestName || 'Day Use guest',
      template_name: marker.activityName || '',
      total: marker.total,
      payment_method: DAY_USE_CHARGE_PENDING,
      status: marker.status || 'reserved',
      _booking_charge_state: marker.state,
      _booking_charge_error: marker.error,
      _booking_charge_booking_id: marker.bookingId || null,
      _booking_charge_booking_number: marker.bookingNumber || null,
      _booking_charge_total: marker.total,
      _booking_charge_previous_method: marker.previousPaymentMethod,
      _booking_charge_tender_updated: marker.tenderUpdated,
      _booking_charge_expected_updated_at: marker.expectedUpdatedAt,
      _booking_charge_queued_charge_id: marker.queuedChargeId || null,
      _booking_charge_intent: marker.intent || null,
      _marker_only: true
    }))
}

/**
 * Pending rows from the day-use cache plus markers whose rows are no longer
 * cached. This keeps a pending charge recoverable after the 500-row refresh
 * limit or an offline date change.
 *
 * `cachedRows` is optional and only used to suppress a marker-only row when
 * the cache proves the entry is already resolved (for example a posted marker
 * whose final marker write failed after the entry tender was updated).
 * @param {Record<string, unknown>[]} rows
 * @param {Record<string, unknown>[]} [cachedRows]
 * @returns {Record<string, unknown>[]}
 */
export function mergePendingDayUseRows(rows, cachedRows = []) {
  /** @param {Record<string, unknown>} row */
  const isPending = (row) =>
    String(row?.payment_method || '').trim().toLowerCase() === DAY_USE_CHARGE_PENDING.toLowerCase()
  const localRows = Array.isArray(cachedRows) ? cachedRows : []
  /** @type {Record<string, unknown>[]} */
  const pending = []
  const seen = new Set()
  for (const row of [
    ...(Array.isArray(rows) ? rows : []),
    // A locally queued entry may not exist on the server yet. It is safe to
    // include only the rows the queue itself still marks as pending sync.
    ...localRows.filter((row) => row?._pending_sync === true)
  ]) {
    if (!isPending(row)) continue
    const id = String(row?.id || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    pending.push(row)
  }
  const merged = mergeDayUseChargeMarkers(pending)
  const ids = new Set(merged.map((row) => String(row?.id || '')))
  // A cached row with a real tender is resolved, even if its durable marker is
  // stale. Do not resurrect it as marker-only.
  const resolvedIds = new Set(localRows
    .filter((row) => {
      const tender = String(row?.payment_method || '').trim().toLowerCase()
      return !!tender && tender !== DAY_USE_CHARGE_PENDING.toLowerCase()
    })
    .map((row) => String(row?.id || '')))
  for (const markerRow of pendingDayUseMarkerRows()) {
    const id = String(markerRow.id || '')
    if (ids.has(id) || resolvedIds.has(id)) continue
    merged.push(markerRow)
  }
  return merged
}
