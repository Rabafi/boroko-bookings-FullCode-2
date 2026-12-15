import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import * as yaml from 'js-yaml'

import { RELEASE_PRODUCTS, RELEASE_PRODUCT_IDS, isReleaseProduct, getReleaseTagDownloadBase } from '../src/shared/releases/releaseProducts.js'
import { normalizeReleaseVersion, isStableReleaseVersion, isPrereleaseVersion, compareVersions, isNewerVersion, stripVersionPrefix } from '../src/shared/releases/releaseVersion.js'
import { parseUpdateManifest, resolveArtifactUrl } from '../src/shared/releases/releaseManifest.js'
import { artifactFingerprint, canonicalJson, sha512Base64 } from '../src/shared/releases/releaseArtifact.js'
import { listRecentPublishedReleases, findReleaseByTagOrVersion, normalizeGitHubRelease, discoveryError } from '../src/shared/releases/releaseDiscovery.js'
import { verifyReleaseArtifacts } from '../src/shared/releases/releaseVerification.js'

// ---------- product mapping (verified against builder config + product defs) ----------
test('product mapping preserves identities + fixed per-product feeds', () => {
  assert.deepEqual(RELEASE_PRODUCT_IDS, ['lodge-camp', 'hotel', 'hospitality-pos'])
  assert.equal(RELEASE_PRODUCTS['lodge-camp'].appId, 'com.boroko.bookings')
  assert.equal(RELEASE_PRODUCTS['lodge-camp'].appDataName, 'boroko-bookings')
  assert.equal(RELEASE_PRODUCTS['lodge-camp'].repoOwner + '/' + RELEASE_PRODUCTS['lodge-camp'].repoName, 'Rabafi/boroko-bookings-releases')
  assert.equal(RELEASE_PRODUCTS.hotel.appId, 'com.boroko.hotel')
  assert.equal(RELEASE_PRODUCTS.hotel.appDataName, 'boroko-hotel')
  assert.equal('Rabafi/' + RELEASE_PRODUCTS.hotel.repoName, 'Rabafi/boroko-hotel-releases')
  assert.equal(RELEASE_PRODUCTS['hospitality-pos'].appId, 'com.boroko.hospitalitypos')
  assert.equal(RELEASE_PRODUCTS['hospitality-pos'].appDataName, 'boroko-hospitality-pos')
  assert.equal('Rabafi/' + RELEASE_PRODUCTS['hospitality-pos'].repoName, 'Rabafi/boroko-hospitality-pos-releases')
  // Legacy POS not in scope
  assert.equal(isReleaseProduct('legacy-pos'), false)
  assert.equal(isReleaseProduct('com.boroko.poslegacy'), false)
})

test('canonical tag download base derived from fixed repo + tag', () => {
  const base = getReleaseTagDownloadBase('lodge-camp', 'v1.2.3')
  assert.equal(base, 'https://github.com/Rabafi/boroko-bookings-releases/releases/download/v1.2.3')
  assert.throws(() => getReleaseTagDownloadBase('lodge-camp', '../evil'), /Invalid release tag/)
  assert.throws(() => getReleaseTagDownloadBase('lodge-camp', 'a b'), /Invalid release tag/)
})

// ---------- version normalization (electron-updater semver semantics) ----------
test('version normalization consistent with updater', () => {
  assert.equal(stripVersionPrefix('v1.2.3'), '1.2.3')
  assert.equal(normalizeReleaseVersion('v1.2.3'), '1.2.3')
  assert.equal(normalizeReleaseVersion(' 1.2.3 '), '1.2.3')
  assert.equal(normalizeReleaseVersion('V1.2.3'), '1.2.3')
  assert.equal(normalizeReleaseVersion('1.2.3+build.5'), '1.2.3') // build metadata dropped for identity
  assert.equal(normalizeReleaseVersion('1.2.3-rc.1'), '1.2.3-rc.1')
  assert.equal(normalizeReleaseVersion('1.2'), null)
  assert.equal(normalizeReleaseVersion('1.2.3.4'), null)
  assert.equal(normalizeReleaseVersion('01.2.3'), null)
  assert.equal(normalizeReleaseVersion('latest'), null)
  assert.equal(normalizeReleaseVersion(''), null)
  assert.equal(isStableReleaseVersion('1.2.3'), true)
  assert.equal(isStableReleaseVersion('1.2.3-rc.1'), false)
  assert.equal(isStableReleaseVersion('v1.2.3'), true)
  assert.equal(isPrereleaseVersion('1.2.3-beta'), true)
  // electron-updater semver comparison
  assert.equal(compareVersions('1.2.3', '1.2.10'), -1)
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0)
  assert.equal(compareVersions('1.2.3-rc.1', '1.2.3'), -1) // prerelease < release
  assert.equal(isNewerVersion('1.2.4', '1.2.3'), true)
  assert.equal(isNewerVersion('1.2.3', '1.2.3'), false)
})

// ---------- real latest.yml schema ----------
function sha512b64(s) { return createHash('sha512').update(s).digest('base64') }
function makeManifest(version, exeName, { size = 100, sha512 = sha512b64('x'), extra = '', pathName } = {}) {
  return `version: ${version}\nfiles:\n  - url: ${exeName}\n    sha512: ${sha512}\n    size: ${size}\n  - url: ${exeName}.blockmap\n    sha512: ${sha512b64('blockmap')}\n    size: 10\npath: ${pathName ?? exeName}\nsha512: ${sha512}\nreleaseDate: '2026-12-01T00:00:00.000Z'\n${extra}`
}

test('parses real electron-builder latest.yml schema', () => {
  const sha = sha512b64('installer-bytes')
  const m = parseUpdateManifest(yaml, makeManifest('1.4.0', 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe', { sha512: sha }), { productId: 'lodge-camp' })
  assert.equal(m.version, '1.4.0')
  assert.equal(m.files.length, 2)
  assert.equal(m.files[0].url, 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe')
  assert.equal(m.files[0].sha512, sha)
  assert.equal(m.path, 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe')
  assert.equal(m.sha512, sha)
})

test('rejects malformed manifest: version, missing files, bad sha512, missing size', () => {
  const exe = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'
  assert.throws(() => parseUpdateManifest(yaml, makeManifest('not-semver', exe), { productId: 'lodge-camp' }), /version/i)
  assert.throws(() => parseUpdateManifest(yaml, `version: 1.4.0`, { productId: 'lodge-camp' }), /no files/i)
  assert.throws(() => parseUpdateManifest(yaml, makeManifest('1.4.0', exe, { sha512: 'deadbeef' }), { productId: 'lodge-camp' }), /sha512/i)
  assert.throws(() => parseUpdateManifest(yaml, `version: 1.4.0\nfiles:\n  - url: ${exe}\n    sha512: ${sha512b64('x')}\n`, { productId: 'lodge-camp' }), /size/i)
  assert.throws(() => parseUpdateManifest(yaml, 'not: [valid', { productId: 'lodge-camp' }), /YAML|parse|map/i)
  assert.throws(() => parseUpdateManifest(yaml, '', { productId: 'lodge-camp' }))
  // no windows installer
  assert.throws(() => parseUpdateManifest(yaml, makeManifest('1.4.0', 'README.md'), { productId: 'lodge-camp' }), /installer/i)
})

test('rejects external paths, traversal, cross-product assets', () => {
  const sha = sha512b64('x')
  const exe = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'
  // external URL
  assert.throws(() => parseUpdateManifest(yaml, `version: 1.4.0\nfiles:\n  - url: https://evil.example/${exe}\n    sha512: ${sha}\n    size: 1\n`, { productId: 'lodge-camp' }), /external|URL/i)
  // scheme
  assert.throws(() => parseUpdateManifest(yaml, `version: 1.4.0\nfiles:\n  - url: file:///${exe}\n    sha512: ${sha}\n    size: 1\n`, { productId: 'lodge-camp' }), /external|not a URL/i)
  // traversal
  assert.throws(() => parseUpdateManifest(yaml, `version: 1.4.0\nfiles:\n  - url: ../${exe}\n    sha512: ${sha}\n    size: 1\n`, { productId: 'lodge-camp' }), /traversal|\.\./i)
  // absolute
  assert.throws(() => parseUpdateManifest(yaml, `version: 1.4.0\nfiles:\n  - url: /abs/${exe}\n    sha512: ${sha}\n    size: 1\n`, { productId: 'lodge-camp' }), /absolute|external/i)
  // cross-product artifact name (HotelOS inside lodge-camp product)
  assert.throws(() => parseUpdateManifest(yaml, makeManifest('1.4.0', 'Tsa-Bonno-HotelOS-1.4.0-x64.exe'), { productId: 'lodge-camp' }), /cross-product|different product/i)
  // legacy POS artifact
  assert.throws(() => parseUpdateManifest(yaml, makeManifest('1.4.0', 'Tsa-Bonno-POS-Legacy-1.4.0-ia32.exe'), { productId: 'hospitality-pos' }), /cross-product|different product/i)
})

test('manifest stagingPercentage surfaced (Command Central is sole authority)', () => {
  const exe = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'
  const m = parseUpdateManifest(yaml, makeManifest('1.4.0', exe, { extra: 'stagingPercentage: 5' }), { productId: 'lodge-camp' })
  assert.equal(m.stagingPercentage, 5)
})

test('resolveArtifactUrl cannot escape canonical base', () => {
  const base = 'https://github.com/Rabafi/boroko-bookings-releases/releases/download/v1.4.0'
  assert.equal(resolveArtifactUrl(base, 'a.exe'), base + '/a.exe')
  assert.throws(() => resolveArtifactUrl(base, '../x'), /traversal|\.\./i)
  assert.throws(() => resolveArtifactUrl(base, 'http://evil/x'), /external|not a URL/i)
})

// ---------- artifact fingerprint ----------
test('artifact fingerprint: notes excluded; artifact identity changes detected', () => {
  const pinned = { github_owner: 'Rabafi', github_repo: 'boroko-bookings-releases', github_tag: 'v1.4.0', version: '1.4.0', artifacts: [{ name: 'a.exe', size: 100, digest_sha256: 'x', manifest_sha512: 'y' }] }
  const fp1 = artifactFingerprint(pinned)
  // notes/title not part of fingerprint (ordinary notes edit preserves approval)
  assert.equal(artifactFingerprint({ ...pinned, release_notes: 'edited' }), fp1)
  assert.equal(artifactFingerprint({ ...pinned, name: 'renamed title' }), fp1)
  // artifact identity change -> different fingerprint
  assert.notEqual(artifactFingerprint({ ...pinned, artifacts: [{ name: 'a.exe', size: 101, digest_sha256: 'x', manifest_sha512: 'y' }] }), fp1)
  assert.notEqual(artifactFingerprint({ ...pinned, artifacts: [{ name: 'a.exe', size: 100, digest_sha256: 'z', manifest_sha512: 'y' }] }), fp1)
  assert.notEqual(artifactFingerprint({ ...pinned, artifacts: [{ name: 'a.exe', size: 100, digest_sha256: 'x', manifest_sha512: 'z' }] }), fp1)
  assert.notEqual(artifactFingerprint({ ...pinned, github_tag: 'v1.4.1' }), fp1)
  // canonical json stable
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }))
  assert.ok(sha512Base64(Buffer.from('x')).length >= 80)
})

// ---------- GitHub release normalization ----------
function ghRelease(overrides = {}) {
  const exe = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'
  return {
    id: 12345, node_id: 'RE_x', tag_name: 'v1.4.0', name: '1.4.0', draft: false, prerelease: false,
    published_at: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', body: 'notes', html_url: 'https://github.com/Rabafi/boroko-bookings-releases/releases/tag/v1.4.0',
    assets: [
      { id: 1, node_id: 'A1', name: exe, size: 100, state: 'uploaded', content_type: 'application/x-msdownload', updated_at: '2026-12-01T00:00:00Z', digest: 'sha256:' + 'a'.repeat(64), browser_download_url: `https://github.com/Rabafi/boroko-bookings-releases/releases/download/v1.4.0/${exe}` },
      { id: 2, node_id: 'A2', name: 'latest.yml', size: 200, state: 'uploaded', updated_at: '2026-12-01T00:00:00Z', browser_download_url: 'https://github.com/Rabafi/boroko-bookings-releases/releases/download/v1.4.0/latest.yml' },
      { id: 3, node_id: 'A3', name: exe + '.blockmap', size: 50, state: 'uploaded', browser_download_url: `https://github.com/Rabafi/boroko-bookings-releases/releases/download/v1.4.0/${exe}.blockmap` }
    ],
    ...overrides
  }
}

test('normalizeGitHubRelease', () => {
  const r = normalizeGitHubRelease(ghRelease(), 'Rabafi/boroko-bookings-releases')
  assert.equal(r.version, '1.4.0')
  assert.equal(r.tag, 'v1.4.0')
  assert.equal(r.published, true)
  assert.equal(r.draft, false)
  assert.equal(r.prerelease, false)
  assert.equal(r.assets.find((a) => a.name.endsWith('.exe')).digest_sha256, 'a'.repeat(64))
  // draft rejected upstream
  assert.equal(normalizeGitHubRelease(ghRelease({ draft: true }), 'Rabafi/boroko-bookings-releases').draft, true)
  // wrong repo claim
  assert.throws(() => normalizeGitHubRelease(ghRelease({ full_name: 'Evil/other' }), 'Rabafi/boroko-bookings-releases'), /repository/i)
  // asset in wrong repo
  assert.throws(() => normalizeGitHubRelease(ghRelease({ assets: [{ id: 1, name: 'x.exe', size: 1, browser_download_url: 'https://github.com/Evil/other/releases/download/v1.4.0/x.exe' }] }), 'Rabafi/boroko-bookings-releases'), /cross-product|not in repository/i)
  // external asset host
  assert.throws(() => normalizeGitHubRelease(ghRelease({ assets: [{ id: 1, name: 'x.exe', size: 1, browser_download_url: 'https://evil.example/x.exe' }] }), 'Rabafi/boroko-bookings-releases'), /external|github/i)
  // malformed
  assert.throws(() => normalizeGitHubRelease({ id: 1 }, 'Rabafi/boroko-bookings-releases'), /tag_name/i)
})

// ---------- discovery with controlled fixtures ----------
function makeFetch(routes) {
  return async (url) => {
    const key = Object.keys(routes).find((k) => url.includes(k))
    if (!key) return new Response(JSON.stringify({ message: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })
    const r = routes[key]
    if (r instanceof Response) return r
    if (typeof r === 'function') return r(url)
    if (r === 'THROW') throw new Error('network down')
    return new Response(typeof r === 'string' ? r : JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}

test('listRecentPublishedReleases: fixed repo, bounded pagination, exclude drafts, prereleases flagged, independent', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(url)
    const page = new URL(url).searchParams.get('page')
    assert.ok(url.startsWith('https://api.github.com/repos/Rabafi/boroko-bookings-releases/releases'))
    if (page === '1') return new Response(JSON.stringify([ghRelease({ id: 3, tag_name: 'v1.5.0' }), ghRelease({ id: 2, tag_name: 'v1.4.0' }), ghRelease({ id: 99, tag_name: 'v9.9.9', draft: true }), ghRelease({ id: 98, tag_name: 'v1.6.0-beta', prerelease: true })]), { status: 200 })
    return new Response(JSON.stringify([]), { status: 200 })
  }
  const releases = await listRecentPublishedReleases({ fetchImpl, productId: 'lodge-camp', perPage: 4, maxPages: 5 })
  assert.ok(releases.every((r) => !r.draft))
  assert.equal(releases.find((r) => r.version === '9.9.9'), undefined) // draft excluded
  const pre = releases.find((r) => r.version === '1.6.0-beta')
  assert.ok(pre && pre.prerelease === true) // flagged ineligible for stable
  // bounded pagination
  assert.ok(calls.length <= 5)
  // only the fixed repo is queried
  assert.ok(calls.every((u) => u.includes('Rabafi/boroko-bookings-releases')))
})

test('discovery handles timeouts, rate limits, malformed data', async () => {
  // timeout
  const timeoutFetch = () => new Promise((_, reject) => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
  await assert.rejects(() => listRecentPublishedReleases({ fetchImpl: timeoutFetch, productId: 'lodge-camp' }), (e) => e.code === 'TIMEOUT')
  // rate limit
  const rl = makeFetch({ releases: new Response('[]', { status: 429, headers: { 'retry-after': '30' } }) })
  await assert.rejects(() => listRecentPublishedReleases({ fetchImpl: rl, productId: 'lodge-camp' }), (e) => e.code === 'RATE_LIMITED' && e.retryable === true)
  const rl403 = makeFetch({ releases: new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }) })
  await assert.rejects(() => listRecentPublishedReleases({ fetchImpl: rl403, productId: 'lodge-camp' }), (e) => e.code === 'RATE_LIMITED')
  // malformed
  const bad = makeFetch({ releases: 'this is not json' })
  await assert.rejects(() => listRecentPublishedReleases({ fetchImpl: bad, productId: 'lodge-camp' }), (e) => e.code === 'MALFORMED_DATA')
  // repo not found
  const nf = makeFetch({})
  await assert.rejects(() => listRecentPublishedReleases({ fetchImpl: nf, productId: 'hotel' }), (e) => e.code === 'REPO_NOT_FOUND' || e.code === 'GITHUB_ERROR')
})

test('exact tag / version lookup for older releases', async () => {
  const seen = []
  const fetchImpl = async (url) => { seen.push(url); return new Response(JSON.stringify(ghRelease({ tag_name: 'v1.0.0', id: 5 })), { status: 200 }) }
  const r1 = await findReleaseByTagOrVersion({ fetchImpl, productId: 'lodge-camp', tagOrVersion: 'v1.0.0' })
  assert.equal(r1.version, '1.0.0') // normalized from the release tag
  assert.ok(seen[0].endsWith('/releases/tags/v1.0.0'))
  // version without v -> tries vX.Y.Z
  const seen2 = []
  const fetchImpl2 = async (url) => { seen2.push(url); if (url.endsWith('/releases/tags/1.2.3')) return new Response('{}', { status: 404 }); return new Response(JSON.stringify(ghRelease({ tag_name: 'v1.2.3' })), { status: 200 }) }
  await findReleaseByTagOrVersion({ fetchImpl: fetchImpl2, productId: 'lodge-camp', tagOrVersion: '1.2.3' })
  assert.ok(seen2.some((u) => u.endsWith('/releases/tags/v1.2.3')))
  // tag not found
  await assert.rejects(() => findReleaseByTagOrVersion({ fetchImpl: async () => new Response('{}', { status: 404 }), productId: 'lodge-camp', tagOrVersion: 'v9.9.9' }), (e) => e.code === 'TAG_NOT_FOUND')
})

// ---------- artifact verification ----------
test('verifyReleaseArtifacts: full trusted verification + what each check proves', async () => {
  const exeBytes = Buffer.from('REAL-WINDOWS-INSTALLER-BYTES')
  const exe = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'
  const sha512 = createHash('sha512').update(exeBytes).digest('base64')
  const sha256 = createHash('sha256').update(exeBytes).digest('hex')
  const size = exeBytes.length
  const manifest = makeManifest('1.4.0', exe, { size, sha512 })
  const release = normalizeGitHubRelease(ghRelease({
    assets: [
      { id: 1, node_id: 'A1', name: exe, size, state: 'uploaded', updated_at: '2026-12-01T00:00:00Z', digest: 'sha256:' + sha256, browser_download_url: `https://github.com/Rabafi/boroko-bookings-releases/releases/download/v1.4.0/${exe}` },
      { id: 2, node_id: 'A2', name: 'latest.yml', size: Buffer.byteLength(manifest), state: 'uploaded', browser_download_url: 'https://github.com/Rabafi/boroko-bookings-releases/releases/download/v1.4.0/latest.yml' }
    ]
  }), 'Rabafi/boroko-bookings-releases')

  const fetchImpl = async (url) => {
    if (url.endsWith('latest.yml')) return new Response(manifest, { status: 200 })
    if (url.endsWith(exe)) return new Response(exeBytes, { status: 200 })
    return new Response('nope', { status: 404 })
  }

  const res = await verifyReleaseArtifacts({ yamlModule: yaml, fetchImpl, productId: 'lodge-camp', release })
  assert.equal(res.verified, true, JSON.stringify(res.reasons))
  assert.equal(res.state, 'verified')
  assert.ok(res.evidence.fingerprint)
  const names = res.checks.map((c) => c.name)
  for (const required of ['repository_fixed', 'release_published', 'not_prerelease', 'manifest_present', 'manifest_schema', 'manifest_version_match', 'installer_present', 'size_match', 'sha512_match', 'github_digest_match', 'publisher_signature_check_preserved']) {
    assert.ok(names.includes(required), `missing check ${required}`)
  }
  assert.ok(res.checks.every((c) => typeof c.name === 'string'))
})

test('verifyReleaseArtifacts: missing/mismatched assets rejected', async () => {
  const exe = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'
  // no latest.yml asset
  let release = normalizeGitHubRelease(ghRelease({ assets: [{ id: 1, name: exe, size: 1, state: 'uploaded' }] }), 'Rabafi/boroko-bookings-releases')
  let res = await verifyReleaseArtifacts({ yamlModule: yaml, fetchImpl: async () => new Response('', { status: 200 }), productId: 'lodge-camp', release })
  assert.equal(res.verified, false)
  assert.ok(res.reasons.some((r) => r.includes('MANIFEST_MISSING')))

  // manifest version mismatch + missing installer
  const manifest = makeManifest('9.9.9', 'NOPE.exe')
  release = normalizeGitHubRelease(ghRelease({ assets: [
    { id: 1, name: exe, size: 1, state: 'uploaded' },
    { id: 2, name: 'latest.yml', size: Buffer.byteLength(manifest), state: 'uploaded' }
  ] }), 'Rabafi/boroko-bookings-releases')
  res = await verifyReleaseArtifacts({ yamlModule: yaml, fetchImpl: async (u) => new Response(u.endsWith('latest.yml') ? manifest : '', { status: 200 }), productId: 'lodge-camp', release })
  assert.equal(res.verified, false)
})

test('verifyReleaseArtifacts: sha512 mismatch + wrong-product + prerelease rejected', async () => {
  const exeBytes = Buffer.from('ACTUAL-BYTES')
  const exe = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'
  const manifest = makeManifest('1.4.0', exe, { size: exeBytes.length, sha512: sha512b64('DIFFERENT-BYTES') })
  const release = normalizeGitHubRelease(ghRelease({ assets: [
    { id: 1, name: exe, size: exeBytes.length, state: 'uploaded' },
    { id: 2, name: 'latest.yml', size: Buffer.byteLength(manifest), state: 'uploaded' }
  ] }), 'Rabafi/boroko-bookings-releases')
  const res = await verifyReleaseArtifacts({ yamlModule: yaml, fetchImpl: async (u) => new Response(u.endsWith('latest.yml') ? manifest : exeBytes, { status: 200 }), productId: 'lodge-camp', release })
  assert.equal(res.verified, false)
  assert.ok(res.reasons.includes('SHA512_MISMATCH'))

  // prerelease
  const pre = normalizeGitHubRelease(ghRelease({ tag_name: 'v1.4.0-beta', prerelease: true }), 'Rabafi/boroko-bookings-releases')
  const res2 = await verifyReleaseArtifacts({ yamlModule: yaml, fetchImpl: async () => new Response('', { status: 200 }), productId: 'lodge-camp', release: pre })
  assert.equal(res2.verified, false)
})

test('discoveryError shape', () => {
  const e = discoveryError('X', 'msg', { a: 1 })
  assert.equal(e.code, 'X'); assert.equal(e.message, 'msg'); assert.deepEqual(e.detail, { a: 1 })
})
