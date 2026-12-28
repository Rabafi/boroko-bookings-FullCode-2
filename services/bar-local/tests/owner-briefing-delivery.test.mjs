import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import net from 'node:net'
import test from 'node:test'
import pg from 'pg'
import { assertClusterIdentity, connectionConfig, loadTarget } from '../scripts/lib/db-target.mjs'
import { startOwnerReceiver } from '../dist/ownerReceiver.js'
import { canonicalJson } from '../dist/export.js'
import { digest, seal } from '../dist/ownerCrypto.js'
import { parsePublishedBriefing } from '../../../manager-pwa/src/lib/publishedBriefing.js'

const { Client, Pool } = pg
const masterKey = 'synthetic-receiver-only-master-key-0123456789abcdef'
const secret = 'synthetic-receiver-only-signing-key-0123456789abcdef'
const origin = 'http://127.0.0.1:4173'
const hash = text => createHash('sha256').update(text).digest('hex')
const sql = name => readFileSync(fileURLToPath(new URL(`../db/cloud-receiver/${name}`, import.meta.url)), 'utf8')
const availablePort = () => new Promise((resolve, reject) => {
  const server = net.createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port
    server.close(error => error ? reject(error) : resolve(port))
  })
})

test('signed synthetic v2 briefing reaches only its approved owner with redacted totals', async () => {
  // Only the explicitly identified disposable loopback cluster may be used.
  const target = loadTarget({ maintenance: true })
  const admin = new Client(connectionConfig(target))
  await admin.connect()
  const database = `bar_local_test_owner_${randomUUID().replaceAll('-', '').slice(0, 16)}`
  let created = false, pool, receiver
  try {
    await assertClusterIdentity(admin, target, { allowUnreadableDataDirectory: true, allowAbsentMarker: true })
    const create = (await admin.query("SELECT format('CREATE DATABASE %I OWNER %I',$1::text,$2::text) AS statement", [database, process.env.BAR_LOCAL_MIGRATOR_USER || 'bar_local_migrator'])).rows[0].statement
    await admin.query(create)
    created = true
    pool = new Pool(connectionConfig({ ...target, database, user: process.env.BAR_LOCAL_MIGRATOR_USER || 'bar_local_migrator', maintenance: false }))
    await pool.query(sql('0001_cloud_ingest.sql'))
    await pool.query(sql('0002_owner_portal.sql'))
    const authority = randomUUID(), business = randomUUID(), outlet = randomUUID(), owner = randomUUID(), other = randomUUID()
    const key = 'synthetic-briefing-owner', token = randomBytes(32).toString('base64url'), otherToken = randomBytes(32).toString('base64url')
    await pool.query("INSERT INTO bar_owner.accounts(id,email,verifier,verified_at) VALUES($1,'owner@example.test','{}',now()),($2,'other@example.test','{}',now())", [owner, other])
    await pool.query("INSERT INTO bar_owner.sessions(token_hash,owner_id,expires_at) VALUES($1,$2,now()+interval '1 hour'),($3,$4,now()+interval '1 hour')", [digest(token), owner, digest(otherToken), other])
    await pool.query("INSERT INTO bar_owner.links(key_id,owner_id,authority_id,business_id,outlet_id,business_name,secret_box,request_hash,active) VALUES($1,$2,$3,$4,$5,'Synthetic Bar',$6,$7,true)", [key, owner, authority, business, outlet, seal(secret, masterKey), hash('synthetic request')])
    const port = await availablePort(), url = `http://127.0.0.1:${port}`
    receiver = await startOwnerReceiver({ pool, masterKey, publicUrl: url, pwaOrigin: origin, host: '127.0.0.1', port, allowTestDatabase: true, deliverVerification: async () => { throw new Error('Unexpected verification') } })
    const date = '2026-12-21'
    const snapshot = { version: 2, calculation_version: 2, revision: 1, business_date: date,
      authority_id: authority, authority_epoch: 1, business_id: business, outlet_id: outlet, source_watermark: 42,
      currency: 'BWP', timezone: 'Africa/Gaborone', published_at: '2026-12-22T08:00:00.000Z', count: 2, average_cents: 1000,
      amounts: { gross_sales: 2000, returns: 100, net_recorded_sales: 1900, tax: 100, tips: 0 },
      coverage: { closed_shift_windows: false, comparable_weekdays: 0, expense: true, profit: true, product_profit: true },
      expense: { expense_total_cents: 500, posted_document_count: 1, private_note: 'never expose' },
      profit: { revenue_cents: 1800, cost_of_goods_sold_cents: 1200, gross_profit_cents: 600,
        products: [{ product_id: randomUUID(), name: 'Synthetic drink', revenue_cents: 1800, cost_of_goods_sold_cents: 1200, gross_profit_cents: 600, staff_note: 'never expose' }] },
      journal_id: 'never expose', comparison: null }
    const upload = async (scopeOutlet, value, sequence, badSignature = false) => {
      const batch_id = randomUUID(), timestamp = '2026-12-22T08:00:00.000Z', payload = { snapshot: value }
      const manifest = { schema: 'bar-local-export-bundle', schema_version: 1, batch_id,
        authority_id: authority, authority_epoch: 1, business_id: business, outlet_id: scopeOutlet,
        from_sequence: sequence, to_sequence: sequence, checkpoint: sequence, event_count: 1, created_at: timestamp,
        events: [{ event_id: randomUUID(), commit_sequence: sequence, event_index: 0, event_type: 'briefing.published',
          operation_id: randomUUID(), authority_epoch: 1, payload, payload_hash: hash(canonicalJson(payload)), business_date: date, created_at: timestamp }] }
      const manifest_hash = hash(canonicalJson(manifest))
      const signature = createHmac('sha256', secret).update(`${key}.${batch_id}.${manifest_hash}`).digest('hex')
      return fetch(`${url}/v1/cloud/batches`, { method: 'POST', headers: { 'content-type': 'application/json',
        'x-bar-key-id': key, 'x-bar-signature': badSignature ? '0'.repeat(64) : signature, 'x-bar-manifest-hash': manifest_hash,
        'x-bar-batch-id': batch_id, 'x-bar-authority-id': authority }, body: JSON.stringify({ ...manifest, manifest_hash }) })
    }
    const read = bearer => fetch(`${url}/v1/owner/bars/${key}/briefing?date=${date}`, {
      headers: { Origin: origin, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) } })
    assert.equal((await upload(outlet, snapshot, 43, true)).status, 401)
    assert.equal((await upload(randomUUID(), snapshot, 43)).status, 401)
    const accepted = await upload(outlet, snapshot, 43)
    assert.equal(accepted.status, 200, await accepted.clone().text())
    assert.equal((await accepted.json()).state, 'ingested')
    assert.equal((await read(null)).status, 401)
    assert.equal((await read(otherToken)).status, 404)
    const response = await read(token)
    assert.equal(response.status, 200, await response.clone().text())
    const body = await response.json(), parsed = parsePublishedBriefing(body)
    assert.ok(parsed)
    assert.equal(parsed.snapshot.profit.gross_profit_cents, 600)
    assert.equal(parsed.snapshot.expense.expense_total_cents, 500)
    assert.equal(JSON.stringify(body).includes('never expose'), false)
    await pool.query('UPDATE bar_owner.links SET active=false,revoked=true WHERE key_id=$1', [key])
    assert.equal((await read(token)).status, 403)
    assert.equal((await upload(outlet, snapshot, 44)).status, 403)
  } finally {
    await receiver?.close()
    await pool?.end()
    try {
      if (created) {
        await assertClusterIdentity(admin, target, { allowUnreadableDataDirectory: true, allowAbsentMarker: true })
        const drop = (await admin.query("SELECT format('DROP DATABASE IF EXISTS %I',$1::text) AS statement", [database])).rows[0].statement
        await admin.query(drop)
      }
    } finally { await admin.end() }
  }
})
