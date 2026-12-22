// @ts-check
import { createHash, createPublicKey, randomUUID, verify as verifySignature } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Signed desktop application update delivery for local Bar.
 *
 * This is deliberately separate from the signed local *service* package path
 * (`services/bar-local`). A desktop update is a signed NSIS installer selected
 * obtained from the approved release channel or selected from local media.
 * This module never publishes packages. The signed manifest is verified
 * against a pinned Ed25519 trust key before any file is copied or executed.
 */

export const DESKTOP_UPDATE_FORMAT = 'tsa-bonno-desktop-update'
export const DESKTOP_UPDATE_FORMAT_VERSION = 1
export const DESKTOP_UPDATE_MANIFEST_FILE = 'desktop-update-manifest.json'
export const DESKTOP_UPDATE_CONFIRM = 'INSTALL_APP_UPDATE'
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024
const MAX_STAGED_RECORD_BYTES = 64 * 1024

/**
 * @typedef {{ key_id: string, public_key_pem: string }} DesktopUpdateTrust
 * @typedef {{ algorithm: string, key_id: string, value: string }} DesktopUpdateSignature
 * @typedef {{
 *   format: string,
 *   format_version: number,
 *   product: string,
 *   version: string,
 *   min_version: string,
 *   installer: { file: string, sha256: string, bytes?: number|undefined },
 *   notes?: string|null,
 *   created_at?: string|null,
 *   signature: DesktopUpdateSignature
 * }} DesktopUpdateManifest
 * @typedef {{ availability: 'ready'|'none'|'not_configured'|'pending'|'failed', currentVersion: string, version: string|null, notes: string, message: string, manifestSha256: string|null, installerFile: string|null, stagedAt: string|null, pendingTarget: string|null }} DesktopUpdateState
 */

/** @param {unknown} value @returns {string} */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = /** @type {Record<string, unknown>} */ (value)
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** @param {DesktopUpdateManifest} manifest */
export function desktopUpdateSigningPayloadSha256(manifest) {
  const signing = { ...manifest, signature: manifest.signature ? { ...manifest.signature, value: '' } : null }
  return createHash('sha256').update(canonicalJson(signing), 'utf8').digest('hex')
}

/**
 * Stable identity of the originally selected package. The signed manifest
 * digest, the exact installer digest and the installer size are bound together
 * so a package swapped after selection or between verification and launch is
 * detected even if the staged record is rewritten.
 * @param {{ product: string, version: string, manifestSha256: string, installerFile: string, installerSha256: string, installerBytes: number }} identity
 */
export function desktopUpdatePackageIdentity({ product, version, manifestSha256, installerFile, installerSha256, installerBytes }) {
  return createHash('sha256').update(canonicalJson({
    product,
    version,
    manifest_sha256: manifestSha256,
    installer_file: installerFile,
    installer_sha256: installerSha256,
    installer_bytes: installerBytes
  }), 'utf8').digest('hex')
}

/**
 * Packaged builds use their staged public trust exclusively. Development can
 * use an explicitly configured public key. Neither path generates a key.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {(file: string) => string} [readText]
 * @param {string} [packagedTrustFile]
 * @returns {DesktopUpdateTrust|null}
 */
export function readDesktopUpdateTrust(env = process.env, readText = (file) => '', packagedTrustFile = undefined) {
  if (packagedTrustFile) {
    try {
      const bundle = JSON.parse(readText(packagedTrustFile))
      if (bundle.schema_version !== 1 || bundle.configured !== true ||
          typeof bundle.key_id !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(bundle.key_id) ||
          typeof bundle.public_key_pem !== 'string' || !/^-----BEGIN PUBLIC KEY-----\r?\n/.test(bundle.public_key_pem) ||
          typeof bundle.spki_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(bundle.spki_sha256)) return null
      const key = createPublicKey(bundle.public_key_pem)
      if (key.asymmetricKeyType !== 'ed25519') return null
      const fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex')
      if (fingerprint !== bundle.spki_sha256) return null
      return { key_id: bundle.key_id, public_key_pem: bundle.public_key_pem }
    } catch { return null }
  }
  const keyFile = typeof env.BAR_DESKTOP_UPDATE_PUBLIC_KEY_FILE === 'string'
    ? env.BAR_DESKTOP_UPDATE_PUBLIC_KEY_FILE.trim() : ''
  const keyId = typeof env.BAR_DESKTOP_UPDATE_KEY_ID === 'string'
    ? env.BAR_DESKTOP_UPDATE_KEY_ID.trim() : ''
  if (!keyFile || !keyId) return null
  let pem = ''
  try { pem = readText(path.resolve(keyFile)) } catch { return null }
  if (!pem.trim()) return null
  return { key_id: keyId, public_key_pem: pem }
}

/** @param {unknown} value */
function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(value || '').trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** @param {string} left @param {string} right */
export function compareDesktopVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return null
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1
  }
  return 0
}

/** @param {string} file */
async function sha256File(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * @param {DesktopUpdateTrust} trust
 * @param {string} digestHex
 * @param {string} signatureBase64
 */
function verifyDetachedSignature(trust, digestHex, signatureBase64) {
  let publicKey
  try { publicKey = createPublicKey(trust.public_key_pem) } catch { return false }
  if (publicKey.asymmetricKeyType !== 'ed25519') return false
  let decoded
  try {
    decoded = Buffer.from(signatureBase64, 'base64')
    if (decoded.length !== 64 || decoded.toString('base64') !== signatureBase64) return false
  } catch { return false }
  try { return verifySignature(null, Buffer.from(digestHex, 'hex'), publicKey, decoded) } catch { return false }
}

/**
 * Validate a manifest shape without trusting any field.
 * @param {unknown} raw
 * @returns {{ ok: true, manifest: DesktopUpdateManifest } | { ok: false, message: string }}
 */
function normalizeManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'The desktop update manifest is not an object.' }
  const manifest = /** @type {Record<string, unknown>} */ (raw)
  if (manifest.format !== DESKTOP_UPDATE_FORMAT) return { ok: false, message: 'This folder is not a Tsa Bonno desktop update package.' }
  if (manifest.format_version !== DESKTOP_UPDATE_FORMAT_VERSION) return { ok: false, message: 'The desktop update manifest version is not supported by this application.' }
  if (typeof manifest.product !== 'string' || !manifest.product.trim()) return { ok: false, message: 'The desktop update manifest does not name a product.' }
  if (!parseVersion(manifest.version) || !parseVersion(manifest.min_version)) return { ok: false, message: 'The desktop update manifest needs numeric version and min_version values.' }
  const installer = manifest.installer
  if (!installer || typeof installer !== 'object' || Array.isArray(installer)) return { ok: false, message: 'The desktop update manifest has no installer entry.' }
  const record = /** @type {Record<string, unknown>} */ (installer)
  const file = typeof record.file === 'string' ? record.file.trim() : ''
  const sha = typeof record.sha256 === 'string' ? record.sha256.trim().toLowerCase() : ''
  if (!file || path.basename(file) !== file || /[\\/]/.test(file) || file.includes('\0')) {
    return { ok: false, message: 'The desktop update installer file name must be a plain file name inside the package.' }
  }
  if (!/^[a-f0-9]{64}$/.test(sha)) return { ok: false, message: 'The desktop update installer needs a SHA-256 digest.' }
  const signature = manifest.signature
  if (!signature || typeof signature !== 'object' || Array.isArray(signature)) return { ok: false, message: 'The desktop update manifest is unsigned.' }
  const sig = /** @type {Record<string, unknown>} */ (signature)
  if (sig.algorithm !== 'ed25519') return { ok: false, message: 'The desktop update signature algorithm is not supported.' }
  if (typeof sig.key_id !== 'string' || !sig.key_id.trim()) return { ok: false, message: 'The desktop update signature has no key identifier.' }
  if (typeof sig.value !== 'string' || !sig.value.trim()) return { ok: false, message: 'The desktop update signature has no value.' }
  return {
    ok: true,
    manifest: {
      format: DESKTOP_UPDATE_FORMAT,
      format_version: DESKTOP_UPDATE_FORMAT_VERSION,
      product: manifest.product.trim(),
      version: String(manifest.version).trim(),
      min_version: String(manifest.min_version).trim(),
      installer: {
        file,
        sha256: sha,
        bytes: typeof record.bytes === 'number' && Number.isFinite(record.bytes) ? record.bytes : undefined
      },
      notes: typeof manifest.notes === 'string' ? manifest.notes : null,
      created_at: typeof manifest.created_at === 'string' ? manifest.created_at : null,
      signature: { algorithm: 'ed25519', key_id: sig.key_id.trim(), value: sig.value.trim() }
    }
  }
}

/** Verify signed metadata before an online transport may request an installer.
 * @param {unknown} raw
 * @param {{productId:string, currentVersion:string, trust:DesktopUpdateTrust|null}} options
 */
export function verifyDesktopUpdateManifest(raw, { productId, currentVersion, trust }) {
  if (!trust) return { ok: /** @type {false} */ (false), code: 'UPDATE_SIGNING_UNAVAILABLE', message: 'Desktop update signing trust is not configured.' }
  const normalized = normalizeManifest(raw)
  if (!normalized.ok) return { ok: /** @type {false} */ (false), code: 'UPDATE_MANIFEST_INVALID', message: normalized.message }
  const manifest = normalized.manifest
  if (manifest.product !== productId) return { ok: /** @type {false} */ (false), code: 'UPDATE_PRODUCT_MISMATCH', message: 'This update is for a different application.' }
  if (manifest.signature.key_id !== trust.key_id) return { ok: /** @type {false} */ (false), code: 'UPDATE_SIGNING_KEY_MISMATCH', message: 'The desktop update signing key is not trusted.' }
  const digest = desktopUpdateSigningPayloadSha256(manifest)
  if (!verifyDetachedSignature(trust, digest, manifest.signature.value)) return { ok: /** @type {false} */ (false), code: 'UPDATE_SIGNATURE_INVALID', message: 'The desktop update signature is not valid.' }
  const order = compareDesktopVersions(manifest.version, currentVersion)
  if (order === null) return { ok: /** @type {false} */ (false), code: 'UPDATE_VERSION_INVALID', message: 'The installed version is not supported.' }
  if (order <= 0) return { ok: /** @type {false} */ (false), code: 'UPDATE_NOT_NEWER', message: 'The release is not newer than the installed version.' }
  if (compareDesktopVersions(currentVersion, manifest.min_version) === -1) return { ok: /** @type {false} */ (false), code: 'UPDATE_INCOMPATIBLE', message: `Install the approved intermediate version ${manifest.min_version} first.` }
  return { ok: /** @type {true} */ (true), manifest, manifestSha256: digest }
}

/**
 * Verify a selected package folder and return the validated manifest plus the
 * absolute installer path. No file is copied here.
 * @param {{ sourceDir: string, productId: string, currentVersion: string, trust: DesktopUpdateTrust|null }} options
 */
export async function verifyDesktopUpdatePackage({ sourceDir, productId, currentVersion, trust }) {
  if (!trust) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_SIGNING_UNAVAILABLE', message: 'Desktop update signing trust is not configured on this computer. An approved release public key and key identifier must be provisioned before an update can be verified.' }
  }
  const sourceRoot = path.resolve(sourceDir)
  const sourceInfo = await lstat(sourceRoot).catch(() => null)
  if (!sourceInfo?.isDirectory() || sourceInfo.isSymbolicLink()) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_PACKAGE_INVALID', message: 'Choose a real desktop update package folder. Shortcuts and symbolic links are not accepted.' }
  }
  const manifestPath = path.join(sourceRoot, DESKTOP_UPDATE_MANIFEST_FILE)
  const manifestInfo = await lstat(manifestPath).catch(() => null)
  if (!manifestInfo?.isFile() || manifestInfo.isSymbolicLink()) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_MANIFEST_INVALID', message: 'The selected folder does not contain a regular desktop-update-manifest.json file.' }
  }
  let raw
  try { raw = JSON.parse(await readFile(manifestPath, 'utf8')) } catch {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_MANIFEST_INVALID', message: 'The desktop update manifest is not valid JSON.' }
  }
  const checked = verifyDesktopUpdateManifest(raw, { productId, currentVersion, trust })
  if (!checked.ok) return checked
  const { manifest, manifestSha256: digest } = checked
  const installerPath = path.join(sourceRoot, manifest.installer.file)
  const installerInfo = await lstat(installerPath).catch(() => null)
  if (!installerInfo?.isFile() || installerInfo.isSymbolicLink()) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_INSTALLER_INVALID', message: 'The signed installer named by the manifest is missing or is not a regular file.' }
  }
  if (installerInfo.size <= 0 || installerInfo.size > MAX_INSTALLER_BYTES) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_INSTALLER_INVALID', message: 'The installer size is outside the supported range.' }
  }
  if (manifest.installer.bytes !== undefined && manifest.installer.bytes !== installerInfo.size) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_INSTALLER_INVALID', message: 'The installer size does not match the signed manifest.' }
  }
  const actualSha = await sha256File(installerPath)
  if (actualSha !== manifest.installer.sha256) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_INSTALLER_INVALID', message: 'The installer checksum does not match the signed manifest.' }
  }
  return {
    ok: /** @type {true} */ (true),
    manifest,
    manifestSha256: digest,
    installerPath,
    installerSha256: actualSha,
    installerBytes: installerInfo.size,
    packageIdentity: desktopUpdatePackageIdentity({
      product: manifest.product,
      version: manifest.version,
      manifestSha256: digest,
      installerFile: manifest.installer.file,
      installerSha256: actualSha,
      installerBytes: installerInfo.size
    })
  }
}

/** @param {string} file */
async function readJsonFile(file) {
  try {
    const info = await lstat(file).catch(() => null)
    if (!info?.isFile() || info.isSymbolicLink()) return null
    return JSON.parse(await readFile(file, 'utf8'))
  } catch { return null }
}

/** @param {string} file @param {unknown} value */
async function writeJsonAtomic(file, value) {
  const temporary = `${file}.tmp-${process.pid}-${randomUUID()}`
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' })
    await rename(temporary, file)
  } finally { await rm(temporary, { force: true }).catch(() => {}) }
}

/** @type {Map<string, Promise<void>>} */
const completionFlights = new Map()

/** @param {string} root @param {Record<string, any>} pending */
function finishPendingUpdate(root, pending) {
  const existing = completionFlights.get(root)
  if (existing) return existing
  const task = (async () => {
    const pendingFile = path.join(root, 'pending.json')
    const current = await readJsonFile(pendingFile)
    if (!current || current.package_identity !== pending.package_identity || current.target_version !== pending.target_version) {
      throw new Error('The pending update changed during completion.')
    }
    await writeJsonAtomic(path.join(root, 'completed.json'), {
      version: pending.target_version,
      completed_at: new Date().toISOString(),
      previous_version: pending.previous_version ?? null,
      manifest_sha256: pending.manifest_sha256,
      installer_sha256: pending.installer_sha256,
      package_identity: pending.package_identity,
      installer_file: pending.installer_file,
      backup_file: pending.backup_file,
      authorized_by: pending.authorized_by,
      reason: pending.reason
    })
    await rm(path.join(root, 'staged.json'), { force: true })
    await rm(pendingFile, { force: true })
  })()
  const flight = task.finally(() => { completionFlights.delete(root) })
  completionFlights.set(root, flight)
  return flight
}

/**
 * Copy a verified installer into the protected staging folder and record the
 * verified manifest. Re-verifies the copied file so a changed source cannot
 * slip between verification and staging.
 * @param {{ sourceDir: string, stagingDir: string, productId: string, currentVersion: string, trust: DesktopUpdateTrust|null }} options
 */
export async function stageDesktopUpdatePackage({ sourceDir, stagingDir, productId, currentVersion, trust }) {
  const verified = await verifyDesktopUpdatePackage({ sourceDir, productId, currentVersion, trust })
  if (!verified.ok) return verified
  const stagingRoot = path.resolve(stagingDir)
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 })
  const pendingInfo = await lstat(path.join(stagingRoot, 'pending.json')).catch(() => null)
  if (pendingInfo) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_PENDING', message: 'A previous desktop update is still pending. Restart the application and check its result before selecting another package.' }
  }
  const target = path.join(stagingRoot, verified.manifest.installer.file)
  const temporary = path.join(stagingRoot, `.incoming-${process.pid}-${Date.now()}`)
  try {
    await copyFile(verified.installerPath, temporary)
    const copiedSha = await sha256File(temporary)
    if (copiedSha !== verified.manifest.installer.sha256) {
      throw new Error('The installer changed while it was copied into the local staging folder.')
    }
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    return { ok: /** @type {false} */ (false), code: 'UPDATE_STAGE_FAILED', message: /** @type {Error} */ (error)?.message || 'The desktop update could not be staged.' }
  }
  const staged = {
    version: 1,
    manifest: verified.manifest,
    manifest_sha256: verified.manifestSha256,
    installer_file: verified.manifest.installer.file,
    installer_sha256: verified.manifest.installer.sha256,
    installer_bytes: verified.installerBytes,
    package_identity: verified.packageIdentity,
    staged_at: new Date().toISOString()
  }
  await writeJsonAtomic(path.join(stagingRoot, 'staged.json'), staged)
  return { ok: /** @type {true} */ (true), ...staged }
}

/**
 * This view is returned only after the staged JSON has passed the existing
 * manifest, filename, digest, package-identity, and on-disk size checks.
 * Those checks establish these fields' primitive values; this adds no runtime
 * validation.
 * @typedef {Record<string, unknown> & {
 *   manifest: DesktopUpdateManifest,
 *   manifest_sha256: string,
 *   package_identity: string,
 *   installer_file: string,
 *   installer_sha256: string,
 *   installer_bytes: number
 * }} VerifiedStagedDesktopUpdateRecord
 * @typedef {{ok: false, code: string, message: string}
 *   | {ok: true, staged: null}
 *   | {ok: true, staged: VerifiedStagedDesktopUpdateRecord, installerPath: string, packageIdentity: string}
 * } VerifyStagedDesktopUpdateResult
 */

/**
 * Re-check every trust boundary for an installer already in the protected
 * staging folder. `staged.json` is a cache, not a source of truth: the signed
 * manifest and installer are verified again before status is shown or the
 * installer is launched.
 * @param {{ stagingDir: string, currentVersion: string, productId: string, trust: DesktopUpdateTrust|null }} options
 * @returns {Promise<VerifyStagedDesktopUpdateResult>}
 */
export async function verifyStagedDesktopUpdate({ stagingDir, currentVersion, productId, trust }) {
  if (!trust) return { ok: /** @type {false} */ (false), code: 'UPDATE_SIGNING_UNAVAILABLE', message: 'Desktop update signing trust is not configured on this computer.' }
  const stagingRoot = path.resolve(stagingDir)
  const stagedFile = path.join(stagingRoot, 'staged.json')
  const stagedInfo = await lstat(stagedFile).catch(() => null)
  if (!stagedInfo) return { ok: /** @type {true} */ (true), staged: null }
  if (!stagedInfo.isFile() || stagedInfo.isSymbolicLink() || stagedInfo.size <= 0 || stagedInfo.size > MAX_STAGED_RECORD_BYTES) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_STAGE_INVALID', message: 'The saved desktop update record is not a supported regular file. Choose the signed package again.' }
  }
  let staged
  try { staged = JSON.parse(await readFile(stagedFile, 'utf8')) } catch {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_STAGE_INVALID', message: 'The saved desktop update record cannot be read. Choose the signed package again.' }
  }
  if (!staged || typeof staged !== 'object' || staged.version !== 1) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_STAGE_INVALID', message: 'The saved desktop update record is invalid. Choose the signed package again.' }
  }
  const normalized = normalizeManifest(staged.manifest)
  if (!normalized.ok) return { ok: /** @type {false} */ (false), code: 'UPDATE_STAGE_INVALID', message: 'The staged desktop update manifest is invalid. Choose the signed package again.' }
  const manifest = normalized.manifest
  if (manifest.product !== productId) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_PRODUCT_MISMATCH', message: 'The staged desktop update is for a different application.' }
  }
  if (manifest.signature.key_id !== trust.key_id) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_SIGNING_KEY_MISMATCH', message: 'The staged desktop update was signed by a key that is not trusted by this installation.' }
  }
  const manifestSha256 = desktopUpdateSigningPayloadSha256(manifest)
  if (typeof staged.manifest_sha256 !== 'string'
    || staged.manifest_sha256 !== manifestSha256
    || !verifyDetachedSignature(trust, manifestSha256, manifest.signature.value)) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_SIGNATURE_INVALID', message: 'The staged desktop update signature is invalid. The installer will not be run; choose the approved signed package again.' }
  }
  const order = compareDesktopVersions(manifest.version, currentVersion)
  if (order === null || order <= 0) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_NOT_NEWER', message: 'The staged desktop update is not newer than the installed application.' }
  }
  if (compareDesktopVersions(currentVersion, manifest.min_version) === -1) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_INCOMPATIBLE', message: `This update requires version ${manifest.min_version} or newer; this computer runs ${currentVersion}. Install the intermediate approved release first.` }
  }
  const installerFile = typeof staged.installer_file === 'string' ? staged.installer_file : ''
  if (!installerFile || installerFile !== manifest.installer.file
    || staged.installer_sha256 !== manifest.installer.sha256
    || (manifest.installer.bytes !== undefined && staged.installer_bytes !== manifest.installer.bytes)) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_STAGE_INVALID', message: 'The staged installer record does not match its signed manifest. Choose the signed package again.' }
  }
  const packageIdentity = desktopUpdatePackageIdentity({
    product: manifest.product,
    version: manifest.version,
    manifestSha256,
    installerFile: manifest.installer.file,
    installerSha256: manifest.installer.sha256,
    installerBytes: staged.installer_bytes
  })
  if (typeof staged.package_identity !== 'string' || staged.package_identity !== packageIdentity) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_STAGE_INVALID', message: 'The staged package identity does not match the package originally selected. Choose the signed package again.' }
  }
  const installerPath = path.join(stagingRoot, installerFile)
  const info = await lstat(installerPath).catch(() => null)
  if (!info?.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > MAX_INSTALLER_BYTES) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_INSTALLER_INVALID', message: 'The staged installer is missing or is not a supported regular file. Choose the signed package again.' }
  }
  if (staged.installer_bytes !== info.size || (manifest.installer.bytes !== undefined && manifest.installer.bytes !== info.size)) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_INSTALLER_INVALID', message: 'The staged installer size does not match its signed record. Choose the signed package again.' }
  }
  const installerSha256 = await sha256File(installerPath)
  if (installerSha256 !== manifest.installer.sha256 || installerSha256 !== staged.installer_sha256) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_STAGE_TAMPERED', message: 'The staged installer no longer matches its signed checksum. It will not be run. Choose the signed package again.' }
  }
  return {
    ok: /** @type {true} */ (true),
    staged: /** @type {VerifiedStagedDesktopUpdateRecord} */ ({ ...staged, manifest, manifest_sha256: manifestSha256, package_identity: packageIdentity }),
    installerPath,
    packageIdentity
  }
}

/**
 * Read the current desktop update state. A pending marker records an installer
 * that was launched; on the next start it is cleared only when the running
 * version has reached the target.
 * @param {{ stagingDir: string, currentVersion: string, productId: string, trust: DesktopUpdateTrust|null }} options
 * @returns {Promise<DesktopUpdateState>}
 */
export async function readDesktopUpdateState({ stagingDir, currentVersion, productId, trust }) {
  const base = {
    availability: /** @type {DesktopUpdateState['availability']} */ ('none'),
    currentVersion,
    version: /** @type {string|null} */ (null),
    notes: '',
    message: '',
    manifestSha256: /** @type {string|null} */ (null),
    installerFile: /** @type {string|null} */ (null),
    stagedAt: /** @type {string|null} */ (null),
    pendingTarget: /** @type {string|null} */ (null)
  }
  const stagingRoot = path.resolve(stagingDir)
  const pendingFile = path.join(stagingRoot, 'pending.json')
  const pendingInfo = await lstat(pendingFile).catch(() => null)
  if (pendingInfo) {
    const pending = pendingInfo.isFile() && !pendingInfo.isSymbolicLink() && pendingInfo.size > 0 && pendingInfo.size <= MAX_STAGED_RECORD_BYTES
      ? await readJsonFile(pendingFile)
      : null
    if (!pending || pending.version !== 1 || typeof pending.target_version !== 'string'
      || !parseVersion(pending.target_version) || !/^[a-f0-9]{64}$/.test(String(pending.manifest_sha256 || ''))
      || !/^[a-f0-9]{64}$/.test(String(pending.installer_sha256 || ''))
      || typeof pending.package_identity !== 'string' || !/^[a-f0-9]{64}$/.test(pending.package_identity)) {
      return { ...base, availability: 'failed', message: 'A previous desktop update has an unreadable pending marker. Keep the saved installer and backup; contact the owner before starting another update.' }
    }
    const reached = compareDesktopVersions(currentVersion, pending.target_version)
    if (reached !== null && reached >= 0) {
      // Record the outcome before releasing the pending fence. If storage is
      // unavailable, retain the original evidence and retry on the next check.
      try {
        await finishPendingUpdate(stagingRoot, pending)
      } catch {
        return { ...base, availability: 'failed', pendingTarget: pending.target_version, message: 'The running version reached the update target, but its completion record could not be saved. Keep the pending update and backup, restore access to local storage, then check again.' }
      }
    } else {
      return {
        ...base,
        availability: 'pending',
        version: pending.target_version,
        pendingTarget: pending.target_version,
        message: `The installer for desktop update ${pending.target_version} may still be running, or its launch result was uncertain. This application is still running ${currentVersion}. Do not launch it again; check the installer and backup, then restart the application.`
      }
    }
  }
  if (!trust) {
    return { ...base, availability: 'not_configured', message: 'Desktop update signing trust is not configured. Ask an administrator to provision the approved release public key before checking or importing updates.' }
  }
  const verified = await verifyStagedDesktopUpdate({ stagingDir: stagingRoot, currentVersion, productId, trust })
  if (!verified.ok) return { ...base, availability: 'failed', message: verified.message }
  if (!verified.staged) return base
  const staged = verified.staged
  const manifest = staged.manifest
  const installerFile = staged.installer_file
  return {
    ...base,
    availability: 'ready',
    version: manifest.version,
    notes: typeof manifest.notes === 'string' ? manifest.notes : '',
    message: `Signed desktop update ${manifest.version} is staged and verified against the pinned release key.`,
    manifestSha256: typeof staged.manifest_sha256 === 'string' ? staged.manifest_sha256 : null,
    installerFile,
    stagedAt: typeof staged.staged_at === 'string' ? staged.staged_at : null
  }
}

/**
 * Install a staged desktop update after unresolved work is cleared and a
 * verified pre-upgrade backup exists. The caller supplies the backup and spawn
 * functions so this module stays testable and the app lifecycle stays explicit.
 * @param {{
 *   stagingDir: string,
 *   currentVersion: string,
 *   productId: string,
 *   trust: DesktopUpdateTrust|null,
 *   request: { confirm?: unknown, authorized_by?: unknown, reason?: unknown },
 *   openIntents: () => Array<Record<string, unknown>>,
 *   createBackup: (label: string) => Promise<unknown>,
 *   verifyBackup: (fileName: string) => Promise<unknown>,
 *   launchInstaller: (installerPath: string, args: string[], expected: { productId: string, version: string, packageIdentity: string, installerSha256: string, installerBytes: number }) => Promise<void|{ok:false, code:string, message:string, uncertain?: boolean, not_launched?: boolean}>,
 *   quit: () => void
 * }} options
 */
export async function installStagedDesktopUpdate({ stagingDir, currentVersion, productId, trust, request, openIntents, createBackup, verifyBackup, launchInstaller, quit }) {
  if (request?.confirm !== DESKTOP_UPDATE_CONFIRM) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_CONFIRM_REQUIRED', message: `Type ${DESKTOP_UPDATE_CONFIRM} to install the desktop update.` }
  }
  const authorizedBy = typeof request.authorized_by === 'string' ? request.authorized_by.trim() : ''
  const reason = typeof request.reason === 'string' ? request.reason.trim() : ''
  if (authorizedBy.length < 3) return { ok: /** @type {false} */ (false), code: 'UPDATE_AUTHORISATION_REQUIRED', message: 'Enter the name of the manager authorising this update.' }
  if (reason.length < 8) return { ok: /** @type {false} */ (false), code: 'UPDATE_REASON_REQUIRED', message: 'Enter a reason of at least eight characters for the audit record.' }
  const open = openIntents()
  if (open.length > 0) {
    const first = open[0]?.operation_id || 'an unresolved operation'
    return { ok: /** @type {false} */ (false), code: 'UPDATE_BLOCKED_BY_OPEN_WORK', message: `The desktop update is blocked because ${open.length} local operation${open.length === 1 ? ' is' : 's are'} still unresolved, starting with ${first}. Recover or retry the saved work before updating.` }
  }
  const stagingRoot = path.resolve(stagingDir)
  const pendingInfo = await lstat(path.join(stagingRoot, 'pending.json')).catch(() => null)
  if (pendingInfo) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_PENDING', message: 'A previous desktop update is still pending. Restart the application and check its result before retrying.' }
  }
  const verified = await verifyStagedDesktopUpdate({ stagingDir: stagingRoot, currentVersion, productId, trust })
  if (!verified.ok) return { ok: /** @type {false} */ (false), code: verified.code, message: verified.message }
  const staged = verified.staged
  if (!staged) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_NOT_STAGED', message: 'No verified desktop update is staged on this computer.' }
  }
  const installerFile = typeof staged.installer_file === 'string' ? staged.installer_file : ''
  const installerPath = verified.installerPath
  const selectedPackageIdentity = verified.packageIdentity
  let backup
  try {
    backup = await createBackup(`pre-desktop-update-${staged.manifest.version}`)
  } catch (error) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_BACKUP_FAILED', message: 'The pre-upgrade encrypted backup did not complete, so the desktop update was not started. ' + (/** @type {Error} */ (error)?.message || '') }
  }
  if (backup && typeof backup === 'object' && (/** @type {{ ok?: unknown }} */ (backup)).ok === false) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_BACKUP_FAILED', message: 'The pre-upgrade encrypted backup reported a failure, so the desktop update was not started.' }
  }
  const backupRecord = backup && typeof backup === 'object' ? /** @type {Record<string, any>} */ (backup) : {}
  const backupFile = backupRecord.backup && typeof backupRecord.backup === 'object'
    ? String(backupRecord.backup.file_name || '') : ''
  if (!backupFile) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_BACKUP_FAILED', message: 'The local backup service did not identify the encrypted pre-upgrade backup. The desktop update was not started.' }
  }
  let backupVerification
  try { backupVerification = await verifyBackup(backupFile) } catch (error) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_BACKUP_VERIFY_FAILED', message: 'The pre-upgrade backup could not be verified, so the desktop update was not started. ' + (/** @type {Error} */ (error)?.message || '') }
  }
  const verifiedBackup = backupVerification && typeof backupVerification === 'object'
    ? /** @type {Record<string, unknown>} */ (backupVerification) : {}
  if (verifiedBackup.ok !== true || verifiedBackup.file_name !== backupFile
    || verifiedBackup.integrity_verified !== true || verifiedBackup.checksum_verified !== true
    || verifiedBackup.authenticated !== true) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_BACKUP_VERIFY_FAILED', message: 'The pre-upgrade encrypted backup did not pass integrity and authentication verification. The desktop update was not started.' }
  }
  // The backup is an asynchronous operation and the staged directory may have
  // changed while it ran. Re-verify every signed and filesystem attribute, and
  // bind the result to the exact package the manager originally selected.
  const verifiedAfterBackup = await verifyStagedDesktopUpdate({ stagingDir: stagingRoot, currentVersion, productId, trust })
  if (!verifiedAfterBackup.ok) return { ok: /** @type {false} */ (false), code: verifiedAfterBackup.code, message: verifiedAfterBackup.message }
  const backupStaged = verifiedAfterBackup.staged
  if (!backupStaged || verifiedAfterBackup.packageIdentity !== selectedPackageIdentity
    || backupStaged.manifest.product !== staged.manifest.product
    || backupStaged.manifest.version !== staged.manifest.version
    || backupStaged.manifest_sha256 !== staged.manifest_sha256
    || backupStaged.installer_file !== staged.installer_file
    || backupStaged.installer_sha256 !== staged.installer_sha256
    || backupStaged.installer_bytes !== staged.installer_bytes
    || verifiedAfterBackup.installerPath !== installerPath) {
    return { ok: /** @type {false} */ (false), code: 'UPDATE_PACKAGE_CHANGED', message: 'The signed desktop update changed while its backup was being verified. Nothing was launched. Select and verify the approved package again.' }
  }
  const pending = {
    version: 1,
    target_version: staged.manifest.version,
    previous_version: currentVersion,
    installer_file: installerFile,
    installer_sha256: staged.installer_sha256,
    manifest_sha256: staged.manifest_sha256,
    package_identity: selectedPackageIdentity,
    backup_file: backupFile,
    authorized_by: authorizedBy,
    reason,
    launch_attempted_at: new Date().toISOString()
  }
  await writeJsonAtomic(path.join(stagingRoot, 'pending.json'), pending)
  let remainingWork
  try { remainingWork = openIntents() } catch {
    await rm(path.join(stagingRoot, 'pending.json'), { force: true }).catch(() => {})
    return { ok: /** @type {false} */ (false), code: 'UPDATE_WORK_STATUS_UNAVAILABLE', message: 'Current local work status could not be confirmed after the backup. Nothing was started; refresh local recovery status before trying again.' }
  }
  if (remainingWork.length > 0) {
    await rm(path.join(stagingRoot, 'pending.json'), { force: true }).catch(() => {})
    const first = remainingWork[0]?.operation_id || 'an unresolved operation'
    return { ok: /** @type {false} */ (false), code: 'UPDATE_BLOCKED_BY_OPEN_WORK', message: `The desktop update is blocked because ${remainingWork.length} local operation${remainingWork.length === 1 ? ' is' : 's are'} still unresolved, starting with ${first}. Recover or retry the saved work before updating.` }
  }
  // Writing the pending marker is itself asynchronous. Revalidate the entire
  // staged package again after that boundary and immediately before entering
  // the launch callback. The callback may then establish the platform-specific
  // file lock/digest check used to create the process without a replacement
  // window. If this check fails, the callback was never entered, so the marker
  // can be safely removed and the operator can select the package again.
  let verifiedBeforeLaunch
  try {
    verifiedBeforeLaunch = await verifyStagedDesktopUpdate({ stagingDir: stagingRoot, currentVersion, productId, trust })
  } catch {
    await rm(path.join(stagingRoot, 'pending.json'), { force: true }).catch(() => {})
    return { ok: /** @type {false} */ (false), code: 'UPDATE_PRELAUNCH_VERIFY_FAILED', message: 'The staged desktop update could not be revalidated immediately before launch. Nothing was started; keep the verified backup and select the approved package again.' }
  }
  if (!verifiedBeforeLaunch.ok || !verifiedBeforeLaunch.staged
    || verifiedBeforeLaunch.packageIdentity !== selectedPackageIdentity
    || verifiedBeforeLaunch.staged.manifest.product !== staged.manifest.product
    || verifiedBeforeLaunch.staged.manifest.version !== staged.manifest.version
    || verifiedBeforeLaunch.staged.manifest_sha256 !== staged.manifest_sha256
    || verifiedBeforeLaunch.staged.installer_file !== staged.installer_file
    || verifiedBeforeLaunch.staged.installer_sha256 !== staged.installer_sha256
    || verifiedBeforeLaunch.staged.installer_bytes !== staged.installer_bytes
    || verifiedBeforeLaunch.installerPath !== installerPath) {
    await rm(path.join(stagingRoot, 'pending.json'), { force: true }).catch(() => {})
    return {
      ok: /** @type {false} */ (false),
      code: verifiedBeforeLaunch.ok ? 'UPDATE_PACKAGE_CHANGED' : verifiedBeforeLaunch.code,
      message: verifiedBeforeLaunch.ok
        ? 'The signed desktop update changed immediately before launch. Nothing was started; select and verify the approved package again.'
        : `${verifiedBeforeLaunch.message} Nothing was started; select and verify the approved package again.`
    }
  }
  try {
    // Keep the launcher callback's final trust check: it verifies the package
    // again and pins the exact installer bytes under a restrictive Windows
    // handle before creating the installer process.
    const launchResult = await launchInstaller(installerPath, ['/S', '--updated', '--force-run'], {
      productId,
      version: staged.manifest.version,
      packageIdentity: selectedPackageIdentity,
      installerSha256: staged.installer_sha256,
      installerBytes: staged.installer_bytes
    })
    if (launchResult && launchResult.ok === false) {
      if (launchResult.not_launched === true) {
        await rm(path.join(stagingRoot, 'pending.json'), { force: true }).catch(() => {})
      }
      return launchResult
    }
  } catch (error) {
    // Once the launcher callback has been entered, a thrown transport/runtime
    // error does not prove that Windows failed to create the installer process.
    // Keep the marker so another attempt cannot duplicate an uncertain launch.
    return { ok: /** @type {false} */ (false), code: 'UPDATE_LAUNCH_UNCERTAIN', uncertain: true, message: 'Windows did not return a definite installer launch result. The pending marker was kept; check the installer and backup before retrying. ' + (/** @type {Error} */ (error)?.message || '') }
  }
  quit()
  return {
    ok: /** @type {true} */ (true),
    status: 'installing',
    version: staged.manifest.version,
    previous_version: currentVersion,
    backup_file: backupFile,
    message: `Installing desktop update ${staged.manifest.version}. The application will close while the installer runs.`
  }
}
