// R04 unit half: Main bar-local client serving-principal selection.
// Proves the till runs under the activated operator (never the base owner
// session while an operator serves), generations are monotonic, no
// principal is observable mid-transition, and a catalogue load started
// under a previous generation can never cache its snapshot.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createAuthorityRouter,
  createBarLocalClient,
  createMemoryDeviceCredentialStore,
  openIntentJournal
} from '../../src/main/bar-local/index.js'

const AUTHORITY_ID = '11111111-1111-4111-8111-111111111111'
const BUSINESS_ID = '22222222-2222-4222-8222-222222222222'
const OUTLET_ID = '33333333-3333-4333-8333-333333333333'
const DEVICE_ID = '44444444-4444-4444-8444-444444444444'
const OWNER_ID = '55555555-5555-4555-8555-555555555555'
const OPERATOR_B = '66666666-6666-4666-8666-666666666666'
const OPERATOR_C = '77777777-7777-4777-8777-777777777777'
const SESSION_BY_STAFF = new Map([
  [OWNER_ID, '66666666-6666-4666-8666-666666666667'],
  [OPERATOR_B, '77777777-7777-4777-8777-777777777778'],
  [OPERATOR_C, '88888888-8888-4888-8888-888888888889']
])
const tokenFor = (staffId) => `sess-token-${staffId}`
const ROLE_BY_STAFF = new Map([[OWNER_ID, 'owner'], [OPERATOR_B, 'cashier'], [OPERATOR_C, 'cashier']])
const staffForToken = (token) => [...SESSION_BY_STAFF.keys()].find((id) => tokenFor(id) === token) || null
const PRODUCT_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const DEVICE_TOKEN = 'bld_test_device_token_0001'

const READINESS = Object.freeze({
  ready: true,
  authority_id: AUTHORITY_ID,
  authority_epoch: 1,
  business_id: BUSINESS_ID,
  outlet_id: OUTLET_ID,
  schema_version: 'bar-local-1',
  commit_sequence: 12,
  blockers: [],
  cloud_export: 'integration_disabled'
})

function json(res, status, payload) {
  const text = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('content-length', String(Buffer.byteLength(text)))
  res.end(text)
}

async function createFakeService() {
  const requests = []
  const sockets = new Set()
  const state = { sessionDelayMs: 0, catalogueDelayMs: 0, catalogueRequested: false }
  const handler = (req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body = null
      if (raw !== '') { try { body = JSON.parse(raw) } catch { body = raw } }
      const parsed = new URL(req.url ?? '/', 'http://bar.local')
      const record = { method: req.method, path: parsed.pathname, headers: req.headers, body }
      requests.push(record)
      if (record.method === 'POST' && record.path === '/v1/sessions') {
        const respond = () => {
          const staffId = body.staff_id
          json(res, 200, {
            ok: true,
            session_token: tokenFor(staffId),
            session_id: SESSION_BY_STAFF.get(staffId),
            expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            authority_epoch: 1,
            business_id: BUSINESS_ID,
            outlet_id: OUTLET_ID,
            staff: { staff_id: staffId, display_name: `Staff ${staffId.slice(0, 8)}`, role: ROLE_BY_STAFF.get(staffId) || 'cashier',
              capabilities: staffId === OWNER_ID ? ['settings.manage', 'pos.view'] : ['pos.view'] }
          })
        }
        if (state.sessionDelayMs > 0) setTimeout(respond, state.sessionDelayMs)
        else respond()
        return
      }
      if (record.method === 'POST' && record.path === '/v1/sessions/revoke') {
        json(res, 200, { ok: true })
        return
      }
      if (record.method === 'GET' && record.path === '/v1/roster') {
        json(res, 200, { ok: true, staff: [{ id: OPERATOR_B, display_name: 'Cashier', role: 'cashier', locked: false }] })
        return
      }
      if (record.method === 'POST' && record.path === '/v1/queries/menu.availability') {
        state.catalogueRequested = true
        const actor = staffForToken(String(req.headers.authorization || '').replace('Bearer ', ''))
        const respond = () => json(res, 200, {
          ok: true,
          data: [{
            product_id: PRODUCT_A,
            sku: 'SKU-A',
            name: 'Test Product',
            category: 'drinks',
            price: '125.50',
            tax_rate: '15',
            track_stock: true,
            active: true,
            available: true,
            version: 3
          }],
          pagination: { next_cursor: null, has_more: false },
          snapshot_watermark: 12,
          scope: { business_id: BUSINESS_ID, outlet_id: OUTLET_ID, actor_staff_id: actor, role: ROLE_BY_STAFF.get(actor) || 'cashier', device_id: DEVICE_ID },
          as_of: '2026-10-20T10:00:00.000Z',
          complete: true,
          unavailable: []
        })
        if (state.catalogueDelayMs > 0) setTimeout(respond, state.catalogueDelayMs)
        else respond()
        return
      }
      json(res, 404, { ok: false, code: 'NOT_FOUND', message: `No fake route for ${record.method} ${record.path}` })
    })
  }
  const server = http.createServer(handler)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    base_url: `http://127.0.0.1:${port}`,
    requests,
    state,
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

function makeClient(server) {
  const router = createAuthorityRouter({
    authority_mode: 'bar_local',
    product: 'hospitality-pos',
    business_id: BUSINESS_ID,
    lodge_id: 'lodge-main',
    outlet_ids: [OUTLET_ID],
    active_outlet_id: OUTLET_ID,
    authority_id: AUTHORITY_ID,
    authority_epoch: 1,
    commissioning_id: 'commissioning-test',
    base_url: server.base_url
  })
  router.markReadiness(READINESS)
  const dir = mkdtempSync(join(tmpdir(), 'bar-local-r04-'))
  const client = createBarLocalClient({
    router,
    journal: openIntentJournal({ filePath: join(dir, 'intents.jsonl') }),
    device_store: createMemoryDeviceCredentialStore({ device_id: DEVICE_ID, device_token: DEVICE_TOKEN }),
    logger: null
  })
  return {
    client,
    cleanup() {
      client.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

const catalogueRequests = (server) => server.requests.filter((r) => r.path === '/v1/queries/menu.availability')

test('failed PIN and explicit lock cannot dispatch as the base owner', async () => {
  const server = await createFakeService()
  const harness = makeClient(server)
  try {
    const { client } = harness
    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    await client.activateOperator({ staff_id: OPERATOR_B, pin: '1357' })
    await assert.rejects(client.activateOperator({ staff_id: OPERATOR_C, pin: 'x' }))
    assert.equal(client.servingPrincipal(), null)
    assert.equal(client.servingSession(), null)
    assert.equal(await client.terminalReservationContext(), null)
    const before = server.requests.length
    const locked = (error) => error.code === 'OPERATOR_LOCKED'
    await assert.rejects(client.query('menu.availability'), locked)
    await assert.rejects(client.command({ command: 'sale.commit', payload: {} }), locked)
    await assert.rejects(client.adminEntitlement(), locked)
    await assert.rejects(client.verifyManagerPin({ staff_id: OWNER_ID, pin: '2468' }), locked)
    assert.equal(server.requests.length, before, 'no privileged or financial request was sent')
    const roster = await client.staffRoster()
    assert.equal(roster[0].id, OPERATOR_B)
    assert.equal(server.requests.at(-1).headers.authorization, `Bearer ${tokenFor(OWNER_ID)}`)
    await client.activateOperator({ staff_id: OPERATOR_C, pin: '9753' })
    assert.equal(client.servingPrincipal().staff_id, OPERATOR_C)
    await client.deactivateOperator()
    await assert.rejects(client.query('menu.availability'), locked)
    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    assert.equal(client.servingPrincipal().staff_id, OWNER_ID)
  } finally {
    harness.cleanup()
    await server.close()
  }
})

test('queued lock and activation follow the last transition without exposing the base owner', async () => {
  const server = await createFakeService()
  const harness = makeClient(server)
  try {
    const { client } = harness
    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    server.state.sessionDelayMs = 50
    const activation = client.activateOperator({ staff_id: OPERATOR_B, pin: '1357' })
    const lock = client.deactivateOperator()
    assert.equal(client.servingPrincipal(), null)
    await Promise.all([activation, lock])
    assert.equal(client.servingPrincipal(), null)
    const unlock = client.activateOperator({ staff_id: OPERATOR_C, pin: '9753' })
    assert.equal(client.servingPrincipal(), null)
    await unlock
    assert.equal(client.servingPrincipal().staff_id, OPERATOR_C)
  } finally {
    harness.cleanup()
    await server.close()
  }
})

test('serving session projection never grants the base owner permissions to a cashier', async () => {
  const server = await createFakeService()
  const harness = makeClient(server)
  try {
    const { client } = harness
    assert.equal(client.servingSession(), null)
    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    const owner = client.servingSession()
    assert.equal(owner.kind, 'base')
    assert.equal(owner.staff.staff_id, OWNER_ID)
    assert.equal(owner.staff.display_name, `Staff ${OWNER_ID.slice(0, 8)}`)
    assert.ok(owner.staff.capabilities.includes('settings.manage'))
    assert.equal(owner.business_id, BUSINESS_ID)
    assert.equal(owner.outlet_id, OUTLET_ID)
    assert.equal(owner.device_id, DEVICE_ID)
    assert.equal(owner.authority_epoch, 1)
    assert.equal('token' in owner, false)
    assert.equal('session_id' in owner, false)
    owner.staff.capabilities.push('invented')
    assert.equal(client.servingSession().staff.capabilities.includes('invented'), false)

    server.state.sessionDelayMs = 50
    const activation = client.activateOperator({ staff_id: OPERATOR_B, pin: '1357' })
    assert.equal(client.servingSession(), null, 'no base-owner fallback during transition')
    await activation
    const cashier = client.servingSession()
    assert.equal(cashier.kind, 'operator')
    assert.equal(cashier.staff.staff_id, OPERATOR_B)
    assert.deepEqual(cashier.staff.capabilities, ['pos.view'])
    assert.equal(cashier.staff.role, 'cashier')
    assert.equal(client.session.staff.staff_id, OWNER_ID, 'base owner remains separate')
    await assert.rejects(client.verifyManagerPin({ staff_id: OWNER_ID, pin: '2468' }),
      (error) => error.code === 'CAPABILITY_DENIED')
    await assert.rejects(client.adminEntitlement())
    assert.equal(server.requests.at(-1).headers.authorization, `Bearer ${tokenFor(OPERATOR_B)}`,
      'administration must use the serving operator token, never the base owner token')
    const operator = client.operatorSession
    const expiry = operator.expires_at
    operator.expires_at = '2000-01-01T00:00:00.000Z'
    assert.equal(client.servingSession(), null, 'expired operator cannot inherit base permissions')
    operator.expires_at = expiry
    const name = operator.staff.display_name
    operator.staff.display_name = 'x'.repeat(201)
    assert.equal('display_name' in client.servingSession().staff, false)
    operator.staff.display_name = name
    operator.staff.id = OWNER_ID
    assert.equal(client.servingSession(), null, 'conflicting staff identifiers fail closed')
    delete operator.staff.id
    await client.deactivateOperator()
    assert.equal(client.servingSession(), null, 'deactivation locks the till')
    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    assert.equal(client.servingSession().staff.staff_id, OWNER_ID)
  } finally {
    harness.cleanup()
    await server.close()
  }
})

test('serving principal follows activate/switch/deactivate with monotonic generations and catalogue invalidation', async () => {
  const server = await createFakeService()
  const harness = makeClient(server)
  try {
    const { client } = harness
    assert.equal(client.servingPrincipal(), null, 'no session, no principal')

    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    const base = client.servingPrincipal()
    assert.equal(base.staff_id, OWNER_ID)
    assert.equal(base.kind, 'base')
    const generations = [base.generation]

    const firstLoad = await client.refreshCatalogueSnapshot()
    assert.equal(firstLoad.reused, false)
    assert.equal(client.catalogueSnapshotGeneration, base.generation)
    const cached = await client.refreshCatalogueSnapshot()
    assert.equal(cached.reused, true)
    assert.equal(catalogueRequests(server).length, 1)

    await client.activateOperator({ staff_id: OPERATOR_B, pin: '1357' })
    const servingB = client.servingPrincipal()
    assert.equal(servingB.staff_id, OPERATOR_B, 'till acts as the operator, not the base owner')
    assert.equal(servingB.kind, 'operator')
    assert.ok(servingB.generation > generations.at(-1))
    generations.push(servingB.generation)
    assert.equal(client.session.staff.staff_id, OWNER_ID, 'base session is preserved for administration')
    assert.equal(client.catalogueStatus().has_snapshot, false, 'previous principal catalogue is dropped')

    const operatorLoad = await client.refreshCatalogueSnapshot()
    assert.equal(operatorLoad.reused, false)
    assert.equal(catalogueRequests(server).length, 2)
    assert.equal(
      catalogueRequests(server).at(-1).headers.authorization,
      `Bearer ${tokenFor(OPERATOR_B)}`,
      'catalogue loads under the serving operator token'
    )
    assert.equal(client.catalogueSnapshotGeneration, servingB.generation)

    await client.activateOperator({ staff_id: OPERATOR_C, pin: '9753' })
    const servingC = client.servingPrincipal()
    assert.equal(servingC.staff_id, OPERATOR_C)
    assert.ok(servingC.generation > generations.at(-1))
    generations.push(servingC.generation)
    const revocations = server.requests.filter((r) => r.path === '/v1/sessions/revoke')
    assert.ok(revocations.length >= 1, 'previous operator session is revoked on switch')
    assert.ok(revocations.some((r) => r.body?.session_id === SESSION_BY_STAFF.get(OPERATOR_B)))

    await client.deactivateOperator()
    assert.equal(client.servingPrincipal(), null, 'deactivation cannot restore the base owner')
    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    const backToBase = client.servingPrincipal()
    assert.equal(backToBase.staff_id, OWNER_ID)
    assert.equal(backToBase.kind, 'base')
    assert.ok(backToBase.generation > generations.at(-1))
  } finally {
    harness.cleanup()
    await server.close()
  }
})

test('no serving principal is observable mid-transition and till auth fails closed', async () => {
  const server = await createFakeService()
  const harness = makeClient(server)
  try {
    const { client } = harness
    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    server.state.sessionDelayMs = 150
    const activation = client.activateOperator({ staff_id: OPERATOR_B, pin: '1357' })
    assert.equal(client.servingPrincipal(), null, 'transition in flight exposes no principal')
    await assert.rejects(
      client.refreshCatalogueSnapshot(),
      (error) => error.code === 'OPERATOR_TRANSITIONING'
    )
    await activation
    assert.equal(client.servingPrincipal().staff_id, OPERATOR_B)
  } finally {
    harness.cleanup()
    await server.close()
  }
})

test('a catalogue load spanning an operator switch never caches its stale-generation snapshot', async () => {
  const server = await createFakeService()
  const harness = makeClient(server)
  try {
    const { client } = harness
    await client.login({ staff_id: OWNER_ID, pin: '2468' })
    server.state.catalogueDelayMs = 150
    const staleLoad = client.refreshCatalogueSnapshot()
    // Wait until the request is actually in flight at the fake service.
    for (let i = 0; i < 100 && !server.state.catalogueRequested; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(server.state.catalogueRequested, true)
    await client.activateOperator({ staff_id: OPERATOR_B, pin: '1357' })
    await assert.rejects(staleLoad, (error) => error.code === 'OPERATOR_TRANSITIONING')
    assert.equal(client.catalogueStatus().has_snapshot, false, 'stale snapshot was not cached')
    assert.equal(client.servingPrincipal().staff_id, OPERATOR_B)

    server.state.catalogueDelayMs = 0
    const freshLoad = await client.refreshCatalogueSnapshot()
    assert.equal(freshLoad.reused, false)
    assert.deepEqual(freshLoad.snapshot.product_ids, [PRODUCT_A])
    assert.equal(client.catalogueSnapshotGeneration, client.servingPrincipal().generation)
    assert.equal(catalogueRequests(server).at(-1).headers.authorization, `Bearer ${tokenFor(OPERATOR_B)}`)
  } finally {
    harness.cleanup()
    await server.close()
  }
})
