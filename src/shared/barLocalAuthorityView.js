// @ts-check

/**
 * Pre-login routing evidence for the dedicated local Bar workspace.
 *
 * The only business identity that may open the saved Bar sign-in form is the
 * protected authority scope returned by the loaded adapter together with a real
 * local client. A chooser label, a commissioning prefill or a saved setup
 * summary is display metadata only and never establishes authority.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** @typedef {{business_id: string, active_outlet_id: string, authority_id: string, authority_epoch: number}} ProtectedLocalBarScope */

/** @param {unknown} value @returns {string} */
function uuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value.toLowerCase() : ''
}

/** @param {unknown} value @returns {Record<string, unknown>|null} */
function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : null
}

/**
 * Read the protected adapter authority for a signed-out saved Bar.
 *
 * Both the committed local mode and a real local client are required, and the
 * scope must be internally consistent: a present-but-incomplete adapter object
 * grants nothing. This is the same protected scope the local commands use; it
 * is not derived from `business_name`, `setup_prefill` or a chooser label.
 *
 * @param {unknown} status
 * @returns {ProtectedLocalBarScope|null}
 */
export function readProtectedLocalBarScope(status) {
  const value = record(status)
  if (!value || value.authority_mode !== 'bar_local' || value.configured !== true) return null
  const adapter = record(value.adapter)
  if (!adapter || adapter.has_local_client !== true) return null
  const authority = record(adapter.authority)
  if (!authority || authority.authority_mode !== 'bar_local') return null

  const businessId = uuid(authority.business_id)
  const activeOutletId = uuid(authority.active_outlet_id)
  const authorityId = uuid(authority.authority_id)
  const authorityEpoch = authority.authority_epoch
  const outletIds = Array.isArray(authority.outlet_ids)
    ? authority.outlet_ids.map(uuid).filter(Boolean)
    : []
  if (!businessId || !activeOutletId || !authorityId
    || !Number.isSafeInteger(authorityEpoch) || /** @type {number} */ (authorityEpoch) <= 0
    || !outletIds.includes(activeOutletId)) return null

  return {
    business_id: businessId,
    active_outlet_id: activeOutletId,
    authority_id: authorityId,
    authority_epoch: /** @type {number} */ (authorityEpoch)
  }
}

/**
 * @typedef {{kind: 'saved_authority', scope: ProtectedLocalBarScope}
 *   | {kind: 'unreadable_saved_profile'}
 *   | {kind: 'setup'}
 *   | {kind: 'none'}} LocalBarStartState
 */

/**
 * Classify what the dedicated workspace should show before any session exists.
 *
 * - `saved_authority`: a commissioned Bar with a complete protected scope. It
 *   opens the single plain local sign-in form, regardless of stale prefill.
 * - `unreadable_saved_profile`: the durable record says setup completed but the
 *   protected profile could not be loaded. Never reopen commissioning or cloud
 *   sign-in from this state, but never block an operator who explicitly asked
 *   to join a till or restore a replacement computer either.
 * - `setup`: a genuine new setup, an explicit join/restore, or a resumable draft.
 * - `none`: this is not the dedicated local Bar workspace.
 *
 * @param {unknown} status
 * @returns {LocalBarStartState}
 */
export function classifyLocalBarStart(status) {
  const scope = readProtectedLocalBarScope(status)
  if (scope) return { kind: 'saved_authority', scope }
  const value = record(status)
  if (!value || value.workspace_isolation !== 'dedicated_bar') return { kind: 'none' }
  if (value.saved_bar_completion === 'complete') {
    const prefill = record(value.setup_prefill)
    // An explicit join/restore is an operator-initiated recovery route, not a
    // silent re-commission. Stale `commission` prefill never qualifies.
    if (prefill?.entry_mode === 'join' || prefill?.entry_mode === 'restore') return { kind: 'setup' }
    return { kind: 'unreadable_saved_profile' }
  }
  return { kind: 'setup' }
}
