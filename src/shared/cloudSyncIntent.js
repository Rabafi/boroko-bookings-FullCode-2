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
    if (intent.businessId && businessId && intent.businessId !== businessId) return null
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
