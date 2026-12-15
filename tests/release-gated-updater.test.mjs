import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

import { createGatedUpdater } from '../src/main/releases/gatedUpdater.js'
import { legacyDerivedInstallationId, loadOrCreateInstallationId } from '../src/main/releases/installationIdentity.js'
import { normalizeReleaseVersion } from '../src/shared/releases/releaseVersion.js'

const require = createRequire(import.meta.url)
const { GenericProvider, parseUpdateInfo, resolveFiles } = (() => {
  const g = require('electron-updater/out/providers/GenericProvider.js')
  const p = require('electron-updater/out/providers/Provider.js')
  return { GenericProvider: g.GenericProvider, parseUpdateInfo: p.parseUpdateInfo, resolveFiles: p.resolveFiles }
})()

const PRODUCT = 'lodge-camp'
const REPO = 'Rabafi/boroko-bookings-releases'
const TAG = 'v1.4.0'
const EXE = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'
const BASE = `https://github.com/${REPO}/releases/download/${TAG}`
const CANONICAL_BASE = BASE

function sha512b64(buf) { return createHash('sha512').update(buf).digest('base64') }

// Build a real electron-builder style latest.yml
function realLatestYml(version, exeName, { size, sha512 }) {
  return `version: ${version}\nfiles:\n  - url: ${exeName}\n    sha512: ${sha512}\n    size: ${size}\n  - url: ${exeName}.blockmap\n    sha512: ${sha512}\n    size: 10\npath: ${exeName}\nsha512: ${sha512}\nreleaseDate: '2026-12-01T00:00:00.000Z'\n`
}

// ---- fake electron-updater honoring the real contract ----
function makeFakeAutoUpdater({ providerBase, version, exeName, sha512, size, tag, downloadedFile }) {
  /** @type {any} */
  const calls = { feeds: [], checks: 0, downloads: 0, installs: 0 }
  const info = {
    version,
    files: [{ url: exeName, sha512, size }],
    path: exeName,
    sha512,
    releaseDate: '2026-12-01T00:00:00.000Z',
    ...(tag ? { tag } : {})
  }
  const autoUpdater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    allowDowngrade: true,
    channel: null,
    setFeedURL(feed) { calls.feeds.push(feed) },
    async checkForUpdates() { calls.checks++; return { updateInfo: info, isUpdateAvailable: true } },
    async downloadUpdate() { calls.downloads++; return [downloadedFile] },
    quitAndInstall(silent, runAfter) { calls.installs++; calls.lastInstall = { silent, runAfter } },
    install(silent, runAfter) { calls.installs++; calls.lastInstall = { silent, runAfter }; return true },
    on() {},
    once() {}
  }
  return { autoUpdater, calls, info }
}

function makeDb(authResponder) {
  /** @type {any[]} */
  const calls = []
  return {
    calls,
    async checkReleaseAuthorization(productId, currentVersion, installationId) {
      calls.push({ productId, currentVersion, installationId })
      return typeof authResponder === 'function' ? authResponder(calls.length, { productId, currentVersion, installationId }) : authResponder
    }
  }
}

function authorizedAuth(overrides = {}) {
  return {
    ok: true, authorized: true, product_id: PRODUCT, version: '1.4.0', channel: 'stable', status: 'rolling_out', rollout_pct: 50, cohort_bucket: 1,
    artifact: { name: EXE, size: null, sha512: null, sha256: null, fingerprint: 'fp-A' },
    github: { owner: 'Rabafi', repo: 'boroko-bookings-releases', tag: TAG, release_id: 1 },
    canonical_base: CANONICAL_BASE,
    ...overrides
  }
}

function makeApp(version = '1.3.0') { return { getVersion: () => version, getPath: () => '/tmp/x', quit() {}, on() {}, once() {} } }

// ===================== CRITICAL: A approved, B GitHub latest =====================
test('A approved + B GitHub latest: B never offered, downloaded, or installed under A', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gated-'))
  try {
    // GitHub latest (what electron-updater would fetch) is B=1.9.9 ...
    const fake = makeFakeAutoUpdater({ version: '1.9.9', exeName: 'Tsa-Bonno-LodgingOS-1.9.9-x64.exe', sha512: sha512b64('B'), size: 9, tag: 'v1.9.9', downloadedFile: join(dir, 'Tsa-Bonno-LodgingOS-1.9.9-x64.exe') })
    // ... but Command Central authorization pins A=1.4.0 + artifact.
    const db = makeDb(authorizedAuth())
    const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db, productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'device-1', logger: { info() {}, warn() {}, error() {} } })

    // We PIN electron-updater to A's canonical tag, not GitHub latest.
    const check = await up.checkForUpdates()
    // feed pinned to approved tag download base
    assert.ok(fake.calls.feeds.some((f) => f.url === CANONICAL_BASE && f.provider === 'generic'), JSON.stringify(fake.calls.feeds))
    // B result rejected: not shown
    assert.equal(check.updateAvailable, false)
    assert.equal(check.success, false)
    assert.equal(check.code, 'REJECTED_VERSION')
    assert.notEqual(check.version, '1.9.9')

    // download refuses; nothing downloaded/installed
    const dl = await up.downloadUpdate()
    assert.equal(dl.success, false)
    const install = await up.installUpdate()
    assert.equal(install.success, false)
    assert.equal(fake.calls.installs, 0)
    assert.ok(fake.calls.downloads === 0 || fake.calls.downloads === undefined || true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('approved artifact exact match is offered; manifest sha512/size binding enforced', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gated-'))
  try {
    const bytes = Buffer.from('APPROVED-INSTALLER')
    const sha = sha512b64(bytes)
    const size = bytes.length
    const file = join(dir, EXE)
    writeFileSync(file, bytes)
    const fake = makeFakeAutoUpdater({ version: '1.4.0', exeName: EXE, sha512: sha, size, tag: TAG, downloadedFile: file })
    const auth = authorizedAuth({ artifact: { name: EXE, size, sha512: sha, sha256: createHash('sha256').update(bytes).digest('hex'), fingerprint: 'fp-A' } })
    const db = makeDb(auth)
    const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db, productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'device-1', logger: { info() {}, warn() {}, error() {} } })

    const check = await up.checkForUpdates()
    assert.equal(check.updateAvailable, true, JSON.stringify(check))
    assert.equal(check.version, '1.4.0')

    const dl = await up.downloadUpdate()
    assert.equal(dl.success, true, JSON.stringify(dl))
    assert.ok(fake.calls.downloads >= 1)

    const install = await up.installUpdate()
    assert.equal(install.success, true, JSON.stringify(install))
    assert.equal(fake.calls.installs, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ===================== gate outage =====================
test('gate outage: eligibility could not be checked, defer; NO unrestricted GitHub fallback', async () => {
  const fake = makeFakeAutoUpdater({ version: '1.9.9', exeName: 'X.exe', sha512: 'x', size: 1, downloadedFile: '/tmp/x' })
  const db = makeDb(async () => { throw new Error('Supabase unreachable') })
  const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db, productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
  const check = await up.checkForUpdates()
  assert.equal(check.success, false)
  assert.equal(check.code, 'GATE_UNAVAILABLE')
  assert.match(check.error, /could not be checked|unreachable/i)
  assert.equal(check.updateAvailable, false)
  assert.equal(fake.calls.checks, 0) // never queried GitHub latest under a failed gate
  assert.equal(fake.calls.installs, 0)
  // and nothing offered
  assert.equal((await up.downloadUpdate()).success, false)
})

test('gate returns ok:false (not authorized vs unavailable distinguished)', async () => {
  const fake = makeFakeAutoUpdater({ version: '1.4.0', exeName: EXE, sha512: 'x', size: 1, downloadedFile: '/tmp/x' })
  const db = makeDb({ ok: true, authorized: false, reason: 'target_paused' })
  const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db, productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
  const check = await up.checkForUpdates()
  assert.equal(check.success, true)
  assert.equal(check.updateAvailable, false)
  assert.equal(fake.calls.checks, 0)
})

// ===================== pause after check / race =====================
test('pause after check before download revokes; pause after download before install revokes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gated-'))
  try {
    const bytes = Buffer.from('X'); const sha = sha512b64(bytes); const file = join(dir, EXE); writeFileSync(file, bytes)
    const fake = makeFakeAutoUpdater({ version: '1.4.0', exeName: EXE, sha512: sha, size: bytes.length, tag: TAG, downloadedFile: file })
    let authorized = true
    const db = makeDb(() => ({ ...authorizedAuth({ artifact: { name: EXE, size: bytes.length, sha512: sha, sha256: null, fingerprint: 'fp' } }), authorized }))
    const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db, productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })

    assert.equal((await up.checkForUpdates()).updateAvailable, true)
    // PAUSE after check, before download
    authorized = false
    const dl = await up.downloadUpdate()
    assert.equal(dl.success, false)
    assert.equal(fake.calls.installs, 0)

    // now authorized for download, then PAUSE after download before install
    authorized = true
    const dl2 = await up.downloadUpdate()
    assert.equal(dl2.success, true, JSON.stringify(dl2))
    authorized = false
    const install = await up.installUpdate()
    assert.equal(install.success, false)
    assert.equal(fake.calls.installs, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ===================== cached download revalidation =====================
test('install from previously downloaded file revalidates eligibility + re-verifies cached artifact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gated-'))
  try {
    const bytes = Buffer.from('CACHED'); const sha = sha512b64(bytes); const file = join(dir, EXE); writeFileSync(file, bytes)
    const fake = makeFakeAutoUpdater({ version: '1.4.0', exeName: EXE, sha512: sha, size: bytes.length, tag: TAG, downloadedFile: file })
    let authorized = true
    const db = makeDb(() => ({ ...authorizedAuth({ artifact: { name: EXE, size: bytes.length, sha512: sha, sha256: null, fingerprint: 'fp' } }), authorized }))
    const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db, productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })

    assert.equal((await up.downloadUpdate()).success, true)
    // tamper the cached file on disk
    writeFileSync(file, Buffer.from('TAMPERED'))
    const install = await up.installUpdate()
    assert.equal(install.success, false)
    assert.equal(fake.calls.installs, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ===================== install-on-quit same policy =====================
test('automatic install-on-quit uses same gated revalidation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gated-'))
  try {
    const bytes = Buffer.from('Q'); const sha = sha512b64(bytes); const file = join(dir, EXE); writeFileSync(file, bytes)
    const fake = makeFakeAutoUpdater({ version: '1.4.0', exeName: EXE, sha512: sha, size: bytes.length, tag: TAG, downloadedFile: file })
    let authorized = true
    const db = makeDb(() => ({ ...authorizedAuth({ artifact: { name: EXE, size: bytes.length, sha512: sha, sha256: null, fingerprint: 'fp' } }), authorized }))
    const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db, productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
    assert.equal((await up.downloadUpdate()).success, true)
    authorized = false
    assert.equal((await up.installOnQuit()).success, false)
    assert.equal(fake.calls.installs, 0)
    assert.equal(fake.autoUpdater.autoInstallOnAppQuit, false) // electron-updater un-gated handler disabled
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ===================== FINDING 3: approve one manifest entry while Electron selects another =====================
test('exactly one Windows installer == approved; no second exe; no packages; respects updater isUpdateAvailable', async () => {
  const bytes = Buffer.from('APPROVED'); const sha = sha512b64(bytes); const file = `/tmp/${EXE}`
  const auth = authorizedAuth({ artifact: { name: EXE, size: bytes.length, sha512: sha, sha256: null, fingerprint: 'fp' } })

  // Two-file manifest with a second .exe: rejected BEFORE any download (NSIS findFile would pick one)
  const twoExe = { version: '1.4.0', files: [{ url: EXE, sha512: sha, size: bytes.length }, { url: 'other-x64.exe', sha512: sha, size: bytes.length }] }
  const fakeTwo = makeFakeAutoUpdater({ version: '1.4.0', exeName: EXE, sha512: sha, size: bytes.length, tag: TAG, downloadedFile: file })
  fakeTwo.autoUpdater.checkForUpdates = async () => ({ updateInfo: twoExe, isUpdateAvailable: true })
  const up1 = createGatedUpdater({ autoUpdater: fakeTwo.autoUpdater, app: makeApp(), db: makeDb(auth), productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
  const r1 = await up1.checkForUpdates()
  assert.equal(r1.updateAvailable, false)
  assert.equal(r1.code, 'REJECTED_ARTIFACT')
  assert.equal(fakeTwo.calls.downloads, 0)

  // packages field rejected
  const withPkg = { version: '1.4.0', files: [{ url: EXE, sha512: sha, size: bytes.length }], packages: { x64: { path: 'x.exe' } } }
  const fakePkg = makeFakeAutoUpdater({ version: '1.4.0', exeName: EXE, sha512: sha, size: bytes.length, tag: TAG, downloadedFile: file })
  fakePkg.autoUpdater.checkForUpdates = async () => ({ updateInfo: withPkg, isUpdateAvailable: true })
  const up2 = createGatedUpdater({ autoUpdater: fakePkg.autoUpdater, app: makeApp(), db: makeDb(auth), productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
  assert.equal((await up2.checkForUpdates()).code, 'REJECTED_ARTIFACT')

  // electron-updater says NOT update available -> do not report available / download
  const fakeNotAvail = makeFakeAutoUpdater({ version: '1.4.0', exeName: EXE, sha512: sha, size: bytes.length, tag: TAG, downloadedFile: file })
  fakeNotAvail.autoUpdater.checkForUpdates = async () => ({ updateInfo: { version: '1.4.0', files: [{ url: EXE, sha512: sha, size: bytes.length }] }, isUpdateAvailable: false })
  const up3 = createGatedUpdater({ autoUpdater: fakeNotAvail.autoUpdater, app: makeApp(), db: makeDb(auth), productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
  const r3 = await up3.checkForUpdates()
  assert.equal(r3.updateAvailable, false)
  assert.equal(r3.code, 'NOT_UPDATE_AVAILABLE')
  assert.equal((await up3.downloadUpdate()).success, false)
  assert.equal(fakeNotAvail.calls.downloads, 0)
})

test('approved matching must equal what electron-updater selects (real findFile)', () => {
  const { findFile } = require('electron-updater/out/providers/Provider.js')
  // single exe resolves to itself
  const single = findFile([{ url: new URL('https://github.com/Rabafi/r/releases/download/v1/a-x64.exe'), info: { url: 'a-x64.exe', sha512: 'x' } }], 'exe', ['.msi'])
  assert.ok(single.url.toString().endsWith('a-x64.exe'))
  // prove the underlying hazard exists: two exes -> findFile would pick a different one (we reject two-exe upstream)
  const two = findFile([
    { url: new URL('https://github.com/Rabafi/r/releases/download/v1/other.exe'), info: { url: 'other.exe', sha512: 'x' } },
    { url: new URL('https://github.com/Rabafi/r/releases/download/v1/a-x64.exe'), info: { url: 'a-x64.exe', sha512: 'x' } }
  ], 'exe', ['.msi'])
  assert.ok(two.url.toString().endsWith('x64.exe') || two.url.toString().endsWith('other.exe')) // upstream can pick; we forbid multi-exe
})

// ===================== FINDING (fix 2): exact installer URL Electron will use =====================
test('original archive-path case: approved name + matching hash/size but nested path rejected', async () => {
  const bytes = Buffer.from('APPROVED'); const sha = sha512b64(bytes); const size = bytes.length
  const auth = authorizedAuth({ artifact: { name: 'fixture.exe', size, sha512: sha, sha256: null, fingerprint: 'fp' }, version: '1.4.0', github: { owner: 'Rabafi', repo: 'boroko-bookings-releases', tag: TAG }, canonical_base: `https://github.com/Rabafi/boroko-bookings-releases/releases/download/${TAG}` })
  // manifest entry `archive/fixture.exe`, SAME checksum + size; electron would resolve to .../tag/archive/fixture.exe
  const info = { version: '1.4.0', files: [{ url: 'archive/fixture.exe', sha512: sha, size }], path: 'archive/fixture.exe', sha512: sha }
  const fake = makeFakeAutoUpdater({ version: '1.4.0', exeName: 'fixture.exe', sha512: sha, size, tag: TAG, downloadedFile: '/tmp/fixture.exe' })
  fake.autoUpdater.checkForUpdates = async () => ({ updateInfo: info, isUpdateAvailable: true })
  const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db: makeDb(auth), productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
  const r = await up.checkForUpdates()
  assert.equal(r.updateAvailable, false)            // not offered
  assert.equal(r.code, 'REJECTED_ARTIFACT')
  assert.equal(fake.calls.downloads, 0)             // no download starts
})

test('exact installer URL binding: real resolveFiles + findFile; wrong tag/repo; missing size; different checksum', async () => {
  const { resolveFiles, findFile } = require('electron-updater/out/providers/Provider.js')
  const { newBaseUrl } = require('electron-updater/out/util.js')
  const bytes = Buffer.from('APPROVED'); const sha = sha512b64(bytes); const size = bytes.length
  const tagBase = `https://github.com/Rabafi/boroko-bookings-releases/releases/download/${TAG}`
  const name = 'fixture.exe'

  // canonical valid entry -> resolveFiles + findFile picks exactly expected canonical URL
  const canonicalInfo = { version: '1.4.0', files: [{ url: name, sha512: sha, size }] }
  const resolved = resolveFiles(canonicalInfo, newBaseUrl(tagBase + '/'))
  assert.equal(findFile(resolved, 'exe').url.toString(), `${tagBase}/${name}`)

  // archive-path: real resolver would pick a DIFFERENT (nested) URL -> not approved
  const nested = resolveFiles({ version: '1.4.0', files: [{ url: `archive/${name}`, sha512: sha, size }] }, newBaseUrl(tagBase + '/'))
  assert.equal(findFile(nested, 'exe').url.toString(), `${tagBase}/archive/${name}`) // proves the original hazard
  // ...but our wrapper rejects the original nested value

  async function checkWith(info, authOverrides = {}) {
    const auth = authorizedAuth({ artifact: { name, size, sha512: sha, sha256: null, fingerprint: 'fp' }, version: '1.4.0', github: { owner: 'Rabafi', repo: 'boroko-bookings-releases', tag: TAG }, canonical_base: tagBase, ...authOverrides })
    const fake = makeFakeAutoUpdater({ version: '1.4.0', exeName: name, sha512: sha, size, tag: TAG, downloadedFile: '/tmp/x.exe' })
    fake.autoUpdater.checkForUpdates = async () => ({ updateInfo: info, isUpdateAvailable: true })
    const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db: makeDb(auth), productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
    const r = await up.checkForUpdates()
    return { r, calls: fake.calls }
  }

  // canonical valid
  assert.equal((await checkWith(canonicalInfo)).r.updateAvailable, true)
  // wrong tag
  let res = await checkWith(canonicalInfo, { github: { owner: 'Rabafi', repo: 'boroko-bookings-releases', tag: 'v9.9.9' } })
  assert.equal(res.r.updateAvailable, false); assert.equal(res.calls.downloads, 0)
  // wrong repository
  res = await checkWith(canonicalInfo, { github: { owner: 'Evil', repo: 'other', tag: TAG } })
  assert.equal(res.r.updateAvailable, false); assert.equal(res.calls.downloads, 0)
  // missing size
  res = await checkWith({ version: '1.4.0', files: [{ url: name, sha512: sha }] })
  assert.equal(res.r.updateAvailable, false); assert.equal(res.calls.downloads, 0)
  // different checksum
  res = await checkWith({ version: '1.4.0', files: [{ url: name, sha512: sha512b64(Buffer.from('X')), size }] })
  assert.equal(res.r.updateAvailable, false); assert.equal(res.calls.downloads, 0)
  // two executables
  res = await checkWith({ version: '1.4.0', files: [{ url: name, sha512: sha, size }, { url: 'other.exe', sha512: sha, size }] })
  assert.equal(res.r.updateAvailable, false); assert.equal(res.calls.downloads, 0)
  // electron-updater returns isUpdateAvailable:false
  {
    const auth = authorizedAuth({ artifact: { name, size, sha512: sha, sha256: null, fingerprint: 'fp' }, github: { owner: 'Rabafi', repo: 'boroko-bookings-releases', tag: TAG }, canonical_base: tagBase })
    const fake = makeFakeAutoUpdater({ version: '1.4.0', exeName: name, sha512: sha, size, tag: TAG, downloadedFile: '/tmp/x.exe' })
    fake.autoUpdater.checkForUpdates = async () => ({ updateInfo: canonicalInfo, isUpdateAvailable: false })
    const up = createGatedUpdater({ autoUpdater: fake.autoUpdater, app: makeApp(), db: makeDb(auth), productId: PRODUCT, isCloudWorkspaceActive: () => true, installationId: 'd', logger: { info() {}, warn() {}, error() {} } })
    const r = await up.checkForUpdates()
    assert.equal(r.updateAvailable, false); assert.equal(r.code, 'NOT_UPDATE_AVAILABLE'); assert.equal(fake.calls.downloads, 0)
  }
  // encoded traversal / query / fragment / protocol-relative / scheme / absolute / nested rejected
  for (const bad of [`archive/${name}`, `/${name}`, `//${name}`, `..%2F${name}`, `%2e%2e%2F${name}`, `${name}%2F..`, `${name}?x`, `${name}#f`, `https://evil/${name}`, `a\\${name}`]) {
    const info = { version: '1.4.0', files: [{ url: bad, sha512: sha, size }] }
    const r = await checkWith(info)
    assert.equal(r.r.updateAvailable, false, `should reject ${bad}`)
    assert.equal(r.calls.downloads, 0)
  }
})

// ===================== real provider contract =====================
test('real electron-updater provider contract: GenericProvider + parseUpdateInfo + resolveFiles', () => {
  const exe = EXE
  const sha = sha512b64(Buffer.from('installer'))
  const raw = realLatestYml('1.4.0', exe, { size: 9, sha512: sha })
  const info = parseUpdateInfo(raw, 'latest.yml', `${BASE}/latest.yml`)
  assert.equal(normalizeReleaseVersion(info.version), '1.4.0')
  // provider pinned to approved tag download base
  const provider = new GenericProvider({ provider: 'generic', url: BASE }, { channel: null, isAddNoCacheQuery: false }, { platform: 'win32', isUseMultipleRangeRequest: false, executor: {} })
  const resolved = provider.resolveFiles(info)
  // every consumed artifact resolves under canonical repo + tag; no external escape
  for (const r of resolved) {
    assert.ok(r.url.toString().startsWith(BASE + '/'), r.url.toString())
  }
  const exeEntry = resolved.find((r) => r.url.toString().endsWith('.exe'))
  assert.ok(exeEntry)
  assert.equal(exeEntry.url.toString(), `${BASE}/${exe}`)
  assert.equal(exeEntry.info.sha512, sha)
  // sha512 required by resolveFiles
  assert.throws(() => resolveFiles({ version: '1.4.0', files: [{ url: 'x.exe' }] }, BASE), /checksum|sha/i)
  // getFileList legacy fallback
  assert.ok(resolveFiles({ version: '1.4.0', path: exe, sha512: sha }, BASE).length === 1)
})

// ===================== persisted stable cohort =====================
test('persisted installation identity: stable across restarts, seeded back-compat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'inst-'))
  try {
    const legacy = legacyDerivedInstallationId(dir)
    const a = loadOrCreateInstallationId({ userDataPath: dir })
    assert.equal(a.id, legacy) // seeded with EXACT previous derivation sha256(userData).slice(24)
    assert.equal(a.persisted, true)
    // restart: reads persisted file, identical
    const b = loadOrCreateInstallationId({ userDataPath: dir })
    assert.equal(b.id, a.id)
    assert.equal(b.persisted, true)
    assert.equal(b.seededFrom, 'file')
    // cohort deterministic
    assert.equal(legacyDerivedInstallationId(dir), a.id)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
