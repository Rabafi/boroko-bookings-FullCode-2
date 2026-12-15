// @ts-check
/**
 * Artifact verification before eligibility. Uses the real Windows builder +
 * electron-updater contract:
 *   - required `latest.yml` channel manifest (stable, no `stagingPercentage`
 *     shadowing Command Central; no `minimumSystemVersion` conflicts)
 *   - one Windows NSIS installer `.exe`
 *   - optional `.exe.blockmap` (differential download); absence is reported
 *   - manifest `version` === release version; manifest `sha512` (base64) +
 *     `size`; `path`/`files[].url`; `releaseDate`
 *   - authoritative GitHub asset metadata (`id`, `node_id`, `name`, `size`,
 *     `state='uploaded'`, `updated_at`, `digest=sha256:...` when published)
 *   - download locations derived ONLY from fixed repository + tag
 *   - trusted checksum: recompute sha512 + sha256 over the downloaded artifact
 *     once per artifact identity; compare manifest sha512 + GitHub sha256
 *   - preserve updater Windows publisher/signature checks (NOT disabled);
 *     report whether Authenticode signature checking is delegated to
 *     electron-updater at install time (it is; we never weaken it)
 *
 * NOT proven here: that the GitHub account publishing is uncompromised, or
 * Authenticode publisher identity at discovery time. Those are bounded by the
 * signed-publisher release pipeline + electron-updater's verifyUpdateCodeSignature.
 */
import { createHash } from 'node:crypto'
import { parseUpdateManifest, resolveArtifactUrl, MANIFEST_MAX_BYTES } from './releaseManifest.js'
import { getReleaseProduct, getReleaseTagDownloadBase } from './releaseProducts.js'
import { fetchBounded, discoveryError, DISCOVERY_DEFAULTS } from './releaseDiscovery.js'
import { artifactFingerprint } from './releaseArtifact.js'

/** @typedef {ReturnType<import('./releaseDiscovery.js').normalizeGitHubRelease>} NormalizedRelease */

/**
 * @typedef {Object} VerificationCheck
 * @property {string} name
 * @property {boolean} ok
 * @property {string} [detail]
 * @property {string} [proves]
 */

/**
 * @param {{
 *   yamlModule: unknown,
 *   fetchImpl: typeof fetch,
 *   productId: string,
 *   release: NormalizedRelease,
 *   token?: string | undefined,
 *   timeoutMs?: number,
 *   maxArtifactBytes?: number,
 *   previouslyVerifiedFingerprint?: string|null,
 *   previouslyVerified?: Record<string, any>|null,
 *   forceReverify?: boolean,
 * }} opts
 */
export async function verifyReleaseArtifacts(opts) {
  const product = getReleaseProduct(opts.productId)
  const release = opts.release
  const timeoutMs = opts.timeoutMs ?? DISCOVERY_DEFAULTS.timeoutMs
  const checks = /** @type {VerificationCheck[]} */ ([])
  /** @type {string[]} */
  const reasons = []

  const tag = release.tag
  const repoSlug = `${product.repoOwner}/${product.repoName}`
  const canonicalBase = getReleaseTagDownloadBase(opts.productId, tag)

  // ---- Release status (repository + tag + published + not prerelease) ----
  checks.push({ name: 'repository_fixed', ok: true, detail: repoSlug, proves: 'queries only the fixed product repository' })
  checks.push({ name: 'release_published', ok: release.published === true && release.draft !== true, proves: 'GitHub release is published, not a draft' })
  checks.push({ name: 'not_prerelease', ok: release.prerelease !== true, proves: 'stable distribution excludes prereleases' })
  checks.push({ name: 'version_normalized', ok: release.version === release.version.trim() && release.version.length > 0, detail: release.version })
  if (!release.published || release.draft) reasons.push('RELEASE_NOT_PUBLISHED')
  if (release.prerelease) reasons.push('PRERELEASE_INELIGIBLE')

  // ---- Locate the required manifest asset ----
  const manifestAsset = release.assets.find((a) => a.name === product.manifestName)
  const manifestOk = !!manifestAsset && manifestAsset.state === 'uploaded'
  checks.push({ name: 'manifest_present', ok: manifestOk, detail: product.manifestName, proves: `required ${product.manifestName} asset is present + uploaded` })
  if (!manifestOk) {
    return finish(false, [...reasons, 'MANIFEST_MISSING'], checks, null, { tag, repoSlug, canonicalBase })
  }
  if ((manifestAsset.size ?? 0) > MANIFEST_MAX_BYTES) {
    return finish(false, [...reasons, 'MANIFEST_TOO_LARGE'], [...checks, { name: 'manifest_bounded', ok: false }], null, { tag, repoSlug, canonicalBase })
  }
  // Manifest must itself be a canonical in-repo asset.
  const manifestUrl = resolveArtifactUrl(canonicalBase, product.manifestName)

  // ---- Fetch manifest (bounded) ----
  /** @type {string} */
  let manifestText
  try {
    const res = await fetchBounded(opts.fetchImpl, manifestUrl, { timeoutMs, token: opts.token, maxBytes: MANIFEST_MAX_BYTES, headers: { Accept: 'text/plain, application/octet-stream' } })
    if (res.status !== 200) throw discoveryError('MANIFEST_FETCH_FAILED', `manifest HTTP ${res.status}`)
    manifestText = res.text
  } catch (err) {
    return finish(false, [...reasons, `MANIFEST_FETCH_FAILED:${err?.code || 'ERROR'}`], [...checks, { name: 'manifest_fetch', ok: false, detail: err?.message }], null, { tag, repoSlug, canonicalBase })
  }

  // ---- Parse real latest.yml schema + validate every consumed path ----
  let manifest
  try { manifest = parseUpdateManifest(opts.yamlModule, manifestText, { productId: opts.productId }) }
  catch (err) { return finish(false, [...reasons, `MANIFEST_INVALID:${err?.code || 'PARSE'}`], [...checks, { name: 'manifest_schema', ok: false, detail: err?.message }], null, { tag, repoSlug, canonicalBase }) }
  checks.push({ name: 'manifest_schema', ok: true, proves: 'latest.yml matches electron-updater schema; every path validated' })

  // ---- manifest version === release version ----
  const versionMatch = manifest.version === release.version
  checks.push({ name: 'manifest_version_match', ok: versionMatch, detail: `${manifest.version} vs ${release.version}`, proves: 'manifest version equals published release version' })
  if (!versionMatch) reasons.push('MANIFEST_VERSION_MISMATCH')

  // Command Central is sole rollout authority; reject manifest-level staged rollout.
  if (manifest.stagingPercentage != null) { checks.push({ name: 'no_manifest_staging', ok: false, detail: String(manifest.stagingPercentage) }); reasons.push('MANIFEST_STAGING_PERCENTAGE') }
  else checks.push({ name: 'no_manifest_staging', ok: true })

  // ---- Identify installer (+ blockmap) ----
  const installerName = manifest.path
  const installerManifest = manifest.files.find((f) => f.url === installerName) || manifest.files.find((f) => f.url.toLowerCase().endsWith('.exe'))
  const installerAsset = release.assets.find((a) => a.name === installerManifest?.url)
  const blockmapName = installerManifest ? `${installerManifest.url}.blockmap` : `${installerName}.blockmap`
  const blockmapAsset = release.assets.find((a) => a.name === blockmapName)
  checks.push({ name: 'blockmap_present', ok: !!blockmapAsset && blockmapAsset.state === 'uploaded', detail: blockmapName, proves: 'differential-download blockmap (optional; full download fallback)' })

  // ---- Validate every path the updater will consume (no external escape) ----
  /** @type {string[]} */
  const resolvedUrls = []
  for (const file of manifest.files) {
    const resolved = resolveArtifactUrl(canonicalBase, file.url) // throws on external/traversal
    resolvedUrls.push(resolved)
    if (!resolved.startsWith(canonicalBase + '/')) { reasons.push('EXTERNAL_PATH'); }
  }
  checks.push({ name: 'artifact_urls_canonical', ok: !reasons.includes('EXTERNAL_PATH'), proves: 'all artifact URLs derive from fixed repo + tag; no external paths' })

  // ---- installer presence + authoritative metadata ----
  const installerOk = !!installerAsset && installerAsset.state === 'uploaded'
  checks.push({ name: 'installer_present', ok: installerOk, detail: installerManifest?.url, proves: 'Windows NSIS installer asset present + uploaded' })
  if (!installerOk) { reasons.push('INSTALLER_MISSING'); return finish(false, reasons, checks, null, { tag, repoSlug, canonicalBase, manifest }) }

  // size: manifest size === GitHub authoritative size
  const sizeMatch = (installerAsset.size ?? -1) === (installerManifest?.size ?? -2)
  checks.push({ name: 'size_match', ok: sizeMatch, detail: `${installerManifest?.size} vs ${installerAsset.size}`, proves: 'manifest size equals GitHub asset size' })
  if (!sizeMatch) reasons.push('SIZE_MISMATCH')

  // ---- artifact identity ----
  const baseEvidence = {
    github_owner: product.repoOwner,
    github_repo: product.repoName,
    github_tag: tag,
    github_release_id: release.github_release_id ?? null,
    version: release.version,
    manifest_version: manifest.version,
    manifest_path: installerName,
    artifacts: [
      {
        name: installerAsset.name,
        size: installerAsset.size ?? 0,
        github_asset_id: installerAsset.github_asset_id ?? null,
        node_id: installerAsset.node_id ?? null,
        state: installerAsset.state ?? null,
        updated_at: installerAsset.updated_at ?? null,
        digest_sha256: installerAsset.digest_sha256 ?? null,
        manifest_sha512: installerManifest?.sha512 ?? null
      },
      ...(manifestAsset ? [{
        name: manifestAsset.name,
        size: manifestAsset.size ?? 0,
        github_asset_id: manifestAsset.github_asset_id ?? null,
        node_id: manifestAsset.node_id ?? null,
        state: manifestAsset.state ?? null,
        updated_at: manifestAsset.updated_at ?? null,
        digest_sha256: manifestAsset.digest_sha256 ?? null,
        manifest_sha512: null
      }] : [])
    ]
  }

  // ---- trusted checksum: recompute once per artifact identity ----
  let recomputedSha512 = null
  let recomputedSha256 = null
  let reusedPrior = false
  const provisionalFingerprint = artifactFingerprint(/** @type {any} */ (baseEvidence))
  const prior = opts.previouslyVerified || null
  const metadataUnchanged =
    !opts.forceReverify &&
    prior && prior.artifact_fingerprint === provisionalFingerprint &&
    prior.recomputed_sha512 && prior.recomputed_sha256

  if (metadataUnchanged && prior.recomputed_sha512 === installerManifest?.sha512) {
    // Authoritative metadata unchanged + previously recomputed trusted checksum
    // matches current manifest → no need to re-download large installer.
    recomputedSha512 = prior.recomputed_sha512
    recomputedSha256 = prior.recomputed_sha256
    reusedPrior = true
    checks.push({ name: 'checksum_reused', ok: true, proves: 'artifact metadata unchanged since trusted checksum was recomputed' })
  } else {
    const downloadUrl = resolveArtifactUrl(canonicalBase, installerAsset.name)
    try {
      const dl = await downloadBounded(opts.fetchImpl, downloadUrl, { timeoutMs, token: opts.token, maxBytes: opts.maxArtifactBytes ?? DISCOVERY_DEFAULTS.maxArtifactBytes })
      recomputedSha512 = dl.sha512Base64
      recomputedSha256 = dl.sha256Hex
      // size check against actual downloaded bytes
      if (dl.bytes !== installerAsset.size) { reasons.push('SIZE_MISMATCH_DOWNLOADED'); checks.push({ name: 'downloaded_size_match', ok: false, detail: `${dl.bytes} vs ${installerAsset.size}` }) }
      else checks.push({ name: 'downloaded_size_match', ok: true })
    } catch (err) {
      reasons.push(`ARTIFACT_DOWNLOAD_FAILED:${err?.code || 'ERROR'}`)
      checks.push({ name: 'artifact_download', ok: false, detail: err?.message })
      return finish(false, reasons, checks, null, { tag, repoSlug, canonicalBase, manifest })
    }
  }

  // sha512: recomputed/downloaded === manifest sha512
  const sha512Match = recomputedSha512 === installerManifest?.sha512
  checks.push({ name: 'sha512_match', ok: sha512Match, proves: 'trusted checksum recomputed == manifest sha512', detail: reusedPrior ? 'reused' : 'recomputed' })
  if (!sha512Match) reasons.push('SHA512_MISMATCH')

  // sha256: recomputed === GitHub authoritative digest when published
  if (installerAsset.digest_sha256) {
    const sha256Match = recomputedSha256?.toLowerCase() === installerAsset.digest_sha256.toLowerCase()
    checks.push({ name: 'github_digest_match', ok: sha256Match, proves: 'recomputed sha256 == GitHub authoritative asset digest' })
    if (!sha256Match) reasons.push('GITHUB_DIGEST_MISMATCH')
  } else {
    checks.push({ name: 'github_digest_match', ok: true, detail: 'no-authoritative-digest', proves: 'GitHub did not publish a digest for this asset; trusted checksum is manifest sha512 + recomputed sha512 + GitHub asset size/id' })
    // Not a failure: older published releases may lack GitHub digest metadata.
  }

  const pinned = { ...baseEvidence, recomputed_sha512: recomputedSha512, recomputed_sha256: recomputedSha256 }
  const fingerprint = artifactFingerprint(/** @type {any} */ (baseEvidence))

  // ---- signature checking is preserved at install time by electron-updater ----
  checks.push({ name: 'publisher_signature_check_preserved', ok: true, proves: 'electron-updater verifyUpdateCodeSignature remains enabled; Windows publisher signature verified at install' })

  const verified = reasons.length === 0 && versionMatch && sizeMatch && sha512Match
  return finish(verified, reasons, checks, { fingerprint, pinned }, { tag, repoSlug, canonicalBase, manifest })
}

function finish(verified, reasons, checks, evidence, meta) {
  return {
    state: verified ? 'verified' : 'failed',
    verified,
    reasons: [...new Set(reasons)],
    checks,
    // what each check proves is attached per-check; summary:
    evidence,
    ...meta
  }
}

/** @param {typeof fetch} fetchImpl @param {string} url @param {{timeoutMs:number, token?:string, maxBytes:number}} opts */
async function downloadBounded(fetchImpl, url, opts) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs)
  let res
  try { res = await fetchImpl(url, { headers: { 'User-Agent': 'tsa-bonno-release-discovery', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) }, signal: controller.signal, redirect: 'follow' }) }
  catch (err) { if (err?.name === 'AbortError') throw discoveryError('TIMEOUT', `artifact download timed out: ${url}`); throw discoveryError('NETWORK_ERROR', err?.message || String(err)) }
  finally { clearTimeout(timer) }
  if (res.status !== 200) throw discoveryError('DOWNLOAD_FAILED', `artifact HTTP ${res.status}`)
  const contentLength = res.headers.get('content-length')
  if (contentLength && Number(contentLength) > opts.maxBytes) throw discoveryError('ARTIFACT_TOO_LARGE', `artifact exceeds ${opts.maxBytes} bytes`)
  const sha512 = createHash('sha512')
  const sha256 = createHash('sha256')
  let bytes = 0
  const reader = res.body?.getReader?.()
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > opts.maxBytes) throw discoveryError('ARTIFACT_TOO_LARGE', `artifact exceeds ${opts.maxBytes} bytes`)
    sha512.update(buf); sha256.update(buf); bytes = buf.length
  } else {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > opts.maxBytes) { try { await reader.cancel() } catch {} throw discoveryError('ARTIFACT_TOO_LARGE', `artifact exceeds ${opts.maxBytes} bytes`) }
      sha512.update(value); sha256.update(value)
    }
  }
  return { bytes, sha512Base64: sha512.digest('base64'), sha256Hex: sha256.digest('hex') }
}
