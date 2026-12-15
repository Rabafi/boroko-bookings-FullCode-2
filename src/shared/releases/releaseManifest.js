// @ts-check
/**
 * Parse + validate the real electron-builder / electron-updater Windows
 * `latest.yml` channel manifest, and validate every artifact path it will
 * consume. Bounded input, safe YAML schema, strict shape. Derive download
 * locations ONLY from the fixed repository + tag; reject external paths,
 * parent traversal, absolute URLs, and cross-product artifacts.
 */
import { isStableReleaseVersion, normalizeReleaseVersion } from './releaseVersion.js'
import { getReleaseProduct } from './releaseProducts.js'

/** Hard bounds (apply before YAML parse). */
export const MANIFEST_MAX_BYTES = 256 * 1024
export const MANIFEST_MAX_FILES = 16

/** @typedef {{url:string, sha512:string, size:number, blockmap?:string}} ManifestFile */
/** @typedef {{version:string, files:ManifestFile[], path?:string, sha512?:string, releaseDate?:string, stagingPercentage?:number, minimumSystemVersion?:string, _raw:Record<string,unknown>}} ParsedManifest */

// Minimal safe YAML: we only need scalars + simple lists for the known schema.
// We deliberately do NOT allow custom tags, anchors/aliases explosions, or
// nested arbitrary structures. electron-updater uses js-yaml `load`; our
// verifier is stricter for the parts that decide artifact identity.
// js-yaml is imported lazily so shared renderer-safe code is not forced to bundle it.

/** @param {unknown} yamlModule @param {string} text */
function yamlLoad(yamlModule, text) {
  const yaml = /** @type {any} */ (yamlModule)
  if (yaml && typeof yaml.load === 'function') {
    return yaml.load(text, {
      // js-yaml v4 safe schema (no custom types). 'CORE_SCHEMA' blocks e.g. `!!js/function`.
      schema: yaml.CORE_SCHEMA || yaml.JSON_SCHEMA || undefined,
      json: true,
      maxAliasCount: 16
    })
  }
  throw new Error('YAML parser unavailable')
}

/**
 * @param {unknown} yamlModule
 * @param {unknown} raw
 * @param {{productId:string}} [opts]
 * @returns {ParsedManifest}
 */
export function parseUpdateManifest(yamlModule, raw, opts = { productId: 'lodge-camp' }) {
  if (raw == null) throw manifestError('EMPTY_MANIFEST', 'latest.yml is empty')
  if (typeof raw !== 'string') throw manifestError('INVALID_MANIFEST', 'latest.yml must be UTF-8 text')
  const byteLength = Buffer ? Buffer.byteLength(raw, 'utf8') : raw.length
  if (byteLength > MANIFEST_MAX_BYTES) throw manifestError('MANIFEST_TOO_LARGE', `latest.yml exceeds ${MANIFEST_MAX_BYTES} bytes`)

  let doc
  try { doc = yamlLoad(yamlModule, raw) }
  catch (err) { throw manifestError('MANIFEST_PARSE_FAILED', `latest.yml YAML parse failed: ${err?.message || String(err)}`) }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw manifestError('INVALID_MANIFEST', 'latest.yml must contain a mapping')

  const obj = /** @type {Record<string, unknown>} */ (doc)

  const versionRaw = obj.version
  if (typeof versionRaw !== 'string' || versionRaw.length > 128) throw manifestError('INVALID_VERSION', 'latest.yml is missing a valid version string')
  const version = normalizeReleaseVersion(versionRaw)
  if (!version || !isStableReleaseVersion(version)) throw manifestError('INVALID_VERSION', `latest.yml version is not a stable semver: ${versionRaw}`)

  const product = getReleaseProduct(opts.productId)

  // `files[]` is the authoritative list for electron-updater (getFileList);
  // `path`/`sha512` are legacy fallbacks resolveFiles uses when files is empty.
  /** @type {ManifestFile[]} */
  let files = []
  const rawFiles = obj.files
  if (Array.isArray(rawFiles)) {
    if (rawFiles.length === 0) throw manifestError('NO_FILES', 'latest.yml has no files')
    if (rawFiles.length > MANIFEST_MAX_FILES) throw manifestError('TOO_MANY_FILES', `latest.yml lists more than ${MANIFEST_MAX_FILES} files`)
    files = rawFiles.map((entry, index) => parseFileEntry(entry, index, product))
  } else if (typeof obj.path === 'string' && typeof obj.sha512 === 'string') {
    files = [parseFileEntry({ url: obj.path, sha512: obj.sha512, size: Number(obj.size) || 0 }, 0, product)]
  } else {
    throw manifestError('NO_FILES', 'latest.yml has no files and no legacy path+sha512')
  }

  // Exactly one Windows NSIS installer asset is required.
  const installers = files.filter((f) => isWindowsInstallerName(f.url))
  if (installers.length === 0) throw manifestError('NO_INSTALLER', 'latest.yml has no Windows installer (.exe) asset')
  if (installers.length > 1) throw manifestError('MULTIPLE_INSTALLERS', 'latest.yml references more than one Windows installer')

  const stagingPercentage = obj.stagingPercentage == null ? undefined : Number(obj.stagingPercentage)
  const minimumSystemVersion = typeof obj.minimumSystemVersion === 'string' ? obj.minimumSystemVersion : undefined

  return {
    version,
    files,
    path: typeof obj.path === 'string' ? safeAssetName(obj.path, product) : installers[0].url,
    sha512: typeof obj.sha512 === 'string' ? obj.sha512 : installers[0].sha512,
    releaseDate: typeof obj.releaseDate === 'string' ? obj.releaseDate : undefined,
    stagingPercentage: Number.isFinite(stagingPercentage) ? stagingPercentage : undefined,
    minimumSystemVersion,
    _raw: obj
  }
}

/** @param {unknown} entry @param {number} index @param {any} product */
function parseFileEntry(entry, index, product) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw manifestError('INVALID_FILE', `latest.yml files[${index}] must be a mapping`)
  const e = /** @type {Record<string, unknown>} */ (entry)
  const url = safeAssetName(e.url, product, `files[${index}].url`)
  const sha512 = e.sha512
  if (typeof sha512 !== 'string' || sha512.trim().length < 16) throw manifestError('MISSING_SHA512', `latest.yml ${url} has no sha512`)
  // sha512 must be base64 of a 64-byte digest (electron-updater contract)
  if (!isBase64Sha512(sha512)) throw manifestError('INVALID_SHA512', `latest.yml ${url} sha512 is not a base64 SHA-512 digest`)
  const size = Number(e.size)
  if (!Number.isFinite(size) || size < 0) throw manifestError('INVALID_SIZE', `latest.yml ${url} has no valid size`)
  const blockmap = typeof e.blockmap === 'string' ? safeAssetName(e.blockmap, product, `files[${index}].blockmap`) : undefined
  return { url, sha512: sha512.trim(), size, ...(blockmap ? { blockmap } : {}) }
}

/** @param {unknown} value @param {any} product @param {string} [field] */
function safeAssetName(value, product = null, field = 'asset') {
  if (typeof value !== 'string') throw manifestError('INVALID_ASSET', `${field} must be a string`)
  // validate ORIGINAL value before reducing/normalizing
  if (value !== value.trim()) throw manifestError('INVALID_ASSET', `${field} has whitespace padding`)
  const name = value.trim()
  if (!name) throw manifestError('INVALID_ASSET', `${field} is empty`)
  if (name.length > 512) throw manifestError('INVALID_ASSET', `${field} too long`)
  // No external URLs, no scheme, no authority, no traversal, no query/fragment.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(name)) throw manifestError('EXTERNAL_PATH', `${field} must be a relative asset name, not a URL: ${name}`)
  if (name.startsWith('//') || name.startsWith('/') || name.startsWith('\\')) throw manifestError('EXTERNAL_PATH', `${field} must not be absolute: ${name}`)
  if (name.includes('..')) throw manifestError('PATH_TRAVERSAL', `${field} must not contain '..': ${name}`)
  // nested paths rejected; permitted canonical asset name only
  if (name.includes('/') || name.includes('\\')) throw manifestError('PATH_TRAVERSAL', `${field} must not contain path separators (nested path rejected): ${name}`)
  // encoded separators / traversal / percent
  if (/%(2f|5c|2e|25|00|3f|23)/i.test(name)) throw manifestError('PATH_TRAVERSAL', `${field} must not contain encoded separators/traversal: ${name}`)
  if (/%[0-9a-f]{2}/i.test(name)) throw manifestError('INVALID_ASSET', `${field} must not be percent-encoded: ${name}`)
  if (name.includes('?') || name.includes('#')) throw manifestError('INVALID_ASSET', `${field} must not contain query/fragment: ${name}`)
  // Reject cross-product artifacts: another product's artifact prefix.
  if (product && product.artifactPrefix) {
    const otherPrefixes = ['Tsa-Bonno-LodgingOS', 'Tsa-Bonno-HotelOS', 'Tsa-Bonno-Restaurant-Bar-POS', 'Tsa-Bonno-POS-Legacy']
    for (const prefix of otherPrefixes) {
      if (prefix !== product.artifactPrefix && name.toLowerCase().startsWith(prefix.toLowerCase())) {
        throw manifestError('CROSS_PRODUCT_ASSET', `${field} references a different product's artifact: ${name}`)
      }
    }
  }
  // electron-updater replaces spaces with '-'; we require already-safe names.
  if (/\s/.test(name)) throw manifestError('INVALID_ASSET', `${field} must not contain whitespace: ${name}`)
  return name
}

/** @param {string} name */
function isWindowsInstallerName(name) {
  return name.toLowerCase().endsWith('.exe')
}

/** @param {string} value */
function isBase64Sha512(value) {
  const trimmed = value.trim()
  if (trimmed.length < 80 || trimmed.length > 96) return false
  let decoded
  try { decoded = Buffer.from(trimmed, 'base64') } catch { return false }
  return decoded.length === 64
}

/** @param {string} code @param {string} message */
function manifestError(code, message) {
  const err = /** @type {Error & {code:string}} */ (new Error(message))
  err.code = code
  err.name = 'ReleaseManifestError'
  return err
}

/**
 * Resolve an artifact reference to its canonical download URL under the fixed
 * repository + tag. Rejects anything that would escape that base.
 * @param {string} canonicalBase `https://github.com/<owner>/<repo>/releases/download/<tag>`
 * @param {string} assetName
 */
export function resolveArtifactUrl(canonicalBase, assetName) {
  const base = canonicalBase.replace(/\/+$/, '')
  const name = safeAssetName(assetName, null)
  // Prevent breaking out of the download base.
  const resolved = new URL(name.replace(/ /g, '-'), base + '/').toString()
  if (!resolved.startsWith(base + '/')) throw manifestError('EXTERNAL_PATH', `artifact escapes canonical base: ${assetName}`)
  return resolved
}
