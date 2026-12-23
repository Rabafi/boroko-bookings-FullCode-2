import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'
import { entitlementRequestDigest } from '../../src/main/bar-local/entitlementDelivery.js'

// Exercise the service source without compiling or starting a service/database.
const source = await readFile(new URL('../../services/bar-local/src/operations/cloudSyncLicenceWorker.ts', import.meta.url), 'utf8')
const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const { cloudSyncLicenceRequestDigest, createCloudSyncLicenceWorker, CloudSyncLicenceError } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)

const scope = {
  business_id: '11111111-1111-4111-8111-111111111111', authority_id: '22222222-2222-4222-8222-222222222222',
  authority_epoch: 4, device_id: '33333333-3333-4333-8333-333333333333'
}
const actor = { role: 'owner', staff_id: '44444444-4444-4444-8444-444444444444', device_id: scope.device_id, capabilities: ['settings.manage'] }
const features = ['bar_stock_purchasing_pro', 'bar_accounting_workforce']
const deliveryId = '55555555-5555-4555-8555-555555555555'
const requestDigest = entitlementRequestDigest(scope, features)

function harness() {
  const state = { policy: 'licence_only', authority: { ...scope }, calls: [], status: {
    signed_in: true, user_id: '66666666-6666-4666-8666-666666666666', binding_id: 'binding-1', local_owner_staff_id: actor.staff_id
  } }
  const deps = {
    supportedFeatures: features,
    getPolicy: () => state.policy,
    getAuthority: async () => state.authority,
    sessions: {
      getVerifiedOwnerSession: async () => { state.calls.push('session'); return { ...scope, jwt: 'fixture-secret',
        auth_user_id: state.status.user_id, auth_email_verified: true, owner_link_verified: true, local_owner_staff_id: actor.staff_id } },
      getStatus: async () => ({ ...state.status })
    },
    transport: { deliver: async input => {
      state.calls.push('transport')
      assert.equal(input.purpose, 'licence_delivery')
      assert.equal(input.action, 'sync_entitlement_grant_v2')
      assert.deepEqual(input.supported_features, [...features].sort())
      return { delivery_id: input.delivery_id, request_digest: input.request_digest, grant: { business_id: scope.business_id, version: 5 } }
    } },
    installVerifiedGrant: async (_actor, grant) => {
      state.calls.push('install')
      return { activated: true, business_id: grant.business_id, version: grant.version, digest: 'a'.repeat(64) }
    }
  }
  return { state, deps, run: (overrides = {}) => createCloudSyncLicenceWorker(deps).deliver({ actor, delivery_id: deliveryId, request_digest: requestDigest, ...overrides }) }
}

test('service digest agrees with the Main coordinator across feature ordering', () => {
  assert.equal(cloudSyncLicenceRequestDigest(scope, [...features, features[0]]), requestDigest)
})

test('trusted licence transport installs only an exact scoped verified reply', async () => {
  const h = harness()
  const result = await h.run()
  assert.equal(result.entitlement.version, 5)
  assert.deepEqual(h.state.calls, ['session', 'transport', 'install'])
  assert.equal(JSON.stringify(result).includes('fixture-secret'), false)
})

test('denies policy, unconfigured transport, non-owner and wrong digest before session access', async () => {
  for (const kind of ['policy', 'transport', 'actor', 'digest']) {
    const h = harness()
    if (kind === 'policy') h.state.policy = 'reporting_only'
    if (kind === 'transport') h.deps.transport = null
    const input = kind === 'actor' ? { actor: { ...actor, role: 'cashier' } }
      : kind === 'digest' ? { request_digest: '0'.repeat(64) } : {}
    await assert.rejects(h.run(input))
    assert.deepEqual(h.state.calls, [])
  }
})

test('rejects changed owner link, authority, bad echo and unverified readback', async () => {
  for (const kind of ['link', 'authority', 'echo', 'readback']) {
    const h = harness()
    const original = h.deps.transport.deliver
    h.deps.transport.deliver = async input => {
      const reply = await original(input)
      if (kind === 'link') h.state.status.binding_id = 'different'
      if (kind === 'authority') h.state.authority = { ...h.state.authority, authority_epoch: 5 }
      if (kind === 'echo') reply.request_digest = '0'.repeat(64)
      return reply
    }
    if (kind === 'readback') h.deps.installVerifiedGrant = async () => ({ activated: false })
    await assert.rejects(h.run(), { code: 'ENTITLEMENT_DELIVERY_STALE' })
    assert.equal(h.state.calls.includes('install'), false)
  }
})

test('rechecks policy before dispatch after session refresh', async () => {
  const h = harness()
  const original = h.deps.sessions.getVerifiedOwnerSession
  h.deps.sessions.getVerifiedOwnerSession = async () => { const owner = await original(); h.state.policy = 'offline'; return owner }
  await assert.rejects(h.run(), { code: 'NETWORK_POLICY' })
  assert.deepEqual(h.state.calls, ['session'])
})

// Exercise the actual existing admin route body with isolated service providers.
// HTTP authentication, database installation and the hosted transport are stubs.
const admin = await readFile(new URL('../../services/bar-local/src/admin.ts', import.meta.url), 'utf8')
const routeStart = admin.indexOf("      if (pathname === '/v1/admin/entitlement/refresh' && method === 'POST') {")
const routeEnd = admin.indexOf("      if (pathname === '/v1/admin/license' && method === 'GET') {", routeStart)
assert.ok(routeStart >= 0 && routeEnd > routeStart)
const routeSource = `async function route(ctx, req, res, correlationId, options, auth) {
  const pathname = '/v1/admin/entitlement/refresh', method = 'POST';
  ${admin.slice(routeStart, routeEnd)}
}`
const routeJs = ts.transpileModule(routeSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function isolatedRoute(h) {
  class LocalError extends Error { constructor(code, message) { super(message); this.code = code } }
  const auth = { tokenHash: 'fixture-token-hash', deviceId: scope.device_id, context: {
    business_id: scope.business_id, staff_id: actor.staff_id, role: actor.role, capabilities: actor.capabilities
  } }
  const env = {
    CloudSyncLicenceError, createCloudSyncLicenceWorker, ENTITLEMENT_FEATURES: features, ADMIN_CAPABILITY: 'settings.manage',
    ENTITLEMENT_DELIVERY_UUID_RE: /^[0-9a-f-]{36}$/, ENTITLEMENT_DELIVERY_DIGEST_RE: /^[0-9a-f]{64}$/,
    BAR_LOCAL_ERROR_CODES: { SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE', CAPABILITY_DENIED: 'CAPABILITY_DENIED', VALIDATION_FAILED: 'VALIDATION_FAILED' },
    BarLocalError: LocalError, entitlementDeliveryStale: message => new LocalError('ENTITLEMENT_DELIVERY_STALE', message),
    licenceWorkerError: error => {
      if (error.code === 'CAPABILITY_DENIED') throw new LocalError('CAPABILITY_DENIED', error.message)
      throw error
    },
    requireCapability: () => {}, requireLoopback: () => {},
    assertNetworkPurpose: () => { throw new LocalError('NETWORK_POLICY', 'Direct transport is closed') },
    readHttpJson: async req => req.body, allowOnlyKeys: (body, keys) => assert.ok(Object.keys(body).every(key => keys.includes(key))),
    callFunction: async () => h.state.authority,
    licenceAuthority: async () => h.state.authority,
    activateEntitlementGrant: async (_config, _pool, _session, grant) => ({
      ...await h.deps.installVerifiedGrant(actor, grant), key_id: 'fixture-key', features
    }),
    audit: async () => { h.state.calls.push('audit') }, sendJson: (res, _status, body) => { res.body = body }
  }
  const route = runInNewContext(`${routeJs}; route`, env)
  const options = { cloudSyncLicence: { transport: h.deps.transport, sessionsForDevice: () => h.deps.sessions,
    isAvailableFor: async () => true, runForDevice: async (_device, run) => run() } }
  const ctx = { config: { networkPolicy: h.state.policy }, pool: {} }
  const req = { body: { delivery_id: deliveryId, request_digest: requestDigest } }
  const res = {}
  return { route, options, ctx, req, res, auth }
}

test('existing admin route uses only injected transport and audits verified installation', async () => {
  const h = harness(), r = isolatedRoute(h)
  assert.equal(await r.route(r.ctx, r.req, r.res, 'fixture', r.options, r.auth), true)
  assert.equal(r.res.body.entitlement.version, 5)
  assert.deepEqual(h.state.calls, ['session', 'transport', 'install', 'audit'])
})

test('existing admin route fails closed without the internal transport or owner', async () => {
  for (const missingTransport of [true, false]) {
    const h = harness(), r = isolatedRoute(h)
    if (missingTransport) r.options.cloudSyncLicence = null
    else r.auth.context.role = 'cashier'
    await assert.rejects(r.route(r.ctx, r.req, r.res, 'fixture', r.options, r.auth), {
      code: missingTransport ? 'NETWORK_POLICY' : 'CAPABILITY_DENIED'
    })
    assert.deepEqual(h.state.calls, [])
  }
})
