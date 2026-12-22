// @ts-check
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import path from 'node:path'
import { RELEASE_PRODUCTS } from '../../shared/releases/releaseProducts.js'
import { DESKTOP_UPDATE_MANIFEST_FILE, stageDesktopUpdatePackage, verifyDesktopUpdateManifest } from './desktopAppUpdate.js'

const MAX_METADATA = 1024 * 1024
const MAX_MANIFEST = 64 * 1024
const MAX_INSTALLER = 1024 * 1024 * 1024
const CDN_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const RECHECK_MS = 4 * 60 * 60 * 1000
const RETRY_DELAYS = [15000, 60000, 300000]

/** @param {string} code @param {string} message */
function releaseError(code, message) { return Object.assign(new Error(message), { code }) }

/** Only this desktop product's fixed public repository is eligible.
 * @param {string} productId */
export function localDesktopReleaseRepo(productId) {
  if (productId !== 'hospitality-pos') throw releaseError('UPDATE_PRODUCT_MISMATCH', 'This application has no local Bar release channel.')
  const product = RELEASE_PRODUCTS['hospitality-pos']
  return `${product.repoOwner}/${product.repoName}`
}

/** Online desktop updates have their own narrow authorization. The service's
 * Cloud Sync policy remains unchanged and cannot grant access to this channel.
 * @param {{productId:string,isActive:()=>boolean,verifyManager:()=>Promise<unknown>}} options */
export async function authorizeLocalDesktopRelease({ productId, isActive, verifyManager }) {
  if (productId !== 'hospitality-pos' || !isActive()) return false
  try {
    await verifyManager()
    return isActive()
  } catch { return false }
}

/** Deliver each authorized local offer once per availability period. A deferred
 * check retains the previous offer. Scope changes and failed checks clear it.
 * @param {{isLocalActive:()=>boolean,check:(reconnected:boolean)=>Promise<any>,onOffer:(offer:{version:string,releaseNotes:string})=>void,onClear:()=>void}} options */
export function createLocalDesktopOfferNotifier({ isLocalActive, check, onOffer, onClear }) {
  let version = ''
  let running = false
  let reconnectPending = false
  function clear() {
    if (!version) return
    version = ''
    onClear()
  }
  return async function notify(reconnected = false) {
    if (!isLocalActive()) { clear(); return }
    if (running) { reconnectPending ||= reconnected === true; return }
    running = true
    try {
      const result = await check(reconnected === true)
      if (!isLocalActive()) { clear(); return }
      if (result?.deferred) return
      if (!result?.success || !result.updateAvailable || !result.latestVersion) { clear(); return }
      if (version === result.latestVersion) return
      version = result.latestVersion
      onOffer({ version, releaseNotes: result.releaseNotes || '' })
    } catch { clear() }
    finally {
      running = false
      if (reconnectPending) { reconnectPending = false; void notify(true) }
    }
  }
}

/** @param {Response} response @param {number} limit @param {(chunk:Uint8Array)=>Promise<void>} consume */
async function consumeBody(response, limit, consume) {
  const length = response.headers.get('content-length')
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) throw releaseError('UPDATE_SIZE_INVALID', 'Release asset exceeds the permitted size.')
  const reader = response.body?.getReader()
  if (!reader) throw releaseError('UPDATE_RESPONSE_INVALID', 'The release response has no body.')
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) throw releaseError('UPDATE_SIZE_INVALID', 'Release asset exceeds the permitted size.')
      await consume(value)
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  return total
}

/** @param {Response} response @param {number} limit */
async function readJson(response, limit) {
  const chunks = /** @type {Buffer[]} */ ([])
  await consumeBody(response, limit, async chunk => { chunks.push(Buffer.from(chunk)) })
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw releaseError('UPDATE_RESPONSE_INVALID', 'The release metadata is not valid JSON.') }
}

/** @param {string} url */
function allowedRedirect(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && !u.port && CDN_HOSTS.has(u.hostname) }
  catch { return false }
}

/** A single-flight local Bar release controller. Metadata checks and installer
 * downloads use separate authorization. The renderer cannot supply URLs or paths.
 * @param {{productId:string,currentVersion:()=>string,trust:()=>import('./desktopAppUpdate.js').DesktopUpdateTrust|null,
 * stagingDir:()=>string,authorize:()=>Promise<boolean>,authorizeCheck?:()=>Promise<boolean>,fetchImpl?:typeof fetch,now?:()=>number}} options */
export function createLocalDesktopReleaseController({ productId, currentVersion, trust, stagingDir, authorize, authorizeCheck = authorize, fetchImpl = globalThis.fetch, now = Date.now }) {
  const repo = localDesktopReleaseRepo(productId)
  let tail = Promise.resolve()
  let checkFlight = /** @type {Promise<any>|null} */ (null)
  let downloadFlight = /** @type {Promise<any>|null} */ (null)
  let nextAttempt = 0
  let failures = 0
  let lastReconnectAttempt = -Infinity
  let offer = /** @type {{version:string,notes:string}|null} */ (null)
  /** @template T @param {()=>Promise<T>} work */
  function serial(work) { const p = tail.then(work, work); tail = p.then(() => {}, () => {}); return p }
  async function requireAuthority(permission = authorize) {
    if (await permission() !== true) throw releaseError('UPDATE_POLICY_DENIED', 'Online updates are unavailable in this workspace or session.')
  }

  /** @param {string} url @param {AbortSignal} signal @param {boolean} asset @param {()=>Promise<boolean>} permission */
  async function request(url, signal, asset, permission) {
    for (let redirects = 0; redirects <= 3; redirects++) {
      await requireAuthority(permission)
      const response = await fetchImpl(url, { signal, redirect: 'manual', headers: { Accept: asset ? 'application/octet-stream' : 'application/vnd.github+json', 'User-Agent': 'Tsa-Bonno-Bar-Desktop-Updater' } })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!asset || !location || !allowedRedirect(location)) { await response.body?.cancel(); throw releaseError('UPDATE_REDIRECT_DENIED', 'The release redirected outside the approved GitHub asset hosts.') }
        await response.body?.cancel()
        url = location
        continue
      }
      if (!response.ok) { await response.body?.cancel(); throw releaseError('UPDATE_RELEASE_UNAVAILABLE', `GitHub release request returned HTTP ${response.status}.`) }
      return response
    }
    throw releaseError('UPDATE_REDIRECT_DENIED', 'The release redirected too many times.')
  }

  /** @template T @param {(signal:AbortSignal)=>Promise<T>} work @param {()=>Promise<boolean>} permission */
  async function withPolicy(work, permission = authorize) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15 * 60 * 1000)
    const monitor = setInterval(() => { void requireAuthority(permission).catch(() => controller.abort()) }, 5000)
    timeout.unref?.(); monitor.unref?.()
    try {
      const result = await work(controller.signal)
      await requireAuthority(permission)
      return result
    }
    finally { clearTimeout(timeout); clearInterval(monitor) }
  }

  /** @param {AbortSignal} signal @param {()=>Promise<boolean>} permission */
  async function getOffer(signal, permission = authorize) {
    const metadata = await readJson(await request(`https://api.github.com/repos/${repo}/releases/latest`, signal, false, permission), MAX_METADATA)
    if (!metadata || metadata.draft !== false || metadata.prerelease !== false || !metadata.published_at || !/^v?\d+\.\d+\.\d+$/.test(metadata.tag_name)) throw releaseError('UPDATE_RELEASE_INVALID', 'The latest release is not a published stable release.')
    const tag = String(metadata.tag_name)
    const names = new Set(Array.isArray(metadata.assets) ? metadata.assets.map((a) => a?.name) : [])
    if (!names.has(DESKTOP_UPDATE_MANIFEST_FILE)) throw releaseError('UPDATE_MANIFEST_REQUIRED', 'This release has no signed desktop update manifest. Use an approved offline package.')
    const key = trust()
    if (!key) throw releaseError('UPDATE_SIGNING_UNAVAILABLE', 'The approved desktop update signing key is not provisioned.')
    const base = `https://github.com/${repo}/releases/download/${tag}`
    const raw = await readJson(await request(`${base}/${DESKTOP_UPDATE_MANIFEST_FILE}`, signal, true, permission), MAX_MANIFEST)
    const checked = verifyDesktopUpdateManifest(raw, { productId, currentVersion: currentVersion(), trust: key })
    if (!checked.ok) {
      if (checked.code === 'UPDATE_NOT_NEWER') return null
      throw releaseError(checked.code, checked.message)
    }
    const manifest = checked.manifest
    if (manifest.version !== tag.replace(/^v/, '') || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.exe$/i.test(manifest.installer.file)
      || !Number.isSafeInteger(manifest.installer.bytes) || Number(manifest.installer.bytes) <= 0 || Number(manifest.installer.bytes) > MAX_INSTALLER
      || !names.has(manifest.installer.file)) throw releaseError('UPDATE_RELEASE_INVALID', 'The signed installer does not match the published release.')
    return { manifest, raw, base }
  }

  /** @param {{automatic?:boolean,reconnected?:boolean,includeCached?:boolean}} [options] */
  function check({ automatic = false, reconnected = false, includeCached = false } = {}) {
    if (checkFlight) return checkFlight
    const reconnectAllowed = reconnected && now() - lastReconnectAttempt >= RETRY_DELAYS[0]
    if (automatic && !reconnectAllowed && now() < nextAttempt) {
      if (includeCached && offer) return Promise.resolve({ success: true, updateAvailable: true, latestVersion: offer.version, releaseNotes: offer.notes, local: true })
      return Promise.resolve({ success: true, deferred: true, updateAvailable: false })
    }
    if (reconnectAllowed) lastReconnectAttempt = now()
    const task = serial(async () => {
      try {
        const result = await withPolicy(signal => getOffer(signal, authorizeCheck), authorizeCheck)
        offer = result ? { version: result.manifest.version, notes: result.manifest.notes || '' } : null
        failures = 0; nextAttempt = now() + RECHECK_MS
        return { success: true, updateAvailable: Boolean(offer), latestVersion: offer?.version || null, releaseNotes: offer?.notes || '', local: true }
      } catch (error) {
        const e = /** @type {Error & {code?:string}} */ (error)
        offer = null
        if (failures < RETRY_DELAYS.length) {
          nextAttempt = now() + RETRY_DELAYS[failures]
          failures += 1
        } else {
          nextAttempt = now() + RECHECK_MS
          failures = 0
        }
        return { success: false, updateAvailable: false, local: true, code: e.code || 'UPDATE_NETWORK_UNAVAILABLE', error: e.message || 'Online update check failed.' }
      }
    })
    checkFlight = task.finally(() => { checkFlight = null })
    return checkFlight
  }

  function download() {
    if (downloadFlight) return downloadFlight
    const task = serial(async () => {
      let temporary = ''
      try {
        return await withPolicy(async signal => {
          const current = await getOffer(signal)
          if (!current) throw releaseError('UPDATE_NOT_NEWER', 'No newer signed release is available.')
          const root = path.resolve(stagingDir())
          await mkdir(root, { recursive: true, mode: 0o700 })
          temporary = await mkdtemp(path.join(root, `.download-${randomUUID()}-`))
          const file = path.join(temporary, current.manifest.installer.file)
          const handle = await open(file, 'wx', 0o600)
          const hash = createHash('sha256')
          try {
            const response = await request(`${current.base}/${current.manifest.installer.file}`, signal, true, authorize)
            const count = await consumeBody(response, Number(current.manifest.installer.bytes), async chunk => { hash.update(chunk); await handle.writeFile(chunk) })
            if (count !== current.manifest.installer.bytes || hash.digest('hex') !== current.manifest.installer.sha256) throw releaseError('UPDATE_INSTALLER_INVALID', 'The downloaded installer does not match the signed manifest.')
          } finally { await handle.close() }
          await requireAuthority()
          const { writeFile } = await import('node:fs/promises')
          await writeFile(path.join(temporary, DESKTOP_UPDATE_MANIFEST_FILE), JSON.stringify(current.raw), { flag: 'wx', mode: 0o600 })
          const staged = await stageDesktopUpdatePackage({ sourceDir: temporary, stagingDir: root, productId, currentVersion: currentVersion(), trust: trust() })
          if (!staged.ok) throw releaseError(staged.code, staged.message)
          offer = { version: current.manifest.version, notes: current.manifest.notes || '' }
          return { success: true, local: true, version: offer.version }
        })
      } catch (error) {
        const e = /** @type {Error & {code?:string}} */ (error)
        return { success: false, local: true, code: e.code || 'UPDATE_NETWORK_UNAVAILABLE', error: e.message || 'Online update download failed.' }
      } finally {
        if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {})
      }
    })
    downloadFlight = task.finally(() => { downloadFlight = null })
    return downloadFlight
  }
  return { check, download }
}
