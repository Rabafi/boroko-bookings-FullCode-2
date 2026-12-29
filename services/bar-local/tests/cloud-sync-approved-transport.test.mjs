import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import ts from 'typescript'
import { canonicalJson } from '@tsa-bonno/bar-contracts'

// Exercise the current TypeScript source without generating a second build.
const require = createRequire(import.meta.url)
function loadSource(file, dependencies = {}) {
  const source = readFileSync(new URL(`../src/${file}.ts`, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const module = { exports: {} }
  const resolve = name => Object.hasOwn(dependencies, name) ? dependencies[name]
    : name === '../db.js' ? require('../dist/db.js') : require(name)
  new Function('require', 'module', 'exports', js)(resolve, module, module.exports)
  return module.exports
}
const receiver = loadSource('cloudSyncReceiver')
const { cloudSyncReceiverOrigin, approvedCloudSyncReceiverUrl, matchesApprovedCloudSyncReceiver } = receiver
const { createCloudSyncController } = loadSource('operations/cloudSync', { '../cloudSyncReceiver.js': receiver })

const pin = 'https://receiver.example.test:8443'
const endpoint = `${pin}/v1/cloud/batches`
const secret = 'synthetic-only-cloud-sync-key-0123456789abcdef'
const key = 'synthetic-key'
const scope = { authority_id: 'authority', business_id: 'business', outlet_id: 'outlet' }
const hmac = value => createHmac('sha256', secret).update(value).digest('hex')

test('receiver pin accepts only an exact HTTPS origin and fixed upload endpoint', () => {
  assert.equal(cloudSyncReceiverOrigin(null), null)
  assert.equal(approvedCloudSyncReceiverUrl(pin), endpoint)
  for (const value of ['http://receiver.example.test', `${pin}/other`, `${pin}/?q=x`, `${pin}/#x`, 'https://user@receiver.example.test']) {
    assert.throws(() => cloudSyncReceiverOrigin(value))
  }
  assert.equal(matchesApprovedCloudSyncReceiver(`${endpoint}?x=1`, pin), false)
  assert.equal(matchesApprovedCloudSyncReceiver('https://other.example.test/v1/cloud/batches', pin), false)
  assert.equal(matchesApprovedCloudSyncReceiver(endpoint, null), false)
})

function fixture({ policy = 'reporting_only', origin = pin, url = endpoint, stamp = endpoint, badProof = false, badAck = false } = {}) {
  const calls = [], fetches = []
  const batch = { status: 'batch_pending', batch_id: 'batch', manifest_hash: 'a'.repeat(64), manifest_text: '{}',
    receiver_url: stamp, ...scope }
  let acknowledged = false
  const query = async (sql, params = []) => {
    const name = /SELECT bar_local\.(\w+)\(/.exec(sql)?.[1]
    if (!name) return { rows: [{ locked: true }] }
    calls.push({ name, params })
    let result = null
    if (name === 'cloud_sync_worker_config') result = { configured: true, enabled: true, receiver_url: url, signing_key_id: key, batch_limit: 10 }
    if (name === 'cloud_sync_next_batch') result = acknowledged ? { status: 'no_pending_batch' } : batch
    if (name === 'cloud_sync_take_batch') result = { status: 'no_pending_batch' }
    if (name === 'cloud_sync_mark_uploading') result = { status: 'uploading', receiver_url: stamp }
    if (name === 'cloud_sync_acknowledge') { acknowledged = true; result = { status: 'acknowledged' } }
    if (name === 'cloud_sync_status' || name === 'cloud_sync_record_run') result = { pending_events: acknowledged ? 0 : 1 }
    return { rows: [{ result }] }
  }
  const pool = { query, connect: async () => ({ query, release() {} }) }
  const config = { networkPolicy: policy, networkRole: 'single_host', cloudSync: { transport: 'approved', receiverOrigin: origin,
    secret, keyId: key, requestTimeoutMs: 1000, maxBatchesPerRun: 2 } }
  const fetch = async (input, options) => {
    const address = String(input)
    fetches.push({ address, options })
    assert.equal(options.redirect, 'error')
    if (address === `${pin}/v1/links/status`) {
      const request = JSON.parse(options.body)
      assert.equal(request.signature, hmac(canonicalJson({ key_id: key, nonce: request.nonce })))
      const proof = { key_id: key, nonce: request.nonce, ...scope, active: true, revoked: false }
      return Response.json({ ...proof, signature: badProof ? '0'.repeat(64) : hmac(canonicalJson(proof)) })
    }
    assert.equal(address, endpoint)
    return Response.json({ ok: true, state: 'ingested', manifest_hash: badAck ? 'b'.repeat(64) : batch.manifest_hash,
      received_at: '2026-12-22T08:00:00Z', receiver_reference: 'synthetic' })
  }
  return { calls, fetches, fetch, controller: createCloudSyncController({ config, pool }) }
}

test('approved transport fails closed before fetch and credits only scoped signed acknowledgements', async () => {
  const original = globalThis.fetch
  try {
    for (const options of [{ policy: 'offline' }, { origin: null }, { url: 'https://other.example.test/v1/cloud/batches' },
      { stamp: 'https://other.example.test/v1/cloud/batches' }]) {
      const f = fixture(options); globalThis.fetch = f.fetch
      const result = await f.controller.runNow()
      assert.notEqual(result.status, 'ok')
      assert.equal(f.fetches.length, 0)
      assert.equal(f.calls.some(c => c.name === 'cloud_sync_acknowledge'), false)
    }
    for (const options of [{ badProof: true }, { badAck: true }, {}]) {
      const f = fixture(options); globalThis.fetch = f.fetch
      const result = await f.controller.runNow()
      const ack = f.calls.find(c => c.name === 'cloud_sync_acknowledge')
      if (options.badProof || options.badAck) {
        assert.equal(result.status, 'failed'); assert.equal(ack, undefined)
        assert.equal(f.fetches.length, options.badProof ? 1 : 2)
      } else {
        assert.equal(result.status, 'ok'); assert.equal(f.fetches.length, 2)
        assert.equal(ack.params[5], endpoint)
      }
    }
  } finally { globalThis.fetch = original }
})
