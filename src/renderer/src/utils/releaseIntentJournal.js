// @ts-check
import { releaseIdentity } from './ccReleaseRecovery.js'

/**
 * Persist the exact release action before dispatch. An unresolved action may
 * only be retried with the same operation ID and payload.
 * @param {{getItem:(key:string)=>string|null,setItem:(key:string,value:string)=>void,removeItem:(key:string)=>void}} storage
 * @param {string} actorId
 * @param {any} release
 * @param {string} action
 * @param {number|null|undefined} percentage
 * @param {()=>string} mint
 */
export function prepareReleaseIntent(storage, actorId, release, action, percentage, mint) {
  const id = releaseIdentity(release)
  if (!actorId || !id.productId || !id.channel || !id.version || !id.revision || !action) {
    throw new Error('A complete release identity and signed-in operator are required.')
  }
  const key = `cc-release-intent:v1:${JSON.stringify([actorId, id.productId, id.channel, id.version])}`
  const fingerprint = JSON.stringify([id.productId, id.channel, id.version, id.revision, id.artifactFingerprint, action, percentage ?? null])
  let stored
  try {
    const raw = storage.getItem(key)
    stored = raw === null ? null : JSON.parse(raw)
  } catch {
    throw new Error('Release recovery storage is unavailable. No action was sent.')
  }
  if (stored !== null) {
    if (!stored || typeof stored.operationId !== 'string' || !stored.operationId || typeof stored.fingerprint !== 'string') {
      throw new Error('Release recovery evidence is invalid. Review the release audit before acting.')
    }
    if (stored.fingerprint !== fingerprint) {
      throw new Error(`Release operation ${stored.operationId} is unresolved. Review its audit and original action before making another change.`)
    }
    return { key, fingerprint, operationId: stored.operationId }
  }
  const operationId = mint()
  if (!operationId) throw new Error('A secure operation ID is unavailable. No action was sent.')
  try {
    storage.setItem(key, JSON.stringify({ fingerprint, operationId }))
    const saved = JSON.parse(storage.getItem(key) || 'null')
    if (saved?.fingerprint !== fingerprint || saved?.operationId !== operationId) throw new Error('not persisted')
  } catch {
    throw new Error('Release recovery evidence could not be saved. No action was sent.')
  }
  return { key, fingerprint, operationId }
}

/** Remove only the confirmed intent. A storage failure leaves it available for reconciliation.
 * @param {{getItem:(key:string)=>string|null,removeItem:(key:string)=>void}} storage
 * @param {{key:string,fingerprint:string,operationId:string}} intent
 */
export function completeReleaseIntent(storage, intent) {
  try {
    const saved = JSON.parse(storage.getItem(intent.key) || 'null')
    if (saved?.fingerprint !== intent.fingerprint || saved?.operationId !== intent.operationId) return false
    storage.removeItem(intent.key)
    return true
  } catch { return false }
}

/** Validate both ordinary and replayed release receipts against the frozen request.
 * @param {any} result @param {any} release @param {string} action @param {string} operationId
 */
export function isConfirmedReleaseIntent(result, release, action, operationId) {
  if (result?.ok !== true || result.operation_id !== operationId || result.action !== action) return false
  const state = result.replayed === true ? result.after_state : result
  return state?.product_id === release?.product_id && state?.version === release?.version
}

/** A server transition refusal may release the local intent. Transport errors
 * and operation ID conflicts remain unresolved.
 * @param {any} result
 */
export function isDefinitiveReleaseRefusal(result) {
  return result?.ok === false && [
    'APPROVAL_MISSING', 'INELIGIBLE', 'INVALID_ACTION', 'INVALID_ROLLOUT', 'INVALID_TRANSITION',
    'INVALID_VERSION', 'NOT_VERIFIED', 'RELEASE_NOT_FOUND', 'STALE_FINGERPRINT', 'STALE_REVISION', 'UNKNOWN_PRODUCT'
  ].includes(result.code)
}

/** Reconcile a saved intent only against its exact authoritative audit event.
 * @param {{getItem:(key:string)=>string|null,removeItem:(key:string)=>void}} storage
 * @param {string} actorId @param {any} release @param {unknown[]} events
 */
export function reconcileReleaseIntent(storage, actorId, release, events) {
  const id = releaseIdentity(release)
  const key = `cc-release-intent:v1:${JSON.stringify([actorId, id.productId, id.channel, id.version])}`
  try {
    const saved = JSON.parse(storage.getItem(key) || 'null')
    if (!saved?.operationId || typeof saved.fingerprint !== 'string') return false
    const [product, channel, version, revision, artifact, action, percentage] = JSON.parse(saved.fingerprint)
    if (product !== id.productId || channel !== id.channel || version !== id.version) return false
    const expectedArtifact = ['approve_artifact', 'approve_staged', 'approve_full'].includes(action) ? artifact || null : null
    const match = events.some((entry) => {
      const event = /** @type {any} */ (entry)
      const before = releaseIdentity(event?.before_state)
      const after = releaseIdentity(event?.after_state)
      const payload = event?.operation_payload
      return event?.operation_id === saved.operationId && event?.actor_kind === 'user' && event?.actor_id === actorId
        && event?.product_id === product && event?.version === version && event?.action === action
        && before.productId === product && before.channel === channel && before.version === version
        && before.revision === revision && before.artifactFingerprint === artifact
        && after.productId === product && after.channel === channel && after.version === version
        && Number(after.revision) > Number(revision)
        && payload?.product_id === product && payload?.version === version && payload?.action === action
        && String(payload?.expected_revision ?? '') === revision && (payload?.rollout_pct ?? null) === percentage
        && (payload?.artifact_fingerprint ?? null) === expectedArtifact
        && payload?.detail && Object.keys(payload.detail).length === 0
    })
    return match ? completeReleaseIntent(storage, { key, fingerprint: saved.fingerprint, operationId: saved.operationId }) : false
  } catch { return false }
}
