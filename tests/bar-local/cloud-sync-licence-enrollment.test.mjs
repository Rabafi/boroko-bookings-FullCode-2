import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import ts from 'typescript'

const nodeRequire = createRequire(import.meta.url)
async function loadSource(file, modules, fetcher = async () => { throw new Error('Unexpected network call in test') }) {
  const source = await readFile(new URL(`../../services/bar-local/src/operations/${file}.ts`, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const module = { exports: {} }
  const localRequire = name => Object.hasOwn(modules, name) ? modules[name] : nodeRequire(name)
  new Function('require', 'module', 'exports', 'fetch', js)(localRequire, module, module.exports, fetcher)
  return module.exports
}
class LicenceError extends Error { constructor(code, message) { super(message); this.code = code } }
const scope = { business_id: '11111111-1111-4111-8111-111111111111', authority_id: '22222222-2222-4222-8222-222222222222', authority_epoch: 3 }
const device = '33333333-3333-4333-8333-333333333333'
const staff = '44444444-4444-4444-8444-444444444444'
const user = '55555555-5555-4555-8555-555555555555'
const config = { networkPolicy: 'licence_only', cloudRecovery: { projectOrigin: 'https://fixture.supabase.co', publishableKey: 'sb_publishable_fixture0123456789', requestTimeoutMs: 5000 },
  backup: { keyConfigured: true, keyFile: 'fixture', dir: 'fixture' }, replication: { adminDatabaseUrl: 'fixture', pgDataDir: 'fixture' },
  entitlement: { publicKeyFile: 'fixture', keyId: 'fixture' } }

test('licence operations serialize per device and missing trust blocks enrollment before authentication', async () => {
  let authCalls = 0
  const serviceModule = await loadSource('cloudSyncLicenceService', {
    './entitlementGrants.js': { describeEntitlementTrust: async () => ({ configured: false }) },
    './cloudSyncLicenceAccount.js': { cloudSyncLicenceProject: () => ({}), createCloudSyncLicenceTransport: () => ({}),
      createCloudSyncLicenceAccount: () => async () => { authCalls++ } },
    './cloudSyncLicenceWorker.js': { CloudSyncLicenceError: LicenceError },
    './cloudRecoveryServiceSession.js': { assertCurrentOwner: async () => true, createCloudRecoveryServiceSessionProvider: () => ({}) },
    './cloudRecovery.js': {}
  })
  const service = serviceModule.createCloudSyncLicenceService(config, { forScope: async () => ({}) })
  assert.equal(await service.isAvailableFor(scope), false)
  await assert.rejects(service.enroll({ consent: true, scope: { ...scope, device_id: device },
    actor: { role: 'owner', staff_id: staff, device_id: device, capabilities: ['settings.manage'] },
    getAuthority: async () => scope, account: {} }), { code: 'SERVICE_UNAVAILABLE' })
  assert.equal(authCalls, 0)
  const order = []
  let release
  const wait = new Promise(resolve => { release = resolve })
  const delivery = service.runForDevice(device, async () => { order.push('delivery-start'); await wait; order.push('installed') })
  const revoke = service.runForDevice(device, async () => { order.push('revoked') })
  await service.runForDevice('66666666-6666-4666-8666-666666666666', async () => { order.push('other-device') })
  assert.deepEqual(order, ['delivery-start', 'other-device'])
  release()
  await Promise.all([delivery, revoke])
  assert.deepEqual(order, ['delivery-start', 'other-device', 'installed', 'revoked'])
})

test('rotated token survives a transient link check but is cleared on confirmed revocation', async () => {
  const source = (await readFile(new URL('../../services/bar-local/src/operations/cloudRecoveryServiceSession.ts', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
  const start = source.indexOf('    async getVerifiedOwnerSession(scope:')
  const end = source.indexOf('\n    }\n  })', start) + '\n    }'.length
  assert.ok(start >= 0 && end > start)
  const js = ts.transpileModule(`return ({${source.slice(start, end)}})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText
  for (const outcome of ['transient', 'revoked', 'wrong_identity', 'verified']) {
    const calls = []
    const stored = { project_origin: config.cloudRecovery.projectOrigin, auth_user_id: user,
      email: 'owner@example.com', local_owner_staff_id: staff, binding_id: 'binding', refresh_token: 'previous-token' }
    const store = { read: async () => stored, rotate: async (_scope, id, token) => { assert.equal(id, user); assert.equal(token, 'replacement-token'); calls.push('rotate') },
      clear: async (_scope, id) => { assert.equal(id, user); calls.push('clear') } }
    const fetch = async () => ({ ok: true })
    const boundedJson = async () => ({ user: { id: outcome === 'wrong_identity' ? device : user, email: stored.email,
      email_confirmed_at: '2026-12-01T00:00:00Z' }, access_token: 'aaa.bbb.ccc', refresh_token: 'replacement-token', expires_in: 3600 })
    const verifyCloudSyncLicenceLink = async () => {
      calls.push('link')
      if (outcome === 'transient') throw new Error('temporary network failure')
      return outcome === 'revoked' ? null : { binding_id: 'binding', auth_user_id: user }
    }
    const make = new Function('config', 'purpose', 'store', 'cloudSyncLicenceProject', 'scopeValid', 'assertCurrentOwner',
      'fetch', 'boundedJson', 'JWT', 'verifyCloudSyncLicenceLink', 'requestCloudRecoveryStatus', js)
    const provider = make(config, true, store, () => ({}), () => true, async () => true, fetch, boundedJson,
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, verifyCloudSyncLicenceLink, async () => {})
    if (outcome === 'verified') assert.equal((await provider.getVerifiedOwnerSession(scope)).auth_user_id, user)
    else await assert.rejects(provider.getVerifiedOwnerSession(scope))
    assert.deepEqual(calls, outcome === 'wrong_identity' ? ['clear'] : outcome === 'revoked' ? ['rotate', 'link', 'clear'] : ['rotate', 'link'])
  }
})

test('account transport restricts endpoints, policy, input and secret return', async () => {
  const calls = []
  const accountModule = await loadSource('cloudSyncLicenceAccount', {
    './cloudRecovery.js': { requestRecoveryAction: async x => { calls.push(x.action); return { ok: true } }, validateCloudRecoveryOwnerBinding: x => x },
    './cloudSyncLicenceWorker.js': { CloudSyncLicenceError: LicenceError }
  })
  const fetcher = async (url, init) => {
    calls.push(url.toString())
    assert.equal(init.redirect, 'error')
    return new Response(JSON.stringify({ user: { id: user, email: 'owner@example.com', email_confirmed_at: '2026-12-01T00:00:00Z' },
      access_token: 'aaa.bbb.ccc', refresh_token: 'fixture-refresh-token' }))
  }
  const account = accountModule.createCloudSyncLicenceAccount(config, fetcher)
  const result = await account({ action: 'sign_in', email: 'owner@example.com', password: 'fixture' })
  assert.equal(result.status, 'signed_in')
  assert.deepEqual(calls, ['https://fixture.supabase.co/auth/v1/token?grant_type=password'])
  await assert.rejects(account({ action: 'sign_in', email: 'owner@example.com', password: 'fixture', url: 'https://other.example' }))
  const offline = accountModule.createCloudSyncLicenceAccount({ ...config, networkPolicy: 'offline' }, fetcher)
  await assert.rejects(offline({ action: 'resend', email: 'owner@example.com' }), { code: 'NETWORK_POLICY' })
  assert.equal(calls.length, 1)
  assert.equal(accountModule.cloudSyncLicenceProject({ ...config, cloudRecovery: { ...config.cloudRecovery, projectOrigin: 'https://evil.example' } }), null)
})

test('licence delivery dispatches only the pinned versioned action and maps stale requests', async () => {
  const calls = []
  let failure = null
  const module = await loadSource('cloudSyncLicenceAccount', {
    './cloudRecovery.js': { requestRecoveryAction: async request => {
      calls.push(request)
      if (failure) throw new Error(failure)
      return { data: { delivery_id: device, request_digest: 'a'.repeat(64) } }
    } },
    './cloudSyncLicenceWorker.js': { CloudSyncLicenceError: LicenceError }
  })
  const input = { purpose: 'licence_delivery', action: 'sync_entitlement_grant_v2', scope: { ...scope, device_id: device },
    delivery_id: device, request_digest: 'a'.repeat(64), supported_features: ['bar_stock_purchasing_pro'],
    owner: { jwt: 'fixture.jwt.token' } }
  const transport = module.createCloudSyncLicenceTransport(config)
  assert.deepEqual(await transport.deliver(input), { data: { delivery_id: device, request_digest: 'a'.repeat(64) } })
  assert.equal(calls[0].projectOrigin, 'https://fixture.supabase.co')
  assert.equal(calls[0].jwt, input.owner.jwt)
  assert.deepEqual(calls[0].action, { action: 'sync_entitlement_grant_v2', ...input.scope, delivery_id: device,
    request_digest: input.request_digest, supported_features: input.supported_features })
  await assert.rejects(module.createCloudSyncLicenceTransport({ ...config, networkPolicy: 'offline' }).deliver(input), { code: 'NETWORK_POLICY' })
  assert.equal(calls.length, 1)
  failure = 'terms changed since this delivery was reserved'
  await assert.rejects(transport.deliver(input), { code: 'ENTITLEMENT_DELIVERY_STALE' })
  failure = 'already bound to a different request'
  await assert.rejects(transport.deliver(input), { code: 'ENTITLEMENT_DELIVERY_CONFLICT' })
})

test('enrollment requires owner consent and exact scope before auth, signs and stores without exposing tokens', async () => {
  const calls = []
  let current = true
  const account = {
    cloudSyncLicenceProject: () => ({ origin: 'https://fixture.supabase.co', key: 'public', timeout: 5000 }),
    createCloudSyncLicenceTransport: () => ({ deliver: async () => {} }),
    createCloudSyncLicenceAccount: () => async () => { calls.push('auth'); return { status: 'signed_in', accessToken: 'aaa.bbb.ccc', refreshToken: 'private', email: 'owner@example.com', userId: user } }
  }
  const serviceModule = await loadSource('cloudSyncLicenceService', {
    './entitlementGrants.js': { describeEntitlementTrust: async () => ({ configured: true }) },
    './cloudSyncLicenceAccount.js': account,
    './cloudSyncLicenceWorker.js': { CloudSyncLicenceError: LicenceError },
    './cloudRecoveryServiceSession.js': {
      assertCurrentOwner: async () => current,
      createCloudRecoveryServiceSessionProvider: () => ({ store: { enroll: async input => { calls.push('store'); assert.equal(input.ownerBinding.auth_user_id, user) } } })
    },
    './cloudRecovery.js': { requestCloudRecoveryOwnerBinding: async input => {
      calls.push('link'); assert.deepEqual(Object.keys(input.scope).sort(), ['authority_epoch', 'authority_id', 'business_id'])
      await input.signChallenge({ challenge_id: 'fixture' })
      return { binding_id: '66666666-6666-4666-8666-666666666666', auth_user_id: user }
    } }
  })
  const signer = { forScope: async () => ({ certificate: {}, signChallenge: async () => { calls.push('sign'); return 'signature' } }) }
  const service = serviceModule.createCloudSyncLicenceService(config, signer)
  const actor = { role: 'owner', staff_id: staff, device_id: device, capabilities: ['settings.manage'] }
  const input = { consent: true, scope: { ...scope, device_id: device }, actor, account: {}, getAuthority: async () => scope }
  await assert.rejects(service.enroll({ ...input, consent: false }), { code: 'CAPABILITY_DENIED' })
  await assert.rejects(service.enroll({ ...input, actor: { ...actor, role: 'cashier' } }), { code: 'CAPABILITY_DENIED' })
  await assert.rejects(service.enroll({ ...input, scope: { ...input.scope, device_id: staff } }), { code: 'CAPABILITY_DENIED' })
  current = false
  await assert.rejects(service.enroll(input), { code: 'ENTITLEMENT_DELIVERY_STALE' })
  assert.deepEqual(calls, [])
  current = true
  const result = await service.enroll(input)
  assert.deepEqual(calls, ['auth', 'link', 'sign', 'store'])
  assert.deepEqual(result, { status: 'verified', binding_id: '66666666-6666-4666-8666-666666666666' })
  assert.equal(JSON.stringify(result).includes('private'), false)
})

test('existing hosted owner link is reused only for the exact account and local owner', async () => {
  const calls = []
  const binding = { contract_version: 1, status: 'verified', binding_id: '66666666-6666-4666-8666-666666666666',
    ...scope, auth_user_id: user, local_owner_staff_id: staff, auth_email_verified: true, verified_at: new Date().toISOString() }
  const fetcher = async (url, init) => {
    if (url.pathname === '/auth/v1/user') return new Response(JSON.stringify({ id: user, email_confirmed_at: new Date().toISOString() }))
    assert.equal(url.pathname, '/functions/v1/bar-recovery-v1')
    const action = JSON.parse(init.body)
    calls.push(action.action)
    assert.equal(action.action, 'begin_owner_link')
    return new Response(JSON.stringify({ owner_link: binding }))
  }
  const { requestCloudRecoveryOwnerBinding } = await loadSource('cloudRecovery', {
    '@tsa-bonno/bar-contracts': { canonicalJson: JSON.stringify }
  }, fetcher)
  const now = Date.now()
  const certificate = { version: 1, certificate_id: device, root_id: staff, ...scope, public_key: 'fixture',
    public_key_fingerprint: 'a'.repeat(64), issued_at: new Date(now - 60000).toISOString(),
    expires_at: new Date(now + 60000).toISOString(), signature: 'fixture' }
  const input = { projectOrigin: config.cloudRecovery.projectOrigin, publishableKey: config.cloudRecovery.publishableKey,
    timeoutMs: 5000, jwt: 'aaa.bbb.ccc', scope, localOwnerStaffId: staff, expectedAuthUserId: user,
    authorityCertificate: certificate, signChallenge: async () => { throw new Error('Existing link must not be signed again') } }
  assert.equal((await requestCloudRecoveryOwnerBinding(input)).binding_id, binding.binding_id)
  binding.local_owner_staff_id = device
  await assert.rejects(requestCloudRecoveryOwnerBinding(input), /does not match/)
  assert.deepEqual(calls, ['begin_owner_link', 'begin_owner_link'])
})
