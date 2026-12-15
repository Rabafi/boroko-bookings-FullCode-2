import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { canonicalJson } from '@tsa-bonno/bar-contracts'
import { createHarness, sha256Text, TEST_SETUP_SECRET } from './harness.mjs'
import { createApiHarness } from './api-harness.mjs'
import { connectionConfig, loadTarget, assertClusterIdentity } from '../scripts/lib/db-target.mjs'
import { loadConfig } from '../dist/config.js'
import { createPool, closePool } from '../dist/db.js'
import { createCloudSyncController } from '../dist/operations/cloudSync.js'
import { startOwnerReceiver } from '../dist/ownerReceiver.js'

const { Client, Pool } = pg
const SECRET = 'reporting-scenarios-secret-0123456789abcdef0123'
const KEY_ID = 'reporting-scenario-key'
const PWA_ORIGIN = 'http://127.0.0.1:4173'
const here = path.dirname(fileURLToPath(import.meta.url))
const receiverSql = (name) => readFileSync(path.join(here, '..', 'db', 'cloud-receiver', name), 'utf8')

function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close((error) => error ? reject(error) : resolve(address.port))
    })
  })
}

function centsOf(value) {
  const text = String(value)
  const match = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(text)
  assert.ok(match, `not a decimal amount: ${text}`)
  const [, sign, whole, decimals = ''] = match
  const cents = BigInt(whole) * 100n + BigInt((decimals + '00').slice(0, 2) || '0')
  return sign === '-' ? -cents : cents
}

function serviceConfig(target, { policy = 'full', keyId = KEY_ID, maxBatches = '10' } = {}) {
  return loadConfig({
    BAR_LOCAL_ALLOW_TEST_DB: '1',
    BAR_LOCAL_NETWORK_ROLE: 'single_host',
    BAR_LOCAL_HTTP_HOST: '127.0.0.1',
    BAR_LOCAL_DB_HOST: target.host,
    BAR_LOCAL_DB_PORT: String(target.port),
    BAR_LOCAL_DB_NAME: target.database,
    BAR_LOCAL_RUNTIME_USER: process.env.BAR_LOCAL_RUNTIME_USER || 'bar_local_runtime',
    BAR_LOCAL_RUNTIME_PASSWORD: process.env.BAR_LOCAL_RUNTIME_PASSWORD ?? process.env.BAR_LOCAL_DB_PASSWORD,
    BAR_LOCAL_SESSION_TTL_SECONDS: '3600',
    BAR_LOCAL_PIN_ITERATIONS: '100000',
    BAR_LOCAL_NETWORK_POLICY: policy,
    BAR_LOCAL_CLOUD_SYNC_TRANSPORT: 'local_test',
    BAR_LOCAL_CLOUD_SYNC_KEY: SECRET,
    BAR_LOCAL_CLOUD_SYNC_KEY_ID: keyId,
    BAR_LOCAL_CLOUD_SYNC_MAX_BATCHES: maxBatches,
    BAR_LOCAL_CLOUD_SYNC_TIMEOUT_MS: '5000'
  })
}

async function configureCloud(h, receiverUrl, keyId, overrides = {}) {
  const result = await h.runtime.query(
    'SELECT bar_local.cloud_sync_config_set($1,$2,$3::jsonb) AS result',
    [h.ownerTokenHash, h.deviceId, JSON.stringify({
      enabled: true, receiver_url: receiverUrl, schedule_mode: 'fifteen_minutes',
      daily_at: '23:30', batch_limit: 20, signing_key_id: keyId, ...overrides
    })]
  )
  return result.rows[0].result
}

// Offline trade on the harness outlet: catalogue + stock + two committed
// sales. Returns the shift/product so more sales can be added on the same
// shift. Mirrors queueSaleEvents in cloud-sync.test.mjs.
async function queueTrade(h, suffix, existing = {}) {
  const shiftId = existing.shiftId ?? await h.openShift('100.00')
  let productId = existing.productId
  if (!productId) {
    const product = await h.call('cmd_catalogue_upsert', h.envelope('catalogue.upsert', {
      sku: `RS17-${suffix}`, name: `Scenario Ale ${suffix}`, category: 'Beer',
      price: '12.50', tax_rate: '0.14', track_stock: true
    }))
    assert.equal(product.ok, true, JSON.stringify(product.error))
    productId = product.result.product_id
    const receive = await h.call('cmd_stock_receive', h.envelope('stock.receive', {
      product_id: productId, quantity: '10', unit_cost: '6.25', supplier_ref: `RS17-GRN-${suffix}`
    }))
    assert.equal(receive.ok, true, JSON.stringify(receive.error))
  }
  const first = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '2' }],
    discount_amount: '0', tip_amount: '1.25',
    tenders: [{ method: 'cash', amount: '29.75', tendered: '30.00' }]
  }))
  assert.equal(first.ok, true, JSON.stringify(first.error))
  const second = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1' }],
    discount_amount: '0', tip_amount: '0.50',
    tenders: [{ method: 'card', amount: '14.75', reference: `RS17-CARD-${suffix}` }]
  }))
  assert.equal(second.ok, true, JSON.stringify(second.error))
  return { shiftId, productId, first, second }
}

async function drain(controller, label) {
  let last = await controller.runNow({ reason: label })
  let runs = 1
  while ((last.pending_events ?? 1) > 0 && runs < 25) {
    last = await controller.runNow({ reason: `${label}-drain` })
    runs += 1
  }
  return last
}

async function localSalesTotals(h, outletId, businessDate) {
  const rows = await h.migrator.query(
    `SELECT count(*)::integer AS count, COALESCE(sum(total),0)::text AS gross
       FROM bar_local.sales WHERE outlet_id=$1 AND business_date=$2::date`,
    [outletId, businessDate]
  )
  return rows.rows[0]
}

// PG-backed fake receiver in the cloud-sync.test.mjs style, extended with
// 'drop-ack' (ingest, then lose the response) and 'hold' (ingest, signal,
// wait before responding) modes for mid-flight scenarios.
function startPgReceiver(client, identity) {
  const state = { mode: 'ingest', requests: 0, bodies: [], heldSignal: null, releaseHeld: null }
  let heldResolve = null
  let releaseResolve = null
  state.heldPromise = new Promise((resolve) => { heldResolve = resolve })
  state.gatePromise = new Promise((resolve) => { releaseResolve = resolve })
  state.releaseHeld = () => releaseResolve()
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'POST' && url.pathname === '/v1/links/status') {
      const chunks = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const expected = createHmac('sha256', SECRET).update(canonicalJson({ key_id: body.key_id, nonce: body.nonce }), 'utf8').digest('hex')
      if (body.signature !== expected) {
        res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false })); return
      }
      const proof = { key_id: body.key_id, nonce: body.nonce, ...identity, active: true, revoked: false }
      const signature = createHmac('sha256', SECRET).update(canonicalJson(proof), 'utf8').digest('hex')
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ...proof, signature })); return
    }
    if (req.method !== 'POST' || url.pathname !== '/v1/cloud/batches') {
      res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'NOT_FOUND' })); return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = Buffer.concat(chunks).toString('utf8')
    state.requests += 1
    state.bodies.push(body)
    let parsed
    try { parsed = JSON.parse(body) } catch {
      res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'BODY_INVALID' })); return
    }
    const expected = createHmac('sha256', SECRET).update(`${KEY_ID}.${parsed.batch_id}.${parsed.manifest_hash}`, 'utf8').digest('hex')
    if (req.headers['x-bar-signature'] !== expected || req.headers['x-bar-manifest-hash'] !== parsed.manifest_hash) {
      res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'SIGNATURE_INVALID' })); return
    }
    try {
      await client.query('SELECT cloud_ingest.receive($1::jsonb)', [body])
      await client.query('SELECT cloud_ingest.validate($1::jsonb)', [body])
      const result = (await client.query('SELECT cloud_ingest.ingest($1::jsonb) AS result', [body])).rows[0].result
      if (state.mode === 'drop-ack') {
        req.socket.destroy()
        return
      }
      if (state.mode === 'hold') {
        heldResolve()
        await state.gatePromise
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ...result, received_at: new Date().toISOString() }))
    } catch (error) {
      res.writeHead(409, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, code: error.detail || 'RECEIVER_REJECTED', message: error.message }))
    }
  })
  return {
    state,
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      return `http://127.0.0.1:${server.address().port}/v1/cloud/batches`
    },
    async close() {
      state.releaseHeld()
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

test('offline trade reaches the disposable owner receiver under reporting_only and full; quiet outlet stays stale (F10/F17)', async (t) => {
  const h = await createHarness(t)
  const target = loadTarget({ maintenance: true })
  const admin = new Client(connectionConfig(target))
  await admin.connect()
  const receiverDatabase = `bar_local_test_owner_${randomUUID().replaceAll('-', '').slice(0, 16)}`
  let receiverPool
  let receiver
  try {
    await assertClusterIdentity(admin, target, { allowUnreadableDataDirectory: true, allowAbsentMarker: true })
    await admin.query((await admin.query("SELECT format('CREATE DATABASE %I OWNER %I',$1::text,$2::text)", [receiverDatabase, process.env.BAR_LOCAL_MIGRATOR_USER || 'bar_local_migrator'])).rows[0].format)
    receiverPool = new Pool({ ...connectionConfig({ ...h.target, database: receiverDatabase, user: process.env.BAR_LOCAL_MIGRATOR_USER || 'bar_local_migrator', maintenance: false }), max: 6 })
    await receiverPool.query(receiverSql('0001_cloud_ingest.sql'))
    await receiverPool.query(receiverSql('0002_owner_portal.sql'))
    const verificationLinks = []
    const receiverPort = await availablePort()
    receiver = await startOwnerReceiver({
      pool: receiverPool,
      masterKey: 'isolated-reporting-scenario-master-key-0000000000',
      publicUrl: `http://127.0.0.1:${receiverPort}`,
      pwaOrigin: PWA_ORIGIN, host: '127.0.0.1', allowTestDatabase: true, port: receiverPort,
      deliverVerification: async (_email, value) => { verificationLinks.push(value) }
    })
    const receiverBase = `http://127.0.0.1:${receiverPort}`
    const ownerFetch = (url, { token, body, method = body === undefined ? 'GET' : 'POST' } = {}) => fetch(`${receiverBase}${url}`, {
      method,
      headers: {
        Origin: PWA_ORIGIN,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })

    // Quiet second outlet under the same authority/business.
    const outletB = randomUUID()
    await h.migrator.query('INSERT INTO bar_local.outlets(id,business_id,name,code) VALUES($1,$2,$3,$4)',
      [outletB, h.businessId, 'Quiet Outlet', `Q-${outletB.slice(0, 8)}`])

    const registration = await ownerFetch('/v1/register', { body: { email: 'scenario-owner@example.test', password: 'synthetic-owner-password-123' } })
    assert.equal(registration.status, 202)
    const verified = await fetch(verificationLinks[0], { redirect: 'manual' })
    assert.equal(verified.status, 303)
    const login = await ownerFetch('/v1/login', { body: { email: 'scenario-owner@example.test', password: 'synthetic-owner-password-123' } })
    assert.equal(login.status, 200)
    const session = (await login.json()).token

    async function claimAndApprove(keyId, outletId) {
      const enrollmentResponse = await ownerFetch('/v1/owner/enrollment', { token: session, body: {} })
      assert.equal(enrollmentResponse.status, 201)
      const { enrollment_code } = await enrollmentResponse.json()
      const claim = await ownerFetch('/v1/links/claim', {
        body: {
          enrollment_code, key_id: keyId, authority_id: h.authorityId,
          business_id: h.businessId, outlet_id: outletId, secret: SECRET, business_name: 'Scenario Bar'
        }
      })
      assert.equal(claim.status, 200, await claim.clone().text())
      const approval = await ownerFetch(`/v1/owner/links/${keyId}/approve`, { token: session, body: {} })
      assert.equal(approval.status, 200)
    }
    const keyA = 'scenario-link-a'
    await claimAndApprove(keyA, h.outletId)
    // The receiver schema allows ONE owner link per authority
    // (bar_owner.links.authority_id UNIQUE), covering the primary outlet.
    // A quiet second outlet therefore has no link/projection of its own
    // yet; its freshness isolation is proven below against receiver events
    // directly, and at link level by fake-receiver.test.mjs (which models
    // two links per authority as a scenario fixture).
    const quietSales = await ownerFetch('/v1/owner/bars/scenario-link-b/sales?from=2026-12-13&to=2026-12-13', { token: session })
    assert.equal(quietSales.status, 404, 'an unlinked quiet outlet has no owner projection')

    // Seed one old event for quiet outlet B directly in the receiver DB
    // (the same synthetic-insert pattern owner-receiver.test.mjs uses).
    const quietEventReceivedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    await receiverPool.query(
      `INSERT INTO cloud_ingest.events
         (authority_id,event_id,batch_id,commit_sequence,event_index,event_type,operation_id,authority_epoch,business_id,outlet_id,business_date,payload,payload_hash,received_at)
       VALUES ($1,$2,$3,900001,0,'sale.committed',$4,1,$5,$6,$7::date,$8::jsonb,repeat('b',64),$9::timestamptz)`,
      [h.authorityId, randomUUID(), randomUUID(), randomUUID(), h.businessId, outletB,
        new Date().toISOString().slice(0, 10),
        JSON.stringify({ receipt: { sale_id: randomUUID(), total: '1.00', tax: '0.00', tip: '0.00' } }),
        quietEventReceivedAt]
    )

    // Offline trade on outlet A only.
    const seeded = await queueTrade(h, 'RS17A')
    const businessDate = (await h.migrator.query('SELECT business_date::text AS d FROM bar_local.sales WHERE outlet_id=$1 ORDER BY created_at, receipt_number LIMIT 1', [h.outletId])).rows[0].d
    const localBefore = await localSalesTotals(h, h.outletId, businessDate)
    assert.equal(localBefore.count, 2)

    await configureCloud(h, `${receiverBase}/v1/cloud/batches`, keyA)

    // reporting_only: the reporting purpose is allowed; ingest + projection.
    const reportingConfig = serviceConfig(h.target, { policy: 'reporting_only', keyId: keyA })
    const reportingPool = createPool(reportingConfig)
    const reporting = createCloudSyncController({ config: reportingConfig, pool: reportingPool })
    t.after(async () => { await reporting.stop(); await closePool(reportingPool) })
    const firstRun = await drain(reporting, 'reporting-only')
    assert.equal(firstRun.status, 'ok', JSON.stringify(firstRun))
    assert.equal(firstRun.pending_events, 0)

    const salesA = await (await ownerFetch(`/v1/owner/bars/${keyA}/sales?from=${businessDate}&to=${businessDate}`, { token: session })).json()
    assert.equal(salesA.complete, true, JSON.stringify(salesA))
    assert.equal(salesA.totals.committed_sales, localBefore.count)
    assert.equal(centsOf(salesA.totals.gross_sales), centsOf(localBefore.gross), 'receiver gross must equal local committed sales gross')
    assert.equal(centsOf(salesA.totals.net_sales), centsOf(localBefore.gross))
    assert.equal(salesA.bar.outlet_id, h.outletId)
    assert.equal(salesA.stale, false)
    assert.ok(salesA.last_ingested_at)

    // Quiet outlet B (F17): an old B event already in the receiver must not
    // be refreshed by A's fresh ingest, even though both share one
    // authority watermark row. Per-outlet evidence stays outlet-scoped.
    const barsResponse = await ownerFetch('/v1/owner/bars', { token: session })
    const bars = (await barsResponse.json()).bars
    const barA = bars.find((bar) => bar.key_id === keyA)
    assert.equal(barA.stale, false)
    assert.ok(barA.last_ingested_at)
    const perOutlet = await receiverPool.query(
      `SELECT outlet_id::text AS outlet_id, max(received_at)::text AS last_received, count(*)::integer AS events
         FROM cloud_ingest.events WHERE authority_id=$1 GROUP BY outlet_id`,
      [h.authorityId]
    )
    const outletRows = Object.fromEntries(perOutlet.rows.map((row) => [row.outlet_id, row]))
    assert.equal(Date.parse(outletRows[outletB].last_received), Date.parse(quietEventReceivedAt))
    assert.ok(Date.parse(outletRows[h.outletId].last_received) > Date.parse(quietEventReceivedAt))
    assert.equal(Date.parse(salesA.last_ingested_at), Date.parse(outletRows[h.outletId].last_received),
      'sales freshness is the outlet-scoped evidence, not the authority watermark')
    assert.ok(Date.parse(salesA.authority_last_ingested_at) >= Date.parse(outletRows[h.outletId].last_received))

    // full policy: one more offline sale, then a second reporting pass.
    const third = await h.call('cmd_sale_commit', h.envelope('sale.commit', {
      shift_id: seeded.shiftId,
      items: [{ product_id: seeded.productId, quantity: '1' }],
      discount_amount: '0', tip_amount: '0',
      tenders: [{ method: 'cash', amount: '14.25', tendered: '15.00' }]
    }))
    assert.equal(third.ok, true, JSON.stringify(third.error))
    const localAfter = await localSalesTotals(h, h.outletId, businessDate)
    assert.equal(localAfter.count, 3)

    const fullConfig = serviceConfig(h.target, { policy: 'full', keyId: keyA })
    const fullPool = createPool(fullConfig)
    const full = createCloudSyncController({ config: fullConfig, pool: fullPool })
    t.after(async () => { await full.stop(); await closePool(fullPool) })
    const secondRun = await drain(full, 'full-policy')
    assert.equal(secondRun.status, 'ok', JSON.stringify(secondRun))

    const salesA2 = await (await ownerFetch(`/v1/owner/bars/${keyA}/sales?from=${businessDate}&to=${businessDate}`, { token: session })).json()
    assert.equal(salesA2.totals.committed_sales, 3)
    assert.equal(centsOf(salesA2.totals.gross_sales), centsOf(localAfter.gross), 'full-policy projection must equal updated local totals')

    // Offline policy at the controller: zero receiver contact (F42 matrix
    // reporting row, scheduled/final entry paths; admin route in Test 4).
    const offlineConfig = serviceConfig(h.target, { policy: 'offline', keyId: keyA })
    const offlinePool = createPool(offlineConfig)
    const offline = createCloudSyncController({ config: offlineConfig, pool: offlinePool })
    t.after(async () => { await offline.stop(); await closePool(offlinePool) })
    const countsBefore = Number((await receiverPool.query('SELECT count(*)::text AS n FROM cloud_ingest.events')).rows[0].n)
    const offlineRun = await offline.runNow({ final: true, reason: 'policy-offline-scenario' })
    assert.equal(offlineRun.status, 'disabled', JSON.stringify(offlineRun))
    assert.equal(offlineRun.last_error_code, 'CLOUD_SYNC_NETWORK_POLICY_OFFLINE')
    assert.equal(offlineRun.uploaded_batches, 0)
    const countsAfter = Number((await receiverPool.query('SELECT count(*)::text AS n FROM cloud_ingest.events')).rows[0].n)
    assert.equal(countsAfter, countsBefore, 'offline policy must attempt zero reporting egress')
  } finally {
    await receiver?.close()
    await receiverPool?.end()
    await assertClusterIdentity(admin, target, { allowUnreadableDataDirectory: true, allowAbsentMarker: true })
    const drop = (await admin.query("SELECT format('DROP DATABASE IF EXISTS %I', $1::text) AS statement", [receiverDatabase])).rows[0].statement
    await admin.query(drop)
    await admin.end()
  }
})

test('dropped ACK resends the same stable batch id and the receiver dedupes (no double ingest)', async (t) => {
  const h = await createHarness(t)
  await h.migrator.query('DROP SCHEMA IF EXISTS cloud_ingest CASCADE')
  await h.migrator.query(receiverSql('0001_cloud_ingest.sql'))
  const receiverClient = new Client(connectionConfig({
    ...h.target, user: process.env.BAR_LOCAL_MIGRATOR_USER || 'bar_local_migrator', maintenance: false
  }))
  await receiverClient.connect()
  const receiver = startPgReceiver(receiverClient, { authority_id: h.authorityId, business_id: h.businessId, outlet_id: h.outletId })
  const receiverUrl = await receiver.start()
  t.after(async () => { await receiver.close(); await receiverClient.end() })

  await queueTrade(h, 'DROP')
  const businessDate = (await h.migrator.query('SELECT business_date::text AS d FROM bar_local.sales ORDER BY created_at, receipt_number LIMIT 1')).rows[0].d
  const local = await localSalesTotals(h, h.outletId, businessDate)
  await configureCloud(h, receiverUrl, KEY_ID)

  const config = serviceConfig(h.target, { policy: 'reporting_only' })
  const pool = createPool(config)
  const controller = createCloudSyncController({ config, pool })
  t.after(async () => { await controller.stop(); await closePool(pool) })

  receiver.state.mode = 'drop-ack'
  const dropped = await controller.runNow({ reason: 'drop-first' })
  assert.notEqual(dropped.status, 'ok', JSON.stringify(dropped))
  const pendingAfterDrop = await controller.status()
  assert.ok(pendingAfterDrop.pending_events > 0, 'dropped ACK must leave the batch pending locally')
  const eventsAfterDrop = Number((await receiverClient.query('SELECT count(*)::text AS n FROM cloud_ingest.events')).rows[0].n)
  assert.ok(eventsAfterDrop > 0, 'receiver ingested before the ACK was lost')
  const firstBatchIds = receiver.state.bodies.map((body) => JSON.parse(body).batch_id)

  receiver.state.mode = 'ingest'
  const retried = await drain(controller, 'drop-retry')
  assert.equal(retried.status, 'ok', JSON.stringify(retried))
  assert.equal(retried.pending_events, 0)

  const eventsAfterRetry = Number((await receiverClient.query('SELECT count(*)::text AS n FROM cloud_ingest.events')).rows[0].n)
  assert.equal(eventsAfterRetry, eventsAfterDrop, 'resend must dedupe at the receiver, not ingest twice')
  const resentBatchIds = receiver.state.bodies.map((body) => JSON.parse(body).batch_id)
  assert.ok(firstBatchIds.some((id) => resentBatchIds.filter((seen) => seen === id).length > 1),
    'the retry must reuse the exact stable batch id')

  const receiverSales = await receiverClient.query(
    `SELECT count(*)::integer AS count, COALESCE(sum((payload->'receipt'->>'total')::numeric),0)::text AS gross
       FROM cloud_ingest.events WHERE event_type='sale.committed' AND outlet_id=$1 AND business_date=$2::date`,
    [h.outletId, businessDate]
  )
  assert.equal(receiverSales.rows[0].count, local.count)
  assert.equal(centsOf(receiverSales.rows[0].gross), centsOf(local.gross))
})

test('receiver change mid-flight: in-flight batch completes for the original receiver; new-receiver ack refused (0234)', async (t) => {
  const h = await createHarness(t)
  await h.migrator.query('DROP SCHEMA IF EXISTS cloud_ingest CASCADE')
  await h.migrator.query(receiverSql('0001_cloud_ingest.sql'))
  const receiverClient = new Client(connectionConfig({
    ...h.target, user: process.env.BAR_LOCAL_MIGRATOR_USER || 'bar_local_migrator', maintenance: false
  }))
  await receiverClient.connect()
  const receiver = startPgReceiver(receiverClient, { authority_id: h.authorityId, business_id: h.businessId, outlet_id: h.outletId })
  const receiverUrl = await receiver.start()
  t.after(async () => { await receiver.close(); await receiverClient.end() })

  await queueTrade(h, 'MID')
  await configureCloud(h, receiverUrl, KEY_ID, { batch_limit: 1 })

  const config = serviceConfig(h.target, { policy: 'reporting_only', maxBatches: '1' })
  const pool = createPool(config)
  const controller = createCloudSyncController({ config, pool })
  t.after(async () => { await controller.stop(); await closePool(pool) })

  // Actual contract pinned here: a run keeps the destination snapshot it
  // started with. Changing the configured receiver mid-flight does NOT
  // rebind the uploading batch, its ACK still credits the original
  // receiver, and an ACK presented for the new receiver is refused (0234).
  // The next prepared batch takes the new stamp.
  receiver.state.mode = 'hold'
  const runPromise = controller.runNow({ reason: 'mid-flight-scenario' })
  await Promise.race([
    receiver.state.heldPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('receiver never held the in-flight batch')), 30_000))
  ])

  const inFlight = (await h.migrator.query(
    `SELECT batch_id, status, transport_status, receiver_url, manifest_hash
       FROM bar_local.export_batches ORDER BY from_sequence LIMIT 1`
  )).rows[0]
  assert.equal(inFlight.transport_status, 'uploading', JSON.stringify(inFlight))
  assert.equal(inFlight.receiver_url, receiverUrl)

  const replacementReceiver = 'http://127.0.0.1:9/v1/cloud/batches'
  await configureCloud(h, replacementReceiver, KEY_ID, { batch_limit: 1 })
  const afterChange = (await h.migrator.query('SELECT receiver_url FROM bar_local.export_batches WHERE batch_id=$1', [inFlight.batch_id])).rows[0]
  assert.equal(afterChange.receiver_url, receiverUrl, 'uploading batches are excluded from receiver rebind')

  await assert.rejects(
    h.runtime.query('SELECT bar_local.cloud_sync_acknowledge($1,$2,$3,$4,now(),$5)', [
      inFlight.batch_id, inFlight.manifest_hash, 'ingested', 'late-new-receiver-ref', replacementReceiver
    ]),
    /does not match the receiver this batch is stamped for/,
    'an ack bound to the new receiver must be refused for the original receiver batch (0234)'
  )

  receiver.state.releaseHeld()
  const run = await runPromise
  assert.equal(run.status, 'ok', JSON.stringify(run))
  assert.equal(run.uploaded_batches, 1)

  const acked = (await h.migrator.query(
    'SELECT status, receiver_url FROM bar_local.export_batches WHERE batch_id=$1', [inFlight.batch_id]
  )).rows[0]
  assert.equal(acked.status, 'acknowledged')
  assert.equal(acked.receiver_url, receiverUrl)
  const receipt = (await h.migrator.query(
    'SELECT receiver_url, receiver_state FROM bar_local.cloud_sync_receipts WHERE batch_id=$1', [inFlight.batch_id]
  )).rows[0]
  assert.equal(receipt.receiver_url, receiverUrl, 'receipt evidence stays bound to the original receiver')
  assert.equal(receipt.receiver_state, 'ingested')

  // The next prepared batch is stamped with the new configured receiver.
  const taken = (await h.runtime.query('SELECT bar_local.cloud_sync_take_batch(1) AS result')).rows[0].result
  assert.equal(taken.status, 'batch_created', JSON.stringify(taken))
  assert.equal(taken.receiver_url, replacementReceiver)
})

test('attempted-egress matrix: service purpose gates refuse with zero external attempts (offline/reporting_only/full)', async (t) => {
  // One api harness per policy (network policy is process config). A
  // counting HTTP server stands in for every external destination the
  // service could attempt: link-status/reporting (reporting), and any
  // licence/recovery fetch (which in this fixture has no session or
  // project origin configured, so a passed gate stops locally - asserted
  // as the non-403 outcome, with the counting server proving no attempt
  // was made on denied rows). SMTP is a Main-process purpose covered by
  // tests/bar-network-policy-egress.test.mjs. Installed-build capture
  // remains the external F42 gate and is NOT claimed here.
  for (const policy of ['offline', 'reporting_only', 'full']) {
    await t.test(`policy=${policy}`, async (t) => {
      let externalAttempts = 0
      const counter = http.createServer((req, res) => {
        externalAttempts += 1
        req.resume()
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, message: 'counted fake external destination' }))
      })
      await new Promise((resolve) => counter.listen(0, '127.0.0.1', resolve))
      t.after(() => new Promise((resolve) => { counter.closeAllConnections?.(); counter.close(() => resolve()) }))
      const counterUrl = `http://127.0.0.1:${counter.address().port}`

      const h = await createApiHarness(t, {
        env: {
          BAR_LOCAL_NETWORK_POLICY: policy,
          BAR_LOCAL_CLOUD_SYNC_TRANSPORT: 'local_test',
          BAR_LOCAL_CLOUD_SYNC_KEY: SECRET,
          BAR_LOCAL_CLOUD_SYNC_KEY_ID: KEY_ID,
          BAR_LOCAL_CLOUD_SYNC_MAX_BATCHES: '1',
          BAR_LOCAL_CLOUD_SYNC_TIMEOUT_MS: '1500'
        }
      })
      const setup = await h.request('/v1/setup/owner', {
        body: {
          setup_secret: TEST_SETUP_SECRET,
          business_name: `Egress Matrix ${policy} Bar`,
          outlet_name: 'Main Bar', owner_name: 'Owner Matrix',
          pin: '1234', device_name: 'Till Matrix', device_platform: 'modern'
        }
      })
      assert.equal(setup.status, 201, JSON.stringify(setup.body))
      const deviceId = setup.body.device_id
      const login = await h.request('/v1/sessions', {
        deviceToken: setup.stagedDeviceToken,
        body: { email: 'owner@example.test', password: 'test owner password 123' }
      })
      assert.equal(login.status, 201, JSON.stringify(login.body))
      const token = login.body.session_token
      const admin = (route, options = {}) => h.request(route, { ...options, token, deviceId })

      const configured = await admin('/v1/admin/cloud-sync/config', {
        body: {
          enabled: true, receiver_url: `${counterUrl}/v1/cloud/batches`,
          schedule_mode: 'fifteen_minutes', daily_at: '23:30', batch_limit: 3, signing_key_id: KEY_ID
        }
      })
      assert.equal(configured.status, 200, JSON.stringify(configured.body))

      // Commit catalogue work so a reporting run has a prepared batch to send.
      const payload = { sku: `EGRESS-${policy.toUpperCase()}`, name: 'Egress Ale', category: 'Beer', price: '9.50', tax_rate: '0.14', track_stock: true }
      const command = {
        contract_version: 1, operation_id: randomUUID(), command: 'catalogue.upsert',
        authority_id: setup.body.authority_id, authority_epoch: 1, business_id: setup.body.business_id,
        outlet_id: setup.body.outlet_id, device_id: deviceId, payload
      }
      const committed = await h.running.pool.query(
        'SELECT bar_local.cmd_catalogue_upsert($1,$2,$3::jsonb,$4,$5) AS result',
        [sha256Text(token), deviceId, JSON.stringify(command), sha256Text(JSON.stringify(payload)), null]
      )
      assert.equal(committed.rows[0].result.ok, true, JSON.stringify(committed.rows[0].result.error))

      // --- reporting purpose ---
      let before = externalAttempts
      const reportingRun = await admin('/v1/admin/cloud-sync/run', { body: { final: false } })
      if (policy === 'offline') {
        assert.equal(reportingRun.status, 403, JSON.stringify(reportingRun.body))
        assert.equal(externalAttempts, before, 'offline reporting run must attempt zero external calls')
      } else {
        assert.equal(reportingRun.status, 200, JSON.stringify(reportingRun.body))
        assert.ok(externalAttempts > before, `${policy} reporting run must reach the receiver link check`)
      }

      // --- licence purpose ---
      before = externalAttempts
      const licence = await admin('/v1/admin/entitlement/refresh', { body: {} })
      if (policy === 'full') {
        assert.notEqual(licence.status, 403, `full must pass the licence gate, got ${JSON.stringify(licence.body)}`)
      } else {
        assert.equal(licence.status, 403, JSON.stringify(licence.body))
        assert.equal(externalAttempts, before, `${policy} licence refresh must attempt zero external calls (including auth renewal)`)
        assert.match(JSON.stringify(licence.body), /NETWORK_POLICY/)
      }

      // --- encrypted-recovery purpose (recovery-auth reachable surface) ---
      before = externalAttempts
      const recovery = await admin('/v1/admin/cloud-recovery/status', { body: { auth_jwt: 'x'.repeat(48) } })
      if (policy === 'full') {
        assert.notEqual(recovery.status, 403, `full must pass the recovery gate, got ${JSON.stringify(recovery.body)}`)
      } else {
        assert.equal(recovery.status, 403, JSON.stringify(recovery.body))
        assert.equal(externalAttempts, before, `${policy} cloud-recovery status must attempt zero external calls`)
        assert.match(JSON.stringify(recovery.body), /NETWORK_POLICY/)
      }
    })
  }
})
