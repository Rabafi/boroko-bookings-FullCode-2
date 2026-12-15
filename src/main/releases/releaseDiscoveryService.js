// @ts-check
/**
 * Discovery + reconciliation service. Shared logic reused by:
 *   - the unattended scheduled job (scripts/release-discovery.mjs, CI runtime)
 *   - the authorized Command Central "Check for releases" action (Electron main)
 *
 * Discovery only registers and verifies DRAFTS. It never sets force_update,
 * never starts a rollout, never changes operator state. One draft per
 * product+version under a DB-enforced unique key; concurrent scheduler+manual
 * runs reconcile atomically server-side.
 */
import { RELEASE_PRODUCT_IDS, normalizeReleaseProductId, getReleaseProduct } from '../../shared/releases/releaseProducts.js'
import { isStableReleaseVersion } from '../../shared/releases/releaseVersion.js'
import { listRecentPublishedReleases, findReleaseByTagOrVersion, discoveryError } from '../../shared/releases/releaseDiscovery.js'
import { verifyReleaseArtifacts } from '../../shared/releases/releaseVerification.js'

/** @typedef {{ rpc: (name:string, params:Record<string,unknown>) => Promise<{data:unknown, error:any}> }} RpcClient */

/**
 * @param {{
 *   db: RpcClient,
 *   yamlModule: unknown,
 *   fetchImpl?: typeof fetch,
 *   token?: string,
 *   productIds?: string[],
 *   tagOrVersion?: string,       // exact tag/version lookup for older releases
 *   actorKind?: 'user'|'job'|'service',
 *   actorId?: string,            // authenticated user id OR scheduler job identity
 *   operationId?: string,        // stable id for retry safety
 *   now?: () => number,
 *   listOpts?: { perPage?:number, maxPages?:number, maxReleases?:number, timeoutMs?:number },
 * }} opts
 */
export async function runReleaseDiscovery(opts) {
  const products = (opts.productIds && opts.productIds.length ? opts.productIds : [...RELEASE_PRODUCT_IDS]).map(normalizeReleaseProductId)
  const actorKind = opts.actorKind ?? 'job'
  const actorId = (opts.actorId || 'release-discovery').trim() || 'release-discovery'
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  const now = opts.now ?? (() => Date.now())

  // Per-product independent feeds: one product's failure never blocks another.
  const settled = await Promise.allSettled(products.map((productId) =>
    runProductDiscovery({ ...opts, productId, products, actorKind, actorId, fetchImpl, now })
  ))

  /** @type {Array<Record<string, unknown>>} */
  const results = []
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') results.push(s.value)
    else results.push({ product_id: products[i], ok: false, error: serializeError(s.reason) })
  })
  return { ok: results.every((r) => r.ok === true), results }
}

/** @param {any} opts */
async function runProductDiscovery(opts) {
  const { db, productId, fetchImpl, token, actorKind, actorId, now, operationId } = opts
  const product = getReleaseProduct(productId)
  const startedAt = new Date(now()).toISOString()

  // Record last attempt FIRST so an operator sees the attempt even on failure.
  await safeRecordCheck(db, { product_id: productId, phase: 'attempt', at: startedAt, actor_kind: actorKind, actor_id: actorId, run_id: operationId ?? null })

  try {
    /** @type {ReturnType<typeof listRecentPublishedReleases> extends Promise<infer R> ? R : never[]} */
    let releases
    if (opts.tagOrVersion && opts.tagOrVersion.trim()) {
      const one = await findReleaseByTagOrVersion({ fetchImpl, productId, tagOrVersion: opts.tagOrVersion, token })
      releases = [one]
    } else {
      releases = await listRecentPublishedReleases({ fetchImpl, productId, token, ...(opts.listOpts || {}) })
    }

    // prior verified evidence per version to avoid re-downloading unchanged large installers
    const existingByVersion = await loadExistingEvidence(db, productId)

    const skipped = { prerelease: 0, ineligible: 0, malformed: 0 }
    /** @type {Array<Record<string, unknown>>} */
    const reconciled = []
    /** @type {Array<Record<string, unknown>>} */
    const failed = []

    // Reconcile sequentially per product (deterministic); products run in parallel.
    for (const release of releases) {
      if (release.draft) { skipped.malformed++; continue }       // exclude drafts
      if (release.prerelease || !isStableReleaseVersion(release.version)) { skipped.prerelease++; continue } // ineligible for stable
      let verification
      try {
        verification = await verifyReleaseArtifacts({
          yamlModule: opts.yamlModule,
          fetchImpl, productId, release, token,
          // reuse prior trusted checksum when authoritative metadata unchanged; never bypass verification
          previouslyVerifiedFingerprint: existingByVersion.get(release.version)?.artifact_fingerprint ?? null,
          previouslyVerified: existingByVersion.get(release.version) ?? null,
        })
      } catch (err) {
        verification = { state: 'failed', verified: false, reasons: [`VERIFICATION_ERROR:${(/** @type {any} */ (err))?.code || 'ERROR'}`], checks: [], message: (/** @type {any} */ (err))?.message }
      }
      try {
        const { data, error } = await db.rpc('app_release_discovery_reconcile', {
          p_product_id: productId,
          p_release: releaseForRpc(release, product),
          p_verification: verificationForRpc(verification),
          p_actor_kind: actorKind,
          p_actor_id: actorId,
          p_operation_id: operationId ? `${operationId}:${productId}:${release.version}` : null
        })
        if (error) throw new Error(error.message || String(error))
        // a STRUCTURED { ok:false } backend rejection is a FAILURE, not a silent success
        if (data && typeof data === 'object' && /** @type {any} */ (data).ok === false) {
          throw new Error(/** @type {any} */ (data).error || /** @type {any} */ (data).code || 'reconciliation rejected by backend')
        }
        reconciled.push(/** @type {any} */ (data) || { ok: true })
      } catch (err) {
        failed.push({ version: release.version, tag: release.tag, error: serializeError(err) })
      }
    }

    const result = {
      product_id: productId,
      repo: `${product.repoOwner}/${product.repoName}`,
      ok: failed.length === 0,
      checked_at: new Date(now()).toISOString(),
      releases_seen: releases.length,
      reconciled: reconciled.length,
      failed,
      skipped,
      verification_state: 'per-release in verification jsonb'
    }
    // last successful check recorded ONLY when no reconciliation failed
    await safeRecordCheck(db, { product_id: productId, phase: failed.length === 0 ? 'success' : 'failure', at: result.checked_at, actor_kind: actorKind, actor_id: actorId, run_id: operationId ?? null, release_count: reconciled.length, error: failed.length ? { message: 'one or more releases failed reconciliation', failed } : null, detail: { releases_seen: releases.length, skipped, failed: failed.length } })
    return result
  } catch (err) {
    const serialized = serializeError(err)
    await safeRecordCheck(db, { product_id: productId, phase: 'failure', at: new Date(now()).toISOString(), actor_kind: actorKind, actor_id: actorId, run_id: operationId ?? null, error: serialized })
    return { product_id: productId, ok: false, error: serialized, checked_at: new Date(now()).toISOString() }
  }
}

/** @param {any} release @param {any} product */
function releaseForRpc(release, product) {
  return {
    // server independently validates these against the canonical per-product repo
    github_owner: product.repoOwner,
    github_repo: product.repoName,
    github_release_id: release.github_release_id ?? null,
    node_id: release.node_id ?? null,
    tag: release.tag,
    version: release.version,
    name: release.name ?? null,
    published_at: release.published_at,
    release_status: release.draft ? 'draft' : (release.published ? 'published' : 'unpublished'),
    prerelease: release.prerelease === true,
    html_url: release.html_url ?? null,
    release_notes: typeof release.release_notes === 'string' ? release.release_notes.slice(0, 200000) : '',
    assets: release.assets
  }
}

/** @param {any} verification */
function verificationForRpc(verification) {
  return {
    state: verification?.verified === true ? 'verified' : 'failed',
    verified: verification?.verified === true,
    reasons: Array.isArray(verification?.reasons) ? verification.reasons.slice(0, 100) : [],
    checks: Array.isArray(verification?.checks) ? verification.checks.slice(0, 100) : [],
    artifact_fingerprint: verification?.evidence?.fingerprint ?? null,
    pinned: verification?.evidence?.pinned ?? null,
    tag: verification?.tag ?? null,
    repo: verification?.repoSlug ?? null,
    canonical_base: verification?.canonicalBase ?? null,
    manifest_version: verification?.manifest?.version ?? null,
    checked_at: new Date().toISOString()
  }
}

/** @param {RpcClient} db @param {string} productId @returns {Promise<Map<string, any>>} */
async function loadExistingEvidence(db, productId) {
  const map = new Map()
  try {
    const { data, error } = await db.rpc('app_get_product_releases', { p_product_id: productId })
    if (!error && Array.isArray(data)) {
      for (const r of data) {
        if (!r || !r.version) continue
        map.set(r.version, {
          artifact_fingerprint: r.artifact_fingerprint ?? null,
          recomputed_sha512: r.trusted_sha512 ?? null,
          recomputed_sha256: r.trusted_sha256 ?? null,
          verification_state: r.verification_state ?? null
        })
      }
    }
  } catch { /* prior evidence optional; verification still re-runs */ }
  return map
}

/** @param {RpcClient} db @param {Record<string, unknown>} payload */
async function safeRecordCheck(db, payload) {
  try {
    await db.rpc('app_release_record_discovery_check', {
      p_product_id: payload.product_id ?? null,
      p_phase: payload.phase ?? null,
      p_at: payload.at ?? new Date().toISOString(),
      p_actor_kind: payload.actor_kind ?? 'job',
      p_actor_id: payload.actor_id ?? 'release-discovery',
      p_run_id: payload.run_id ?? null,
      p_release_count: payload.release_count ?? 0,
      p_error: payload.error ?? null,
      p_detail: payload.detail ?? null
    })
  } catch { /* check-state must not break reconciliation */ }
}

/** @param {unknown} err */
function serializeError(err) {
  if (err && typeof err === 'object') {
    return {
      message: /** @type {any} */ (err).message || String(err),
      code: /** @type {any} */ (err).code || null,
      retryable: /** @type {any} */ (err).retryable === true,
      retryAfterMs: /** @type {any} */ (err).retryAfterMs ?? null,
      detail: /** @type {any} */ (err).detail ?? null
    }
  }
  return { message: String(err), code: null, retryable: false }
}

export { discoveryError }
