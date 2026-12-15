// @ts-check
/**
 * Bar support snapshot contract (CC08, bounded).
 *
 * A Bar produces a versioned, least-data snapshot of what support may
 * know about it: identity, generation, product version, last verified
 * category sequences, licence assignment + delivery/installation state,
 * permitted local state and observation age. Missing evidence is
 * `unknown` (null), never inferred. Projection semantics are
 * retained-revision: revisions may arrive out of order (6 before 5),
 * replays dedupe by revision+hash, and an incomplete revision never
 * replaces the last complete one (pause halfway through 7 keeps 6).
 * Signing/transport reuse the existing Cloud Sync signed-record path;
 * this module defines the payload and projection rules only.
 */

export const BAR_SUPPORT_SNAPSHOT_KIND = 'bar-support-snapshot'
export const BAR_SUPPORT_SNAPSHOT_VERSION = 1

const text = (/** @type {unknown} */ value) => {
  const t = value === null || value === undefined ? '' : String(value).trim()
  return t || null
}
const intOrNull = (/** @type {unknown} */ value) => {
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : null
}
const boolOrNull = (/** @type {unknown} */ value) => (value === true || value === false ? value : null)

/**
 * Stable canonical JSON (sorted object keys, arrays preserved) so the
 * Bar producer and any verifier hash identical bytes.
 * @param {unknown} value @returns {string}
 */
export function canonicalBarSupportSnapshotJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalBarSupportSnapshotJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = /** @type {Record<string, unknown>} */ (value)
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalBarSupportSnapshotJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value === undefined ? null : value)
}

/**
 * Build one snapshot payload from verified local evidence. Every input
 * section is optional: absent evidence stays null (unknown) and marks
 * the snapshot incomplete only when a section was claimed present but
 * malformed (see `complete`).
 * @param {{authorityId?: unknown, businessId?: unknown, revision?: unknown, generation?: unknown, productId?: unknown, productVersion?: unknown, observedAt?: unknown, categories?: Record<string, unknown>, licence?: Record<string, unknown>, localState?: Record<string, unknown>, complete?: unknown}} input
 * @returns {Record<string, unknown>}
 */
export function buildBarSupportSnapshot(input = {}) {
  const categories = input.categories && typeof input.categories === 'object' ? input.categories : {}
  const licence = input.licence && typeof input.licence === 'object' ? input.licence : {}
  const localState = input.localState && typeof input.localState === 'object' ? input.localState : {}
  const normalization = (/** @type {Record<string, unknown>} */ section) => ({
    last_verified_sequence: intOrNull(section.last_verified_sequence ?? section.lastVerifiedSequence),
    last_verified_at: text(section.last_verified_at ?? section.lastVerifiedAt)
  })
  const snapshot = {
    kind: BAR_SUPPORT_SNAPSHOT_KIND,
    version: BAR_SUPPORT_SNAPSHOT_VERSION,
    authority_id: text(input.authorityId),
    business_id: text(input.businessId),
    revision: intOrNull(input.revision),
    generation: intOrNull(input.generation),
    product_id: text(input.productId),
    product_version: text(input.productVersion),
    observed_at: text(input.observedAt),
    complete: input.complete === true,
    categories: {
      licence: normalization(categories.licence || {}),
      reporting: normalization(categories.reporting || {}),
      recovery: normalization(categories.recovery || {})
    },
    licence: {
      assignment_state: text(licence.assignment_state ?? licence.assignmentState),
      signed_grant_version: intOrNull(licence.signed_grant_version ?? licence.signedGrantVersion),
      delivery_state: text(licence.delivery_state ?? licence.deliveryState),
      installation_ack: boolOrNull(licence.installation_ack ?? licence.installationAck)
    },
    local_state: {
      trading_active: boolOrNull(localState.trading_active ?? localState.tradingActive),
      pending_operations: intOrNull(localState.pending_operations ?? localState.pendingOperations)
    }
  }
  const identityComplete = Boolean(snapshot.authority_id && snapshot.business_id && snapshot.revision !== null && snapshot.revision >= 1)
  return { ...snapshot, complete: snapshot.complete && identityComplete }
}

/**
 * Retained-revision projection. Returns the next projection without
 * mutating either input. Incomplete snapshots never replace a complete
 * projection; stale revisions are reported, not applied; an exact
 * replay (same revision + same canonical hash) is a no-op success.
 * @param {Record<string, unknown>|null} projection current latest complete snapshot (or null)
 * @param {Record<string, unknown>} snapshot candidate snapshot
 * @param {string} snapshotHash canonical hash of the candidate (producer-supplied)
 * @param {string|null} [projectionHash] canonical hash of the projection
 * @returns {{accepted: boolean, reason: 'accepted'|'replay'|'stale'|'incomplete'|'conflict'|'invalid', projection: Record<string, unknown>|null, projectionHash: string|null}}
 */
export function applyBarSupportSnapshot(projection, snapshot, snapshotHash, projectionHash = null) {
  const invalid = { accepted: false, reason: /** @type {const} */ ('invalid'), projection, projectionHash }
  if (!snapshot || typeof snapshot !== 'object') return invalid
  if (snapshot.kind !== BAR_SUPPORT_SNAPSHOT_KIND || snapshot.version !== BAR_SUPPORT_SNAPSHOT_VERSION) return invalid
  const revision = intOrNull(snapshot.revision)
  if (!text(snapshot.authority_id) || !text(snapshot.business_id) || revision === null || revision < 1) return invalid
  if (projection) {
    if (text(projection.authority_id) !== text(snapshot.authority_id)) return invalid
    const currentRevision = intOrNull(projection.revision)
    if (currentRevision !== null && revision < currentRevision) {
      return { accepted: false, reason: 'stale', projection, projectionHash }
    }
    if (currentRevision !== null && revision === currentRevision) {
      if (projectionHash && snapshotHash && projectionHash === snapshotHash) {
        return { accepted: true, reason: 'replay', projection, projectionHash }
      }
      return { accepted: false, reason: 'conflict', projection, projectionHash }
    }
  }
  if (snapshot.complete !== true) {
    return { accepted: false, reason: 'incomplete', projection, projectionHash }
  }
  return { accepted: true, reason: 'accepted', projection: snapshot, projectionHash: snapshotHash || null }
}
