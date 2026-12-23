// @ts-check
// V04/NEXT-13: owner Cloud Sync continuation intent. Recorded by the setup
// wizard, consumed exactly once after correct local owner login (Login) or
// at Setup Readiness — whichever first verifies the installation + business
// bound identity. Non-secret only: kind, timestamp and scope identifiers.

const INTENT_KEY = 'bar-cloud-sync-intent'
const INSTALLATION_KEY = 'bar-installation-id'

/** Stable per-installation nonce (created once, non-secret). @param {Storage} storage @returns {string} */
export function installationId(storage) {
  try {
    let id = storage.getItem(INSTALLATION_KEY)
    if (!id) {
      id = globalThis.crypto?.randomUUID?.() || `install-${Date.now()}`
      storage.setItem(INSTALLATION_KEY, id)
    }
    return id
  } catch { return '' }
}

/**
 * @param {Storage} storage
 * @param {{kind: string, businessId?: string, authorityId?: string, authorityEpoch?: number|null}} intent
 * @returns {boolean}
 */
export function recordCloudSyncIntent(storage, { kind, businessId = '', authorityId = '', authorityEpoch = null }) {
  try {
    storage.setItem(INTENT_KEY, JSON.stringify({
      version: 1,
      kind: String(kind || ''),
      at: Date.now(),
      businessId: String(businessId || ''),
      authorityId: String(authorityId || ''),
      authorityEpoch: Number.isSafeInteger(authorityEpoch) ? authorityEpoch : null,
      installationId: installationId(storage)
    }))
    return true
  } catch { return false }
}

/**
 * Consume the intent only when the caller-verified identity matches.
 * A foreign business keeps its intent for its own owner; a stale authority
 * generation or foreign installation profile drops it. Returns the intent
 * or null.
 * @param {Storage} storage
 * @param {{businessId?: string, authorityId?: string|null, authorityEpoch?: number|null}} expected
 * @returns {{kind: string}|null}
 */
export function consumeCloudSyncIntent(storage, { businessId = '', authorityId = null, authorityEpoch = null } = {}) {
  try {
    const raw = storage.getItem(INTENT_KEY)
    if (!raw) return null
    const intent = JSON.parse(raw)
    if (!intent || typeof intent !== 'object' || Array.isArray(intent)) {
      storage.removeItem(INTENT_KEY)
      return null
    }
    // A missing caller identity cannot consume a scoped continuation.
    if (intent.businessId && (!businessId || intent.businessId !== businessId)) return null
    if (intent.authorityId && (!authorityId || authorityEpoch === null || authorityEpoch === undefined)) return null
    if (intent.installationId && intent.installationId !== installationId(storage)) {
      storage.removeItem(INTENT_KEY)
      return null
    }
    if (authorityId && intent.authorityId && intent.authorityId !== authorityId) {
      storage.removeItem(INTENT_KEY)
      return null
    }
    if (authorityEpoch !== null && authorityEpoch !== undefined
      && intent.authorityEpoch !== null && intent.authorityEpoch !== undefined
      && intent.authorityEpoch !== authorityEpoch) {
      storage.removeItem(INTENT_KEY)
      return null
    }
    storage.removeItem(INTENT_KEY)
    return intent
  } catch { return null }
}

// Read only the validated runtime authority and authenticated local owner.
// Names and persisted setup steps cannot establish an authority identity.
export function licenceViewIdentity(status, ownerRequired = false) {
  const a = status?.adapter?.authority
  const session = status?.session
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  if (status?.authority_mode !== 'bar_local' || status?.training || !uuid(a?.business_id)
    || !uuid(a?.authority_id) || !Number.isSafeInteger(a.authority_epoch) || a.authority_epoch < 1) return null
  const owner = status.session_active && session?.staff?.role === 'owner'
    ? (session.staff.id ?? session.staff.staff_id) : null
  const validOwner = uuid(owner) && session.business_id === a.business_id
    && session.authority_epoch === a.authority_epoch && uuid(session.device_id)
  if (ownerRequired && !validOwner) return null
  return { businessId: a.business_id, authorityId: a.authority_id, authorityEpoch: a.authority_epoch,
    ownerId: validOwner ? owner : '', deviceId: validOwner ? session.device_id : '' }
}

export function licenceViewScope(identity) {
  return identity ? JSON.stringify([identity.businessId, identity.authorityId, identity.authorityEpoch,
    identity.ownerId, identity.deviceId]) : ''
}

// The entitlement endpoint exposes the locally installed signed projection.
// This proves a signed grant was recorded, including base-only grants. It
// cannot establish a cloud link or current validity after grant expiry.
export function hasRecordedSignedLicence(response, identity) {
  const grant = response?.entitlement
  return Boolean(identity && response?.ok === true && grant?.business_id === identity.businessId
    && Number.isSafeInteger(grant.version) && grant.version > 0
    && typeof grant.digest === 'string' && /^[0-9a-f]{64}$/.test(grant.digest)
    && typeof grant.signer_key_id === 'string' && grant.signer_key_id.length > 0)
}
