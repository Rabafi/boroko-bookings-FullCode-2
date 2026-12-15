// @ts-check
/**
 * Gated updater. Replaces the boolean Command Central gate with a per-release
 * authorization bound to a SPECIFIC product + version + artifact identity,
 * enforced on startup, periodic + manual checks, download, install, and
 * automatic install-on-quit, and re-validated before download and before
 * install (including cached downloads).
 *
 * Guarantees:
 *   - A check for GitHub-latest B can never be offered/downloaded/installed
 *     under authorization for A. We pin electron-updater to A's canonical
 *     tag download base and reject any result whose version/artifact doesn't
 *     exactly match the authorization.
 *   - Command Central `stagingPercentage`/latest-feed shadowing is disabled;
 *     Command Central is the sole rollout authority (isUserWithinRollout=true),
 *     and the server already applied deterministic cohort selection.
 *   - No unrestricted-GitHub fallback. On gate outage we report
 *     `GATE_UNAVAILABLE`, keep the running app intact, and defer the update.
 *   - electron-updater's own Windows publisher/signature verification is never
 *     disabled; we only add stricter pre/post checks.
 */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { RELEASE_PRODUCTS, isReleaseProduct } from '../../shared/releases/releaseProducts.js'

const require = createRequire(import.meta.url)
const { resolveFiles, findFile } = require('electron-updater/out/providers/Provider.js')
const { newBaseUrl } = require('electron-updater/out/util.js')
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { normalizeReleaseVersion, isStableReleaseVersion } from '../../shared/releases/releaseVersion.js'
import { launchGatedInstall } from './safeInstall.js'

/** @typedef {{
 *   ok:boolean, authorized:boolean, product_id?:string, version?:string|null,
 *   channel?:string, rollout_pct?:number, cohort_bucket?:number|null,
 *   artifact?: { name?:string, size?:number|null, sha512?:string|null, sha256?:string|null, fingerprint?:string|null },
 *   github?: { owner?:string, repo?:string, tag?:string, release_id?:number|null },
 *   canonical_base?:string|null, error?:string|null, reason?:string|null
 * }} ReleaseAuthorization */

/** Structured updater error. @param {string} code @param {string} message */
function updaterError(code, message) { const e = /** @type {Error & {code:string}} */ (new Error(message)); e.code = code; return e }

/**
 * @param {{
 *   autoUpdater:any, app:any, db:any, productId:string,
 *   isCloudWorkspaceActive:()=>boolean, installationId:string,
 *   logger?:{info:Function,warn:Function,error:Function},
 *   now?:()=>number,
 * }} deps
 */
export function createGatedUpdater(deps) {
  const { autoUpdater, app, db, productId, isCloudWorkspaceActive, installationId, logger = console, now = () => Date.now(), electronAutoUpdater = null } = deps

  // Command Central decides cohort; disable electron-updater's own staged rollout.
  try { autoUpdater.isUserWithinRollout = async () => true } catch {}
  try { autoUpdater.allowPrerelease = false } catch {}
  try { autoUpdater.allowDowngrade = false } catch {}
  try { autoUpdater.channel = 'latest' } catch {}
  try { autoUpdater.autoDownload = false } catch {}
  // We revalidate eligibility ourselves before install; disable electron-updater's
  // un-gated auto-install-on-quit and apply the same policy in our own hook.
  try { autoUpdater.autoInstallOnAppQuit = false } catch {}

  /** @type {ReleaseAuthorization|null} */
  let lastAuthorization = null
  /** @type {{ version:string, name:string, path:string, sha512:string|null, sha256:string|null, size:number|null }|null} */
  let downloaded = null
  let installAttempted = false

  /** @returns {Promise<ReleaseAuthorization>} */
  async function getAuthorization() {
    if (!isCloudWorkspaceActive()) return { ok: true, authorized: false, reason: 'cloud workspace not active' }
    let currentVersion
    try { currentVersion = app.getVersion() } catch { currentVersion = '0.0.0' }
    try {
      const res = await db.checkReleaseAuthorization(productId, currentVersion, installationId)
      if (!res || res.ok !== true) return { ok: false, authorized: false, error: res?.error || 'update eligibility could not be checked', reason: res?.reason || 'gate_error' }
      return res
    } catch (err) {
      const e = /** @type {any} */ (err)
      logger.warn?.('[Updater] eligibility check failed', e?.message || err)
      return { ok: false, authorized: false, error: `update eligibility could not be checked: ${e?.message || String(err)}`, reason: 'gate_outage' }
    }
  }

  /** @param {ReleaseAuthorization} auth */
  function pinFeed(auth) {
    const base = auth.canonical_base
    if (!base) throw updaterError('GATE_UNAVAILABLE', 'authorization is missing a canonical artifact base')
    // generic provider reading the APPROVED tag's latest.yml, pinned to that tag
    autoUpdater.setFeedURL({ provider: 'generic', url: base })
  }

  /** Reject any result not exactly matching authorization. @param {any} updateInfo @param {ReleaseAuthorization} auth */
  function verifyUpdateInfoMatches(updateInfo, auth) {
    if (!updateInfo || typeof updateInfo !== 'object') throw updaterError('REJECTED', 'no update info')
    const version = normalizeReleaseVersion(updateInfo.version)
    if (!version || !isStableReleaseVersion(version)) throw updaterError('REJECTED_VERSION', `update version is not stable semver: ${updateInfo.version}`)
    if (version !== auth.version) throw updaterError('REJECTED_VERSION', `update version ${version} != authorized ${auth.version}`)
    if (updateInfo.tag != null && auth.github?.tag && String(updateInfo.tag) !== String(auth.github.tag)) throw updaterError('REJECTED_TAG', `update tag ${updateInfo.tag} != authorized ${auth.github.tag}`)
    // Command Central already applied cohort; a manifest-level stagingPercentage must not shadow it.
    if (updateInfo.stagingPercentage != null) throw updaterError('REJECTED_STAGING', 'manifest stagingPercentage is not allowed; Command Central is sole rollout authority')

    const files = Array.isArray(updateInfo.files) ? updateInfo.files : []
    const approvedName = auth.artifact?.name
    if (!approvedName) throw updaterError('REJECTED_ARTIFACT', 'authorization has no approved artifact')
    assertSafeAssetName(approvedName)

    // authorization must match THIS product + a verified approved artifact
    if (auth.ok !== true || auth.authorized !== true) throw updaterError('REJECTED', 'not authorized')
    if (auth.product_id != null && auth.product_id !== productId) throw updaterError('REJECTED_PRODUCT', `authorization product ${auth.product_id} != ${productId}`)
    if (!isReleaseProduct(productId)) throw updaterError('REJECTED_PRODUCT', `unknown product ${productId}`)
    // valid approval evidence: approved name + size + checksum + fingerprint
    if (auth.artifact?.size == null) throw updaterError('REJECTED_SIZE', 'approved artifact has no size')
    if (!auth.artifact?.sha512) throw updaterError('REJECTED_CHECKSUM', 'approved artifact has no checksum')
    if (!auth.artifact?.fingerprint) throw updaterError('REJECTED_ARTIFACT', 'approved artifact has no fingerprint')

    // ---- validate ORIGINAL manifest asset values BEFORE reducing/normalizing ----
    for (const /** @type {any} */ f of files) {
      assertSafeAssetName(String(f?.url ?? ''))
    }
    // no manifest-level packages / staging
    if (updateInfo.packages != null) throw updaterError('REJECTED_ARTIFACT', 'manifest packages not allowed')
    if (updateInfo.stagingPercentage != null) throw updaterError('REJECTED_STAGING', 'manifest stagingPercentage is not allowed; Command Central is sole rollout authority')

    // EXACTLY ONE Windows installer == approved name (no second exe for NSIS findFile)
    const exes = files.filter((/** @type {any} */ f) => String(f?.url ?? '').toLowerCase().endsWith('.exe'))
    if (exes.length !== 1) throw updaterError('REJECTED_ARTIFACT', `manifest must contain exactly one Windows installer; found ${exes.length}`)
    const match = exes[0]
    if (String(match.url ?? '') !== approvedName) throw updaterError('REJECTED_ARTIFACT', `approved artifact ${approvedName} not in update files (original asset value differs)`)
    // checksum + size binding (required, not optional)
    if (match.size == null) throw updaterError('REJECTED_SIZE', 'artifact has no size to bind to authorization')
    if (match.sha512 == null || match.sha512 === '') throw updaterError('REJECTED_CHECKSUM', 'artifact has no sha512 to bind to authorization')
    if (match.sha512 !== auth.artifact.sha512) throw updaterError('REJECTED_CHECKSUM', 'artifact sha512 does not match authorization')
    if (Number(match.size) !== Number(auth.artifact.size)) throw updaterError('REJECTED_SIZE', 'artifact size does not match authorization')

    // ---- derive canonical base from allowlisted product repo + EXACT approved tag; not blindly trust auth ----
    const canonicalBase = canonicalTagBase(auth, productId, approvedName)

    // ---- compare installer ACTUALLY SELECTED by installed provider + NSIS selection to exact expected canonical URL ----
    // resolveFiles is the installed electron-updater resolver; findFile is the NSIS selection.
    const resolved = resolveFiles(updateInfo, newBaseUrl(canonicalBase + '/'))
    // every consumed artifact must resolve under canonical tag root
    for (const r of resolved) {
      const u = r.url.toString()
      if (!u.startsWith(canonicalBase + '/')) throw updaterError('REJECTED_ARTIFACT', `artifact escapes canonical tag: ${u}`)
      // `info.url` original preserved; no external redirect in MANIFEST (GitHub delivery redirect happens at download, not here)
      assertSafeAssetName(String(r.info?.url ?? ''))
    }
    const selected = findFile(resolved, 'exe')
    const expectedCanonicalUrl = canonicalAssetUrl(canonicalBase, approvedName)
    if (selected.url.toString() !== expectedCanonicalUrl) throw updaterError('REJECTED_ARTIFACT', `electron would download ${selected.url} != approved ${expectedCanonicalUrl}`)
    if (String(selected.info?.url ?? '') !== approvedName) throw updaterError('REJECTED_ARTIFACT', `selected original asset ${selected.info?.url} != approved ${approvedName}`)
    // selected checksum/size == approved
    if (selected.info?.sha512 !== auth.artifact.sha512) throw updaterError('REJECTED_CHECKSUM', 'selected artifact sha512 != approved')
    if (selected.info?.size == null || Number(selected.info.size) !== Number(auth.artifact.size)) throw updaterError('REJECTED_SIZE', 'selected artifact size != approved')
    return match
  }

  /** canonical tag download base derived from allowlisted product + exact tag. @param {ReleaseAuthorization} auth @param {string} productId @param {string} approvedName */
  function canonicalTagBase(auth, productId, approvedName) {
    const product = RELEASE_PRODUCTS[/** @type {any} */ (productId)]
    const owner = auth.github?.owner, repo = auth.github?.repo, tag = auth.github?.tag
    if (!product || owner !== product.repoOwner || repo !== product.repoName) throw updaterError('REJECTED_REPOSITORY', `wrong repository ${owner}/${repo} for product ${productId}`)
    if (typeof tag !== 'string' || !tag || tag.length > 256) throw updaterError('REJECTED_TAG', 'invalid tag')
    if (/[\\/]/.test(tag) || tag.includes('..') || /[?#]/.test(tag) || tag.includes('\u0000')) throw updaterError('REJECTED_TAG', `unsafe tag ${tag}`)
    if (/%(2f|5c|2e)/i.test(tag)) throw updaterError('REJECTED_TAG', `encoded traversal in tag ${tag}`)
    const base = `https://github.com/${product.repoOwner}/${product.repoName}/releases/download/${encodeURIComponent(tag)}`
    // server canonical_base must match derived
    if (auth.canonical_base != null && auth.canonical_base !== base) throw updaterError('REJECTED_TAG', `canonical_base mismatch: ${auth.canonical_base} != ${base}`)
    void approvedName
    return base
  }

  /** @param {string} base @param {string} name */
  function canonicalAssetUrl(base, name) { return new URL(name, base + '/').toString() }

  /** permitted canonical asset name format; reject nested/absolute/traversal/encoded/query/etc. @param {string} name */
  function assertSafeAssetName(name) {
    const original = name
    if (!name || name.length > 512) throw updaterError('REJECTED_ARTIFACT', 'empty/too-long asset name')
    if (name !== name.trim()) throw updaterError('REJECTED_ARTIFACT', `asset name has whitespace padding: ${name}`)
    // original value BEFORE any reduction
    if (name.includes('/') || name.includes('\\')) throw updaterError('REJECTED_ARTIFACT', `nested/absolute path rejected: ${name}`)
    if (name.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(name)) throw updaterError('REJECTED_ARTIFACT', `scheme/protocol-relative URL rejected: ${name}`)
    if (name.includes('..')) throw updaterError('REJECTED_ARTIFACT', `traversal rejected: ${name}`)
    if (name.includes('?') || name.includes('#')) throw updaterError('REJECTED_ARTIFACT', `query/fragment rejected: ${name}`)
    if (/[\u0000-\u001f\u007f]/.test(name)) throw updaterError('REJECTED_ARTIFACT', 'control chars rejected')
    if (/\s/.test(name)) throw updaterError('REJECTED_ARTIFACT', `whitespace rejected: ${name}`)
    // encoded separators / traversal / percent
    if (/%(2f|5c|2e|25|00|3f|23|2f|5c)/i.test(name)) throw updaterError('REJECTED_ARTIFACT', `encoded separator/traversal rejected: ${name}`)
    if (/%[0-9a-f]{2}/i.test(name)) throw updaterError('REJECTED_ARTIFACT', `percent-encoded rejected: ${name}`)
    // decode + recheck
    let decoded = name
    try { decoded = decodeURIComponent(name) } catch { throw updaterError('REJECTED_ARTIFACT', `bad percent-encoding: ${name}`) }
    if (decoded !== original) throw updaterError('REJECTED_ARTIFACT', `percent-encoded rejected: ${name}`)
    // permitted canonical asset name format
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw updaterError('REJECTED_ARTIFACT', `unsafe asset name format: ${name}`)
    if (name === '.' || name === '..') throw updaterError('REJECTED_ARTIFACT', 'dot name rejected')
  }

  /** @param {string} url */
  function assetBaseName(url) { return url.replace(/ /g, '-').split('/').filter(Boolean).pop() || '' }

  // ---- serialize gated operations on shared autoUpdater/lastAuthorization ----
  // overlapping startup/periodic/manual/download requests cannot repin feed
  // between verification and use.
  let chain = Promise.resolve()
  /** @template T @param {()=>Promise<T>} fn @returns {Promise<T>} */
  function serialize(fn) { const p = chain.then(fn, fn); chain = p.then(() => {}, () => {}); return p }

  async function checkForUpdates() {
    return serialize(checkForUpdatesInner)
  }

  async function checkForUpdatesInner() {
    if (!isCloudWorkspaceActive()) return { success: true, updateAvailable: false, deferred: true, reason: 'cloud workspace not active' }
    let auth
    try { auth = await getAuthorization() } catch (err) { return { success: false, code: 'GATE_UNAVAILABLE', error: err?.message || String(err), updateAvailable: false } }
    if (!auth.ok) return { success: false, code: 'GATE_UNAVAILABLE', error: auth.error || 'update eligibility could not be checked', updateAvailable: false }
    if (!auth.authorized) { lastAuthorization = null; downloaded = null; return { success: true, updateAvailable: false, deferred: true, reason: auth.reason || 'not authorized', updateState: 'no authorized update' } }

    lastAuthorization = auth
    try { pinFeed(auth) } catch (err) { return { success: false, code: err.code || 'GATE_UNAVAILABLE', error: err.message, updateAvailable: false } }

    let result
    try { result = await autoUpdater.checkForUpdates() }
    catch (err) { return { success: false, code: 'CHECK_FAILED', error: err?.message || String(err), updateAvailable: false } }

    const info = result?.updateInfo
    // electron-updater's own decision must agree: do not report update available when it didn't.
    if (result?.isUpdateAvailable !== true) {
      lastAuthorization = null; downloaded = null
      return { success: false, code: 'NOT_UPDATE_AVAILABLE', error: 'updater did not mark update available', updateAvailable: false }
    }
    try {
      verifyUpdateInfoMatches(info, auth)
    } catch (err) {
      // Rejected result: nothing shown/downloaded/installed under this authorization.
      lastAuthorization = null; downloaded = null
      logger.warn?.('[Updater] rejected update result', err.message)
      return { success: false, code: err.code || 'REJECTED', error: err.message, updateAvailable: false }
    }
    return { success: true, updateAvailable: true, version: auth.version, authorizedVersion: auth.version, artifact: auth.artifact ?? null, updateInfo: info }
  }

  async function downloadUpdate() {
    return serialize(downloadUpdateInner)
  }

  async function downloadUpdateInner() {
    if (!isCloudWorkspaceActive()) return { success: false, error: 'cloud workspace not active', deferred: true }
    // Re-validate eligibility immediately before download.
    const auth = await getAuthorization()
    if (!auth.ok) return { success: false, code: 'GATE_UNAVAILABLE', error: auth.error || 'update eligibility could not be checked' }
    if (!auth.authorized || !auth.version) { lastAuthorization = null; return { success: false, code: 'NOT_AUTHORIZED', error: auth.reason || 'not authorized', updateAvailable: false } }

    // A pause/retire between check and download invalidates; require a fresh check.
    if (lastAuthorization && lastAuthorization.version !== auth.version) { lastAuthorization = null; return { success: false, code: 'STALE_AUTHORIZATION', error: 'authorization changed; re-check for updates' } }
    lastAuthorization = auth

    // Re-pin + re-verify the provider result still matches authorization before downloading.
    try { pinFeed(auth) } catch (err) { return { success: false, code: err.code || 'GATE_UNAVAILABLE', error: err.message } }
    let recheck
    try { recheck = await autoUpdater.checkForUpdates() } catch (err) { return { success: false, code: 'CHECK_FAILED', error: err?.message || String(err) } }
    if (recheck?.isUpdateAvailable !== true) { lastAuthorization = null; return { success: false, code: 'NOT_UPDATE_AVAILABLE', error: 'updater did not mark update available' } }
    try { verifyUpdateInfoMatches(recheck?.updateInfo, auth) }
    catch (err) { lastAuthorization = null; return { success: false, code: err.code || 'REJECTED', error: err.message } }

    /** @type {string[]} */
    let paths = []
    try { paths = await autoUpdater.downloadUpdate() }
    catch (err) { return { success: false, code: 'DOWNLOAD_FAILED', error: err?.message || String(err) } }

    // Verify the downloaded artifact against trusted checksum + size.
    try {
      downloaded = await verifyDownloadedArtifact(paths, auth)
    } catch (err) {
      downloaded = null
      return { success: false, code: err.code || 'ARTIFACT_INVALID', error: err.message }
    }

    // Revalidate eligibility after download (pause/retire/artifact-change race).
    const post = await getAuthorization()
    if (!post.ok) { downloaded = null; return { success: false, code: 'GATE_UNAVAILABLE', error: post.error || 'update eligibility could not be checked' } }
    if (!post.authorized || post.version !== auth.version || artifactChanged(post.artifact, auth.artifact)) {
      downloaded = null; lastAuthorization = null
      return { success: false, code: 'AUTHORIZATION_REVOKED', error: 'authorization changed during download; update deferred' }
    }
    lastAuthorization = post
    return { success: true, downloaded: [...paths], artifact: downloaded }
  }

  async function revalidateForInstall() {
    if (!isCloudWorkspaceActive()) return { success: false, error: 'cloud workspace not active', deferred: true }
    if (!downloaded) return { success: false, code: 'NOT_DOWNLOADED', error: 'no verified downloaded artifact' }
    const auth = await getAuthorization()
    if (!auth.ok) return { success: false, code: 'GATE_UNAVAILABLE', error: auth.error || 'update eligibility could not be checked' }
    if (!auth.authorized) { downloaded = null; return { success: false, code: 'NOT_AUTHORIZED', error: auth.reason || 'not authorized' } }
    if (auth.version !== downloaded.version) { downloaded = null; return { success: false, code: 'AUTHORIZATION_REVOKED', error: 'approved version changed; update deferred' } }
    if (artifactChanged(auth.artifact, { name: downloaded.name, size: downloaded.size, sha512: downloaded.sha512, sha256: downloaded.sha256, fingerprint: null })) {
      downloaded = null; return { success: false, code: 'AUTHORIZATION_REVOKED', error: 'approved artifact changed; update deferred' }
    }
    // cached-file revalidation: recompute checksum of the file on disk NOW.
    try { await verifyFileAgainstAuthorization(downloaded.path, auth, downloaded.name) }
    catch (err) { downloaded = null; return { success: false, code: err.code || 'ARTIFACT_INVALID', error: err.message } }
    return { success: true, artifact: downloaded, authorization: auth }
  }

  // at-most-once guard across explicit + auto-quit + retry; no duplicate installer launches
  let launching = false

  /** @param {boolean} isSilent @param {boolean} isForceRunAfter */
  async function gatedLaunch(isSilent, isForceRunAfter) {
    if (launching || installAttempted) return { launched: false, success: false, alreadyAttempted: true, code: 'INSTALL_ALREADY_ATTEMPTED' }
    launching = true
    try {
      const revalidated = await revalidateForInstall()
      if (!revalidated.success) return { launched: false, success: false, ...revalidated }
      // verify the file ELECTRON WILL OPEN (installerPath) == the file the wrapper hashed
      try {
        const installerPath = autoUpdater.installerPath || downloaded?.path
        if (!installerPath) return { launched: false, success: false, code: 'NOT_DOWNLOADED', error: 'no installer file for electron to open' }
        const auth = revalidated.authorization
        await verifyFileAgainstAuthorization(installerPath, auth, downloaded?.name || '')
        if (downloaded && downloaded.path && installerPath !== downloaded.path) {
          // electron selected a different cached file than we hashed; re-hash + require identical bytes
          const a = await hashFile(downloaded.path); const b = await hashFile(installerPath)
          if (a.sha512Base64 !== b.sha512Base64 || a.size !== b.size) return { launched: false, success: false, code: 'ARTIFACT_INVALID', error: 'installer path electron will open differs from verified file' }
        }
      } catch (err) { return { launched: false, success: false, code: 'ARTIFACT_INVALID', error: err?.message || String(err) } }
      // verify file Electron will open == file we hashed
      const launch = await launchGatedInstall({ autoUpdater, app, electronAutoUpdater, isSilent, isForceRunAfter, logger })
      if (!launch.success) return { launched: launch.launched, success: false, code: 'INSTALLER_LAUNCH_FAILED', ...launch }
      // "launched/handoff" is NOT proof installation completed.
      installAttempted = true
      return { launched: true, success: true, installed: false, note: 'installer handoff requested; not confirmed complete', ...launch }
    } finally { launching = false }
  }

  async function installUpdate() {
    const r = await gatedLaunch(false, true)
    if (!r.success) { return { success: false, ...r, retryable: true, appRemainsUsable: true } }
    // explicit install: quit so installer can run; will-quit hook is guarded.
    try { app?.quit?.() } catch {}
    return { success: true, launched: true, installed: false, note: 'installer handoff requested; quitting to install; not confirmed complete' }
  }

  /** automatic install-on-quit uses the SAME policy. Returns whether a gated install was attempted. */
  async function installOnQuit() {
    const r = await gatedLaunch(true, false)
    if (!r.success) { logger.warn?.('[Updater] auto install-on-quit deferred', r.error || r.signal || r.code); return { attempted: false, success: false, ...r } }
    return { attempted: true, success: true, installed: false, ...r }
  }

  // ---- downloaded artifact verification ----
  /** @param {string[]} paths @param {ReleaseAuthorization} auth */
  async function verifyDownloadedArtifact(paths, auth) {
    const approvedName = auth.artifact?.name || ''
    const installer = (paths || []).find((p) => baseName(p) === approvedName) || (paths || []).find((p) => p.toLowerCase().endsWith('.exe'))
    if (!installer) throw updaterError('ARTIFACT_INVALID', `downloaded artifacts do not include approved ${approvedName}`)
    await verifyFileAgainstAuthorization(installer, auth, approvedName)
    return { version: auth.version || '', name: approvedName, path: installer, sha512: auth.artifact?.sha512 ?? null, sha256: auth.artifact?.sha256 ?? null, size: auth.artifact?.size ?? null }
  }

  /** @param {string} filePath @param {ReleaseAuthorization} auth @param {string} name */
  async function verifyFileAgainstAuthorization(filePath, auth, name) {
    const { sha512Base64, sha256Hex, size } = await hashFile(filePath)
    if (auth.artifact?.size != null && Number(auth.artifact.size) !== size) throw updaterError('ARTIFACT_INVALID', `downloaded size ${size} != approved ${auth.artifact.size}`)
    if (auth.artifact?.sha512 && sha512Base64 !== auth.artifact.sha512) throw updaterError('ARTIFACT_INVALID', 'downloaded sha512 != approved sha512')
    if (auth.artifact?.sha256 && sha256Hex.toLowerCase() !== String(auth.artifact.sha256).toLowerCase()) throw updaterError('ARTIFACT_INVALID', 'downloaded sha256 != approved sha256')
    return true
  }

  /** @param {string} p */
  function baseName(p) { return String(p).split(/[\\/]/).pop() || '' }

  return { checkForUpdates, downloadUpdate, installUpdate, installOnQuit, revalidateForInstall, getAuthorization, getDownloaded: () => downloaded, getLastAuthorization: () => lastAuthorization, verifyUpdateInfoMatches, isInstallAttempted: () => installAttempted, now }
}

/** @param {string} filePath @returns {Promise<{sha512Base64:string, sha256Hex:string, size:number}>} */
function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const sha512 = createHash('sha512')
    const sha256 = createHash('sha256')
    let size = 0
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => { size += chunk.length; sha512.update(chunk); sha256.update(chunk) })
    stream.on('end', async () => {
      try { const st = await stat(filePath); if (st.size !== size) size = st.size } catch {}
      resolve({ sha512Base64: sha512.digest('base64'), sha256Hex: sha256.digest('hex'), size })
    })
  })
}

/** @param {any} a @param {any} b */
function artifactChanged(a, b) {
  if (!a || !b) return false
  if (a.fingerprint && b.fingerprint && a.fingerprint !== b.fingerprint) return true
  if (a.name && b.name && a.name !== b.name) return true
  if (a.sha512 && b.sha512 && a.sha512 !== b.sha512) return true
  if (a.size != null && b.size != null && Number(a.size) !== Number(b.size)) return true
  return false
}
