// @ts-check
/**
 * Trusted Main-process licence delivery coordinator (§5 item 2, RS15/R18).
 *
 * Replaces the renderer daily timer that used to live in
 * LocalBarHposShell.jsx (staff-ID + localStorage gated, any signed-in staff
 * could trigger an owner-only refresh). The coordinator runs only in Main:
 * it derives a STABLE scoped delivery ID from the business + authority +
 * device scope (never random per attempt), computes a canonical request
 * digest, is single-flight across scheduled and manual triggers, checks
 * owner eligibility and the service network policy before any refresh call,
 * and persists only nonsecret attempt/outcome state through the injected
 * store. The actual network call stays the existing service route
 * (POST /v1/admin/entitlement/refresh), which re-checks capability and
 * purpose server-side before any token renewal. §2 completion: every
 * attempt passes its {delivery_id, request_digest, scope} identity to
 * refresh() — the service forwards it to the hosted reserve/finalize pair,
 * which binds one reservation/version to that exact identity. Retries
 * reuse the identity; only a genuinely changed canonical digest (or a
 * receiver ENTITLEMENT_DELIVERY_STALE/_CONFLICT refusal) mints a new
 * attempt ID via entitlementDeliveryIdForAttempt.
 */
import { createHash } from 'node:crypto'
import { BarLocalAdapterError } from './authority.js'

export const ENTITLEMENT_DELIVERY_DAY_MS = 86_400_000
export const ENTITLEMENT_DELIVERY_RETRY_MS = 3_600_000

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = /** @type {Record<string, unknown>} */ (value)
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** @param {unknown} value */
function validScope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const scope = /** @type {Record<string, unknown>} */ (value)
  if (typeof scope.business_id !== 'string' || !UUID_RE.test(scope.business_id)
    || typeof scope.authority_id !== 'string' || !UUID_RE.test(scope.authority_id)
    || !Number.isSafeInteger(scope.authority_epoch) || /** @type {number} */ (scope.authority_epoch) < 0
    || typeof scope.device_id !== 'string' || !UUID_RE.test(scope.device_id)) return null
  return {
    business_id: scope.business_id.toLowerCase(),
    authority_id: scope.authority_id.toLowerCase(),
    authority_epoch: /** @type {number} */ (scope.authority_epoch),
    device_id: scope.device_id.toLowerCase()
  }
}

/** @param {string} digest hex digest whose first 16 bytes become a UUID */
function uuidFromDigest(digest) {
  const bytes = Buffer.from(digest.slice(0, 32), 'hex')
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Deterministic delivery identity for one scoped licence intent. Retries of
 * the same intent (scheduled or manual) reuse this ID; a new device or
 * authority epoch is a new delivery. Format-normalised to a UUID-shaped
 * string so existing consumers that expect UUIDs keep working.
 * @param {ReturnType<typeof validScope>} scope
 */
export function entitlementDeliveryId(scope) {
  const valid = validScope(scope)
  if (!valid) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Licence delivery needs the exact local Bar, authority and device scope.')
  return uuidFromDigest(sha256Hex(`bar-entitlement-delivery-v1:${canonicalJson({ ...valid, purpose: 'licence_delivery' })}`))
}

/**
 * §2 attempt identity: a NEW authorised delivery attempt, minted only when
 * the canonical request digest genuinely changes for the same base scope
 * (or the receiver signalled ENTITLEMENT_DELIVERY_STALE/CONFLICT for the
 * prior attempt). Deterministic from the base scope + new digest + the
 * superseded identity, so retries of the new attempt reuse it exactly and
 * the old delivery is never silently rebound to new terms.
 * @param {ReturnType<typeof validScope>} scope
 * @param {string} requestDigest 64-hex canonical request digest
 * @param {string} supersedes prior request digest or prior delivery ID
 */
export function entitlementDeliveryIdForAttempt(scope, requestDigest, supersedes) {
  const valid = validScope(scope)
  if (!valid) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Licence delivery needs the exact local Bar, authority and device scope.')
  if (typeof requestDigest !== 'string' || !/^[a-f0-9]{64}$/i.test(requestDigest)
    || typeof supersedes !== 'string' || supersedes.trim() === '' || supersedes.length > 128) {
    throw new BarLocalAdapterError('ENTITLEMENT_DELIVERY_CONFLICT', 'A new licence delivery attempt needs the exact new request digest and the superseded delivery identity.')
  }
  return uuidFromDigest(sha256Hex(`bar-entitlement-delivery-attempt-v1:${canonicalJson({
    ...valid,
    purpose: 'licence_delivery',
    base_delivery_id: entitlementDeliveryId(valid),
    request_digest: requestDigest.toLowerCase(),
    supersedes: supersedes.trim().toLowerCase()
  })}`))
}

/**
 * Canonical supported-feature list for the digest: the service sends its
 * ENTITLEMENT_FEATURES verbatim, so the digest binds the exact feature
 * closure (sorted, de-duplicated) — a changed feature set is a changed
 * request intent and must mint a new delivery, never silently rebind.
 * @param {unknown} value
 * @returns {string[]}
 */
export function canonicalEntitlementFeatures(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500
    || value.some((item) => typeof item !== 'string' || item.length === 0 || item.length > 80)) {
    throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Licence delivery needs the exact supported feature list this Bar can issue.')
  }
  return [...new Set(value)].sort()
}

/** Canonical digest of the delivery request intent for one scope. */
export function entitlementRequestDigest(scope, supportedFeatures) {
  const valid = validScope(scope)
  if (!valid) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Licence delivery needs the exact local Bar, authority and device scope.')
  return sha256Hex(canonicalJson({
    ...valid,
    supported_features: canonicalEntitlementFeatures(supportedFeatures),
    purpose: 'licence_delivery',
    action: 'sync_entitlement_grant',
    contract: 2
  }))
}

/**
 * @typedef {object} EntitlementDeliveryStore
 * @property {() => Record<string, unknown> | null} load
 * @property {(state: Record<string, unknown>) => void} save
 */

/**
 * @param {{
 *   getScope: () => unknown,
 *   supportedFeatures: readonly string[],
 *   getPolicy: () => Promise<string> | string,
 *   publicTransportAvailable?: boolean,
 *   refresh: (identity: { delivery_id: string, request_digest: string, scope: Record<string, unknown> }) => Promise<unknown>,
 *   store: EntitlementDeliveryStore,
 *   now?: () => number,
 *   logger?: { warn?: (...args: unknown[]) => void } | null
 * }} deps
 */
export function createEntitlementDeliveryCoordinator(deps) {
  const now = deps.now ?? (() => Date.now())
  /** @type {Promise<Record<string, unknown>> | null} */
  let inFlight = null

  function loadState() {
    try {
      const raw = deps.store.load()
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { version: 1, deliveries: {} }
      const deliveries = raw.deliveries && typeof raw.deliveries === 'object' && !Array.isArray(raw.deliveries)
        ? raw.deliveries : {}
      return { version: 1, deliveries }
    } catch { return { version: 1, deliveries: {} } }
  }

  /**
   * Latest persisted record for one base scope. Legacy records carry no
   * base_delivery_id, so their own delivery_id is the base; attempt records
   * name their base explicitly. Ordered by (generation, last_attempt_at).
   * @param {Record<string, unknown>} state
   * @param {string} baseId
   */
  function latestForScope(state, baseId) {
    /** @type {Array<Record<string, unknown>>} */
    const matches = []
    for (const value of Object.values(state.deliveries)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const recordValue = /** @type {Record<string, unknown>} */ (value)
      const recordBase = typeof recordValue.base_delivery_id === 'string'
        ? recordValue.base_delivery_id
        : (typeof recordValue.delivery_id === 'string' ? recordValue.delivery_id : null)
      if (recordBase === baseId) matches.push(recordValue)
    }
    matches.sort((left, right) => {
      const generationDelta = (Number.isSafeInteger(left.generation) ? /** @type {number} */ (left.generation) : 0)
        - (Number.isSafeInteger(right.generation) ? /** @type {number} */ (right.generation) : 0)
      if (generationDelta !== 0) return generationDelta
      const leftAt = typeof left.last_attempt_at === 'string' ? left.last_attempt_at : ''
      const rightAt = typeof right.last_attempt_at === 'string' ? right.last_attempt_at : ''
      return leftAt < rightAt ? -1 : leftAt > rightAt ? 1 : 0
    })
    return matches.length > 0 ? matches[matches.length - 1] : null
  }

  /**
   * Resolve the delivery identity for the NEXT attempt. Same scope + same
   * canonical digest reuses the prior delivery ID (exact retry/replay). A
   * genuinely changed digest — or a prior ENTITLEMENT_DELIVERY_STALE /
   * _CONFLICT refusal, which means the receiver's frozen terms no longer
   * match this delivery — mints ONE new attempt ID derived from the
   * superseded identity; the prior record is kept, never rebound.
   * @param {ReturnType<typeof validScope>} scope
   */
  function resolveAttempt(scope) {
    const baseId = entitlementDeliveryId(scope)
    const requestDigest = entitlementRequestDigest(scope, deps.supportedFeatures)
    const prior = latestForScope(loadState(), baseId)
    if (!prior) return { deliveryId: baseId, baseId, requestDigest, generation: 0, prior: null, superseded: false }
    const priorGeneration = Number.isSafeInteger(prior.generation) ? /** @type {number} */ (prior.generation) : 0
    const priorDigest = typeof prior.request_digest === 'string' ? prior.request_digest : null
    const priorDeliveryId = typeof prior.delivery_id === 'string' && UUID_RE.test(prior.delivery_id)
      ? prior.delivery_id.toLowerCase() : null
    if (priorDigest !== null && priorDigest !== requestDigest) {
      return {
        deliveryId: entitlementDeliveryIdForAttempt(scope, requestDigest, priorDigest),
        baseId, requestDigest, generation: priorGeneration + 1, prior, superseded: true
      }
    }
    const serverSignalledNewAttempt = prior.last_outcome === 'failed'
      && (prior.last_error_code === 'ENTITLEMENT_DELIVERY_STALE' || prior.last_error_code === 'ENTITLEMENT_DELIVERY_CONFLICT')
    if (serverSignalledNewAttempt && priorDeliveryId) {
      return {
        deliveryId: entitlementDeliveryIdForAttempt(scope, requestDigest, priorDeliveryId),
        baseId, requestDigest, generation: priorGeneration + 1, prior, superseded: true
      }
    }
    if (prior.last_outcome === 'installed' && priorDeliveryId) {
      // NEXT-13 freshness: a verified terminal success ends this delivery's
      // life. The next independent check mints a new attempt identity (the
      // issuer replays the signed grant when terms are unchanged), while
      // retries of an unknown outcome above keep reusing theirs. The prior
      // record stays the due-gate basis (superseded stays false).
      return {
        deliveryId: entitlementDeliveryIdForAttempt(scope, requestDigest, `${priorDeliveryId}:${prior.last_success_at || prior.last_attempt_at || 'installed'}`),
        baseId, requestDigest, generation: priorGeneration + 1, prior, superseded: false, freshCheck: true
      }
    }
    return {
      deliveryId: priorDeliveryId ?? baseId,
      baseId, requestDigest, generation: priorGeneration, prior, superseded: false
    }
  }

  function record(scope, resolved, outcome, errorCode) {
    const state = loadState()
    const prior = /** @type {Record<string, unknown>} */ (state.deliveries[resolved.deliveryId] ?? {})
    const at = new Date(now()).toISOString()
    const next = {
      delivery_id: resolved.deliveryId,
      base_delivery_id: resolved.baseId,
      generation: resolved.generation,
      request_digest: resolved.requestDigest,
      scope,
      last_attempt_at: at,
      last_success_at: outcome === 'installed' ? at : (typeof prior.last_success_at === 'string' ? prior.last_success_at : null),
      last_outcome: outcome,
      last_error_code: outcome === 'installed' ? null : errorCode,
      consecutive_failures: outcome === 'installed' ? 0 : outcome === 'pending'
        ? (Number.isSafeInteger(prior.consecutive_failures) ? /** @type {number} */ (prior.consecutive_failures) : 0)
        : (Number.isSafeInteger(prior.consecutive_failures) ? /** @type {number} */ (prior.consecutive_failures) + 1 : 1)
    }
    state.deliveries[resolved.deliveryId] = next
    deps.store.save(state)
    return next
  }

  async function attempt(trigger) {
    const rawScope = deps.getScope()
    const scope = validScope(rawScope)
    if (!scope) return { status: 'skipped', reason: 'no_scope' }
    const eligible = /** @type {Record<string, unknown>} */ (rawScope).owner_eligible === true
    if (!eligible) return { status: 'skipped', reason: 'not_owner_eligible', scope }
    if (deps.publicTransportAvailable === false) return { status: 'skipped', reason: 'sync_worker_required', scope }
    const policy = await deps.getPolicy()
    if (policy !== 'full' && policy !== 'licence_only') return { status: 'skipped', reason: 'policy_off', scope }
    /** @type {ReturnType<typeof resolveAttempt>} */
    let resolved
    try {
      resolved = resolveAttempt(scope)
    } catch (error) {
      // Invalid delivery identity (e.g. no feature closure configured):
      // fail closed with zero network calls; the verified grant is untouched.
      deps.logger?.warn?.('[BarLocal] Licence delivery identity is invalid; no refresh was started.', { code: /** @type {{code?: string}} */ (error)?.code })
      return { status: 'failed', reason: 'invalid_delivery_identity', scope, error }
    }
    const deliveryId = resolved.deliveryId
    const requestDigest = resolved.requestDigest
    // Due/backoff gates apply to the resolved attempt's own prior record;
    // a superseding attempt is a genuinely new delivery and is due now.
    const prior = resolved.superseded ? null : resolved.prior
    if (trigger === 'scheduled' && prior) {
      const at = now()
      const lastSuccess = typeof prior.last_success_at === 'string' ? Date.parse(prior.last_success_at) : NaN
      if (Number.isFinite(lastSuccess) && at - lastSuccess < ENTITLEMENT_DELIVERY_DAY_MS) {
        return { status: 'skipped', reason: 'not_due', delivery_id: deliveryId, scope }
      }
      const lastAttempt = typeof prior.last_attempt_at === 'string' ? Date.parse(prior.last_attempt_at) : NaN
      if (prior.last_outcome !== 'installed' && Number.isFinite(lastAttempt) && at - lastAttempt < ENTITLEMENT_DELIVERY_RETRY_MS) {
        return { status: 'skipped', reason: 'backoff', delivery_id: deliveryId, scope }
      }
    }
    try {
      // NEXT-13: persist the scoped intent BEFORE dispatch. A crash or lost
      // reply after this point resumes this exact delivery identity on the
      // next attempt instead of minting a new one.
      record(scope, resolved, 'pending', null)
      const result = await deps.refresh({ delivery_id: deliveryId, request_digest: requestDigest, scope })
      // Complete echo proof (NEXT-13): the receiver must bind back BOTH the
      // exact delivery identity and the request digest. A missing or
      // mismatched echo never marks the attempt installed; the last verified
      // grant is unchanged either way.
      const echoedId = result && typeof result === 'object' && !Array.isArray(result)
        && typeof /** @type {Record<string, unknown>} */ (result).delivery_id === 'string'
        ? /** @type {Record<string, unknown>} */ (result).delivery_id.toLowerCase() : null
      const echoedDigest = result && typeof result === 'object' && !Array.isArray(result)
        && typeof /** @type {Record<string, unknown>} */ (result).request_digest === 'string'
        ? /** @type {Record<string, unknown>} */ (result).request_digest.toLowerCase() : null
      if (echoedId !== deliveryId || echoedDigest !== requestDigest) {
        throw new BarLocalAdapterError('ENTITLEMENT_DELIVERY_CONFLICT', 'The licence service did not confirm this delivery identity and digest. Retry the saved delivery to reconcile the local installation.')
      }
      record(scope, resolved, 'installed', null)
      // G1 subscription: notify Main so the renderer shell can re-resolve
      // add-on access immediately instead of waiting for a bootstrap poll.
      try { deps.onInstalled?.({ delivery_id: deliveryId, request_digest: requestDigest }) } catch { /* broadcast is best-effort */ }
      return { status: 'ok', delivery_id: deliveryId, request_digest: requestDigest, scope, result }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code
        ? error.code.slice(0, 80) : 'DELIVERY_FAILED'
      record(scope, resolved, 'failed', code)
      deps.logger?.warn?.('[BarLocal] Licence delivery was not confirmed; retry the saved delivery to reconcile.', { code })
      return { status: 'failed', delivery_id: deliveryId, request_digest: requestDigest, scope, error }
    }
  }

  function run(trigger) {
    if (inFlight) return inFlight
    const pending = attempt(trigger)
    inFlight = pending
    void pending.finally(() => { if (inFlight === pending) inFlight = null })
    return pending
  }

  return {
    /** Scheduled trigger: never throws; failures are recorded nonsecretly. */
    async runScheduled() { return run('scheduled') },
    /** Manual (operator) trigger: surfaces policy/capability/failure codes. */
    async runManual() {
      const outcome = await run('manual')
      if (outcome.status === 'ok' || outcome.status === 'failed') {
        if (outcome.status === 'failed') throw outcome.error
        const result = outcome.result && typeof outcome.result === 'object' && !Array.isArray(outcome.result)
          ? outcome.result : {}
        return { ...result, delivery_id: outcome.delivery_id, request_digest: outcome.request_digest, delivery_status: 'installed' }
      }
      if (outcome.reason === 'policy_off') {
        throw new BarLocalAdapterError('NETWORK_POLICY', 'Licence refresh over the internet is disabled by this Bar network policy. Import the signed grant file instead, or ask support to change the network policy.')
      }
      if (outcome.reason === 'not_owner_eligible') {
        throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only the signed-in local Bar owner can refresh the licence over the internet.')
      }
      throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Licence delivery needs the exact local Bar, authority and device scope.')
    },
    /** Nonsecret persisted outcome for the current scope, if any. */
    status() {
      const scope = validScope(deps.getScope())
      if (!scope) return null
      const resolved = resolveAttempt(scope)
      const prior = resolved.prior
      if (!prior) return null
      const state = loadState()
      const successes = Object.values(state.deliveries).filter(value => value && typeof value === 'object'
        && (value.base_delivery_id === resolved.baseId || value.delivery_id === resolved.baseId)
        && value.last_outcome === 'installed' && typeof value.last_success_at === 'string'
        && Number.isFinite(Date.parse(value.last_success_at)))
      const lastVerified = successes.map(value => String(value.last_success_at)).sort().at(-1) ?? null
      const last = typeof prior.last_attempt_at === 'string' ? Date.parse(prior.last_attempt_at) : NaN
      const success = typeof prior.last_success_at === 'string' ? Date.parse(prior.last_success_at) : NaN
      const due = prior.last_outcome === 'installed' ? success + ENTITLEMENT_DELIVERY_DAY_MS : last + ENTITLEMENT_DELIVERY_RETRY_MS
      return { ...prior, last_verified_success_at: lastVerified, next_eligible_attempt_at: Number.isFinite(due) ? new Date(due).toISOString() : null }
    }
  }
}
