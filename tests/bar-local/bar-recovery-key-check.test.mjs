import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  RecoveryKeyCheckError,
  bundleSha256,
  checkRecoveryKeyBundle,
  parseKeyBundle,
  parseStoredProof,
  readKeyCheckProof,
  timingSafeHexEqual,
  walKeyFingerprint,
  writeKeyCheckProof
} from '../../services/bar-local/src/operations/recoveryKeyCheck.ts'
import {
  classifyKeyCheckError,
  isValidKeyBundleShape,
  parseKeyCheckProof
} from '../../src/renderer/src/components/hospitality-pos/barRecoveryKeyCheck.js'

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const PASSPHRASE = 'synthetic-check-passphrase-1'
const BACKUP_HEX = '11'.repeat(32)
const WAL_HEX = '22'.repeat(32)
const OTHER_BACKUP_HEX = '33'.repeat(32)
const OTHER_WAL_HEX = '44'.repeat(32)
const GENERATION = '0123456789abcdef0123456789abcdef'
const BUSINESS_ID = '11111111-2222-4333-8444-555555555555'
const AUTHORITY_ID = '66666666-7777-4888-8999-000000000000'
const OTHER_AUTHORITY_ID = '99999999-8888-4777-8666-555555555555'
const NOW = () => new Date('2026-12-14T12:00:00.000Z')

// Synthetic bundle via the same scrypt + AES-256-GCM code path parameters
// exportRecoveryKeys uses (16-byte salt, 12-byte nonce, version-2 payload).
function syntheticBundle({ backupHex = BACKUP_HEX, walHex = WAL_HEX, passphrase = PASSPHRASE, omitBackup = false, omitWal = false } = {}) {
  const salt = randomBytes(16)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32), nonce)
  const payload = { version: 2, backup_key_kdf: 'raw', created_at: '2026-12-14T10:00:00.000Z' }
  if (!omitBackup) payload.backup_key = backupHex
  if (!omitWal) payload.wal_key = walHex
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload)),
    cipher.final()
  ])
  return {
    version: 1, algorithm: 'scrypt-aes-256-gcm',
    salt: salt.toString('hex'), nonce: nonce.toString('hex'),
    ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('hex')
  }
}

// Test-local mirror of the pure unlock (same format checks/decrypt), so the
// compare/proof logic runs against genuinely decryptable synthetic bundles.
function syntheticUnlock(bundle, passphrase) {
  if (bundle.version !== 1 || bundle.algorithm !== 'scrypt-aes-256-gcm'
    || !/^[a-f0-9]{32}$/.test(bundle.salt) || !/^[a-f0-9]{24}$/.test(bundle.nonce)
    || !/^[a-f0-9]{32}$/.test(bundle.tag) || bundle.ciphertext.length > 8192) {
    throw new Error('Recovery key bundle is invalid.')
  }
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(passphrase, Buffer.from(bundle.salt, 'hex'), 32), Buffer.from(bundle.nonce, 'hex'))
  decipher.setAuthTag(Buffer.from(bundle.tag, 'hex'))
  const decoded = JSON.parse(Buffer.concat([decipher.update(Buffer.from(bundle.ciphertext, 'base64')), decipher.final()]).toString('utf8'))
  return { version: 2, backup_key: decoded.backup_key, backup_key_kdf: decoded.backup_key_kdf, wal_key: decoded.wal_key, created_at: decoded.created_at }
}

const configuredFor = (backupHex = BACKUP_HEX, walHex = WAL_HEX) => () => ({
  backupMaterial: Buffer.from(backupHex, 'hex'),
  backupKdf: 'raw',
  backupFingerprint: GENERATION,
  walKeyHex: walHex,
  businessId: BUSINESS_ID,
  authorityId: AUTHORITY_ID
})

const fullExpectation = (overrides = {}) => ({
  key_generation: GENERATION,
  wal_key_generation: walKeyFingerprint(WAL_HEX),
  business_id: BUSINESS_ID,
  authority_id: AUTHORITY_ID,
  ...overrides
})

const check = (overrides = {}) => checkRecoveryKeyBundle({
  bundleInput: syntheticBundle(),
  passphrase: PASSPHRASE,
  unlock: syntheticUnlock,
  loadConfigured: configuredFor(),
  now: NOW,
  ...overrides
})

test('RS07 correct bundle verifies and stores only nonsecret proof', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-keycheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bundle = syntheticBundle()
  const proof = await check({ bundleInput: bundle })
  assert.equal(proof.version, 2)
  assert.equal(proof.checked_at, '2026-12-14T12:00:00.000Z')
  assert.equal(proof.bundle_sha256, bundleSha256(parseKeyBundle(bundle)))
  assert.match(proof.bundle_sha256, /^[a-f0-9]{64}$/)
  assert.equal(proof.key_generation, GENERATION)
  assert.equal(proof.wal_key_generation, walKeyFingerprint(WAL_HEX))
  assert.equal(proof.business_id, BUSINESS_ID)
  assert.equal(proof.authority_id, AUTHORITY_ID)
  assert.deepEqual(Object.keys(proof).sort(), ['authority_id', 'bundle_sha256', 'business_id', 'checked_at', 'key_generation', 'version', 'wal_key_generation'])

  const stored = await writeKeyCheckProof(root, proof)
  assert.deepEqual(stored, proof)
  assert.deepEqual(await readKeyCheckProof(root, GENERATION), proof)
  assert.deepEqual(await readKeyCheckProof(root, fullExpectation()), proof)
  const fileText = await readFile(path.join(root, 'key-check.json'), 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(fileText)).sort(), ['authority_id', 'bundle_sha256', 'business_id', 'checked_at', 'key_generation', 'version', 'wal_key_generation'])
  for (const secret of [PASSPHRASE, BACKUP_HEX, WAL_HEX, bundle.ciphertext, bundle.salt]) {
    assert.equal(fileText.includes(secret), false, 'proof file must contain no secret material')
  }
})

test('RS07 wrong-Bar bundle mismatches and leaves prior proof intact', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-keycheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const good = await writeKeyCheckProof(root, await check())
  const otherBar = syntheticBundle({ backupHex: OTHER_BACKUP_HEX, walHex: OTHER_WAL_HEX })
  await assert.rejects(
    check({ bundleInput: otherBar }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_MISMATCH' && /does not belong to this Bar/.test(error.message)
  )
  assert.deepEqual(await readKeyCheckProof(root, GENERATION), good, 'mismatch never overwrites prior proof')
})

test('RS07 wrong passphrase and malformed bundles fail specifically, intent intact', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-keycheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const good = await writeKeyCheckProof(root, await check())
  await assert.rejects(
    check({ passphrase: 'wrong-passphrase-entirely' }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_PASSPHRASE_INCORRECT'
  )
  await assert.rejects(
    check({ passphrase: 'short' }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_PASSPHRASE_INCORRECT'
  )
  const bundle = syntheticBundle()
  await assert.rejects(
    check({ bundleInput: { ...bundle, extra: 'nope' } }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_BUNDLE_INVALID'
  )
  await assert.rejects(
    check({ bundleInput: { ...bundle, salt: 'zz' } }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_BUNDLE_INVALID'
  )
  await assert.rejects(
    check({ bundleInput: { ...bundle, ciphertext: 'a'.repeat(8193) } }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_BUNDLE_INVALID'
  )
  await assert.rejects(
    check({ loadConfigured: () => { throw new Error('key file unreadable') } }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_CHECK_UNAVAILABLE'
  )
  assert.deepEqual(await readKeyCheckProof(root, GENERATION), good)
})

test('RS07 WAL-only rotation and authority change make stored proof stale (recheck required)', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-keycheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const proof = await writeKeyCheckProof(root, await check())
  // WAL-only rotation: backup generation unchanged, WAL generation moved.
  assert.equal(
    await readKeyCheckProof(root, fullExpectation({ wal_key_generation: walKeyFingerprint(OTHER_WAL_HEX) })),
    null,
    'WAL-only rotation: proof stale, recheck required — never verified'
  )
  // Authority/business mismatch (wrong Bar identity): stale, never verified.
  assert.equal(await readKeyCheckProof(root, fullExpectation({ authority_id: OTHER_AUTHORITY_ID })), null, 'authority mismatch drops proof')
  assert.equal(await readKeyCheckProof(root, fullExpectation({ business_id: OTHER_AUTHORITY_ID })), null, 'business mismatch drops proof')
  // A fresh check of the pre-rotation bundle against the rotated WAL
  // configuration mismatches (stale kit), and prior proof survives.
  await assert.rejects(
    check({ loadConfigured: configuredFor(BACKUP_HEX, OTHER_WAL_HEX) }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_MISMATCH'
  )
  assert.deepEqual(await readKeyCheckProof(root, fullExpectation()), proof, 'failed recheck never erases prior VALID proof')
})

test('RS07 stale kit (older-generation bundle) mismatches and never verifies', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-keycheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const proof = await writeKeyCheckProof(root, await check())
  const staleKit = syntheticBundle({ backupHex: OTHER_BACKUP_HEX, walHex: OTHER_WAL_HEX })
  await assert.rejects(
    check({ bundleInput: staleKit }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_MISMATCH' && /older key generation/.test(error.message)
  )
  assert.deepEqual(await readKeyCheckProof(root, fullExpectation()), proof, 'prior VALID proof intact after stale-kit refusal')
})

test('RS07 incomplete bundle (missing key segment) gets a specific refusal, prior proof intact', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-keycheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const proof = await writeKeyCheckProof(root, await check())
  await assert.rejects(
    check({ bundleInput: syntheticBundle({ omitWal: true }) }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_BUNDLE_INCOMPLETE' && /WAL-key segment is missing/.test(error.message)
  )
  await assert.rejects(
    check({ bundleInput: syntheticBundle({ omitBackup: true }) }),
    (error) => error instanceof RecoveryKeyCheckError && error.reasonCode === 'KEY_BUNDLE_INCOMPLETE' && /backup-key segment is missing/.test(error.message)
  )
  assert.deepEqual(await readKeyCheckProof(root, fullExpectation()), proof, 'incomplete-bundle refusal never erases prior VALID proof')
})

test('RS07 legacy version-1 proof requires recheck (never reads verified)', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-keycheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const legacy = { version: 1, checked_at: '2026-12-10T12:00:00.000Z', bundle_sha256: 'b'.repeat(64), key_generation: GENERATION }
  assert.equal(parseStoredProof(legacy), null, 'v1 proof without WAL generation/authority binding is not a claim')
  await writeFile(path.join(root, 'key-check.json'), JSON.stringify(legacy))
  assert.equal(await readKeyCheckProof(root, fullExpectation()), null, 'legacy proof on disk reads as recheck-required')
  assert.equal(await readKeyCheckProof(root), null)
})

test('RS07 stored proof: stale generation and malformed files never read as verified', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs07-keycheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const proof = await writeKeyCheckProof(root, await check())
  assert.equal(await readKeyCheckProof(root, 'ffffffffffffffffffffffffffffffff'), null, 'rotated key generation: stale proof dropped')
  assert.deepEqual(await readKeyCheckProof(root), proof)
  await writeKeyCheckProof(root, { ...proof, bundle_sha256: 'not-a-hash' }).then(
    () => assert.fail('malformed proof must be refused at write'),
    (error) => assert.equal(error instanceof RecoveryKeyCheckError, true)
  )
  assert.equal(timingSafeHexEqual('ab12', 'ab12'), true)
  assert.equal(timingSafeHexEqual('ab12', 'ab13'), false)
  assert.equal(timingSafeHexEqual('ab1', 'ab12'), false)
  assert.equal(timingSafeHexEqual('zz', 'zz'), false)
})

test('RS07 panel pure helpers: shape, proof parsing, mismatch classification', () => {
  const bundle = syntheticBundle()
  assert.equal(isValidKeyBundleShape(bundle), true)
  assert.equal(isValidKeyBundleShape({ ...bundle, version: 2 }), false)
  assert.equal(isValidKeyBundleShape({ ...bundle, ciphertext: '' }), false)
  assert.equal(isValidKeyBundleShape(null), false)
  const proof = { status: 'verified', version: 2, checked_at: '2026-12-14T12:00:00.000Z', bundle_sha256: 'a'.repeat(64), key_generation: GENERATION, wal_key_generation: 'fedcba9876543210fedcba9876543210', business_id: BUSINESS_ID, authority_id: AUTHORITY_ID }
  assert.deepEqual(parseKeyCheckProof(proof), { checked_at: proof.checked_at, bundle_sha256: proof.bundle_sha256, key_generation: GENERATION, wal_key_generation: proof.wal_key_generation, business_id: BUSINESS_ID, authority_id: AUTHORITY_ID })
  assert.equal(parseKeyCheckProof({ ...proof, status: 'mismatch' }), null)
  assert.equal(parseKeyCheckProof({ ...proof, bundle_sha256: 'short' }), null)
  assert.equal(parseKeyCheckProof({ ...proof, checked_at: '2026-12-14' }), null)
  assert.equal(parseKeyCheckProof({ ...proof, version: 1 }), null, 'legacy v1 proof requires recheck in the panel too')
  assert.equal(parseKeyCheckProof({ ...proof, wal_key_generation: undefined }), null, 'missing WAL generation is not verified')
  assert.equal(parseKeyCheckProof({ ...proof, authority_id: 'not-a-uuid' }), null, 'malformed authority binding is not verified')
  assert.equal(parseKeyCheckProof(null), null)
  assert.equal(classifyKeyCheckError(new Error('RECOVERY_KEY_MISMATCH: That recovery key does not belong to this Bar.')), 'mismatch')
  assert.equal(classifyKeyCheckError(Object.assign(new Error('nope'), { code: 'RECOVERY_KEY_MISMATCH' })), 'mismatch')
  assert.equal(classifyKeyCheckError(new Error('Recovery passphrase is incorrect or the key bundle was altered.')), 'failed')
  assert.equal(classifyKeyCheckError(new Error('The local service did not confirm')), 'failed')
})

test('RS07 wiring: service route, main passthrough, panel dispatch, no secret audit', () => {
  const admin = read('services/bar-local/src/admin.ts')
  assert.ok(admin.includes("pathname === '/v1/admin/recovery/keys/check'"), 'service route registered')
  assert.ok(admin.includes("'admin.recovery.keys_checked'"), 'check outcome audited')
  assert.ok(admin.includes("checkRecoveryKeys(ctx.config, checkBody.key_bundle, checkBody.passphrase, loadCheckAuthority)"), 'route calls trusted check with bound authority loader')
  const recovery = read('services/bar-local/src/operations/recovery.ts')
  assert.ok(recovery.includes('recovery_key_check: recoveryKeyCheck'), 'status surfaces persisted proof')
  assert.ok(recovery.includes('loadConfiguredAuthority'), 'configured authority identity resolved in trusted service')
  assert.ok(recovery.includes('wal_key_generation: proof.wal_key_generation') || admin.includes('wal_key_generation'), 'WAL generation bound into proof')
  assert.ok(admin.includes('loadCheckAuthority') && admin.includes('service_authority'), 'admin route binds proof to verified session authority')
  const client = read('src/main/bar-local/client.js')
  assert.ok(client.includes("'/v1/admin/recovery/keys/check'"), 'client posts to check route')
  assert.ok(client.includes('adminCheckRecoveryKeys'), 'client passthrough present')
  const runtime = read('src/main/bar-local/electronRuntime.js')
  assert.ok(runtime.includes("ipcMain.handle('barLocal:adminCheckRecoveryKeys'"), 'IPC handler registered')
  assert.ok(read('src/preload/index.js').includes("adminCheckRecoveryKeys: (request) => invoke('barLocal:adminCheckRecoveryKeys', request)"), 'preload bridge present')
  assert.ok(read('src/renderer/src/types/desktop-api.d.ts').includes('adminCheckRecoveryKeys(request: unknown)'), 'renderer type present')
  const panel = read('src/renderer/src/components/hospitality-pos/BarRecoveryPanel.tsx')
  assert.ok(panel.includes('handleCheckRecoveryKey'), 'panel check action present')
  assert.ok(panel.includes('adminCheckRecoveryKeys({ key_bundle: bundle, passphrase })'), 'panel dispatches bundle+passphrase only via bridge')
  assert.ok(panel.includes('Recovery key verified for this Bar'), 'verified state rendered')
  assert.ok(panel.includes('belongs to a different Bar, so the check was refused'), 'mismatch state rendered')
  assert.ok(panel.includes('keys saved — check pending'), 'pending state retained')
  // The bundle/passphrase must never be rendered as text by the panel
  // (input value bindings are fine; text-node rendering is not).
  assert.equal(panel.includes('>{keyCheckPassphrase}<'), false)
  assert.equal(panel.includes('>{keyCheckBundle}<'), false)
  assert.equal(panel.includes('>{keyCheckPassphrase} '), false)
})
