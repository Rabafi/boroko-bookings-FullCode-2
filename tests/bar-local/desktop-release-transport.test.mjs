import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  DESKTOP_UPDATE_FORMAT, DESKTOP_UPDATE_FORMAT_VERSION,
  desktopUpdateSigningPayloadSha256, verifyStagedDesktopUpdate
} from '../../src/main/bar-local/desktopAppUpdate.js'
import { authorizeLocalDesktopRelease, createLocalDesktopOfferNotifier, createLocalDesktopReleaseController, localDesktopReleaseRepo } from '../../src/main/bar-local/desktopReleaseTransport.js'

function fixture() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const trust = { key_id: 'fixture', public_key_pem: publicKey.export({ type: 'spki', format: 'pem' }).toString() }
  const installer = Buffer.from('isolated signed installer fixture')
  const manifest = {
    format: DESKTOP_UPDATE_FORMAT, format_version: DESKTOP_UPDATE_FORMAT_VERSION,
    product: 'hospitality-pos', version: '1.2.0', min_version: '1.0.0',
    installer: { file: 'Tsa-Bonno-1.2.0-x64.exe', bytes: installer.length, sha256: createHash('sha256').update(installer).digest('hex') },
    notes: 'Fixture release', created_at: null,
    signature: { algorithm: 'ed25519', key_id: trust.key_id, value: '' }
  }
  manifest.signature.value = sign(null, Buffer.from(desktopUpdateSigningPayloadSha256(manifest), 'hex'), privateKey).toString('base64')
  const metadata = { draft: false, prerelease: false, published_at: '2026-12-20T00:00:00Z', tag_name: 'v1.2.0',
    assets: [{ name: 'desktop-update-manifest.json' }, { name: manifest.installer.file }] }
  const calls = []
  const state = { authorized: true, trust, metadata, manifest, installer, now: 0, intercept: null }
  const fetchImpl = async (url, options) => {
    calls.push(url)
    assert.equal(options.redirect, 'manual')
    if (state.intercept) {
      const response = await state.intercept(url, options)
      if (response) return response
    }
    if (url === 'https://api.github.com/repos/Rabafi/boroko-hospitality-pos-releases/releases/latest') return Response.json(state.metadata)
    if (url.endsWith('/desktop-update-manifest.json')) return Response.json(state.manifest)
    if (url.endsWith('/' + manifest.installer.file)) return new Response(state.installer)
    throw new Error('Unexpected URL: ' + url)
  }
  return { state, calls, fetchImpl, trust }
}

async function controllerFor(t, f) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-release-fixture-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const controller = createLocalDesktopReleaseController({
    productId: 'hospitality-pos', currentVersion: () => '1.1.0', trust: () => f.state.trust,
    stagingDir: () => root, authorize: async () => f.state.authorized,
    fetchImpl: f.fetchImpl, now: () => f.state.now
  })
  return { controller, root }
}

test('signed desktop update authorization is independent of Cloud Sync policy and remains product and manager scoped', async t => {
  for (const networkPolicy of ['offline', 'licence_only', 'reporting_only', 'full']) {
    const f = fixture()
    const root = await mkdtemp(path.join(os.tmpdir(), 'bar-update-policy-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    let active = true
    let manager = true
    const authorize = () => authorizeLocalDesktopRelease({
      productId: 'hospitality-pos', isActive: () => active,
      verifyManager: async () => { if (!manager) throw Error('Not a manager'); return { networkPolicy } }
    })
    const controller = createLocalDesktopReleaseController({ productId: 'hospitality-pos',
      currentVersion: () => '1.1.0', trust: () => f.trust, stagingDir: () => root, authorize, fetchImpl: f.fetchImpl })
    assert.equal((await controller.check()).updateAvailable, true, networkPolicy)
    assert.equal((await controller.download()).success, true, networkPolicy)
    assert.ok(f.calls.every(url => url === 'https://api.github.com/repos/Rabafi/boroko-hospitality-pos-releases/releases/latest'
      || url.startsWith('https://github.com/Rabafi/boroko-hospitality-pos-releases/releases/download/v1.2.0/')))
    const count = f.calls.length
    manager = false
    assert.equal((await controller.check()).code, 'UPDATE_POLICY_DENIED')
    active = false
    assert.equal((await controller.download()).code, 'UPDATE_POLICY_DENIED')
    assert.equal(f.calls.length, count, 'unauthorized requests never leave the device')
  }
  assert.equal(await authorizeLocalDesktopRelease({ productId: 'restaurant', isActive: () => true,
    verifyManager: async () => assert.fail('other products must not authorize') }), false)
  let active = true
  assert.equal(await authorizeLocalDesktopRelease({ productId: 'hospitality-pos', isActive: () => active,
    verifyManager: async () => { active = false } }), false, 'recheck scope after authorization')
})

test('background metadata checks allow active Bar without a manager but never authorize installer downloads', async t => {
  const f = fixture()
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-background-update-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let active = true
  let manager = false
  const authorize = () => authorizeLocalDesktopRelease({ productId: 'hospitality-pos', isActive: () => active,
    verifyManager: async () => { if (!manager) throw Error('Not a manager') } })
  const controller = createLocalDesktopReleaseController({ productId: 'hospitality-pos',
    currentVersion: () => '1.1.0', trust: () => f.trust, stagingDir: () => root,
    authorize, authorizeCheck: async () => active, fetchImpl: f.fetchImpl, now: () => f.state.now })
  assert.equal((await controller.check({ automatic: true })).updateAvailable, true)
  assert.equal(f.calls.length, 2, 'only release metadata and signed manifest are fetched')
  assert.equal((await controller.download()).code, 'UPDATE_POLICY_DENIED')
  assert.equal(f.calls.length, 2)
  manager = true
  assert.equal((await controller.check({ automatic: true, includeCached: true })).latestVersion, '1.2.0')
  assert.equal(f.calls.length, 2, 'authorized review can use the verified cached offer')
  assert.equal((await controller.download()).success, true)
  active = false
  const count = f.calls.length
  assert.equal((await controller.check({ reconnected: true })).code, 'UPDATE_POLICY_DENIED')
  assert.equal(f.calls.length, count, 'inactive workspace cannot request metadata')
})

test('background check stops before fetching the manifest when Bar scope changes', async t => {
  const f = fixture()
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-background-scope-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  let active = true
  f.state.intercept = () => { active = false }
  const controller = createLocalDesktopReleaseController({ productId: 'hospitality-pos',
    currentVersion: () => '1.1.0', trust: () => f.trust, stagingDir: () => root,
    authorize: async () => false, authorizeCheck: async () => active, fetchImpl: f.fetchImpl })
  assert.equal((await controller.check({ automatic: true })).code, 'UPDATE_POLICY_DENIED')
  assert.equal(f.calls.length, 1)
})

test('approved release checks and stages once, with signed on-disk verification', async t => {
  const f = fixture()
  const { controller, root } = await controllerFor(t, f)
  assert.equal(localDesktopReleaseRepo('hospitality-pos'), 'Rabafi/boroko-hospitality-pos-releases')
  assert.throws(() => localDesktopReleaseRepo('restaurant'))
  const [a, b] = await Promise.all([controller.check(), controller.check()])
  assert.deepEqual(a, b)
  assert.equal(a.latestVersion, '1.2.0')
  assert.equal(f.calls.length, 2)
  const [download, duplicate] = await Promise.all([controller.download(), controller.download()])
  assert.deepEqual(download, duplicate)
  assert.equal(download.success, true)
  assert.equal(f.calls.length, 5)
  const checked = await verifyStagedDesktopUpdate({ stagingDir: root, productId: 'hospitality-pos', currentVersion: '1.1.0', trust: f.trust })
  assert.equal(checked.ok, true)
  assert.deepEqual(await readFile(path.join(root, f.state.manifest.installer.file)), f.state.installer)
  assert.equal((await readdir(root)).some(name => name.startsWith('.download-')), false)
})

test('missing trust allows metadata only and denied local authority never contacts the feed', async t => {
  const f = fixture()
  const { controller } = await controllerFor(t, f)
  f.state.trust = null
  assert.equal((await controller.check()).code, 'UPDATE_SIGNING_UNAVAILABLE')
  assert.equal(f.calls.length, 1)
  f.state.trust = f.trust
  f.state.authorized = false
  assert.equal((await controller.download()).code, 'UPDATE_POLICY_DENIED')
  assert.equal(f.calls.length, 1)
})

test('unsigned releases, untrusted signatures and foreign redirects are rejected before installer fetch', async t => {
  const f = fixture()
  const { controller } = await controllerFor(t, f)
  f.state.metadata.assets = [{ name: 'latest.yml' }]
  assert.equal((await controller.check()).code, 'UPDATE_MANIFEST_REQUIRED')
  f.state.metadata.assets = [{ name: 'desktop-update-manifest.json' }, { name: f.state.manifest.installer.file }]
  f.state.manifest.notes = 'tampered'
  assert.equal((await controller.download()).code, 'UPDATE_SIGNATURE_INVALID')
  f.state.intercept = url => url.endsWith('/desktop-update-manifest.json')
    ? new Response(null, { status: 302, headers: { location: 'https://example.com/stolen' } }) : null
  assert.equal((await controller.check()).code, 'UPDATE_REDIRECT_DENIED')
  assert.equal(f.calls.some(url => url.includes('example.com') || url.endsWith('.exe')), false)
})

test('interrupted or altered downloads leave no staged update', async t => {
  const f = fixture()
  const { controller, root } = await controllerFor(t, f)
  f.state.installer = Buffer.from('wrong bytes')
  assert.equal((await controller.download()).code, 'UPDATE_INSTALLER_INVALID')
  assert.deepEqual(await readdir(root), [])
  f.state.installer = Buffer.from('isolated signed installer fixture')
  f.state.intercept = url => {
    if (!url.endsWith('.exe')) return null
    f.state.authorized = false
    return new Response(f.state.installer)
  }
  assert.equal((await controller.download()).code, 'UPDATE_POLICY_DENIED')
  assert.deepEqual(await readdir(root), [])
})

test('automatic checks are quiet and bounded after network failures, with manual retry available', async t => {
  const f = fixture()
  const { controller } = await controllerFor(t, f)
  f.state.intercept = () => { throw new Error('offline') }
  for (const delay of [15000, 60000, 300000, 14400000]) {
    assert.equal((await controller.check({ automatic: true })).success, false)
    const count = f.calls.length
    assert.equal((await controller.check({ automatic: true })).deferred, true)
    assert.equal(f.calls.length, count)
    f.state.now += delay
  }
  f.state.intercept = null
  assert.equal((await controller.check()).updateAvailable, true)
})

test('reconnect retries a signed release immediately after backoff and limits network flaps', async t => {
  const f = fixture()
  const { controller } = await controllerFor(t, f)
  f.state.intercept = () => { throw new Error('offline') }
  for (const delay of [15000, 60000, 300000]) {
    assert.equal((await controller.check({ automatic: true })).success, false)
    f.state.now += delay
  }
  assert.equal((await controller.check({ automatic: true })).success, false)
  assert.equal((await controller.check({ automatic: true })).deferred, true)
  assert.equal((await controller.check({ automatic: true, reconnected: true })).success, false)
  const count = f.calls.length
  f.state.intercept = null
  assert.equal((await controller.check({ automatic: true, reconnected: true })).deferred, true)
  assert.equal(f.calls.length, count)
  f.state.now += 15000
  const result = await controller.check({ automatic: true, reconnected: true })
  assert.equal(result.updateAvailable, true)
  assert.equal(result.latestVersion, '1.2.0')
})

test('reconnect while a check is running schedules one follow-up check', async () => {
  const checks = []
  let finish
  const notify = createLocalDesktopOfferNotifier({
    isLocalActive: () => true,
    check: async reconnected => {
      checks.push(reconnected)
      if (checks.length === 1) await new Promise(resolve => { finish = resolve })
      return { success: true, updateAvailable: false }
    },
    onOffer: () => assert.fail('Unexpected offer'), onClear: () => {}
  })
  const pending = notify()
  await notify(true)
  await notify(true)
  finish()
  await pending
  assert.deepEqual(checks, [false, true])
})

test('local notifications deduplicate, clear on loss of authority and reappear after reconnect', async () => {
  let active = true
  let result = { success: true, updateAvailable: true, latestVersion: '1.2.0' }
  let checks = 0
  const events = []
  let finish
  const notify = createLocalDesktopOfferNotifier({
    isLocalActive: () => active,
    check: async () => { checks += 1; if (finish) await new Promise(resolve => { finish = resolve }); return result },
    onOffer: offer => events.push(offer.version),
    onClear: () => events.push('clear')
  })
  await notify()
  await notify()
  result = { deferred: true }
  await notify()
  assert.deepEqual(events, ['1.2.0'])
  result = { success: false }
  await notify()
  result = { success: true, updateAvailable: true, latestVersion: '1.2.0' }
  await notify()
  assert.deepEqual(events, ['1.2.0', 'clear', '1.2.0'])
  finish = true
  const pending = notify()
  await notify()
  assert.equal(checks, 6)
  active = false
  finish()
  await pending
  assert.deepEqual(events, ['1.2.0', 'clear', '1.2.0', 'clear'])
  await notify()
  assert.equal(checks, 6)
})
