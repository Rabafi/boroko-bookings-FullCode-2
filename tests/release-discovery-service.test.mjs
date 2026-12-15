import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import * as yaml from 'js-yaml'

import { runReleaseDiscovery } from '../src/main/releases/releaseDiscoveryService.js'

const PRODUCT = 'lodge-camp'
const REPO = 'Rabafi/boroko-bookings-releases'
const TAG = 'v1.4.0'
const EXE = 'Tsa-Bonno-LodgingOS-1.4.0-x64.exe'

function sha512b64(b) { return createHash('sha512').update(b).digest('base64') }
function sha256hex(b) { return createHash('sha256').update(b).digest('hex') }

function controlledGitHub({ version = '1.4.0', tag = TAG, exeName = EXE, bytes = Buffer.from('INSTALLER'), draft = false, prerelease = false, publishedAt = '2026-11-25T00:00:00Z', notes = 'notes', repo = REPO, omitManifest = false, malformed = false, shaOverride = null, sizeOverride = null } = {}) {
  const sha512 = shaOverride ?? sha512b64(bytes)
  const size = sizeOverride ?? bytes.length
  const base = `https://github.com/${repo}/releases/download/${tag}`
  const manifest = `version: ${version}\nfiles:\n  - url: ${exeName}\n    sha512: ${sha512}\n    size: ${size}\npath: ${exeName}\nsha512: ${sha512}\nreleaseDate: '${publishedAt}'\n`
  const assets = [
    { id: 11, node_id: 'A1', name: exeName, size, state: 'uploaded', digest: 'sha256:' + sha256hex(bytes), browser_download_url: `${base}/${exeName}`, updated_at: publishedAt },
    ...(omitManifest ? [] : [{ id: 12, node_id: 'A2', name: 'latest.yml', size: Buffer.byteLength(manifest), state: 'uploaded', browser_download_url: `${base}/latest.yml`, updated_at: publishedAt }]),
    { id: 13, node_id: 'A3', name: exeName + '.blockmap', size: 10, state: 'uploaded', browser_download_url: `${base}/${exeName}.blockmap` }
  ]
  const release = { id: 555, node_id: 'RE_1', tag_name: tag, name: version, draft, prerelease, published_at: publishedAt, created_at: publishedAt, body: notes, html_url: `https://github.com/${repo}/releases/tag/${tag}`, assets }
  const fetchImpl = async (url) => {
    if (malformed) return new Response('not json', { status: 200 })
    if (url.includes('/releases?') || url.includes('/releases/tags/')) return new Response(JSON.stringify(url.includes('/tags/') ? release : [release]), { status: 200 })
    if (url.endsWith('latest.yml')) return new Response(manifest, { status: 200 })
    if (url.endsWith(exeName)) return new Response(bytes, { status: 200 })
    return new Response('x', { status: 200 })
  }
  return { fetchImpl, bytes, manifest }
}

function recordingDb(existingState = {}) {
  /** @type {any[]} */ const reconciles = []
  /** @type {any[]} */ const checks = []
  const db = {
    reconciles, checks,
    async rpc(name, params) {
      if (name === 'app_release_discovery_reconcile') { reconciles.push(params); return { data: { ok: true, ...existingState }, error: null } }
      if (name === 'app_release_record_discovery_check') { checks.push(params); return { data: null, error: null } }
      return { data: null, error: null }
    }
  }
  return db
}

test('unattended + manual discovery produce one reconcile; scheduler passes job identity; manual passes user', async () => {
  const { fetchImpl } = controlledGitHub()
  const db = recordingDb()
  // scheduled
  const sched = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl, productIds: [PRODUCT], actorKind: 'job', actorId: 'scheduler', operationId: 'run-1' })
  assert.equal(sched.ok, true, JSON.stringify(sched))
  // manual reuses SAME logic
  const manual = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl, productIds: [PRODUCT], actorKind: 'user', actorId: 'master-1', operationId: 'manual-1' })
  assert.equal(manual.ok, true)
  assert.equal(db.reconciles.length, 2)
  assert.equal(db.reconciles[0].p_actor_kind, 'job')
  assert.equal(db.reconciles[0].p_actor_id, 'scheduler')
  assert.equal(db.reconciles[1].p_actor_kind, 'user')
  // discovery never sets force/status/rollout
  for (const r of db.reconciles) {
    assert.equal(r.p_release.prerelease, false)
    assert.ok(!('p_status' in r) && !('p_rollout_pct' in r) && !('p_force_update' in r))
  }
  // reconcile payload
  const rec = db.reconciles[0]
  assert.equal(rec.p_product_id, PRODUCT)
  assert.equal(rec.p_release.version, '1.4.0')
  assert.equal(rec.p_release.tag, TAG)
  assert.equal(rec.p_release.release_status, 'published')
  assert.equal(rec.p_release.github_repo, 'boroko-bookings-releases')
  assert.equal(rec.p_release.github_owner, 'Rabafi')
  assert.ok(rec.p_release.published_at)
  assert.equal(rec.p_verification.verified, true)
  assert.ok(rec.p_verification.artifact_fingerprint)
  // last attempt + success recorded per product
  assert.ok(db.checks.some((c) => c.p_phase === 'attempt'))
  assert.ok(db.checks.some((c) => c.p_phase === 'success'))
})

test('release published several days ago discovered', async () => {
  const { fetchImpl } = controlledGitHub({ publishedAt: '2026-11-20T00:00:00Z' })
  const db = recordingDb()
  const r = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl, productIds: [PRODUCT] })
  assert.equal(r.ok, true)
  assert.equal(db.reconciles[0].p_release.published_at, '2026-11-20T00:00:00.000Z')
})

test('older published release via exact tag/version lookup', async () => {
  const { fetchImpl } = controlledGitHub({ version: '1.0.0', tag: 'v1.0.0', exeName: 'Tsa-Bonno-LodgingOS-1.0.0-x64.exe' })
  const db = recordingDb()
  const r = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl, productIds: [PRODUCT], tagOrVersion: 'v1.0.0' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(db.reconciles[0].p_release.version, '1.0.0')
  assert.equal(db.reconciles[0].p_release.tag, 'v1.0.0')
})

test('draft + prerelease excluded; prerelease not reconciled for stable', async () => {
  const { fetchImpl } = controlledGitHub({ draft: true })
  const db = recordingDb()
  const r = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl, productIds: [PRODUCT] })
  // draft filtered out at discovery
  assert.equal(db.reconciles.length, 0)
  // prerelease flagged ineligible
  const pre = controlledGitHub({ version: '1.5.0-beta', tag: 'v1.5.0-beta', prerelease: true, exeName: 'Tsa-Bonno-LodgingOS-1.5.0-beta-x64.exe' })
  const db2 = recordingDb()
  await runReleaseDiscovery({ db: db2, yamlModule: yaml, fetchImpl: pre.fetchImpl, productIds: [PRODUCT] })
  assert.equal(db2.reconciles.length, 0) // stable-only reconciliation
})

test('missing / mismatched assets -> verification failed (not eligible)', async () => {
  // missing latest.yml
  let db = recordingDb()
  let cg = controlledGitHub({ omitManifest: true })
  await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl: cg.fetchImpl, productIds: [PRODUCT] })
  assert.equal(db.reconciles.length, 1)
  assert.equal(db.reconciles[0].p_verification.verified, false)
  // sha mismatch
  db = recordingDb()
  cg = controlledGitHub({ shaOverride: sha512b64(Buffer.from('SOMETHING-ELSE')) })
  await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl: cg.fetchImpl, productIds: [PRODUCT] })
  assert.equal(db.reconciles[0].p_verification.verified, false)
  assert.ok(db.reconciles[0].p_verification.reasons.some((x) => /SHA512/.test(x)))
})

test('wrong-product data rejected; independent per-product feed failures', async () => {
  // wrong repo
  const cg = controlledGitHub({ repo: 'Rabafi/EVIL' })
  const db = recordingDb()
  const r = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl: cg.fetchImpl, productIds: [PRODUCT] })
  assert.equal(r.ok, false) // wrong-repo throws -> product failure, no reconcile
  assert.equal(db.reconciles.length, 0)
  assert.ok(db.checks.some((c) => c.p_phase === 'failure'))

  // independent feeds: lodge fails, hotel still processed
  const hotelCg = controlledGitHub({ repo: 'Rabafi/boroko-hotel-releases', exeName: 'Tsa-Bonno-HotelOS-1.4.0-x64.exe' })
  const calls = []
  const db2 = recordingDb()
  const combined = async (url, init) => {
    calls.push(url)
    if (url.includes('boroko-bookings-releases')) throw new Error('lodge feed down')
    return hotelCg.fetchImpl(url, init)
  }
  const r2 = await runReleaseDiscovery({ db: db2, yamlModule: yaml, fetchImpl: combined, productIds: ['lodge-camp', 'hotel'] })
  assert.equal(r2.ok, false)
  assert.equal(r2.results.find((x) => x.product_id === 'hotel').ok, true)
  assert.equal(r2.results.find((x) => x.product_id === 'lodge-camp').ok, false)
  assert.ok(db2.reconciles.some((x) => x.p_product_id === 'hotel'))
})

test('malformed upstream data explicit', async () => {
  const cg = controlledGitHub({ malformed: true })
  const db = recordingDb()
  const r = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl: cg.fetchImpl, productIds: [PRODUCT] })
  assert.equal(r.ok, false)
})

test('finding: structured { ok:false } backend rejection is a failure, not silent success', async () => {
  const { fetchImpl } = controlledGitHub()
  const db = {
    async rpc(name, params) {
      if (name === 'app_release_discovery_reconcile') return { data: { ok: false, error: 'wrong repository', code: 'WRONG_REPOSITORY' }, error: null }
      return { data: null, error: null }
    }
  }
  /** @type {any[]} */ const checks = []
  const origRpc = db.rpc.bind(db)
  db.rpc = async (name, params) => { if (name === 'app_release_record_discovery_check') checks.push(params); return origRpc(name, params) }
  const r = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl, productIds: [PRODUCT] })
  assert.equal(r.ok, false)                                   // not reported as success
  assert.equal(r.results[0].reconciled, 0)                    // not counted as reconciled
  assert.ok(r.results[0].failed.length >= 1)
  assert.ok(!checks.some((c) => c.p_phase === 'success'))     // last successful check NOT recorded
  assert.ok(checks.some((c) => c.p_phase === 'failure'))
})

test('finding: prior verified evidence reused; unchanged artifact not re-downloaded', async () => {
  const { fetchImpl } = controlledGitHub()
  let installerDownloads = 0
  const wrapped = async (url, init) => { if (url.endsWith(EXE)) installerDownloads++; return fetchImpl(url, init) }
  /** @type {any[]} */ const reconciles = []
  const db = {
    async rpc(name, params) {
      if (name === 'app_get_product_releases') return { data: [{ version: '1.4.0', artifact_fingerprint: null, trusted_sha512: null, trusted_sha256: null, verification_state: null }], error: null }
      if (name === 'app_release_discovery_reconcile') { reconciles.push(params); return { data: { ok: true }, error: null } }
      return { data: null, error: null }
    }
  }
  // first run: no prior evidence -> downloads once
  await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl: wrapped, productIds: [PRODUCT] })
  const firstDownloads = installerDownloads
  // second run with prior verified evidence matching current metadata -> no re-download
  const knownFp = reconciles[0].p_verification.artifact_fingerprint
  const knownSha512 = reconciles[0].p_verification.pinned?.recomputed_sha512 ?? null
  const knownSha256 = reconciles[0].p_verification.pinned?.recomputed_sha256 ?? null
  db.rpc = (name, params) => {
    if (name === 'app_get_product_releases') return Promise.resolve({ data: [{ version: '1.4.0', artifact_fingerprint: knownFp, trusted_sha512: knownSha512, trusted_sha256: knownSha256, verification_state: 'verified' }], error: null })
    if (name === 'app_release_discovery_reconcile') return Promise.resolve({ data: { ok: true }, error: null })
    return Promise.resolve({ data: null, error: null })
  }
  await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl: wrapped, productIds: [PRODUCT] })
  assert.ok(firstDownloads >= 1)
  assert.equal(installerDownloads, firstDownloads) // not re-downloaded second time
})

test('failure details actionable + last attempt/success recorded', async () => {
  const db = recordingDb()
  const r = await runReleaseDiscovery({ db, yamlModule: yaml, fetchImpl: async () => { throw new Error('boom') }, productIds: [PRODUCT] })
  assert.equal(r.ok, false)
  const fail = db.checks.find((c) => c.p_phase === 'failure')
  assert.ok(fail && fail.p_error && fail.p_error.message)
  assert.ok(db.checks.some((c) => c.p_phase === 'attempt'))
})

