// @ts-check
/**
 * GitHub Releases discovery for the fixed per-product repository.
 *
 * - Only the fixed `Rabafi/<product>-releases` repository is queried.
 * - Bounded pagination; recent published releases; exact tag / version lookup
 *   for older releases; excludes drafts; prereleases are kept ineligible for
 *   stable distribution; timeouts, rate limits, malformed data and
 *   per-product independent feed failures are explicit.
 *
 * `fetchImpl` is injectable for controlled fixtures (no network in tests).
 */
import { isStableReleaseVersion, normalizeReleaseVersion, stripVersionPrefix } from './releaseVersion.js'
import { getReleaseProduct, getReleaseRepoSlug } from './releaseProducts.js'

export const DISCOVERY_DEFAULTS = Object.freeze({
  perPage: 20,
  maxPages: 3,            // bounded pagination
  maxReleases: 50,
  timeoutMs: 15000,
  maxManifestBytes: 256 * 1024,
  maxMetadataBytes: 4 * 1024 * 1024,
  maxArtifactBytes: 1024 * 1024 * 1024 // sanity bound for a single download verification
})

const GITHUB_API = 'https://api.github.com'

/** Structured discovery error. @param {string} code @param {string} message @param {Record<string,unknown>} [detail] */
export function discoveryError(code, message, detail = {}) {
  const err = /** @type {Error & {code:string, detail:Record<string,unknown>, retryable?:boolean, retryAfterMs?:number}} */ (new Error(message))
  err.code = code
  err.name = 'ReleaseDiscoveryError'
  err.detail = detail
  return err
}

/** @param {Response} res @param {string} url */
function checkRateLimit(res, url) {
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers.get('x-ratelimit-remaining')
    const retryAfter = res.headers.get('retry-after')
    const rateLimited = res.status === 429 || remaining === '0' || (retryAfter != null && retryAfter !== '')
    if (rateLimited) {
      const err = discoveryError('RATE_LIMITED', `GitHub rate limit hit for ${url}`, { status: res.status, retryAfter: retryAfter ?? null, remaining: remaining ?? null })
      err.retryable = true
      if (retryAfter && /^\d+$/.test(retryAfter)) err.retryAfterMs = Number(retryAfter) * 1000
      throw err
    }
  }
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {{timeoutMs:number, headers?:Record<string,string>, maxBytes?:number, token?:string}} opts
 * @returns {Promise<{status:number, headers:Headers, text:string, json:unknown}>}
 */
export async function fetchBounded(fetchImpl, url, opts) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs)
  /** @type {Record<string,string>} */
  const headers = {
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'tsa-bonno-release-discovery',
    ...(opts.headers || {}),
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {})
  }
  let res
  try {
    res = await fetchImpl(url, { headers, signal: controller.signal, redirect: 'follow' })
  } catch (err) {
    const e = /** @type {any} */ (err)
    if (e?.name === 'AbortError' || controller.signal.aborted) throw discoveryError('TIMEOUT', `Request timed out after ${opts.timeoutMs}ms: ${url}`, { url })
    throw discoveryError('NETWORK_ERROR', `Request failed: ${e?.message || String(err)}`, { url })
  } finally { clearTimeout(timer) }

  checkRateLimit(res, url)

  const maxBytes = opts.maxBytes ?? DISCOVERY_DEFAULTS.maxMetadataBytes
  const contentLength = res.headers.get('content-length')
  if (contentLength && Number(contentLength) > maxBytes) throw discoveryError('RESPONSE_TOO_LARGE', `Response exceeds ${maxBytes} bytes: ${url}`, { url, contentLength })
  const text = await readBoundedText(res, maxBytes, url)
  let json = null
  const trimmed = text.trim()
  if (trimmed) {
    try { json = JSON.parse(trimmed) } catch { json = undefined } // caller decides; malformed data is explicit
  }
  return { status: res.status, headers: res.headers, text, json }
}

/** @param {Response} res @param {number} maxBytes @param {string} url */
async function readBoundedText(res, maxBytes, url) {
  // Read with a hard cap regardless of content-length honesty.
  const reader = res.body?.getReader?.()
  if (!reader) {
    const text = await res.text()
    if (text.length > maxBytes) throw discoveryError('RESPONSE_TOO_LARGE', `Response exceeds ${maxBytes} bytes: ${url}`, { url })
    return text
  }
  /** @type {Uint8Array[]} */
  const chunks = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) { try { await reader.cancel() } catch {} throw discoveryError('RESPONSE_TOO_LARGE', `Response exceeds ${maxBytes} bytes: ${url}`, { url }) }
    chunks.push(value)
  }
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)))
  return buf.toString('utf8')
}

/**
 * Normalize one GitHub release object. Rejects malformed entries.
 * @param {unknown} raw @param {string} repoSlug
 */
export function normalizeGitHubRelease(raw, repoSlug) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw discoveryError('MALFORMED_RELEASE', 'GitHub release entry is not an object')
  const r = /** @type {Record<string, any>} */ (raw)

  // Repository pinning: reject data claiming to be from another repo.
  if (r.full_name || r.repository?.full_name) {
    const claimed = String(r.full_name || r.repository?.full_name)
    if (claimed.toLowerCase() !== repoSlug.toLowerCase()) throw discoveryError('WRONG_REPOSITORY', `Release claims repository ${claimed}, expected ${repoSlug}`)
  }
  if (typeof r.tag_name !== 'string' || r.tag_name.trim() === '') throw discoveryError('MALFORMED_RELEASE', 'Release has no tag_name')
  const tag = r.tag_name.trim()
  if (/[\s/\\]/.test(tag) || tag.includes('..')) throw discoveryError('MALFORMED_RELEASE', `Unsafe tag name: ${tag}`)

  const version = normalizeReleaseVersion(stripVersionPrefix(tag))
  if (!version) throw discoveryError('INVALID_VERSION', `Release tag is not semver: ${tag}`)

  const draft = r.draft === true
  const prerelease = r.prerelease === true || isPrereleaseTag(tag)
  const publishedAt = typeof r.published_at === 'string' && !Number.isNaN(Date.parse(r.published_at)) ? new Date(r.published_at).toISOString() : null
  const createdAt = typeof r.created_at === 'string' && !Number.isNaN(Date.parse(r.created_at)) ? new Date(r.created_at).toISOString() : null

  /** @type {any[]} */
  const assets = Array.isArray(r.assets) ? r.assets : []
  const normAssets = assets.map((a) => normalizeAsset(a, repoSlug))

  return {
    github_release_id: Number.isFinite(r.id) ? r.id : null,
    node_id: typeof r.node_id === 'string' ? r.node_id : null,
    tag,
    version,
    name: typeof r.name === 'string' ? r.name : null,
    draft,
    prerelease,
    // Published = not draft and has a publication timestamp (GitHub `published_at`).
    published: !draft && publishedAt !== null,
    published_at: publishedAt,
    created_at: createdAt,
    html_url: typeof r.html_url === 'string' ? r.html_url : null,
    release_notes: typeof r.body === 'string' ? r.body : '',
    assets: normAssets
  }
}

/** @param {unknown} raw @param {string} repoSlug */
function normalizeAsset(raw, repoSlug) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw discoveryError('MALFORMED_ASSET', 'GitHub asset entry is not an object')
  const a = /** @type {Record<string, any>} */ (raw)
  if (typeof a.name !== 'string' || a.name.trim() === '') throw discoveryError('MALFORMED_ASSET', 'Asset has no name')
  const size = Number(a.size)
  // GitHub `digest` field: `sha256:<hex>` when present. Otherwise unknown.
  let digestSha256 = null
  if (typeof a.digest === 'string') {
    const m = /^sha256:([0-9a-fA-F]{64})$/.exec(a.digest.trim())
    digestSha256 = m ? m[1].toLowerCase() : null
  }
  const browserUrl = typeof a.browser_download_url === 'string' ? a.browser_download_url : null
  if (browserUrl) assertCanonicalAssetUrl(browserUrl, a.name, repoSlug)
  return {
    github_asset_id: Number.isFinite(a.id) ? a.id : null,
    node_id: typeof a.node_id === 'string' ? a.node_id : null,
    name: a.name,
    label: typeof a.label === 'string' ? a.label : null,
    content_type: typeof a.content_type === 'string' ? a.content_type : null,
    state: typeof a.state === 'string' ? a.state : null, // 'uploaded' is required for eligibility
    size: Number.isFinite(size) && size >= 0 ? size : null,
    created_at: typeof a.created_at === 'string' ? a.created_at : null,
    updated_at: typeof a.updated_at === 'string' ? a.updated_at : null,
    digest_sha256: digestSha256,
    browser_download_url: browserUrl
  }
}

/** A GitHub asset download URL must be the canonical GitHub release download URL in THIS repo. @param {string} url @param {string} name @param {string} repoSlug */
function assertCanonicalAssetUrl(url, name, repoSlug) {
  let parsed
  try { parsed = new URL(url) } catch { throw discoveryError('MALFORMED_ASSET', `Invalid asset URL for ${name}`) }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') throw discoveryError('EXTERNAL_ASSET', `Asset ${name} is not hosted on github.com: ${url}`)
  if (!parsed.pathname.toLowerCase().startsWith(`/${repoSlug.toLowerCase()}/releases/download/`)) throw discoveryError('CROSS_PRODUCT_ASSET', `Asset ${name} is not in repository ${repoSlug}: ${url}`)
}

/** @param {string} tag */
function isPrereleaseTag(tag) { const n = normalizeReleaseVersion(tag); return n !== null && !isStableReleaseVersion(n) }

/**
 * List recent PUBLISHED (non-draft) releases for a product's fixed repo with
 * bounded pagination. Prereleases are returned flagged but not stable-eligible.
 * @param {{fetchImpl:typeof fetch, productId:string, token?:string, timeoutMs?:number, perPage?:number, maxPages?:number, maxReleases?:number}} opts
 */
export async function listRecentPublishedReleases(opts) {
  const product = getReleaseProduct(opts.productId)
  const repoSlug = `${product.repoOwner}/${product.repoName}`
  const perPage = clamp(opts.perPage ?? DISCOVERY_DEFAULTS.perPage, 1, 100)
  const maxPages = clamp(opts.maxPages ?? DISCOVERY_DEFAULTS.maxPages, 1, 20)
  const maxReleases = clamp(opts.maxReleases ?? DISCOVERY_DEFAULTS.maxReleases, 1, 200)
  const timeoutMs = opts.timeoutMs ?? DISCOVERY_DEFAULTS.timeoutMs
  /** @type {ReturnType<typeof normalizeGitHubRelease>[]} */
  const releases = []
  for (let page = 1; page <= maxPages && releases.length < maxReleases; page++) {
    const url = `${GITHUB_API}/repos/${repoSlug}/releases?per_page=${perPage}&page=${page}`
    const { status, json } = await fetchBounded(opts.fetchImpl, url, { timeoutMs, token: opts.token })
    if (status === 404) throw discoveryError('REPO_NOT_FOUND', `GitHub repository not found: ${repoSlug}`)
    if (status >= 400) throw discoveryError('GITHUB_ERROR', `GitHub returned ${status} for ${url}`, { status })
    if (!Array.isArray(json)) throw discoveryError('MALFORMED_DATA', `GitHub releases response is not an array (page ${page})`)
    if (json.length === 0) break
    for (const raw of json) {
      let rel
      try { rel = normalizeGitHubRelease(raw, repoSlug) }
      catch (err) {
        // repository/cross-product violations are feed-level integrity failures; malformed single entries are skipped
        if (err?.code === 'WRONG_REPOSITORY' || err?.code === 'CROSS_PRODUCT_ASSET' || err?.code === 'EXTERNAL_ASSET') throw err
        continue
      }
      if (rel.draft) continue // exclude drafts
      releases.push(rel)
      if (releases.length >= maxReleases) break
    }
    if (json.length < perPage) break
  }
  return releases
}

/**
 * Exact tag OR version lookup for older releases (manual recovery). Accepts
 * `1.2.3`, `v1.2.3`, or an exact tag. @param {{fetchImpl:typeof fetch, productId:string, tagOrVersion:string, token?:string, timeoutMs?:number}} opts
 */
export async function findReleaseByTagOrVersion(opts) {
  const product = getReleaseProduct(opts.productId)
  const repoSlug = `${product.repoOwner}/${product.repoName}`
  const raw = String(opts.tagOrVersion || '').trim()
  if (!raw) throw discoveryError('INVALID_TAG', 'A tag or version is required')
  // Candidate exact tags to try, in order. Never query any other repository.
  const normalized = normalizeReleaseVersion(stripVersionPrefix(raw))
  const candidates = []
  if (/[\s/\\]/.test(raw) || raw.includes('..')) throw discoveryError('INVALID_TAG', `Unsafe tag: ${raw}`)
  candidates.push(raw)                       // exact tag as given
  if (normalized && !candidates.includes(`v${normalized}`)) candidates.push(`v${normalized}`) // vX.Y.Z form
  if (normalized && !candidates.includes(normalized)) candidates.push(normalized)  // X.Y.Z form
  const timeoutMs = opts.timeoutMs ?? DISCOVERY_DEFAULTS.timeoutMs
  /** @type {unknown} */
  let lastErr = null
  for (const tag of [...new Set(candidates)]) {
    const url = `${GITHUB_API}/repos/${repoSlug}/releases/tags/${encodeURIComponent(tag)}`
    const { status, json } = await fetchBounded(opts.fetchImpl, url, { timeoutMs, token: opts.token })
    if (status === 404) { lastErr = discoveryError('TAG_NOT_FOUND', `No release for tag ${tag}`); continue }
    if (status >= 400) throw discoveryError('GITHUB_ERROR', `GitHub returned ${status} for ${url}`, { status })
    if (json == null || typeof json !== 'object') throw discoveryError('MALFORMED_DATA', `GitHub release response malformed for ${tag}`)
    const rel = normalizeGitHubRelease(json, repoSlug)
    if (rel.draft) throw discoveryError('DRAFT_RELEASE', `Release ${tag} is a draft; published releases only`)
    return rel
  }
  throw discoveryError('TAG_NOT_FOUND', `No published release found for ${raw} in ${repoSlug}`, { tried: [...new Set(candidates)], cause: lastErr?.message })
}

/** @param {number} n @param {number} lo @param {number} hi */
function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, Math.floor(n))) }

export { getReleaseRepoSlug }
