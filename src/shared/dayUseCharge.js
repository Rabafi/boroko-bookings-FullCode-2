// @ts-check
/**
 * Day Use charge-to-booking flow.
 *
 * The booking charge and the Day Use entry live in two different ledgers, so
 * a partial failure must be visible and recoverable:
 *
 *   1. checkpoint the attempt in the durable local marker
 *   2. post the charge to the booking ledger (window.api.charges.add)
 *   3. flip the Day Use entry from the pending marker to the posted marker
 *
 * `charges.add` resolves with `{ success: false, error }` for authorization,
 * tenancy and database failures; only an explicit `success: true` means the
 * charge exists. If the charge posts and the entry update fails, the marker
 * stays `posted` with `tenderUpdated: false` and the recovery action only
 * flips the entry; it never re-posts the charge.
 */

/** @typedef {{entryId: string, bookingId: string, bookingNumber: string, total: number, activityName: string, date: string, guestName?: string, previousPaymentMethod?: string, chargePosted?: boolean|null, bookingUpdatedAt?: string|null, intent?: unknown}} DayUseChargeRequest */

/** @typedef {{status: 'posted'|'queued'|'intent-not-recorded'|'charge-failed'|'charge-unknown'|'entry-update-failed', chargePosted: boolean, queued?: boolean, queuedChargeId?: string, message: string}} DayUseChargeOutcome */

/** @typedef {{updatePaymentMethod: (entryId: string, method: string) => Promise<unknown>, markOutcome: (entryId: string, options: Record<string, unknown>) => Promise<unknown>}} DayUseChargeMarkerDeps */

/** The internal marker for a Day Use entry whose booking charge has not settled. */
export const DAY_USE_CHARGE_PENDING = 'Charge to booking (pending)'
/** The marker for a Day Use entry whose charge was queued offline and is not server-confirmed. */
export const DAY_USE_CHARGE_QUEUED = 'Charge to booking (queued)'
/** The marker for a Day Use entry whose booking charge has posted. */
export const DAY_USE_CHARGE_POSTED = 'Charge to booking'

/**
 * The resolution state of one Day Use entry's booking charge.
 *
 * - `resolved`: nothing outstanding. Normal status, settlement and deletion
 *   are allowed.
 * - `unresolved-posted`: the charge exists in the booking ledger but the
 *   entry still shows the internal pending tender. Only the entry marker may
 *   be fixed; the charge is never posted again.
 * - `unresolved-failed`: the charge did not post. Retry with the same
 *   idempotency key, or clear the link after verifying the ledger.
 * - `unresolved-queued`: the charge was queued locally and is waiting for the
 *   server. It is not posted and must not be reported as collected.
 * - `unresolved-unknown`: the entry shows the internal pending tender with no
 *   marker, so the ledger must be checked before anything else.
 *
 * @param {unknown} marker the marker state: pending | posted | failed | cleared
 * @param {unknown} paymentMethod the entry's stored tender
 * @returns {'resolved'|'unresolved-posted'|'unresolved-failed'|'unresolved-queued'|'unresolved-unknown'}
 */
export function resolveDayUseChargeState(marker, paymentMethod) {
  const state = String(marker || '').trim().toLowerCase()
  const tender = String(paymentMethod || '').trim().toLowerCase()
  const pendingTender = tender === DAY_USE_CHARGE_PENDING.toLowerCase()
  const postedTender = tender === DAY_USE_CHARGE_POSTED.toLowerCase()

  if (state === 'cleared') return 'resolved'
  if (state === 'posted') {
    // The charge exists. If the entry still carries the internal pending
    // tender the entry marker still has to be fixed.
    return postedTender ? 'resolved' : 'unresolved-posted'
  }
  if (state === 'queued') {
    // Queued is not posted. The amount is still outstanding at the desk until
    // the server confirms the charge.
    return postedTender ? 'resolved' : 'unresolved-queued'
  }
  if (state === 'unknown') return 'unresolved-unknown'
  if (state === 'failed') return pendingTender ? 'unresolved-failed' : 'resolved'
  if (state === 'pending') return pendingTender ? 'unresolved-unknown' : 'resolved'
  // No marker at all.
  if (pendingTender) return 'unresolved-unknown'
  return 'resolved'
}

/**
 * Whether the entry still shows the internal pending tender.
 * @param {unknown} paymentMethod
 */
export function isDayUseChargePendingTender(paymentMethod) {
  return String(paymentMethod || '').trim().toLowerCase() === DAY_USE_CHARGE_PENDING.toLowerCase()
}

/** A human label for the stored payment marker. @param {unknown} paymentMethod */
export function describeDayUseChargeMarker(paymentMethod) {
  const value = String(paymentMethod || '').trim()
  if (value.toLowerCase() === DAY_USE_CHARGE_PENDING.toLowerCase()) return 'Charge to booking — pending'
  if (value.toLowerCase() === DAY_USE_CHARGE_POSTED.toLowerCase()) return 'Charge to booking'
  return value
}

/** @param {unknown} result */
function isExplicitSuccess(result) {
  return !!result && typeof result === 'object' && /** @type {{success?: unknown}} */ (result).success === true
}

/** @param {unknown} result */
function resultError(result) {
  if (!result || typeof result !== 'object') return ''
  return String(/** @type {{error?: unknown}} */ (result).error || '')
}

/**
 * A charge that was accepted into the local offline queue is NOT posted. It
 * has no server receipt, so it must not be reported as collected.
 * @param {unknown} result
 */
export function isDayUseChargeQueuedResult(result) {
  if (!isExplicitSuccess(result)) return false
  const value = /** @type {{offline?: unknown, queued?: unknown}} */ (result)
  return value.queued === true || value.offline === true
}

/**
 * Build the canonical charge envelope for an entry.
 *
 * The envelope is the whole financial intent: amount, description, reference,
 * idempotency key, dependencies and the booking revision the operator was
 * looking at. It is persisted before dispatch and reused exactly on every
 * retry, so a retry can never carry a different payload under the same key.
 *
 * @param {DayUseChargeRequest} request
 * @returns {Record<string, unknown>}
 */
export function buildDayUseChargeIntent(request) {
  const entryId = String(request?.entryId || '').trim()
  const total = Number(request?.total || 0)
  const activityName = String(request?.activityName || '').trim()
  const date = String(request?.date || '').trim()
  return {
    description: `Day Use — ${activityName} — ${date}`,
    category: 'Activities',
    quantity: 1,
    unit_price: total,
    outlet_id: null,
    idempotency_key: `dayuse-charge:${entryId}`,
    depends_on: `dayuse-${entryId}`,
    expected_updated_at: request?.bookingUpdatedAt ? String(request.bookingUpdatedAt) : null
  }
}

/**
 * Post (or recover) a Day Use booking charge.
 *
 * `chargePosted: true` means the charge is known to be in the booking ledger,
 * so only the entry marker is updated and the charge is never re-posted.
 *
 * @param {DayUseChargeRequest} request
 * @param {{addCharge: (bookingId: string, data: Record<string, unknown>) => Promise<unknown>, updatePaymentMethod: (entryId: string, method: string) => Promise<unknown>, markOutcome: (entryId: string, options: Record<string, unknown>) => Promise<unknown>}} deps
 * @returns {Promise<DayUseChargeOutcome>}
 */
export async function postDayUseCharge(request, deps) {
  const entryId = String(request?.entryId || '').trim()
  const bookingId = String(request?.bookingId || '').trim()
  const bookingNumber = String(request?.bookingNumber || bookingId).trim()
  const total = Number(request?.total || 0)
  const activityName = String(request?.activityName || '').trim()
  const date = String(request?.date || '').trim()
  const guestName = String(request?.guestName || '').trim()
  const previousPaymentMethod = String(request?.previousPaymentMethod || '').trim()
  const alreadyPosted = request?.chargePosted === true
  const markerBase = {
    bookingId,
    bookingNumber,
    total,
    activityName,
    date,
    guestName,
    previousPaymentMethod,
    expectedUpdatedAt: request?.bookingUpdatedAt ? String(request.bookingUpdatedAt) : null
  }

  if (!entryId || !bookingId) {
    return {
      status: 'charge-failed',
      chargePosted: false,
      message: 'Entry saved, but no booking was selected for the charge. Check Bookings → Charges; if no charge exists, reopen the entry and select a booking.'
    }
  }

  // The intent envelope is persisted with the marker and reused verbatim on
  // every retry.
  const intent = request?.intent && typeof request.intent === 'object'
    ? { ...request.intent }
    : buildDayUseChargeIntent(request)

  if (!alreadyPosted) {
    // Stage 1: checkpoint the intent before the network call. If this write
    // fails the charge is NOT dispatched: an unrecorded financial intent must
    // never reach the ledger.
    try {
      await deps.markOutcome(entryId, { ...markerBase, state: 'pending', intent })
    } catch (error) {
      const message = `The charge attempt could not be recorded on this computer, so nothing was sent to booking ${bookingNumber || bookingId}. Nothing was charged. Clear the pending charge after checking Bookings → Charges, then try again. (${/** @type {{message?: unknown}} */ (error)?.message || ''})`
      return { status: 'intent-not-recorded', chargePosted: false, message }
    }

    // Stage 2: post the charge. The IPC resolves with { success: false } for
    // authorization, tenancy and database failures, so inspect the result.
    /** @type {unknown} */
    let chargeResult = null
    try {
      chargeResult = await deps.addCharge(bookingId, intent)
    } catch (error) {
      const message = `The connection ended before this charge could be confirmed. It may have posted to booking ${bookingNumber || bookingId}. Check Bookings → Charges before taking any payment; keep this entry pending. If you retry, use this saved operation so it keeps the same reference. (${/** @type {{message?: unknown}} */ (error)?.message || ''})`
      try {
        await deps.markOutcome(entryId, { ...markerBase, state: 'unknown', intent, error: String(/** @type {{message?: unknown}} */ (error)?.message || '') })
      } catch {
        // Best effort.
      }
      return { status: 'charge-unknown', chargePosted: false, message }
    }

    if (!isExplicitSuccess(chargeResult)) {
      const error = resultError(chargeResult) || 'The booking ledger did not confirm the charge.'
      const message = `Entry saved, but the booking charge did not post. Check Bookings → Charges for booking ${bookingNumber || bookingId} before retrying; retry uses the same reference and will not post a second charge. (${error})`
      try {
        await deps.markOutcome(entryId, { ...markerBase, state: 'failed', intent, error })
      } catch {
        // Best effort.
      }
      return { status: 'charge-failed', chargePosted: false, message }
    }

    if (isDayUseChargeQueuedResult(chargeResult)) {
      // The charge is queued locally. It has no server receipt, so the entry
      // keeps the pending tender and the amount stays outstanding at the desk.
      const queuedChargeId = String(/** @type {{id?: unknown}} */ (chargeResult)?.id || '')
      try {
        await deps.markOutcome(entryId, { ...markerBase, state: 'queued', intent, queuedChargeId })
      } catch {
        // Best effort; the entry still shows the pending tender.
      }
      return {
        status: 'queued',
        chargePosted: false,
        queued: true,
        queuedChargeId,
        message: `The charge for booking ${bookingNumber || bookingId} is queued on this computer and will post when the connection returns. It is not collected yet: do not take a second payment and do not add the charge by hand.`
      }
    }

    // The charge exists. Checkpoint that fact before touching the entry, so a
    // later failure never causes a re-post.
    try {
      await deps.markOutcome(entryId, { ...markerBase, state: 'posted', tenderUpdated: false, intent })
    } catch {
      // Best effort. The entry update below is the other record of success.
    }
  }

  // Stage 3: flip the Day Use entry to the posted marker.
  try {
    const updateResult = await deps.updatePaymentMethod(entryId, DAY_USE_CHARGE_POSTED)
    if (updateResult && typeof updateResult === 'object' && /** @type {{success?: unknown}} */ (updateResult).success === false) {
      throw new Error(resultError(updateResult) || 'Could not update the payment method.')
    }
  } catch (error) {
    try {
      await deps.markOutcome(entryId, {
        ...markerBase,
        state: 'posted',
        tenderUpdated: false,
        intent,
        error: String(/** @type {{message?: unknown}} */ (error)?.message || '')
      })
    } catch {
      // Best effort.
    }
    return {
      status: 'entry-update-failed',
      chargePosted: true,
      message: `Charge posted to booking ${bookingNumber || bookingId}, but the Day Use entry still shows ${DAY_USE_CHARGE_PENDING}. Use “Fix entry”; it flips the entry only and will not post the charge again.`
    }
  }

  try {
    await deps.markOutcome(entryId, { ...markerBase, state: 'posted', tenderUpdated: true, intent, error: null })
  } catch {
    // Best effort only. The entry now carries the posted tender.
  }

  return { status: 'posted', chargePosted: true, message: '' }
}

/**
 * Select a real tender for a charge that never posted, then remove its marker.
 * This is only valid when the charge is known not to exist.
 * @param {DayUseChargeRequest & {tender?: string, chargeState?: string, state?: string}} request
 * @param {DayUseChargeMarkerDeps} deps
 */
export async function clearDayUsePendingCharge(request, deps) {
  if (request?.chargeState === 'queued' || request?.chargeState === 'pending' || request?.chargeState === 'unknown' || request?.state === 'unresolved-queued' || request?.state === 'unresolved-unknown') {
    return { success: false, error: 'This charge is queued or uncertain. Check Bookings → Charges and reconcile the same operation before changing its tender.' }
  }
  if (request?.chargePosted === true) {
    return { success: false, error: 'A booking charge was posted for this entry. Void it in Bookings → Charges first.' }
  }
  return clearDayUseChargeRecord(request, deps)
}

/**
 * Clear the local link after the operator has voided the posted booking
 * charge. The pointer is only removed after an explicit confirmation.
 * @param {DayUseChargeRequest & {tender?: string, voidedConfirmed?: boolean}} request
 * @param {DayUseChargeMarkerDeps} deps
 */
export async function clearDayUseVoidedCharge(request, deps) {
  if (request?.chargePosted !== true) {
    return { success: false, error: 'This entry has no posted charge to clear.' }
  }
  if (request?.voidedConfirmed !== true) {
    return { success: false, error: 'Confirm that the booking charge was voided before clearing the link.' }
  }
  return clearDayUseChargeRecord(request, deps, true)
}

/**
 * @param {DayUseChargeRequest & {tender?: string}} request
 * @param {DayUseChargeMarkerDeps} deps
 */
async function clearDayUseChargeRecord(request, deps, voidedConfirmed = false) {
  const entryId = String(request?.entryId || '').trim()
  if (!entryId) return { success: false, error: 'Day-use entry ID is required.' }
  const tender = String(request?.tender || request?.previousPaymentMethod || '').trim()
  if (!tender
    || tender.toLowerCase() === DAY_USE_CHARGE_PENDING.toLowerCase()
    || tender.toLowerCase() === DAY_USE_CHARGE_POSTED.toLowerCase()) {
    return { success: false, error: 'Choose how this entry was paid before clearing the pending charge.' }
  }
  try {
    const updateResult = await deps.updatePaymentMethod(entryId, tender)
    if (updateResult && typeof updateResult === 'object' && /** @type {{success?: unknown}} */ (updateResult).success === false) {
      throw new Error(resultError(updateResult) || 'Could not update the payment method.')
    }
  } catch (error) {
    return { success: false, error: /** @type {{message?: unknown}} */ (error)?.message || 'Could not update the payment method.' }
  }
  try {
    const clearResult = await deps.markOutcome(entryId, { cleared: true, voidedConfirmed })
    if (clearResult && typeof clearResult === 'object' && /** @type {{success?: unknown}} */ (clearResult).success === false) {
      throw new Error(resultError(clearResult) || 'Could not clear the local charge marker.')
    }
  } catch (error) {
    return { success: false, error: /** @type {{message?: unknown}} */ (error)?.message || 'Could not clear the local charge marker.' }
  }
  return { success: true, tender }
}
