// P0 (23 December 2026): the real isolated HTTP service, both production
// clients' readiness path and the full refusal matrix for the F28 handshake.
// The 0296 incident was caused by stale client constants (clients pinned
// 160/107 and migration floor 0294 while the built registry and migration head
// were 161/109 and 0296). This test fails if either client drifts from the
// freshly built registry or migration head again.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMMANDS, QUERIES } from '@tsa-bonno/bar-contracts'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'
import { createModernBarLocalAdapter, createHttpTransport } from '../../../src/main/bar-local/index.js'
import { ALLOWED_COMMANDS, ALLOWED_QUERIES } from '../../../src/main/bar-local/client.js'
import { createLegacyBarLocalTransport, LegacyBarLocalClient, ALLOWED_COMMANDS as LEGACY_ALLOWED_COMMANDS, ALLOWED_QUERIES as LEGACY_ALLOWED_QUERIES } from '../../../legacy-pos/src/main/bar-local/client.js'
import { IntentJournal } from '../../../legacy-pos/src/main/bar-local/intents.js'
import { openSqliteIntentJournal } from '../../../src/main/bar-local/sqliteIntents.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const migrationDir = path.join(root, 'services/bar-local/db/migrations')

function refusal(label, response) {
  return [label, () => response]
}

test('P0: real Main Server capabilities match both clients and every incompatible contract refuses without blocking recovery or backup', { timeout: 120000 }, async (t) => {
  const h = await createApiHarness(t)
  const tempRoot = path.join(root, '.tmp')
  mkdirSync(tempRoot, { recursive: true })
  const temp = mkdtempSync(path.join(tempRoot, 'bar-capability-handshake-'))
  const closeClients = []
  t.after(() => {
    for (const close of closeClients) close()
    const actual = realpathSync(temp)
    assert.ok(actual.startsWith(realpathSync(tempRoot) + path.sep) && path.basename(actual).startsWith('bar-capability-handshake-'))
    rmSync(actual, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET,
    business_name: 'Synthetic Capability Bar',
    outlet_name: 'Main',
    owner_name: 'Synthetic Owner',
    pin: '1234',
    device_name: 'Synthetic till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const s = { ...setup.body, device_token: setup.stagedDeviceToken }
  const migrations = readdirSync(migrationDir).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()
  const latestMigration = migrations.at(-1)
  assert.equal(latestMigration, '0298_published_briefing_accounting.sql')

  // Capture the actual capability response from the real isolated HTTP service.
  const response = await fetch(`${h.baseUrl}/v1/capabilities`)
  assert.equal(response.status, 200)
  const capabilities = await response.json()
  assert.equal(capabilities.ok, true)
  assert.equal(capabilities.service, 'bar-local')
  assert.equal(typeof capabilities.version, 'string')
  assert.equal(capabilities.migration_version, latestMigration)
  assert.equal(capabilities.migration_count, migrations.length)
  assert.match(capabilities.migration_digest, /^[0-9a-f]{64}$/)
  assert.equal(capabilities.command_count, Object.keys(COMMANDS).length)
  assert.equal(capabilities.query_count, Object.keys(QUERIES).length)
  assert.equal(capabilities.command_count, 161)
  assert.equal(capabilities.query_count, 109)
  assert.equal(capabilities.network_policy, 'offline')

  // The new 0296 operations are present in the built registry and both client
  // allowlists; the installed migration chain applies each 0295/0296 file once
  // and the query dispatch wrappers still reach 0294, 0295 and older queries.
  for (const name of ['settings.trading_calendar.set']) {
    assert.ok(COMMANDS[name], name)
    assert.ok(ALLOWED_COMMANDS.has(name), `modern allowlist ${name}`)
    assert.ok(LEGACY_ALLOWED_COMMANDS.has(name), `legacy allowlist ${name}`)
  }
  for (const name of ['settings.trading_calendar', 'stock.trading_calendar_day']) {
    assert.ok(QUERIES[name], name)
    assert.ok(ALLOWED_QUERIES.has(name), `modern allowlist ${name}`)
    assert.ok(LEGACY_ALLOWED_QUERIES.has(name), `legacy allowlist ${name}`)
  }
  const installed = (await h.migrator.query(`SELECT version FROM bar_local.schema_migrations
    WHERE version LIKE '0295_%' OR version LIKE '0296_%' OR version LIKE '0297_%' OR version LIKE '0298_%' ORDER BY version`)).rows.map(row => row.version)
  assert.deepEqual(installed, ['0295_posted_direct_return_product_profit_evidence.sql', '0296_trading_calendar.sql', '0297_basic_self_attendance.sql', '0298_published_briefing_accounting.sql'])
  const dispatchDefinitions = new Map((await h.migrator.query(`SELECT proname, pg_get_functiondef(oid) AS definition
    FROM pg_proc WHERE pronamespace = 'bar_local'::regnamespace
      AND proname IN ('query_dispatch', 'query_dispatch_before_trading_calendar', 'query_dispatch_before_return_profit', 'query_dispatch_before_product_profit')`)).rows
    .map(row => [row.proname, row.definition]))
  assert.ok(dispatchDefinitions.get('query_dispatch')?.includes('query_dispatch_before_trading_calendar'))
  assert.ok(dispatchDefinitions.get('query_dispatch_before_trading_calendar')?.includes('query_dispatch_before_return_profit'))
  assert.ok(dispatchDefinitions.get('query_dispatch_before_return_profit')?.includes('query_dispatch_before_product_profit'))
  assert.ok(dispatchDefinitions.get('query_dispatch_before_product_profit'))

  const authority = {
    authority_mode: 'bar_local', product: 'hospitality-pos', business_id: s.business_id,
    outlet_ids: [s.outlet_id], active_outlet_id: s.outlet_id, authority_id: s.authority_id,
    authority_epoch: s.authority_epoch, commissioning_id: 'isolated-capability', base_url: h.baseUrl
  }
  const scope = {
    authority_id: s.authority_id, authority_epoch: s.authority_epoch, business_id: s.business_id,
    outlet_id: s.outlet_id, device_id: s.device_id, deviceToken: s.device_token
  }
  let sequence = 0
  const makeModern = (mutateCapabilities) => {
    const base = createHttpTransport({ base_url: h.baseUrl })
    const transport = {
      ...base,
      async get(pathname, options) {
        const reply = await base.get(pathname, options)
        return pathname === '/v1/capabilities' && mutateCapabilities ? mutateCapabilities(reply) : reply
      },
      async post(pathname, body, options) {
        return base.post(pathname, body, options)
      },
      close() { base.close() }
    }
    const id = ++sequence
    const adapter = createModernBarLocalAdapter({
      authority_config: authority,
      journal: openSqliteIntentJournal({ filePath: path.join(temp, `modern-${id}.sqlite`), legacyFilePath: path.join(temp, `modern-${id}.jsonl`) }),
      device_credential: { device_id: s.device_id, device_token: s.device_token },
      transport
    })
    return adapter
  }
  const makeLegacy = (mutateCapabilities) => {
    const base = createLegacyBarLocalTransport({ baseUrl: h.baseUrl })
    const transport = {
      ...base,
      async request(method, pathname, options) {
        const reply = await base.request(method, pathname, options)
        return pathname === '/v1/capabilities' && mutateCapabilities ? mutateCapabilities(reply) : reply
      },
      close() { base.close() }
    }
    const id = ++sequence
    return new LegacyBarLocalClient({ scope, journal: new IntentJournal({ filePath: path.join(temp, `legacy-${id}.jsonl`) }), transport })
  }

  // Positive: both real clients complete their readiness path against the real service.
  const modern = makeModern()
  const legacy = makeLegacy()
  closeClients.push(() => modern.close(), () => legacy.transport.close?.())
  const modernClient = modern.requireClient()
  await modernClient.login({ email: 'owner@example.test', password: 'test owner password 123' })
  const modernReady = await modernClient.healthReady()
  assert.equal(typeof modernReady.ready, 'boolean')
  assert.equal(modernReady.authority_id, s.authority_id)
  assert.equal(modernReady.business_id, s.business_id)
  assert.equal(modernReady.outlet_id, s.outlet_id)
  assert.equal(modernClient.networkPolicy, 'offline')
  // Fresh commissioning is Basic. The calendar remains entitlement-gated;
  // db-trading-calendar.test.mjs separately proves the signed Stock Pro path.
  await assert.rejects(modernClient.query('settings.trading_calendar', {}), { code: 'ENTITLEMENT_DENIED' })
  const modernMenu = await modernClient.query('stock.list', {})
  assert.ok(modernMenu && typeof modernMenu === 'object')

  await legacy.login({ email: 'owner@example.test', password: 'test owner password 123' })
  const legacyReady = await legacy.healthReady()
  assert.equal(legacyReady.authority_id, s.authority_id)
  assert.equal(legacyReady.business_id, s.business_id)
  assert.equal(legacyReady.outlet_id, s.outlet_id)
  await assert.rejects(legacy.query('settings.trading_calendar', {}), { code: 'ENTITLEMENT_DENIED' })
  const legacyMenu = await legacy.query('stock.list', {})
  assert.ok(legacyMenu && typeof legacyMenu === 'object')

  // Negative contracts: missing, malformed, older, wrong identity and either
  // count off by one in both directions. Both clients must refuse strict-handshake
  // with LOCAL_SERVICE_UPDATE_REQUIRED rather than accepting or falling back.
  const mutations = [
    refusal('missing route', { status: 404, headers: {}, body: { ok: false, code: 'ROUTE_NOT_FOUND' } }),
    ['malformed body', () => ({ status: 200, headers: {}, body: 'not-an-object' })],
    ['ok false', () => ({ status: 200, headers: {}, body: { ok: false, service: 'bar-local' } })],
    ['wrong service identity', () => ({ status: 200, headers: {}, body: { ...capabilities, service: 'other' } })],
    ['malformed migration name', () => ({ status: 200, headers: {}, body: { ...capabilities, migration_version: 'unversioned' } })],
    ['older migration', () => ({ status: 200, headers: {}, body: { ...capabilities, migration_version: '0295_posted_direct_return_product_profit_evidence.sql' } })],
    ['command count behind', () => ({ status: 200, headers: {}, body: { ...capabilities, command_count: capabilities.command_count - 1 } })],
    ['command count ahead', () => ({ status: 200, headers: {}, body: { ...capabilities, command_count: capabilities.command_count + 1 } })],
    ['query count behind', () => ({ status: 200, headers: {}, body: { ...capabilities, query_count: capabilities.query_count - 1 } })],
    ['query count ahead', () => ({ status: 200, headers: {}, body: { ...capabilities, query_count: capabilities.query_count + 1 } })]
  ]
  // Reuse authenticated clients for the refusal matrix. Each failed handshake
  // clears its cached promise, while repeated logins would hit the real limiter.
  let currentMutation = null
  const mutateReply = reply => currentMutation ? currentMutation(reply) : reply
  const modernCase = makeModern(mutateReply)
  const legacyCase = makeLegacy(mutateReply)
  try {
    const client = modernCase.requireClient()
    await client.login({ email: 'owner@example.test', password: 'test owner password 123' })
    await legacyCase.login({ email: 'owner@example.test', password: 'test owner password 123' })
    for (const [label, mutate] of mutations) {
      currentMutation = mutate
      await assert.rejects(client.healthReady(), error => {
        assert.equal(error.code, 'LOCAL_SERVICE_UPDATE_REQUIRED', `modern ${label}`)
        assert.match(error.message, /authorized Windows administrator/i, `modern ${label}`)
        assert.match(error.message, /every till.*closing shifts and tabs/i, `modern ${label}`)
        assert.equal(error.outcomeUnknown, false, `modern ${label}`)
        return true
      }, `modern ${label}`)
      await assert.rejects(legacyCase.healthReady(), error => {
        assert.equal(error.code, 'LOCAL_SERVICE_UPDATE_REQUIRED', `legacy ${label}`)
        assert.match(error.message, /authorized Windows administrator/i, `legacy ${label}`)
        assert.match(error.message, /every till.*closing shifts and tabs/i, `legacy ${label}`)
        return true
      }, `legacy ${label}`)
    }
  } finally { modernCase.close(); legacyCase.transport.close() }

  // Recovery and backup routes stay reachable on the real service even while a
  // mismatched client's readiness refuses. (They never fall back to cloud.)
  const login = await h.request('/v1/sessions', { deviceToken: s.device_token, body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: s.device_id }
  const backupDir = h.config.backup.dir
  mkdirSync(backupDir, { recursive: true })
  const backup = await h.request('/v1/admin/backup', { ...auth, method: 'GET' })
  assert.equal(backup.status, 200, JSON.stringify(backup.body))
  assert.equal(backup.body.ok, true)
  const recovery = await h.request('/v1/admin/recovery', { ...auth, method: 'GET' })
  assert.equal(recovery.status, 200, JSON.stringify(recovery.body))
  assert.equal(recovery.body.ok, true)
})
