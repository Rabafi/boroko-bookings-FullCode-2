import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BAR_LOCAL_ERROR_CODES, BarLocalError } from '@tsa-bonno/bar-contracts'
import { createAdminHandler } from '../dist/admin.js'
import { exportRecoveryKeys } from '../dist/operations/recovery.js'

// RS07 route-level test with a stubbed authenticator and pool: exercises the
// real endpoint, real key export (scrypt code path), real unlock/compare and
// real proof persistence against synthetic keys in a temp directory. No
// database is touched (audit writes are recorded by the pool stub).

const PASSPHRASE = 'synthetic-route-passphrase-1'
const BACKUP_HEX = 'ab'.repeat(32)
const WAL_HEX = 'cd'.repeat(32)
const OTHER_BACKUP_HEX = 'ef'.repeat(32)
const OTHER_WAL_HEX = '12'.repeat(32)
const BUSINESS_ID = '11111111-2222-4333-8444-555555555555'
const AUTHORITY_ID = '66666666-7777-4888-8999-000000000000'

function makeConfig(root, backupHex, walHex) {
  const backupDir = path.join(root, 'backups')
  mkdirSync(backupDir, { recursive: true })
  const backupKeyFile = path.join(root, 'backup.key')
  const walKeyFile = path.join(root, 'wal.key')
  writeFileSync(backupKeyFile, `${backupHex}\n`, { mode: 0o600 })
  writeFileSync(walKeyFile, `${walHex}\n`, { mode: 0o600 })
  return {
    training: false,
    backup: { dir: backupDir, keyFile: backupKeyFile, keyConfigured: true },
    recovery: { enabled: true, walKeyFile, walDir: path.join(root, 'wal') },
    http: { bodyLimitBytes: 1024 * 1024 }
  }
}

function session(capabilities) {
  return {
    tokenHash: 'x'.repeat(64),
    deviceId: randomUUID(),
    context: {
      business_id: BUSINESS_ID, outlet_id: randomUUID(), staff_id: randomUUID(),
      role: 'owner', capabilities
    }
  }
}

// Synthetic bundle whose decrypted payload is missing its WAL-key segment.
function incompleteBundle(passphrase) {
  const salt = randomBytes(16)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32), nonce)
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({ version: 2, backup_key: BACKUP_HEX, backup_key_kdf: 'raw', created_at: '2026-12-14T12:00:00.000Z' })),
    cipher.final()
  ])
  return {
    version: 1, algorithm: 'scrypt-aes-256-gcm',
    salt: salt.toString('hex'), nonce: nonce.toString('hex'),
    ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('hex')
  }
}

function mockReq(body) {
  const text = JSON.stringify(body)
  return {
    method: 'POST',
    url: '/v1/admin/recovery/keys/check',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(text) }
  }
}

function mockRes() {
  return {
    status: null,
    body: null,
    writeHead(status) { this.status = status },
    end(payload) { this.body = JSON.parse(payload) }
  }
}

async function post(handler, ctx, body) {
  const res = mockRes()
  const handled = await handler(ctx, mockReq(body), res, randomUUID(), new URL('http://127.0.0.1/v1/admin/recovery/keys/check'))
  assert.equal(handled, true)
  return res
}

test('RS07 POST /v1/admin/recovery/keys/check: auth, capability, verify, mismatch, no-secret audit', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-route-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = makeConfig(root, BACKUP_HEX, WAL_HEX)
  const otherRoot = path.join(root, 'other-bar')
  const otherConfig = makeConfig(otherRoot, OTHER_BACKUP_HEX, OTHER_WAL_HEX)
  // Real export code path produces both synthetic bundles.
  const bundle = await exportRecoveryKeys(config, PASSPHRASE)
  const otherBundle = await exportRecoveryKeys(otherConfig, PASSPHRASE)

  const auditCalls = []
  const logs = []
  const ctx = {
    config,
    pool: {
      query: async (sql, params) => {
        auditCalls.push({ sql, params })
        // The check route binds proof to THIS Bar's configured authority
        // via service_authority(); answer it as this Bar's database would.
        if (String(sql).includes('service_authority')) {
          return { rows: [{ result: { business_id: BUSINESS_ID, authority_id: AUTHORITY_ID, authority_epoch: 1 } }] }
        }
        return { rows: [] }
      }
    },
    logger: { info: (event) => logs.push(event), error: (event) => logs.push(event) }
  }
  const proofFile = path.join(config.backup.dir, 'physical-recovery', 'key-check.json')

  // Unauthenticated: refused before any check, nothing stored.
  const unauthenticated = createAdminHandler(async () => {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'Sign in required.', { httpStatus: 401 })
  })
  let res = await post(unauthenticated, ctx, { key_bundle: bundle, passphrase: PASSPHRASE })
  assert.equal(res.status, 401)
  assert.equal(res.body.code, 'AUTH_REQUIRED')
  assert.equal(existsSync(proofFile), false)

  // Authenticated but without backup.manage: capability refusal.
  const denied = createAdminHandler(async () => session([]))
  res = await post(denied, ctx, { key_bundle: bundle, passphrase: PASSPHRASE })
  assert.equal(res.status, 403)
  assert.equal(res.body.code, 'CAPABILITY_DENIED')
  assert.equal(existsSync(proofFile), false)

  // Correct bundle for THIS Bar: verified + nonsecret proof persisted.
  const allowed = createAdminHandler(async () => session(['backup.manage']))
  res = await post(allowed, ctx, { key_bundle: bundle, passphrase: PASSPHRASE })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.ok, true)
  assert.equal(res.body.result.status, 'verified')
  assert.match(res.body.result.bundle_sha256, /^[a-f0-9]{64}$/)
  assert.match(res.body.result.key_generation, /^[a-f0-9]{16,64}$/)
  assert.match(res.body.result.wal_key_generation, /^[a-f0-9]{16,64}$/)
  assert.equal(res.body.result.business_id, BUSINESS_ID)
  assert.equal(res.body.result.authority_id, AUTHORITY_ID)
  assert.equal(res.body.result.version, 2)
  assert.ok(Number.isFinite(Date.parse(res.body.result.checked_at)))
  const proofText = readFileSync(proofFile, 'utf8')
  const proof = JSON.parse(proofText)
  assert.deepEqual(Object.keys(proof).sort(), ['authority_id', 'bundle_sha256', 'business_id', 'checked_at', 'key_generation', 'version', 'wal_key_generation'])
  assert.equal(proof.bundle_sha256, res.body.result.bundle_sha256)
  assert.equal(proof.wal_key_generation, res.body.result.wal_key_generation)

  // Another Bar's bundle: explicit mismatch, prior proof untouched.
  res = await post(allowed, ctx, { key_bundle: otherBundle, passphrase: PASSPHRASE })
  assert.equal(res.status, 409, JSON.stringify(res.body))
  assert.equal(res.body.code, 'RECOVERY_KEY_MISMATCH')
  assert.equal(res.body.details?.status, 'mismatch')
  assert.equal(await readFile(proofFile, 'utf8'), proofText)

  // Wrong passphrase: specific safe refusal, prior proof untouched.
  res = await post(allowed, ctx, { key_bundle: bundle, passphrase: 'not-the-saved-passphrase' })
  assert.equal(res.status, 400, JSON.stringify(res.body))
  assert.match(res.body.message, /passphrase is incorrect/i)
  assert.equal(await readFile(proofFile, 'utf8'), proofText)

  // Unexpected body fields are refused before any unlock.
  res = await post(allowed, ctx, { key_bundle: bundle, passphrase: PASSPHRASE, unexpected: true })
  assert.equal(res.status, 400)

  // Incomplete bundle (missing WAL-key segment): specific refusal through
  // the real unlock path; prior VALID proof untouched.
  res = await post(allowed, ctx, { key_bundle: incompleteBundle(PASSPHRASE), passphrase: PASSPHRASE })
  assert.equal(res.status, 400, JSON.stringify(res.body))
  assert.match(res.body.message, /incomplete/i)
  assert.match(res.body.message, /WAL archive/)
  assert.equal(await readFile(proofFile, 'utf8'), proofText)

  // WAL-only rotation: rotate this Bar's WAL key in place. The previously
  // verified bundle is now a stale kit — refused as mismatch (never
  // verified) and the prior proof file is not erased by the failure.
  writeFileSync(path.join(root, 'wal.key'), `${OTHER_WAL_HEX}\n`, { mode: 0o600 })
  res = await post(allowed, ctx, { key_bundle: bundle, passphrase: PASSPHRASE })
  assert.equal(res.status, 409, JSON.stringify(res.body))
  assert.equal(res.body.code, 'RECOVERY_KEY_MISMATCH')
  assert.equal(await readFile(proofFile, 'utf8'), proofText, 'stale-kit refusal leaves prior proof intact')

  // A freshly exported bundle for the rotated generation verifies and the
  // persisted proof moves to the new WAL generation (recheck completed).
  const rotatedBundle = await exportRecoveryKeys(config, PASSPHRASE)
  res = await post(allowed, ctx, { key_bundle: rotatedBundle, passphrase: PASSPHRASE })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.result.status, 'verified')
  assert.notEqual(res.body.result.wal_key_generation, proof.wal_key_generation)
  assert.equal(res.body.result.key_generation, proof.key_generation, 'backup generation unchanged by WAL-only rotation')
  const rotatedProof = JSON.parse(await readFile(proofFile, 'utf8'))
  assert.equal(rotatedProof.wal_key_generation, res.body.result.wal_key_generation)
  assert.equal(rotatedProof.authority_id, AUTHORITY_ID)

  // Audit trail + logs + every response: no passphrase, key material or
  // bundle ciphertext anywhere (the bundle hash itself is nonsecret).
  const audited = JSON.stringify(auditCalls)
  const logged = JSON.stringify(logs)
  for (const secret of [PASSPHRASE, BACKUP_HEX, WAL_HEX, OTHER_BACKUP_HEX, OTHER_WAL_HEX, bundle.ciphertext, otherBundle.ciphertext]) {
    assert.equal(audited.includes(secret), false, 'audit must contain no secret')
    assert.equal(logged.includes(secret), false, 'logs must contain no secret')
    assert.equal(JSON.stringify(res.body).includes(secret), false, 'response must contain no secret')
  }
  assert.ok(auditCalls.some((call) => String(call.params?.[4] ?? '').includes('admin.recovery.keys_checked')), 'check audited')
  assert.ok(audited.includes(proof.bundle_sha256), 'verified audit carries the nonsecret bundle hash')
})
